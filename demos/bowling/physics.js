/**
 * physics.js — Full 120 Hz USBC 3D Rigid-Body Bowling Physics (powered by cannon-es)
 *
 * Authentic real-world bowling simulation:
 *   - True USBC lane geometry (1.066 m wide, 18.29 m foul-to-headpin, recessed V-gutters,
 *     toggleable bumpers, rubberized side kickback walls, rear cushion curtain & deep pit)
 *   - 6.8 kg (15 lb) bowling ball with true 3D angular momentum & House-Shot Oil Pattern:
 *       Skid (low mu = 0.042 in oil) -> Hook (high mu = 0.24 dry backend) -> Pure Roll!
 *   - 10 compound 1.58 kg USBC pins with accurate low center-of-mass (0.147 m),
 *     flat standing base, real wobbling/toppling torque, pin-to-pin domino carry & kickback ricochets
 *   - Real collision impact callbacks for speed-scaled maple thumps, pin cracks & gutter rumble
 */

import * as CANNON from './vendor/cannon-es.js';

export const LANE_W = 1.066;     // 42 in USBC width
export const HALF_LANE = LANE_W / 2;
export const HEADPIN_Z = -18.29; // 60 ft from foul line (z = 0)
export const DECK_END_Z = -19.36;
export const BALL_R = 0.1085;    // 8.5 in diameter
export const BALL_MASS = 6.8;    // 15 lb pro ball
export const PIN_MASS = 1.58;    // 3 lb 8 oz USBC pin
export const PIN_COM_Y = 0.145;  // Low center of mass height (m)
export const PIN_H = 0.381;      // 15 in USBC pin height

// Exact USBC 10-pin equilateral triangle (12 in = 0.3048 m spacing)
export const PIN_SPOTS = [];
for (let row = 0; row < 4; row++) {
  for (let col = 0; col <= row; col++) {
    PIN_SPOTS.push({
      id: PIN_SPOTS.length + 1,
      x: (col - row / 2) * 0.3048,
      z: HEADPIN_Z - row * 0.26396,
    });
  }
}

/** House-Shot oil pattern friction coefficient mu(x, z) */
export function laneFrictionMu(x, z) {
  // Oil extends from foul line (z = 0) to 40 ft (z = -12.2 m), slightly drier on outer boards
  const outside = Math.min(1, Math.abs(x) / HALF_LANE);
  const oilMu = 0.038 + 0.038 * outside * outside;
  const dryMu = 0.245;
  if (z > -11.6) return oilMu;
  if (z < -13.6) return dryMu;
  const t = (-11.6 - z) / 2.0; // smooth 2 m oil-to-dry transition ramp
  return oilMu + (dryMu - oilMu) * t * t * (3 - 2 * t);
}

/**
 * Predicts the curved 3D trajectory of the ball under the exact same Skid->Hook->Roll
 * oil pattern friction law used by the live 120 Hz physics solver!
 */
export function predictLanePath(startX, startZ, speedMs, angleRad, spinNorm, steps = 18) {
  const pts = [];
  let x = startX, z = startZ;
  let vx = Math.sin(angleRad) * speedMs;
  let vz = -Math.cos(angleRad) * speedMs;
  // Initial 3D angular velocity matching launchBall()
  const revRate = Math.abs(spinNorm) * 28.0; // up to ~270 RPM side-roll revs
  let wx = -Math.cos(angleRad) * (speedMs / BALL_R) * 0.82;
  let wz = -Math.sin(angleRad) * (speedMs / BALL_R) * 0.82 - spinNorm * (14.0 + revRate);

  const g = 9.81;
  const I = 0.4 * BALL_MASS * BALL_R * BALL_R;
  const dt = 0.01;
  const sampleEvery = 10; // every 0.10 s
  let step = 0;
  while (pts.length < steps && z > HEADPIN_Z - 0.5 && step < 420) {
    if (step % sampleEvery === 0) pts.push({ x, z });
    // Slip velocity at bottom contact patch r = (0, -R, 0): v_slip = v + w x (0, -R, 0)
    // w x (0, -R, 0) = (wz * R, 0, -wx * R)
    const sx = vx + wz * BALL_R;
    const sz = vz - wx * BALL_R;
    const smag = Math.hypot(sx, sz);
    if (smag > 0.03) {
      const mu = laneFrictionMu(x, z);
      const aFric = Math.min(mu * g, smag / dt * 0.5);
      const fx = -(sx / smag) * aFric * BALL_MASS;
      const fz = -(sz / smag) * aFric * BALL_MASS;
      vx += (fx / BALL_MASS) * dt;
      vz += (fz / BALL_MASS) * dt;
      // Torque tau = (0, -R, 0) x (fx, 0, fz) = (-R * fz, 0, R * fx)
      wx += (-BALL_R * fz / I) * dt;
      wz += (BALL_R * fx / I) * dt;
    }
    x += vx * dt;
    z += vz * dt;
    if (Math.abs(x) > HALF_LANE + 0.04) break;
    step++;
  }
  return pts;
}

