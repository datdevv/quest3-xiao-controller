/**
 * quest3-xiao-sdk.js — Zero-dependency Browser SDK for Meta Quest 3 Touch Plus controllers
 * connected via Seeed Studio XIAO nRF52840 (QuestPad DS4 mode).
 *
 * Features:
 *   - Gamepad API polling for BOTH Left & Right controllers (sticks, triggers, grips, buttons)
 *   - 500 Hz 6-axis Gyroscope + Accelerometer via WebHID (DS4 report 0x01)
 *   - Gravity-locked 6-axis Complementary Filter (drift-free pitch & roll + recenterable yaw)
 *   - Wii-Sports-style pendulum arm swing, wrist-twist spin, loft & release detection!
 */

export class Quest3Controller {
  constructor(options = {}) {
    this.deadzone = options.deadzone ?? 0.06;
    this.invertPitch = !!options.invertPitch;
    this.listeners = new Map();
    this._running = false;
    this._raf = 0;
    this._hidDevice = null;
    this._lastImuTs = null;
    this._pktCount = 0;
    this._lastHzTs = performance.now();
    this._prevButtons = {};

    // 6-axis gravity-fused Euler state (radians)
    this._pitch = 0;     // -PI/2 = arm pointing down/back, 0 = horizontal forward, +PI/2 = pointing up
    this._roll = 0;      // wrist twist (- = hook left, + = hook right)
    this._yaw = 0;       // horizontal aim heading (recenterable via recenter())
    this._pitchOffset = 0;
    this._rollOffset = 0;

    // Swing / throw tracking while holding R2/R1/L2/L1
    this._holding = false;
    this._samples = [];
    this._maxBackswingPitch = 0;
    this._smoothPitchVel = 0;
    this._smoothRollVel = 0;
    this._smoothYawVel = 0;

    this.state = {
      connected: false,
      gyroConnected: false,
      id: '',
      holding: false,
      left:  { x: 0, y: 0, trigger: 0, grip: false, xBtn: false, yBtn: false, menu: false, stickClick: false },
      right: { x: 0, y: 0, trigger: 0, grip: false, a: false, b: false, meta: false, stickClick: false },
      imu: {
        gyro: [0, 0, 0],     // deg/s [pitchRate, yawRate, rollRate] in DS4 frame
        accel: [0, 1, 0],    // g [right, up, back]
        quat: [0, 0, 0, 1],
        euler: { pitch: 0, yaw: 0, roll: 0 },
        armPitch: 0,         // gravity-referenced arm pitch (rad)
        wristRoll: 0,        // gravity-referenced wrist roll (rad)
        forwardSwingDps: 0,  // instantaneous forward bowling swing velocity (+ = swinging forward!)
        swingSpeed: 0,       // total angular speed (deg/s)
        backswingDepth: 0,   // 0..1 how far back the player pulled during current hold
        rateHz: 0,
      },
    };
  }

