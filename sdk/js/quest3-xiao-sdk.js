/**
 * quest3-xiao-sdk.js — Zero-dependency Browser SDK for Meta Quest 3 Touch Plus controllers
 * connected via Seeed Studio XIAO nRF52840 (QuestPad DS4 mode).
 *
 * Works in ANY web project (Three.js, Canvas, React, Vue, Vite, plain HTML):
 *   import { Quest3Controller } from './quest3-xiao-sdk.js';
 *   const ctrl = new Quest3Controller();
 *   ctrl.start();
 *   await ctrl.connectGyro(); // 1 user click -> 500 Hz 6-axis Gyro + Accel via WebHID!
 *
 * Exposes:
 *   ctrl.state.connected       boolean (Gamepad API connected)
 *   ctrl.state.gyroConnected   boolean (WebHID 500 Hz IMU connected)
 *   ctrl.state.left            { x, y, trigger, grip, xBtn, yBtn, menu, stickClick }
 *   ctrl.state.right           { x, y, trigger, grip, a, b, meta, stickClick }
 *   ctrl.state.imu             { gyro: [gx,gy,gz] (°/s), accel: [ax,ay,az] (g),
 *                                quat: [x,y,z,w], euler: { pitch, yaw, roll },
 *                                swingSpeed (°/s), rateHz }
 *
 * Events (ctrl.on(event, fn)):
 *   'update'  (state)  — every animation frame
 *   'throw'   ({ speed, aimAngle, spin, peakGyro, peakAccel }) — fired when releasing R2/L2 after a swing!
 *   'button'  ({ name, pressed })
 */

