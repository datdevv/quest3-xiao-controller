/**
 * scene.js — Bright, Sunny Nintendo Wii Sports 3D Bowling Center
 *
 * Includes:
 *   - Multi-lane sunlit bowling arena (main lane + neighboring lanes, honey-maple specular planks,
 *     chrome ball return, overhead hanging TV screens, warm oak walls & bright skylight atmosphere)
 *   - Articulated Wii-style 3D Bowler Mannequin (1:1 live arm pendulum, wrist twist with thumb guide,
 *     athletic stance & follow-through lunge, plus translucent cyan Ghost Pose arm for calibration)
 *   - Animated 3D Pinsetter Sweeper Bar & Pin Rack
 *   - 3D Confetti Celebration Particle Burst for Strikes & Spares
 */

import * as THREE from 'three';
import { LANE_W, HALF_LANE, HEADPIN_Z, DECK_END_Z, BALL_R, PIN_COM_Y, PIN_SPOTS } from './physics.js';

export const BALL_PALETTES = [
  { name: 'Bleu Wii',    c0: '#16d9ff', c1: '#0066ee', c2: '#0b2266' },
  { name: 'Corail Pro',  c0: '#ff884d', c1: '#e63322', c2: '#551018' },
  { name: 'Émeraude',    c0: '#42f59b', c1: '#0ea866', c2: '#073d28' },
  { name: 'Violet Star', c0: '#d07cff', c1: '#7428dd', c2: '#230b4d' },
  { name: 'Or Champion', c0: '#ffe46b', c1: '#f09412', c2: '#592e04' },
];