  on(event, handler) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(handler);
    return () => this.listeners.get(event)?.delete(handler);
  }

  _emit(event, payload) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) fn(payload);
  }

  start() {
    if (this._running) return;
    this._running = true;
    const tick = () => {
      if (!this._running) return;
      this._pollGamepad();
      this._updateHz();
      this._emit('update', this.state);
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }

  stop() {
    this._running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
  }

  /** Recenter horizontal yaw and zero subtle resting roll offset. */
  recenter() {
    this._yaw = 0;
    this._rollOffset = this._roll;
    this._pitchOffset = 0;
    this.state.imu.euler.yaw = 0;
  }

  /** Connect 500 Hz 6-axis Gyro + Accel via WebHID (call inside a button click handler). */
  async connectGyro() {
    if (!navigator.hid) {
      throw new Error('WebHID non supporté dans ce navigateur (utilise Chrome, Edge ou Arc).');
    }
    const existing = await navigator.hid.getDevices();
    let dev = existing.find(d => d.vendorId === 0x054C && d.productId === 0x09CC);
    if (!dev) {
      const picked = await navigator.hid.requestDevice({
        filters: [{ vendorId: 0x054C, productId: 0x09CC }],
      });
      if (!picked.length) return false;
      dev = picked[0];
    }
    if (!dev.opened) await dev.open();
    this._hidDevice = dev;
    this.state.gyroConnected = true;
    this._lastImuTs = null;

    dev.addEventListener('inputreport', (e) => {
      if (e.reportId !== 0x01 || e.data.byteLength < 24) return;
      this._handleDs4Imu(e.data);
    });
    return true;
  }

  _handleDs4Imu(dv) {
    // DS4 USB report 0x01 (without report ID byte):
    //   gyro  xyz: int16 LE at 12, 14, 16 (16.384 LSB per deg/s)
    //   accel xyz: int16 LE at 18, 20, 22 (8192 LSB per g)
    // DS4 axes: +X right, +Y up, +Z toward player.
    const gx = dv.getInt16(12, true) / 16.384; // +gx = tipping nose UP (forward bowling swing!)
    const gy = dv.getInt16(14, true) / 16.384; // +gy = turning nose LEFT (CCW from above)
    const gz = dv.getInt16(16, true) / 16.384; // +gz = rolling left side down (CCW twist)
    const ax = dv.getInt16(18, true) / 8192.0;
    const ay = dv.getInt16(20, true) / 8192.0;
    const az = dv.getInt16(22, true) / 8192.0;

    const now = performance.now();
    const dt = this._lastImuTs === null ? 0.002 : Math.min((now - this._lastImuTs) / 1000, 0.04);
    this._lastImuTs = now;
    this._pktCount++;

    const rad = Math.PI / 180;
    const amag = Math.hypot(ax, ay, az);

    // 1. Integrate gyro angles
    this._pitch += gx * rad * dt;
    this._yaw   += gy * rad * dt;
    this._roll  += gz * rad * dt;

    // 2. Gravity-locked complementary filter when acceleration is near 1g (prevents drift!)
    if (amag > 0.65 && amag < 1.45) {
      const accPitch = Math.atan2(-az, ay);
      const accRoll = Math.atan2(ax, Math.hypot(ay, az));
      const alpha = 0.96; // trust fast 500 Hz gyro, gently pull to gravity
      this._pitch = this._lerpAngle(accPitch, this._pitch, alpha);
      this._roll  = this._lerpAngle(accRoll, this._roll, alpha);
    }

    // Clamp yaw gently toward center only when stationary & not holding
    if (!this._holding && Math.hypot(gx, gy, gz) < 4) {
      this._yaw *= (1 - 0.15 * dt);
    }
    this._yaw = Math.max(-1.4, Math.min(1.4, this._yaw));

    // Smooth angular rates for clean UI + throw velocity
    this._smoothPitchVel = this._smoothPitchVel * 0.72 + gx * 0.28;
    this._smoothYawVel   = this._smoothYawVel * 0.72 + gy * 0.28;
    this._smoothRollVel  = this._smoothRollVel * 0.72 + gz * 0.28;

    const pSign = this.invertPitch ? -1 : 1;
    const armPitch = pSign * (this._pitch - this._pitchOffset);
    const wristRoll = this._roll - this._rollOffset;
    const fwdSwingDps = pSign * this._smoothPitchVel;

    const imu = this.state.imu;
    imu.gyro = [gx, gy, gz];
    imu.accel = [ax, ay, az];
    imu.euler = { pitch: armPitch, yaw: this._yaw, roll: wristRoll };
    imu.armPitch = armPitch;
    imu.wristRoll = wristRoll;
    imu.forwardSwingDps = fwdSwingDps;
    imu.swingSpeed = Math.hypot(gx, gy, gz);
    imu.quat = this._eulerToQuat(armPitch, this._yaw, wristRoll);

    // Track swing history while holding the ball!
    if (this._holding) {
      if (armPitch < this._maxBackswingPitch) this._maxBackswingPitch = armPitch;
      imu.backswingDepth = Math.min(1, Math.max(0, (-this._maxBackswingPitch - 0.2) / 1.25));
      this._samples.push({
        t: now,
        gx: pSign * gx, gy, gz,
        amag,
        pitch: armPitch,
        yaw: this._yaw,
        roll: wristRoll,
      });
      const cutoff = now - 240;
      while (this._samples.length > 0 && this._samples[0].t < cutoff) {
        this._samples.shift();
      }
    } else {
      imu.backswingDepth *= 0.9;
    }
  }

  _lerpAngle(target, current, keepCurrentWeight) {
    let diff = target - current;
    while (diff > Math.PI) diff -= 2 * Math.PI;
    while (diff < -Math.PI) diff += 2 * Math.PI;
    return current + diff * (1 - keepCurrentWeight);
  }

  _eulerToQuat(pitch, yaw, roll) {
    // YXZ intrinsic order (yaw -> pitch -> roll)
    const c1 = Math.cos(yaw * 0.5), s1 = Math.sin(yaw * 0.5);
    const c2 = Math.cos(pitch * 0.5), s2 = Math.sin(pitch * 0.5);
    const c3 = Math.cos(roll * 0.5), s3 = Math.sin(roll * 0.5);
    return [
      c1 * s2 * c3 + s1 * c2 * s3,
      s1 * c2 * c3 - c1 * s2 * s3,
      c1 * c2 * s3 - s1 * s2 * c3,
      c1 * c2 * c3 + s1 * s2 * s3,
    ];
  }

  _dz(v) { return Math.abs(v) < this.deadzone ? 0 : v; }

  _pollGamepad() {
    const pads = Array.from(navigator.getGamepads ? navigator.getGamepads() : []).filter(Boolean);
    const gp = pads[0];
    if (!gp) {
      this.state.connected = false;
      return;
    }
    this.state.connected = true;
    this.state.id = gp.id;

    const L = this.state.left;
    const R = this.state.right;
    L.x = this._dz(gp.axes[0] || 0);
    L.y = this._dz(gp.axes[1] || 0);
    R.x = this._dz(gp.axes[2] || 0);
    R.y = this._dz(gp.axes[3] || 0);

    L.trigger = gp.buttons[6]?.value || 0;
    R.trigger = gp.buttons[7]?.value || 0;

    const curBtns = {
      a: !!gp.buttons[0]?.pressed,
      b: !!gp.buttons[1]?.pressed,
      xBtn: !!gp.buttons[2]?.pressed,
      yBtn: !!gp.buttons[3]?.pressed,
      lGrip: !!gp.buttons[4]?.pressed,
      rGrip: !!gp.buttons[5]?.pressed,
      menu: !!gp.buttons[8]?.pressed,
      meta: !!(gp.buttons[16]?.pressed || gp.buttons[9]?.pressed),
      l3: !!gp.buttons[10]?.pressed,
      r3: !!gp.buttons[11]?.pressed,
    };

    L.xBtn = curBtns.xBtn; L.yBtn = curBtns.yBtn; L.grip = curBtns.lGrip; L.menu = curBtns.menu; L.stickClick = curBtns.l3;
    R.a = curBtns.a; R.b = curBtns.b; R.grip = curBtns.rGrip; R.meta = curBtns.meta; R.stickClick = curBtns.r3;

    for (const [name, pressed] of Object.entries(curBtns)) {
      if (this._prevButtons[name] !== pressed) {
        this._prevButtons[name] = pressed;
        this._emit('button', { name, pressed });
      }
    }

    // Grab / Swing / Release (Wii Sports style: hold R2 trigger or R1 grip!)
    const nowHolding = R.trigger > 0.35 || R.grip;
    this.state.holding = nowHolding;

    if (nowHolding && !this._holding) {
      this._holding = true;
      this._samples = [];
      this._maxBackswingPitch = this.state.imu.armPitch;
      this._emit('grab', this.state);
    } else if (!nowHolding && this._holding) {
      this._holding = false;
      this._emitThrow();
    }
  }

  _emitThrow() {
    const imu = this.state.imu;
    const usedGyro = this.state.gyroConnected && this._samples.length > 0;

    if (!usedGyro) {
      this._emit('throw', {
        speed: 0.7,
        spin: this.state.right.x * 0.8,
        aimDelta: this.state.right.x * 0.16,
        releasePitch: 0.05,
        loft: 0,
        droppedBehind: false,
        peakSwingDps: 0,
        usedGyro: false,
      });
      return;
    }

    // Analyze last 240ms of the swing right up to release!
    let peakFwdDps = 0;
    let peakTotalDps = 0;
    let peakAccel = 1.0;
    let rollRateSum = 0;
    let yawRateSum = 0;

    // Look especially at the final 160ms for release timing, and full 240ms for peak forward whip
    const last = this._samples[this._samples.length - 1];
    for (const s of this._samples) {
      // Forward bowling swing produces positive gx (arm swinging down->forward->up)
      if (s.gx > peakFwdDps) peakFwdDps = s.gx;
      const tot = Math.hypot(s.gx, s.gy, s.gz);
      if (tot > peakTotalDps) peakTotalDps = tot;
      if (s.amag > peakAccel) peakAccel = s.amag;
    }
    const recent = this._samples.slice(-Math.min(25, this._samples.length));
    for (const s of recent) {
      rollRateSum += s.gz;
      yawRateSum += s.gy;
    }
    const avgRollRate = rollRateSum / recent.length;
    const avgYawRate = yawRateSum / recent.length;

    const releasePitch = last.pitch;
    const releaseRoll = last.roll;

    // Classic Wii Sports check: released while swinging backward behind yourself!
    const droppedBehind = releasePitch < -0.95 && peakFwdDps < 45;

    // Speed 0..1 driven directly by forward swing velocity + centrifugal acceleration!
    // Gentle roll ~90°/s -> 0.25; crisp Wii swing ~280°/s -> 0.72; power strike ~460°/s -> 1.0!
    const effectiveSwing = Math.max(peakFwdDps, peakTotalDps * 0.55);
    const swingTerm = Math.max(0, (effectiveSwing - 25) / 410);
    const accelTerm = Math.max(0, (peakAccel - 1.15) * 0.22);
    const backswingBonus = Math.min(0.15, imu.backswingDepth * 0.15);
    const speed = Math.min(1.0, Math.max(0.12, swingTerm + accelTerm + backswingBonus));

    // Hook / Spin (-1 = strong curve LEFT, +1 = strong curve RIGHT)
    // Combines wrist roll angle at release + active wrist snap twist rate!
    const spinFromAngle = -releaseRoll * 0.85;
    const spinFromTwist = -avgRollRate / 280;
    const spin = Math.max(-1.0, Math.min(1.0, spinFromAngle + spinFromTwist));

    // Direction delta from wrist yaw at release + sideward swing pull
    const aimDelta = Math.max(-0.32, Math.min(0.32, -last.yaw * 0.45 - (avgYawRate / 950)));

    // Loft (releasing late with arm tilted high -> ball launches slightly upward & bounces!)
    const loft = releasePitch > 0.32 ? Math.min(1.0, (releasePitch - 0.32) / 0.75) : 0;

    this._emit('throw', {
      speed,
      spin,
      aimDelta,
      releasePitch,
      loft,
      droppedBehind,
      peakSwingDps: effectiveSwing,
      peakAccelG: peakAccel,
      usedGyro: true,
    });
  }

  _updateHz() {
    const now = performance.now();
    if (now - this._lastHzTs >= 500) {
      this.state.imu.rateHz = Math.round((this._pktCount * 1000) / (now - this._lastHzTs));
      this._pktCount = 0;
      this._lastHzTs = now;
    }
  }
}
