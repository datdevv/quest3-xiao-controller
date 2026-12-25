/**
 * quest3-xiao-sdk.js — Zero-dependency Browser SDK for Meta Quest 3 Touch Plus controllers
 * connected via Seeed Studio XIAO nRF52840 (QuestPad DS4 mode).
 *
 * Features:
 *   - Gamepad API polling for BOTH Left & Right controllers (sticks, triggers, grips, buttons)
 *   - 500 Hz 6-axis Gyroscope + Accelerometer via WebHID (DS4 report 0x01)
 *   - 2-Pose Gravity + Motion Calibration (auto-aligns ANY Quest 3 grip & IMU orientation!)
 *   - Drift-free 6-axis Complementary Filter + automatic static gyro bias cancellation
 *   - Wii-Sports-style pendulum arm swing, wrist-twist hook/spin, loft & yaw-locked aiming
 */

const CAL_STORAGE_KEY = 'quest3_xiao_imu_cal_v2';

function vDot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function vCross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function vLen(a) { return Math.hypot(a[0], a[1], a[2]); }
function vNorm(a) {
  const l = vLen(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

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

    // 3x3 world-alignment basis in raw IMU frame: rows = [uRight, uUp, uBack]
    // Maps raw IMU vector v -> world [X_right, Y_up, Z_back]
    this._cal = {
      calibrated: false,
      uRight: [1, 0, 0],
      uUp:    [0, 1, 0],
      uBack:  [0, 0, 1],
      gyroBias: [0, 0, 0],
      gyroSign: 1,
    };
    this._loadCalibration();

    // Rolling raw buffers for clean pose averaging during calibration
    this._rawAccelBuf = [];
    this._rawGyroBuf = [];
    this._pendingFwdPose = null;
    this._calTransDelta = [0, 0, 0];
    this._trackingCalTrans = false;

    // 6-axis gravity-fused Euler state (radians)
    this._pitch = -0.35; // -PI/2 = hanging straight down, 0 = horizontal forward, +PI/2 = straight up
    this._roll = 0;      // wrist twist (+ = CCW / left hook, - = CW / right hook)
    this._yaw = 0;       // horizontal heading
    this._rollOffset = 0;
    this._grabYaw = 0;

    // Swing / throw tracking while holding R2/R1
    this._holding = false;
    this._holdStartTs = 0;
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
        calibrated: this._cal.calibrated,
        rawGyro: [0, 0, 0],
        rawAccel: [0, 1, 0],
        gyro: [0, 0, 0],     // calibrated deg/s [pitchRate, yawRate, rollRate]
        accel: [0, 1, 0],    // calibrated g [right, up, back]
        quat: [0, 0, 0, 1],
        euler: { pitch: -0.35, yaw: 0, roll: 0 },
        armPitch: -0.35,     // gravity-locked arm pitch (rad): -PI/2 down, 0 forward, +PI/2 up
        wristRoll: 0,        // gravity-locked wrist roll (rad)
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
    this._grabYaw = 0;
    this._rollOffset = this._roll;
    this.state.imu.euler.yaw = 0;
  }

  // ---------------------------------------------------------------------------
  // 2-POSE GRAVITY + MOTION CALIBRATION (works for ANY Quest 3 grip & mounting!)
  // ---------------------------------------------------------------------------
  _avgVec(buf, fallback) {
    if (!buf.length) return fallback.slice();
    let sx = 0, sy = 0, sz = 0;
    for (const v of buf) { sx += v[0]; sy += v[1]; sz += v[2]; }
    const n = buf.length;
    return [sx / n, sy / n, sz / n];
  }

  /**
   * Calibration Step 1: User holds controller naturally with arm pointing HORIZONTALLY FORWARD
   * toward the screen/pins. Captures gravity UP vector & static gyro bias, then starts
   * tracking the arm-lowering gyro rotation into Step 2.
   */
  captureForwardPose() {
    if (!this.state.gyroConnected || this._rawAccelBuf.length < 3) {
      return { ok: false, reason: 'no_gyro' };
    }
    const aFwd = this._avgVec(this._rawAccelBuf, this.state.imu.rawAccel);
    const gBias = this._avgVec(this._rawGyroBuf, [0, 0, 0]);
    if (vLen(aFwd) < 0.5) return { ok: false, reason: 'weak_gravity' };

    this._pendingFwdPose = {
      uUp: vNorm(aFwd),
      gyroBias: gBias,
    };
    this._calTransDelta = [0, 0, 0];
    this._trackingCalTrans = true;
    return { ok: true, accel: aFwd, gyroBias: gBias };
  }

  /**
   * Calibration Step 2: User drops arm STRAIGHT DOWN along their side.
   * Builds exact orthonormal basis (uRight, uUp, uBack) + auto-verifies gyro sign!
   */
  captureDownPose() {
    if (!this._pendingFwdPose) return { ok: false, reason: 'need_step1' };
    if (!this.state.gyroConnected || this._rawAccelBuf.length < 3) {
      return { ok: false, reason: 'no_gyro' };
    }
    const aDown = this._avgVec(this._rawAccelBuf, this.state.imu.rawAccel);
    if (vLen(aDown) < 0.5) return { ok: false, reason: 'weak_gravity' };

    const uUp = this._pendingFwdPose.uUp;
    const gDown = vNorm(aDown);
    const cosAng = Math.max(-1, Math.min(1, vDot(uUp, gDown)));
    const angleDeg = Math.acos(cosAng) * 180 / Math.PI;

    // Orthogonal component of gDown perpendicular to uUp
    const proj = vDot(gDown, uUp);
    const orth = [
      gDown[0] - proj * uUp[0],
      gDown[1] - proj * uUp[1],
      gDown[2] - proj * uUp[2],
    ];
    if (vLen(orth) < 0.42) {
      // Arm moved less than ~25 degrees — ask user to drop arm further!
      return { ok: false, reason: 'move_arm_down', angleDeg: Math.round(angleDeg) };
    }

    const uBack = vNorm(orth);
    const uRight = vNorm(vCross(uUp, uBack));

    // Check integrated gyro transition (Forward -> Down is a NEGATIVE pitch rotation around uRight!)
    const pitchDeltaRad = vDot(this._calTransDelta, uRight);
    const gyroSign = pitchDeltaRad > 0.25 ? -1 : 1;

    this._cal = {
      calibrated: true,
      uRight,
      uUp,
      uBack,
      gyroBias: this._pendingFwdPose.gyroBias,
      gyroSign,
    };
    this._trackingCalTrans = false;
    this._pendingFwdPose = null;

    // Snap filter state immediately to current down pose (-PI/2) with zero roll/yaw offset!
    this._pitch = -Math.PI / 2;
    this._roll = 0;
    this._rollOffset = 0;
    this._yaw = 0;
    this._grabYaw = 0;
    this.state.imu.calibrated = true;

    this._saveCalibration();
    this._emit('calibrated', { angleDeg: Math.round(angleDeg), gyroSign });
    return { ok: true, angleDeg: Math.round(angleDeg), gyroSign };
  }

  resetCalibration() {
    this._cal = {
      calibrated: false,
      uRight: [1, 0, 0],
      uUp:    [0, 1, 0],
      uBack:  [0, 0, 1],
      gyroBias: [0, 0, 0],
      gyroSign: 1,
    };
    this._trackingCalTrans = false;
    this._pendingFwdPose = null;
    this.state.imu.calibrated = false;
    try { localStorage.removeItem(CAL_STORAGE_KEY); } catch {}
  }

  _saveCalibration() {
    try { localStorage.setItem(CAL_STORAGE_KEY, JSON.stringify(this._cal)); } catch {}
  }

  _loadCalibration() {
    try {
      const raw = localStorage.getItem(CAL_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.calibrated && Array.isArray(parsed.uRight) && parsed.uRight.length === 3) {
        this._cal = parsed;
      }
    } catch {}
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
    const rgx = dv.getInt16(12, true) / 16.384;
    const rgy = dv.getInt16(14, true) / 16.384;
    const rgz = dv.getInt16(16, true) / 16.384;
    const rax = dv.getInt16(18, true) / 8192.0;
    const ray = dv.getInt16(20, true) / 8192.0;
    const raz = dv.getInt16(22, true) / 8192.0;

    const now = performance.now();
    const dt = this._lastImuTs === null ? 0.002 : Math.min((now - this._lastImuTs) / 1000, 0.04);
    this._lastImuTs = now;
    this._pktCount++;

    // Keep short rolling buffer (~40ms) of raw IMU for instant pose capture
    this._rawAccelBuf.push([rax, ray, raz]);
    this._rawGyroBuf.push([rgx, rgy, rgz]);
    if (this._rawAccelBuf.length > 20) this._rawAccelBuf.shift();
    if (this._rawGyroBuf.length > 20) this._rawGyroBuf.shift();

    const rad = Math.PI / 180;

    // Integrate raw motion between Step 1 & Step 2 to auto-verify gyro polarity!
    if (this._trackingCalTrans && this._pendingFwdPose) {
      const b = this._pendingFwdPose.gyroBias;
      this._calTransDelta[0] += (rgx - b[0]) * rad * dt;
      this._calTransDelta[1] += (rgy - b[1]) * rad * dt;
      this._calTransDelta[2] += (rgz - b[2]) * rad * dt;
    }

    // Apply calibrated orthonormal basis + static gyro bias removal
    const cal = this._cal;
    const ug = [rgx - cal.gyroBias[0], rgy - cal.gyroBias[1], rgz - cal.gyroBias[2]];
    const ra = [rax, ray, raz];

    const gx = vDot(ug, cal.uRight) * cal.gyroSign;
    const gy = vDot(ug, cal.uUp)    * cal.gyroSign;
    const gz = vDot(ug, cal.uBack)  * cal.gyroSign;

    const ax = vDot(ra, cal.uRight);
    const ay = vDot(ra, cal.uUp);
    const az = vDot(ra, cal.uBack);

    const amag = Math.hypot(ax, ay, az);

    // 1. Integrate gyro angles
    this._pitch += gx * rad * dt;
    this._yaw   += gy * rad * dt;
    this._roll  += gz * rad * dt;

    // 2. Gravity-locked complementary filter when acceleration is near 1g (zero drift!)
    if (amag > 0.65 && amag < 1.45) {
      const accPitch = Math.atan2(-az, ay);
      const accRoll = Math.atan2(ax, Math.hypot(ay, az));
      const alpha = 0.94; // fast 500 Hz gyro + steady gravity lock
      this._pitch = this._lerpAngle(accPitch, this._pitch, alpha);
      this._roll  = this._lerpAngle(accRoll, this._roll, alpha);
    }

    // Gently decay yaw drift when idle (not mid-swing)
    if (!this._holding && Math.hypot(gx, gy, gz) < 5) {
      this._yaw *= (1 - 0.35 * dt);
    }
    this._yaw = Math.max(-1.2, Math.min(1.2, this._yaw));

    // Smooth angular rates for UI & clean throw release
    this._smoothPitchVel = this._smoothPitchVel * 0.70 + gx * 0.30;
    this._smoothYawVel   = this._smoothYawVel * 0.70 + gy * 0.30;
    this._smoothRollVel  = this._smoothRollVel * 0.70 + gz * 0.30;

    const pSign = this.invertPitch ? -1 : 1;
    const armPitch = pSign * this._pitch;
    const wristRoll = this._roll - this._rollOffset;
    const fwdSwingDps = pSign * this._smoothPitchVel;

    const imu = this.state.imu;
    imu.calibrated = cal.calibrated;
    imu.rawGyro = [rgx, rgy, rgz];
    imu.rawAccel = [rax, ray, raz];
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
      imu.backswingDepth = Math.min(1, Math.max(0, (-this._maxBackswingPitch - 0.35) / 1.35));
      this._samples.push({
        t: now,
        gx: pSign * gx, gy, gz,
        amag,
        pitch: armPitch,
        yaw: this._yaw,
        roll: wristRoll,
      });
      const cutoff = now - 260;
      while (this._samples.length > 0 && this._samples[0].t < cutoff) {
        this._samples.shift();
      }
    } else {
      imu.backswingDepth *= 0.88;
    }
  }

  _lerpAngle(target, current, keepCurrentWeight) {
    let diff = target - current;
    while (diff > Math.PI) diff -= 2 * Math.PI;
    while (diff < -Math.PI) diff += 2 * Math.PI;
    return current + diff * (1 - keepCurrentWeight);
  }

  _eulerToQuat(pitch, yaw, roll) {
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
      this._holdStartTs = performance.now();
      this._grabYaw = this._yaw;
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
    const holdMs = performance.now() - this._holdStartTs;
    const usedGyro = this.state.gyroConnected && this._samples.length > 0;

    if (!usedGyro) {
      this._emit('throw', {
        speed: 0.7,
        spin: this.state.right.x * 0.8,
        aimDelta: this.state.right.x * 0.14,
        releasePitch: 0.05,
        loft: 0,
        droppedBehind: false,
        peakSwingDps: 0,
        usedGyro: false,
      });
      return;
    }

    let peakFwdDps = 0;
    let peakTotalDps = 0;
    let peakAccel = 1.0;

    for (const s of this._samples) {
      if (s.gx > peakFwdDps) peakFwdDps = s.gx;
      const tot = Math.hypot(s.gx, s.gy, s.gz);
      if (tot > peakTotalDps) peakTotalDps = tot;
      if (s.amag > peakAccel) peakAccel = s.amag;
    }

    // Ignore accidental micro-clicks on R2 (didn't actually swing!)
    if (holdMs < 130 && peakTotalDps < 45) {
      this._emit('tap_cancel', { holdMs, peakTotalDps });
      return;
    }

    const recent = this._samples.slice(-Math.min(24, this._samples.length));
    let recentFwdSum = 0, rollRateSum = 0, yawRateSum = 0;
    for (const s of recent) {
      recentFwdSum += s.gx;
      rollRateSum += s.gz;
      yawRateSum += s.gy;
    }
    const recentFwdDps = recentFwdSum / recent.length;
    const avgRollRate = rollRateSum / recent.length;
    const avgYawRate = yawRateSum / recent.length;

    const last = this._samples[this._samples.length - 1];
    const releasePitch = last.pitch;
    const releaseRoll = last.roll;

    // Classic Wii Sports check: genuinely dropped BEHIND your leg while NOT swinging forward!
    const droppedBehind = releasePitch < -1.25 && peakFwdDps < 45 && recentFwdDps < 20;

    // Speed 0..1 driven directly by forward swing velocity + centrifugal acceleration + backswing!
    const effectiveSwing = Math.max(peakFwdDps, peakTotalDps * 0.48);
    const swingTerm = Math.max(0, (effectiveSwing - 28) / 390);
    const accelTerm = Math.max(0, (peakAccel - 1.15) * 0.20);
    const backswingBonus = Math.min(0.16, imu.backswingDepth * 0.16);
    const speed = Math.min(1.0, Math.max(0.16, swingTerm + accelTerm + backswingBonus));

    // Hook / Spin (-1 = strong curve LEFT, +1 = strong curve RIGHT)
    // Gentle 6 deg deadzone so holding hand flat throws a clean straight ball!
    const deadRoll = Math.abs(releaseRoll) < 0.10 ? 0 : (releaseRoll - Math.sign(releaseRoll) * 0.10);
    const spinFromAngle = -deadRoll * 0.90;
    const spinFromTwist = -avgRollRate / 280;
    const spin = Math.max(-1.0, Math.min(1.0, spinFromAngle + spinFromTwist));

    // Yaw-locked direction steering: only measures twist during the swing relative to grab!
    const swingYawDelta = last.yaw - this._grabYaw;
    const aimDelta = Math.max(-0.22, Math.min(0.22, -swingYawDelta * 0.28 - (avgYawRate / 1200)));

    // Loft (releasing late with arm raised high -> ball launches slightly upward & bounces!)
    const loft = releasePitch > 0.38 ? Math.min(1.0, (releasePitch - 0.38) / 0.72) : 0;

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