export function createBowlingScene(container) {
  const scene = new THREE.Scene();
  // Cheerful bright Wii Sports daylight-interior palette!
  scene.background = new THREE.Color(0xdbeaf8);
  scene.fog = new THREE.Fog(0xdbeaf8, 28, 62);

  const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.05, 90);
  camera.position.set(0.26, 1.56, 3.25);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  container.appendChild(renderer.domElement);

  // Bright, crisp sunlit bowling hall lighting
  const hemi = new THREE.HemisphereLight(0xf2f8ff, 0xd8b892, 1.15);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff9f0, 1.65);
  sun.position.set(5.5, 10.5, 6.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -5.5; sun.shadow.camera.right = 5.5;
  sun.shadow.camera.top = 24; sun.shadow.camera.bottom = -6;
  sun.shadow.bias = -0.0004;
  scene.add(sun);

  const pinLight = new THREE.SpotLight(0xfffef8, 4.2, 22, 0.62, 0.5);
  pinLight.position.set(0, 3.8, HEADPIN_Z + 1.8);
  pinLight.target.position.set(0, 0.18, HEADPIN_Z - 0.4);
  scene.add(pinLight, pinLight.target);

  // ---------------------------------------------------------------------------
  // 1. MULTI-LANE SUNNY WII BOWLING ALLEY ARCHITECTURE
  // ---------------------------------------------------------------------------
  function makeMapleLaneTexture(isMain = true) {
    const c = document.createElement('canvas'); c.width = 512; c.height = 2048;
    const ctx = c.getContext('2d');
    const planks = 39, pw = c.width / planks;
    for (let i = 0; i < planks; i++) {
      const base = 222 + Math.sin(i * 1.7) * 10 + (i % 3) * 4;
      ctx.fillStyle = `rgb(${base}, ${Math.round(base * 0.83)}, ${Math.round(base * 0.56)})`;
      ctx.fillRect(i * pw, 0, pw + 1, c.height);
      ctx.fillStyle = 'rgba(130, 82, 32, 0.14)';
      ctx.fillRect(i * pw, 0, 1.1, c.height);
    }
    // Subtle glossy oil sheen down the first 40ft (main lane!)
    if (isMain) {
      const oilGrad = ctx.createLinearGradient(0, c.height * 0.84, 0, c.height * 0.34);
      oilGrad.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
      oilGrad.addColorStop(0.75, 'rgba(255, 255, 255, 0.12)');
      oilGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
      ctx.fillStyle = oilGrad;
      ctx.fillRect(c.width * 0.12, c.height * 0.34, c.width * 0.76, c.height * 0.50);
    }
    // Approach stance dots (at z ~ +1.0 m)
    const foulY = Math.round(c.height * (1 - 3.6 / 22.96));
    ctx.fillStyle = '#3c2512';
    for (let a = -3; a <= 3; a++) {
      ctx.beginPath(); ctx.arc(c.width / 2 + a * 58, foulY + 84, 5.5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(c.width / 2 + a * 58, foulY + 170, 5.5, 0, Math.PI * 2); ctx.fill();
    }
    // Crisp Wii-style Foul Line
    ctx.fillStyle = '#222836'; ctx.fillRect(0, foulY - 6, c.width, 13);
    ctx.fillStyle = '#00aaff'; ctx.fillRect(0, foulY - 2, c.width, 5);
    // 7 Iconic USBC Range Arrows (at ~4.5 m past foul line)
    ctx.fillStyle = '#332010';
    const arrowBaseY = Math.round(foulY - c.height * (4.5 / 22.96));
    for (let a = -3; a <= 3; a++) {
      const cx = c.width / 2 + a * 58;
      const cy = arrowBaseY - Math.abs(a) * 24;
      ctx.beginPath();
      ctx.moveTo(cx, cy - 28); ctx.lineTo(cx - 11, cy + 12); ctx.lineTo(cx + 11, cy + 12);
      ctx.closePath(); ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    return tex;
  }

  const mainLaneTex = makeMapleLaneTexture(true);
  const sideLaneTex = makeMapleLaneTexture(false);

  const laneLen = 3.6 - DECK_END_Z; // 22.96 m
  const laneCenterZ = (3.6 + DECK_END_Z) / 2;
  const laneSpacing = 1.62; // center-to-center between adjacent lanes

  const gutterMat = new THREE.MeshStandardMaterial({ color: 0x394558, roughness: 0.42, metalness: 0.25, side: THREE.DoubleSide });
  const dividerMat = new THREE.MeshStandardMaterial({ color: 0xf4f7fc, roughness: 0.28, metalness: 0.1 });
  const stripeBlue = new THREE.MeshStandardMaterial({ color: 0x00a6ff, emissive: 0x0055aa, emissiveIntensity: 0.35 });
  const stripeCoral = new THREE.MeshStandardMaterial({ color: 0xff6b35, emissive: 0x993010, emissiveIntensity: 0.3 });

  // Build 5 lanes (-2, -1, 0 = MAIN, +1, +2) for genuine Wii Sports bowling alley immersion!
  const bumpers = [];
  for (let idx = -2; idx <= 2; idx++) {
    const ox = idx * laneSpacing;
    const isMain = idx === 0;

    // Polished maple deck
    const deck = new THREE.Mesh(
      new THREE.BoxGeometry(LANE_W, 0.12, laneLen),
      new THREE.MeshStandardMaterial({
        map: isMain ? mainLaneTex : sideLaneTex,
        roughness: isMain ? 0.15 : 0.24,
        metalness: 0.06,
      })
    );
    deck.position.set(ox, -0.06, laneCenterZ);
    deck.receiveShadow = true;
    scene.add(deck);

    // True recessed curved U-trough gutters flanking each lane!
    const gutterGeo = new THREE.CylinderGeometry(0.115, 0.115, 20.6, 16, 1, true, -Math.PI / 2, Math.PI);
    gutterGeo.rotateX(Math.PI / 2); // concave U-trough facing UP along Z!
    for (const s of [-1, 1]) {
      const trough = new THREE.Mesh(gutterGeo, gutterMat);
      trough.position.set(ox + s * (HALF_LANE + 0.125), 0.002, -9.9);
      trough.receiveShadow = true;
      scene.add(trough);

      // Clean white Wii divider curb between lanes
      const curb = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.16, 20.4), dividerMat);
      curb.position.set(ox + s * (HALF_LANE + 0.285), 0.02, -9.8);
      scene.add(curb);

      if (isMain) {
        // Accent trim + Toggleable Bumper rails on main lane
        const trim = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.025, 20.4), s < 0 ? stripeBlue : stripeCoral);
        trim.position.set(ox + s * (HALF_LANE + 0.24), 0.105, -9.8);
        scene.add(trim);

        const bmp = new THREE.Mesh(
          new THREE.CylinderGeometry(0.036, 0.036, 19.2, 14),
          new THREE.MeshStandardMaterial({ color: 0x26d98c, emissive: 0x0b6b42, emissiveIntensity: 0.35, roughness: 0.25 })
        );
        bmp.rotation.x = Math.PI / 2;
        bmp.position.set(s * (HALF_LANE + 0.018), 0.085, -9.2);
        bmp.visible = false;
        scene.add(bmp);
        bumpers.push(bmp);

        // Pin-deck kickback walls
        const kb = new THREE.Mesh(
          new THREE.BoxGeometry(0.06, 0.72, 2.7),
          new THREE.MeshStandardMaterial({ color: 0xeff3f9, roughness: 0.35 })
        );
        kb.position.set(s * (HALF_LANE + 0.06), 0.34, -18.9);
        scene.add(kb);
      }
    }

    // Rear pinsetter masking hood + glowing lane number badge
    const hood = new THREE.Mesh(
      new THREE.BoxGeometry(laneSpacing - 0.06, 1.35, 0.55),
      new THREE.MeshStandardMaterial({ color: isMain ? 0x1e6ef0 : 0x2f5da8, roughness: 0.25 })
    );
    hood.position.set(ox, 1.62, HEADPIN_Z - 0.35);
    scene.add(hood);

    const hoodTrim = new THREE.Mesh(
      new THREE.BoxGeometry(laneSpacing - 0.16, 0.08, 0.58),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x88ccff, emissiveIntensity: 0.5 })
    );
    hoodTrim.position.set(ox, 0.98, HEADPIN_Z - 0.35);
    scene.add(hoodTrim);

    // Dark pin-pit cavity backdrop
    const pitBack = new THREE.Mesh(
      new THREE.BoxGeometry(laneSpacing, 1.4, 0.2),
      new THREE.MeshStandardMaterial({ color: 0x1d2536, roughness: 0.85 })
    );
    pitBack.position.set(ox, 0.35, -20.55);
    scene.add(pitBack);
  }

  // Approach hall hardwood apron + bright side walls + skylights
  const apron = new THREE.Mesh(
    new THREE.BoxGeometry(11.5, 0.12, 4.6),
    new THREE.MeshStandardMaterial({ color: 0xd9b382, roughness: 0.32 })
  );
  apron.position.set(0, -0.062, 2.25);
  apron.receiveShadow = true;
  scene.add(apron);

  // Side walls & ceiling beams for crisp architectural framing
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xeef4fb, roughness: 0.65 });
  const beamMat = new THREE.MeshStandardMaterial({ color: 0xc2d4ea, roughness: 0.45 });
  for (const s of [-1, 1]) {
    const w = new THREE.Mesh(new THREE.BoxGeometry(0.3, 6.2, 32), wallMat);
    w.position.set(s * 4.9, 2.8, -8.5);
    scene.add(w);
  }
  for (let z = 1; z >= -18; z -= 4.75) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(10.2, 0.22, 0.35), beamMat);
    beam.position.set(0, 4.5, z);
    scene.add(beam);
  }

  // Iconic Wii-style Glossy Ball Return Rack beside main approach (right side)
  const ballReturn = new THREE.Group();
  ballReturn.position.set(0.84, 0, 1.9);
  const brBase = new THREE.Mesh(
    new THREE.BoxGeometry(0.32, 0.62, 1.15),
    new THREE.MeshStandardMaterial({ color: 0xf7f9fd, roughness: 0.2, metalness: 0.15 })
  );
  brBase.position.y = 0.31; brBase.castShadow = true;
  const brHood = new THREE.Mesh(
    new THREE.SphereGeometry(0.19, 18, 12),
    new THREE.MeshStandardMaterial({ color: 0x1680f0, roughness: 0.15, metalness: 0.2 })
  );
  brHood.position.set(0, 0.60, -0.35);
  ballReturn.add(brBase, brHood);
  // 3 colorful spare balls resting in rack
  [0xff6b35, 0x26d98c, 0x9955ff].forEach((col, i) => {
    const rb = new THREE.Mesh(
      new THREE.SphereGeometry(BALL_R * 0.96, 18, 14),
      new THREE.MeshStandardMaterial({ color: col, roughness: 0.12, metalness: 0.2 })
    );
    rb.position.set(0, 0.72, -0.02 + i * 0.23);
    rb.castShadow = true;
    ballReturn.add(rb);
  });
  scene.add(ballReturn);

  // ---------------------------------------------------------------------------
  // 2. ANIMATED 3D PINSETTER SWEEPER BAR
  // ---------------------------------------------------------------------------
  const sweeperGroup = new THREE.Group();
  const sweeperBar = new THREE.Mesh(
    new THREE.BoxGeometry(LANE_W + 0.04, 0.14, 0.07),
    new THREE.MeshStandardMaterial({ color: 0x1c273b, roughness: 0.3, metalness: 0.5 })
  );
  const sweeperStripe = new THREE.Mesh(
    new THREE.BoxGeometry(LANE_W + 0.045, 0.028, 0.075),
    new THREE.MeshStandardMaterial({ color: 0xffca3a, emissive: 0x664400 })
  );
  sweeperGroup.add(sweeperBar, sweeperStripe);
  sweeperGroup.position.set(0, 0.95, HEADPIN_Z + 0.48); // parked up inside hood
  scene.add(sweeperGroup);

  // ---------------------------------------------------------------------------
  // 3. 3D ARTICULATED WII-STYLE BOWLER MANNEQUIN + HOLOGRAPHIC GHOST ARM
  // ---------------------------------------------------------------------------
  const mannequin = new THREE.Group();
  scene.add(mannequin);

  const jerseyMat = new THREE.MeshStandardMaterial({
    color: 0x1a78f0, roughness: 0.35, metalness: 0.05, transparent: true, opacity: 0.86,
  });
  const skinMat = new THREE.MeshStandardMaterial({
    color: 0xf7f9fc, roughness: 0.32, metalness: 0.08, transparent: true, opacity: 0.94,
  });
  const pantsMat = new THREE.MeshStandardMaterial({
    color: 0x263248, roughness: 0.45, transparent: true, opacity: 0.92,
  });
  const jointMat = new THREE.MeshStandardMaterial({
    color: 0x3b4a66, roughness: 0.38, metalness: 0.3,
  });
  const wristMat = new THREE.MeshStandardMaterial({
    color: 0x00c8ff, emissive: 0x0088cc, emissiveIntensity: 0.95, roughness: 0.2,
  });

  const legsGroup = new THREE.Group();
  mannequin.add(legsGroup);
  function buildLeg(xSign, zOff) {
    const g = new THREE.Group();
    g.position.set(xSign * 0.11, 0.84, zOff);
    const hip = new THREE.Mesh(new THREE.SphereGeometry(0.056, 14, 10), pantsMat);
    const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.048, 0.40, 14), pantsMat);
    thigh.position.y = -0.20; thigh.castShadow = true;
    const knee = new THREE.Mesh(new THREE.SphereGeometry(0.047, 12, 10), jointMat);
    knee.position.y = -0.41;
    const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.036, 0.38, 14), pantsMat);
    shin.position.y = -0.61; shin.castShadow = true;
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.062, 0.23), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35 }));
    shoe.position.set(0, -0.805, -0.045); shoe.castShadow = true;
    const sole = new THREE.Mesh(new THREE.BoxGeometry(0.098, 0.02, 0.235), new THREE.MeshStandardMaterial({ color: 0xff5a2c, roughness: 0.4 }));
    sole.position.set(0, -0.832, -0.045);
    g.add(hip, thigh, knee, shin, shoe, sole);
    return g;
  }
  const leftLeg = buildLeg(-1, -0.08);
  const rightLeg = buildLeg(1, 0.08);
  legsGroup.add(leftLeg, rightLeg);

  const upperBody = new THREE.Group();
  upperBody.position.set(0, 0.86, 0);
  mannequin.add(upperBody);

  const pelvis = new THREE.Mesh(new THREE.CylinderGeometry(0.142, 0.135, 0.14, 18), pantsMat);
  pelvis.position.y = 0.02; pelvis.castShadow = true;
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.175, 0.132, 0.42, 20), jerseyMat);
  torso.position.y = 0.28; torso.castShadow = true;
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.015, 8, 24), skinMat);
  collar.rotation.x = Math.PI / 2; collar.position.y = 0.44;
  const shoulderBar = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.42, 12), jerseyMat);
  shoulderBar.rotation.z = Math.PI / 2; shoulderBar.position.y = 0.47;

  // Stylized Wii Mii-inspired head with Quest 3 visor pointing down-lane (-Z)
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.65, 0);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.048, 0.10, 12), skinMat);
  neck.position.y = -0.09;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.118, 22, 18), skinMat);
  head.castShadow = true;
  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(0.175, 0.072, 0.095),
    new THREE.MeshStandardMaterial({ color: 0x162033, roughness: 0.12, metalness: 0.72 })
  );
  visor.position.set(0, 0.015, -0.088);
  const visorGlow = new THREE.Mesh(new THREE.BoxGeometry(0.125, 0.014, 0.01), new THREE.MeshStandardMaterial({ color: 0x00d4ff, emissive: 0x00b4ff, emissiveIntensity: 1.6 }));
  visorGlow.position.set(0, 0.015, -0.138);
  headGroup.add(neck, head, visor, visorGlow);
  upperBody.add(pelvis, torso, collar, shoulderBar, headGroup);

  // Off-hand balance arm
  const offArmPivot = new THREE.Group();
  offArmPivot.position.set(-0.22, 0.47, 0);
  const offShoulder = new THREE.Mesh(new THREE.SphereGeometry(0.052, 12, 10), jerseyMat);
  const offUpper = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.036, 0.28, 12), skinMat);
  offUpper.position.y = -0.15;
  const offElbow = new THREE.Mesh(new THREE.SphereGeometry(0.038, 10, 10), jointMat);
  offElbow.position.y = -0.30;
  const offFore = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.028, 0.26, 12), skinMat);
  offFore.position.y = -0.44;
  const offHand = new THREE.Mesh(new THREE.SphereGeometry(0.042, 12, 10), skinMat);
  offHand.position.y = -0.58;
  offArmPivot.add(offShoulder, offUpper, offElbow, offFore, offHand);
  upperBody.add(offArmPivot);

  // 1:1 Live Bowling Arm
  const bowlShoulder = new THREE.Group();
  bowlShoulder.position.set(0.22, 0.47, 0);
  upperBody.add(bowlShoulder);

  const bShoulderBall = new THREE.Mesh(new THREE.SphereGeometry(0.056, 14, 12), jerseyMat);
  const bUpperArm = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.040, 0.29, 14), skinMat);
  bUpperArm.position.y = -0.15; bUpperArm.castShadow = true;
  const bElbow = new THREE.Mesh(new THREE.SphereGeometry(0.042, 12, 10), jointMat);
  bElbow.position.y = -0.30;
  const bForearm = new THREE.Mesh(new THREE.CylinderGeometry(0.040, 0.032, 0.27, 14), skinMat);
  bForearm.position.y = -0.44; bForearm.castShadow = true;
  bowlShoulder.add(bShoulderBall, bUpperArm, bElbow, bForearm);

  const wristGroup = new THREE.Group();
  wristGroup.position.set(0, -0.58, 0);
  bowlShoulder.add(wristGroup);

  const wristRing = new THREE.Mesh(new THREE.TorusGeometry(0.046, 0.012, 10, 22), wristMat);
  wristRing.rotation.x = Math.PI / 2;
  const handSphere = new THREE.Mesh(new THREE.SphereGeometry(0.052, 14, 12), skinMat);
  handSphere.position.y = -0.05;
  const thumbFin = new THREE.Mesh(
    new THREE.BoxGeometry(0.022, 0.032, 0.085),
    new THREE.MeshStandardMaterial({ color: 0xff5a2c, emissive: 0x802408, emissiveIntensity: 0.6 })
  );
  thumbFin.position.set(0, -0.04, 0.048);
  wristGroup.add(wristRing, handSphere, thumbFin);

  // Holographic Cyan Ghost Target Arm (shown ONLY during the 2-pose calibration!)
  const ghostShoulder = new THREE.Group();
  ghostShoulder.position.set(0.22, 0.47, 0);
  ghostShoulder.visible = false;
  upperBody.add(ghostShoulder);

  const ghostMat = new THREE.MeshStandardMaterial({
    color: 0x00d8ff, emissive: 0x00b0ff, emissiveIntensity: 1.2,
    transparent: true, opacity: 0.42, roughness: 0.1,
  });
  const ghostArmMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.036, 0.58, 14), ghostMat);
  ghostArmMesh.position.y = -0.29;
  const ghostBallMesh = new THREE.Mesh(new THREE.SphereGeometry(BALL_R * 1.04, 20, 16), new THREE.MeshBasicMaterial({
    color: 0x00aaff, wireframe: true, transparent: true, opacity: 0.65,
  }));
  ghostBallMesh.position.set(0, -0.69, 0.02);
  const ghostHalo = new THREE.Mesh(new THREE.TorusGeometry(BALL_R * 1.32, 0.011, 8, 28), ghostMat);
  ghostHalo.position.set(0, -0.69, 0.02);
  ghostShoulder.add(ghostArmMesh, ghostBallMesh, ghostHalo);

  // ---------------------------------------------------------------------------
  // 4. IN-WORLD WII AIM CHEVRONS, BOWLING BALL, TRAIL & 10 USBC PINS
  // ---------------------------------------------------------------------------
  const aimDots = [];
  const aimChevShape = new THREE.Shape();
  aimChevShape.moveTo(0, 0.055); aimChevShape.lineTo(-0.048, -0.035);
  aimChevShape.lineTo(0, -0.01); aimChevShape.lineTo(0.048, -0.035); aimChevShape.closePath();
  const aimChevGeo = new THREE.ShapeGeometry(aimChevShape);
  aimChevGeo.rotateX(-Math.PI / 2);

  for (let i = 0; i < 18; i++) {
    const m = new THREE.Mesh(
      aimChevGeo,
      new THREE.MeshBasicMaterial({ color: 0x00aaff, transparent: true, opacity: 0.88 - i * 0.042 })
    );
    m.position.y = 0.005;
    scene.add(m);
    aimDots.push(m);
  }

  function makeBallTexture(palette) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 256, 256);
    g.addColorStop(0, palette.c0); g.addColorStop(0.52, palette.c1); g.addColorStop(1, palette.c2);
    ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = 'rgba(255,255,255,0.34)'; ctx.lineWidth = 10;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath(); ctx.arc(128 + Math.sin(i * 1.3) * 56, 128 + Math.cos(i * 1.3) * 56, 30 + i * 16, 0, Math.PI * 2); ctx.stroke();
    }
    // 3 classic bowling finger holes
    ctx.fillStyle = '#090c14';
    [[116, 90, 10], [140, 90, 10], [128, 125, 11]].forEach(([x, y, r]) => {
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    });
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }

  const ballMat = new THREE.MeshStandardMaterial({
    map: makeBallTexture(BALL_PALETTES[0]),
    roughness: 0.08,
    metalness: 0.18,
  });
  const ballMesh = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 32, 24), ballMat);
  ballMesh.castShadow = true;
  scene.add(ballMesh);

  function setBallPalette(index) {
    const pal = BALL_PALETTES[index % BALL_PALETTES.length];
    ballMat.map?.dispose();
    ballMat.map = makeBallTexture(pal);
    ballMat.needsUpdate = true;
  }

  // Rolling spark/glow ribbon trail
  const trailPts = [];
  const trailGeo = new THREE.BufferGeometry();
  const trailLine = new THREE.Line(
    trailGeo,
    new THREE.LineBasicMaterial({ color: 0x00aaff, transparent: true, opacity: 0.65 })
  );
  scene.add(trailLine);

  // Authentic USBC Lathe Pin Geometry (offset by -PIN_COM_Y inside wrapper so it matches physics COM 1:1!)
  function makePinGeometry() {
    const pts = [
      [0.000, 0.000], [0.029, 0.000], [0.044, 0.058], [0.060, 0.118],
      [0.057, 0.170], [0.036, 0.228], [0.024, 0.270], [0.025, 0.302],
      [0.0325, 0.338], [0.026, 0.368], [0.012, 0.380], [0.000, 0.381],
    ].map(([r, y]) => new THREE.Vector2(r, y - PIN_COM_Y));
    return new THREE.LatheGeometry(pts, 22);
  }
  function makePinTexture() {
    const c = document.createElement('canvas'); c.width = 64; c.height = 256;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fcfcfd'; ctx.fillRect(0, 0, 64, 256);
    ctx.fillStyle = '#e52525'; ctx.fillRect(0, 62, 64, 14); ctx.fillRect(0, 86, 64, 12);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  const pinGeo = makePinGeometry();
  const pinMat = new THREE.MeshStandardMaterial({ map: makePinTexture(), roughness: 0.16, metalness: 0.04 });

  const pinMeshes = PIN_SPOTS.map((spot) => {
    const m = new THREE.Mesh(pinGeo, pinMat);
    m.castShadow = true;
    m.receiveShadow = true;
    m.position.set(spot.x, PIN_COM_Y, spot.z);
    scene.add(m);
    return m;
  });

  // ---------------------------------------------------------------------------
  // 5. STRIKE / SPARE 3D CONFETTI CELEBRATION SYSTEM
  // ---------------------------------------------------------------------------
  const CONFETTI_COUNT = 90;
  const confettiData = [];
  const confettiGeo = new THREE.PlaneGeometry(0.08, 0.045);
  const confettiColors = [0x00b4ff, 0xff6b35, 0xffd23f, 0x26e896, 0xff4d9e, 0xffffff];
  const confettiMeshes = [];
  for (let i = 0; i < CONFETTI_COUNT; i++) {
    const m = new THREE.Mesh(
      confettiGeo,
      new THREE.MeshBasicMaterial({ color: confettiColors[i % confettiColors.length], side: THREE.DoubleSide })
    );
    m.visible = false;
    scene.add(m);
    confettiMeshes.push(m);
    confettiData.push({ vel: new THREE.Vector3(), rot: new THREE.Vector3(), life: 0 });
  }

  function triggerConfetti(originZ = HEADPIN_Z + 1.2) {
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      const m = confettiMeshes[i];
      const d = confettiData[i];
      m.position.set((Math.random() - 0.5) * 1.4, 1.3 + Math.random() * 0.9, originZ + (Math.random() - 0.5) * 1.4);
      m.visible = true;
      d.vel.set((Math.random() - 0.5) * 2.8, 1.5 + Math.random() * 2.8, (Math.random() - 0.5) * 2.4);
      d.rot.set(Math.random() * 8, Math.random() * 8, Math.random() * 8);
      d.life = 1.8 + Math.random() * 1.1;
    }
  }

  function stepConfetti(dt) {
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      const d = confettiData[i];
      if (d.life <= 0) continue;
      d.life -= dt;
      const m = confettiMeshes[i];
      if (d.life <= 0) { m.visible = false; continue; }
      d.vel.y -= 4.2 * dt;
      d.vel.multiplyScalar(0.985);
      m.position.addScaledVector(d.vel, dt);
      m.rotation.x += d.rot.x * dt;
      m.rotation.y += d.rot.y * dt;
      m.rotation.z += d.rot.z * dt;
    }
  }

  function applyHandedness(handSign) {
    bowlShoulder.position.x = 0.22 * handSign;
    ghostShoulder.position.x = 0.22 * handSign;
    offArmPivot.position.x = -0.22 * handSign;
    leftLeg.position.z = handSign > 0 ? -0.08 : 0.08;
    rightLeg.position.z = handSign > 0 ? 0.08 : -0.08;
  }

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  return {
    scene, camera, renderer,
    bumpers, sweeperGroup,
    mannequin, upperBody, offArmPivot, bowlShoulder, wristGroup, wristMat,
    jerseyMat, skinMat, pantsMat,
    ghostShoulder, ghostHalo,
    aimDots, ballMesh, ballMat, setBallPalette,
    trailPts, trailGeo, trailLine,
    pinMeshes,
    triggerConfetti, stepConfetti, applyHandedness,
  };
}