export class BowlingPhysics {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -9.81, 0),
    });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.solver.iterations = 14;
    this.world.allowSleep = false;

    // Materials
    this.matLane     = new CANNON.Material('lane');
    this.matGutter   = new CANNON.Material('gutter');
    this.matKickback = new CANNON.Material('kickback');
    this.matCushion  = new CANNON.Material('cushion');
    this.matBumper   = new CANNON.Material('bumper');
    this.matBall     = new CANNON.Material('ball');
    this.matPin      = new CANNON.Material('pin');

    const addCM = (a, b, friction, restitution) => {
      this.world.addContactMaterial(new CANNON.ContactMaterial(a, b, {
        friction,
        restitution,
        contactEquationStiffness: 3e7,
        contactEquationRelaxation: 2.5,
      }));
    };

    // Ball-vs-lane uses friction=0 in solver because WE apply exact anisotropic oil/dry Skid-Hook-Roll!
    addCM(this.matBall, this.matLane,     0.00, 0.24);
    addCM(this.matBall, this.matGutter,   0.08, 0.12);
    addCM(this.matBall, this.matKickback, 0.15, 0.45);
    addCM(this.matBall, this.matCushion,  0.30, 0.10);
    addCM(this.matBall, this.matBumper,   0.05, 0.74);

    // Pins: crisp USBC lacquered-maple restitution & true pocket domino carry!
    addCM(this.matPin,  this.matLane,     0.17, 0.18);
    addCM(this.matPin,  this.matGutter,   0.20, 0.16);
    addCM(this.matPin,  this.matKickback, 0.14, 0.78); // bouncy rubber kickback -> real messenger strikes!
    addCM(this.matPin,  this.matCushion,  0.35, 0.14);
    addCM(this.matPin,  this.matPin,      0.14, 0.76);
    addCM(this.matBall, this.matPin,      0.26, 0.80);

    this.bumpers = [];
    this.bumpersEnabled = false;
    this.ballActive = false;
    this.inGutter = false;
    this._lastSoundTs = 0;

    this._buildAlleyColliders();
    this._buildBall();
    this._buildPins();
  }

  _buildAlleyColliders() {
    // 1. Main maple lane & approach slab (top surface at EXACT y = 0.000, z = +3.6 .. -19.36)
    const laneLen = 3.6 - DECK_END_Z; // 22.96 m
    const laneCenterZ = (3.6 + DECK_END_Z) / 2;
    const laneBody = new CANNON.Body({ mass: 0, material: this.matLane });
    laneBody.addShape(
      new CANNON.Box(new CANNON.Vec3(HALF_LANE, 0.15, laneLen / 2)),
      new CANNON.Vec3(0, -0.15, laneCenterZ)
    );
    laneBody.userData = { tag: 'lane' };
    this.world.addBody(laneBody);

    // 2. Recessed 3D curved/V-trough gutters on both sides (from foul line z=0.4 down to pit!)
    const gutterLen = 20.8;
    const gutterCenterZ = 0.4 - gutterLen / 2;
    for (const s of [-1, 1]) {
      const gx = s * (HALF_LANE + 0.125); // gutter channel center
      const gBody = new CANNON.Body({ mass: 0, material: this.matGutter });
      // Bottom trough floor at y = -0.095
      gBody.addShape(
        new CANNON.Box(new CANNON.Vec3(0.085, 0.04, gutterLen / 2)),
        new CANNON.Vec3(gx, -0.135, gutterCenterZ)
      );
      // Angled inner slope guiding ball cleanly into channel
      const qIn = new CANNON.Quaternion().setFromEuler(0, 0, s * 0.52);
      gBody.addShape(
        new CANNON.Box(new CANNON.Vec3(0.06, 0.02, gutterLen / 2)),
        new CANNON.Vec3(s * (HALF_LANE + 0.04), -0.065, gutterCenterZ),
        qIn
      );
      // Tall outer gutter wall keeping ball inside channel
      gBody.addShape(
        new CANNON.Box(new CANNON.Vec3(0.05, 0.16, gutterLen / 2)),
        new CANNON.Vec3(s * (HALF_LANE + 0.26), 0.03, gutterCenterZ)
      );
      gBody.userData = { tag: 'gutter' };
      this.world.addBody(gBody);

      // 3. Pin-deck rubberized Kickback Sidewalls (x = ±0.565, z = -17.5 .. -20.3)
      const kbBody = new CANNON.Body({ mass: 0, material: this.matKickback });
      kbBody.addShape(
        new CANNON.Box(new CANNON.Vec3(0.04, 0.48, 1.45)),
        new CANNON.Vec3(s * (HALF_LANE + 0.055), 0.36, -18.9)
      );
      kbBody.userData = { tag: 'kickback' };
      this.world.addBody(kbBody);

      // 4. Toggleable Bumper Rails (added/removed dynamically when bumpers toggle!)
      const bmpBody = new CANNON.Body({ mass: 0, material: this.matBumper });
      bmpBody.addShape(
        new CANNON.Box(new CANNON.Vec3(0.025, 0.11, 9.5)),
        new CANNON.Vec3(s * (HALF_LANE + 0.02), 0.09, -9.2)
      );
      bmpBody.userData = { tag: 'bumper' };
      this.bumpers.push(bmpBody);
    }

    // 5. Recessed Pin Pit floor (behind deck end z = -19.36 .. -21.2, y = -0.32) & Soft Rear Cushion
    const pitBody = new CANNON.Body({ mass: 0, material: this.matCushion });
    pitBody.addShape(new CANNON.Box(new CANNON.Vec3(1.1, 0.08, 1.1)), new CANNON.Vec3(0, -0.40, -20.2));
    pitBody.addShape(new CANNON.Box(new CANNON.Vec3(1.1, 0.65, 0.08)), new CANNON.Vec3(0, 0.25, -20.35));
    pitBody.userData = { tag: 'pit' };
    this.world.addBody(pitBody);
  }

  setBumpers(enabled) {
    if (enabled === this.bumpersEnabled) return;
    this.bumpersEnabled = enabled;
    for (const b of this.bumpers) {
      if (enabled) this.world.addBody(b);
      else this.world.removeBody(b);
    }
  }

  _buildBall() {
    this.ballBody = new CANNON.Body({
      mass: BALL_MASS,
      material: this.matBall,
      shape: new CANNON.Sphere(BALL_R),
      linearDamping: 0.008,
      angularDamping: 0.015,
    });
    this.ballBody.type = CANNON.Body.KINEMATIC;
    this.ballBody.position.set(0, BALL_R, 0.9);
    this.ballBody.userData = { tag: 'ball' };

    this.ballBody.addEventListener('collide', (e) => {
      if (!this.ballActive) return;
      const otherTag = e.body?.userData?.tag;
      const imp = Math.abs(e.contact.getImpactVelocityAlongNormal());
      if (otherTag === 'lane' && imp > 0.85) {
        this.callbacks.onLaneThump?.(Math.min(1, imp / 4.8));
      } else if (otherTag === 'pin' && imp > 0.45) {
        this.callbacks.onPinImpact?.(Math.min(1, imp / 9.5), true);
      } else if (otherTag === 'bumper' && imp > 0.4) {
        this.callbacks.onBumperHit?.(Math.min(1, imp / 6.0));
      } else if (otherTag === 'gutter' && imp > 0.5) {
        this.callbacks.onGutterHit?.(Math.min(1, imp / 4.0));
      }
    });

    this.world.addBody(this.ballBody);
  }

  _buildPins() {
    this.pins = PIN_SPOTS.map((spot) => {
      const body = new CANNON.Body({
        mass: PIN_MASS,
        material: this.matPin,
        linearDamping: 0.012,
        angularDamping: 0.032,
      });

      // Compound shapes offset around exact low Center of Mass (PIN_COM_Y = 0.145 m)!
      // 1. Flat standing base cylinder (bottom sits at local y = -0.145 -> world y = 0.000!)
      body.addShape(
        new CANNON.Cylinder(0.036, 0.029, 0.046, 12),
        new CANNON.Vec3(0, -PIN_COM_Y + 0.023, 0)
      );
      // 2. Heavy lower belly (max USBC radius 6.0 cm at world y = 0.122)
      body.addShape(new CANNON.Sphere(0.060), new CANNON.Vec3(0, 0.122 - PIN_COM_Y, 0));
      // 3. Upper shoulder taper (world y = 0.186)
      body.addShape(new CANNON.Sphere(0.048), new CANNON.Vec3(0, 0.186 - PIN_COM_Y, 0));
      // 4. Neck cylinder (world y = 0.258)
      body.addShape(
        new CANNON.Cylinder(0.024, 0.031, 0.088, 10),
        new CANNON.Vec3(0, 0.258 - PIN_COM_Y, 0)
      );
      // 5. Rounded pin head (world y = 0.346, top at 0.379 m)
      body.addShape(new CANNON.Sphere(0.0325), new CANNON.Vec3(0, 0.346 - PIN_COM_Y, 0));

      body.position.set(spot.x, PIN_COM_Y, spot.z);
      body.userData = { tag: 'pin', id: spot.id };

      body.addEventListener('collide', (e) => {
        const now = performance.now();
        if (now - this._lastSoundTs < 18) return;
        const otherTag = e.body?.userData?.tag;
        const imp = Math.abs(e.contact.getImpactVelocityAlongNormal());
        if (otherTag === 'pin' && imp > 0.65) {
          this._lastSoundTs = now;
          this.callbacks.onPinImpact?.(Math.min(0.9, imp / 7.5), false);
        } else if (otherTag === 'kickback' && imp > 1.0) {
          this._lastSoundTs = now;
          this.callbacks.onKickbackHit?.(Math.min(0.8, imp / 8.0));
        }
      });

      this.world.addBody(body);
      return { id: spot.id, homeX: spot.x, homeZ: spot.z, body, active: true };
    });
  }

  /** Place ball kinematically (held in mannequin's hand during aim). */
  holdBallAt(x, y, z) {
    this.ballActive = false;
    this.inGutter = false;
    this.ballBody.type = CANNON.Body.KINEMATIC;
    this.ballBody.collisionResponse = false;
    this.ballBody.velocity.set(0, 0, 0);
    this.ballBody.angularVelocity.set(0, 0, 0);
    this.ballBody.position.set(x, y, z);
  }

  /** Release bowling ball into full 120 Hz dynamic simulation! */
  launchBall({ x, y, z, speedMs, angleRad, spinNorm, vy = 0 }) {
    this.ballActive = true;
    this.inGutter = false;
    this.ballBody.type = CANNON.Body.DYNAMIC;
    this.ballBody.collisionResponse = true;
    this.ballBody.mass = BALL_MASS;
    this.ballBody.updateMassProperties();

    this.ballBody.position.set(x, Math.max(BALL_R + 0.002, y), z);
    this.ballBody.velocity.set(
      Math.sin(angleRad) * speedMs,
      vy,
      -Math.cos(angleRad) * speedMs
    );

    // Real 3D angular velocity: ~82% initial forward roll + wrist-twist side-roll revs (RPM!)
    const revRate = Math.abs(spinNorm) * 28.0;
    const wx = -Math.cos(angleRad) * (speedMs / BALL_R) * 0.82;
    const wz = -Math.sin(angleRad) * (speedMs / BALL_R) * 0.82 - spinNorm * (14.0 + revRate);
    this.ballBody.angularVelocity.set(wx, 0, wz);
    this.ballBody.wakeUp();
  }

  /** Reset all 10 pins or keep only still-standing pins for Roll 2. */
  resetPins(onlyStanding = false) {
    for (const p of this.pins) {
      const stillUp = this.isPinStanding(p);
      if (onlyStanding && (!p.active || !stillUp)) {
        p.active = false;
        p.body.type = CANNON.Body.KINEMATIC;
        p.body.collisionResponse = false;
        p.body.velocity.set(0, 0, 0);
        p.body.angularVelocity.set(0, 0, 0);
        p.body.position.set(p.homeX, -4.0, p.homeZ);
        continue;
      }
      p.active = true;
      p.body.type = CANNON.Body.DYNAMIC;
      p.body.collisionResponse = true;
      p.body.mass = PIN_MASS;
      p.body.updateMassProperties();
      p.body.position.set(p.homeX, PIN_COM_Y, p.homeZ);
      p.body.quaternion.set(0, 0, 0, 1);
      p.body.velocity.set(0, 0, 0);
      p.body.angularVelocity.set(0, 0, 0);
      p.body.wakeUp();
    }
  }

  isPinStanding(p) {
    if (!p.active) return false;
    if (p.body.position.y < 0.04 || p.body.position.z < DECK_END_Z - 0.15) return false;
    const localUp = new CANNON.Vec3(0, 1, 0);
    p.body.quaternion.vmult(localUp, localUp);
    return localUp.y > 0.72; // tilted less than ~44 deg = standing!
  }

  countStandingPins() {
    let n = 0;
    for (const p of this.pins) if (this.isPinStanding(p)) n++;
    return n;
  }

  /** True if any active pin is still noticeably wobbling or flying. */
  arePinsMoving() {
    for (const p of this.pins) {
      if (!p.active) continue;
      if (p.body.position.y < -0.18 && p.body.position.z < DECK_END_Z) continue; // fell into pit
      if (p.body.velocity.length() > 0.10 || p.body.angularVelocity.length() > 0.42) return true;
    }
    return false;
  }

  /** Step 120 Hz fixed-timestep physics + exact House-Shot Oil/Dry Skid-Hook-Roll friction! */
  step(frameDt) {
    const fixedDt = 1 / 120;
    const substeps = Math.min(8, Math.max(1, Math.round(frameDt / fixedDt)));
    const dt = Math.min(frameDt, 0.04) / substeps;

    for (let s = 0; s < substeps; s++) {
      if (this.ballActive) {
        const b = this.ballBody;
        const onLaneX = Math.abs(b.position.x) <= HALF_LANE + 0.01;
        const onLaneZ = b.position.z <= 0.35 && b.position.z >= DECK_END_Z;
        const touchingWood = b.position.y <= BALL_R + 0.015;

        if (!this.inGutter && Math.abs(b.position.x) > HALF_LANE + 0.05 && b.position.y < BALL_R - 0.015) {
          this.inGutter = true;
        }

        // Exact Skid -> Hook -> Roll Coulomb friction on lane!
        if (!this.inGutter && onLaneX && onLaneZ && touchingWood) {
          const sx = b.velocity.x + b.angularVelocity.z * BALL_R;
          const sz = b.velocity.z - b.angularVelocity.x * BALL_R;
          const smag = Math.hypot(sx, sz);
          if (smag > 0.025) {
            const mu = laneFrictionMu(b.position.x, b.position.z);
            const I = 0.4 * BALL_MASS * BALL_R * BALL_R;
            const maxImpulseAcc = (smag / dt) * 0.45;
            const aFric = Math.min(mu * 9.81, maxImpulseAcc);
            const fx = -(sx / smag) * aFric * BALL_MASS;
            const fz = -(sz / smag) * aFric * BALL_MASS;
            b.velocity.x += (fx / BALL_MASS) * dt;
            b.velocity.z += (fz / BALL_MASS) * dt;
            b.angularVelocity.x += (-BALL_R * fz / I) * dt;
            b.angularVelocity.z += (BALL_R * fx / I) * dt;
          }
          // Subtle aerodynamic / rolling resistance
          b.velocity.z *= (1 - 0.018 * dt);
        } else if (this.inGutter && b.position.z > -19.8) {
          // Keep gutter ball moving crisply down channel to pit (never gets stuck halfway!)
          if (b.velocity.z > -4.8) b.velocity.z = -4.8;
          b.velocity.x *= 0.85;
        }
      }
      this.world.step(dt);
    }
  }
}