export class Quest3Controller {
  constructor(options = {}) {
    this.deadzone = options.deadzone ?? 0.06;
    this.listeners = new Map();
    this._running = false;
    this._raf = 0;
    this._hidDevice = null;
    this._lastImuTs = null;
    this._pktCount = 0;
    this._lastHzTs = performance.now();
    this._prevButtons = {};

    // Quaternion [x, y, z, w]
    this._q = [0, 0, 0, 1];
    // Swing / throw tracker (active while holding R2 trigger or R1 grip)
    this._holding = false;
    this._peakPitchRate = 0;
    this._peakYawRate = 0;
    this._peakRollRate = 0;
    this._peakAccelMag = 0;
    this._holdSamples = [];

    this.state = {
      connected: false,
      gyroConnected: false,
      id: '',
      left:  { x: 0, y: 0, trigger: 0, grip: false, xBtn: false, yBtn: false, menu: false, stickClick: false },
      right: { x: 0, y: 0, trigger: 0, grip: false, a: false, b: false, meta: false, stickClick: false },
      imu: {
        gyro: [0, 0, 0],
        accel: [0, 0, 1],
        quat: [0, 0, 0, 1],
        euler: { pitch: 0, yaw: 0, roll: 0 },
        swingSpeed: 0,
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

  /** Start polling Gamepad API every frame. */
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

  /** Reset 3DoF gyro orientation to neutral forward. */
  recenter() {
    this._q = [0, 0, 0, 1];
    this.state.imu.quat = [0, 0, 0, 1];
    this.state.imu.euler = { pitch: 0, yaw: 0, roll: 0 };
  }

  /**
   * Connect 500 Hz 6-axis Gyroscope & Accelerometer via WebHID (must be called from a click event).
   * Automatically filters for QuestPad DS4 mode (0x054C:0x09CC).
   */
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
    //   gyro xyz:  int16 LE at bytes 12, 14, 16 (16.384 LSB per deg/s)
    //   accel xyz: int16 LE at bytes 18, 20, 22 (8192 LSB per g)
    const gx = dv.getInt16(12, true) / 16.384;
    const gy = dv.getInt16(14, true) / 16.384;
    const gz = dv.getInt16(16, true) / 16.384;
    const ax = dv.getInt16(18, true) / 8192.0;
    const ay = dv.getInt16(20, true) / 8192.0;
    const az = dv.getInt16(22, true) / 8192.0;

    const now = performance.now();
    if (this._lastImuTs !== null) {
      const dt = Math.min((now - this._lastImuTs) / 1000, 0.05);
      this._integrateGyro(gx, gy, gz, dt);
    }
    this._lastImuTs = now;
    this._pktCount++;

    const swingSpeed = Math.hypot(gx, gy, gz);
    this.state.imu.gyro = [gx, gy, gz];
    this.state.imu.accel = [ax, ay, az];
    this.state.imu.swingSpeed = swingSpeed;
    this.state.imu.quat = [...this._q];
    this.state.imu.euler = this._quatToEuler(this._q);

    // Track rolling swing window while holding trigger/grip (last 220ms)
    if (this._holding) {
      const amag = Math.hypot(ax, ay, az);
      this._holdSamples.push({ t: now, gx, gy, gz, amag, yaw: this.state.imu.euler.yaw });
      const cutoff = now - 260;
      while (this._holdSamples.length > 0 && this._holdSamples[0].t < cutoff) {
        this._holdSamples.shift();
      }
      if (Math.abs(gx) > Math.abs(this._peakPitchRate)) this._peakPitchRate = gx;
      if (Math.abs(gy) > Math.abs(this._peakYawRate)) this._peakYawRate = gy;
      if (Math.abs(gz) > Math.abs(this._peakRollRate)) this._peakRollRate = gz;
      if (amag > this._peakAccelMag) this._peakAccelMag = amag;
    }
  }

  _integrateGyro(gxDeg, gyDeg, gzDeg, dt) {
    const rad = Math.PI / 180;
    const wx = gxDeg * rad, wy = gyDeg * rad, wz = gzDeg * rad;
    const mag = Math.hypot(wx, wy, wz);
    if (mag < 1e-4) return;
    const half = 0.5 * mag * dt;
    const s = Math.sin(half) / mag;
    const dq = [wx * s, wy * s, wz * s, Math.cos(half)];
    const [ax, ay, az, aw] = this._q;
    const [bx, by, bz, bw] = dq;
    let nx = aw * bx + ax * bw + ay * bz - az * by;
    let ny = aw * by - ax * bz + ay * bw + az * bx;
    let nz = aw * bz + ax * by - ay * bx + az * bw;
    let nw = aw * bw - ax * bx - ay * by - az * bz;
    const inv = 1 / Math.hypot(nx, ny, nz, nw);
    this._q = [nx * inv, ny * inv, nz * inv, nw * inv];
  }

  _quatToEuler([x, y, z, w]) {
    const sinp = 2 * (w * x - y * z);
    const pitch = Math.abs(sinp) >= 1 ? Math.sign(sinp) * Math.PI / 2 : Math.asin(sinp);
    const yaw = Math.atan2(2 * (w * y + z * x), 1 - 2 * (x * x + y * y));
    const roll = Math.atan2(2 * (w * z + x * y), 1 - 2 * (z * z + x * x));
    return { pitch, yaw, roll };
  }

  _dz(v) {
    return Math.abs(v) < this.deadzone ? 0 : v;
  }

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

    // Detect bowling / motion throw gesture (hold R2 trigger or R1 grip -> swing -> release!)
    const nowHolding = R.trigger > 0.45 || R.grip || L.trigger > 0.45 || L.grip;
    if (nowHolding && !this._holding) {
      this._holding = true;
      this._peakPitchRate = 0;
      this._peakYawRate = 0;
      this._peakRollRate = 0;
      this._peakAccelMag = 0;
      this._holdSamples = [];
      this._emit('grab', this.state);
    } else if (!nowHolding && this._holding) {
      this._holding = false;
      // Compute recent swing energy over the last 260ms before release
      let maxSwing = 0, spinSum = 0, yawSum = 0, maxAccel = 1.0;
      for (const s of this._holdSamples) {
        const spd = Math.hypot(s.gx, s.gy, s.gz);
        if (spd > maxSwing) maxSwing = spd;
        spinSum += s.gz;
        yawSum += s.gy;
        if (s.amag > maxAccel) maxAccel = s.amag;
      }
      const n = Math.max(1, this._holdSamples.length);
      const avgSpin = spinSum / n;
      const avgYaw = yawSum / n;
      // Normalized throw power 0..1 (either from real gyro swing or fallback speed)
      const gyroPower = Math.min(1.0, Math.max(0.0, (maxSwing - 25) / 360));
      const accelBoost = Math.min(0.4, Math.max(0.0, (maxAccel - 1.15) * 0.25));
      const speed = this.state.gyroConnected ? Math.min(1.0, Math.max(0.28, gyroPower + accelBoost)) : 0.72;
      const spin = this.state.gyroConnected ? Math.max(-1, Math.min(1, avgSpin / 220)) : R.x;
      const aimAngle = this.state.gyroConnected
        ? Math.max(-0.45, Math.min(0.45, -this.state.imu.euler.yaw * 0.65 - (avgYaw / 900)))
        : R.x * 0.22;

      this._emit('throw', {
        speed,
        spin,
        aimAngle,
        peakGyroDps: maxSwing,
        peakAccelG: maxAccel,
        usedGyro: this.state.gyroConnected,
      });
    }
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
