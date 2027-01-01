import * as THREE from 'three';
import { PHYS } from './config.js';
import { group } from './physics.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// Cached CC0 Kenney Car-Kit GLB models (public-domain), loaded once at startup.
const _models = {};
export async function loadVehicleModels() {
  const loader = new GLTFLoader();
  const A = import.meta.env.BASE_URL;
  const one = (key, file) => new Promise((res) => loader.load(A + 'models/' + file,
    (g) => { _models[key] = g.scene; res(); }, undefined, () => res()));
  await Promise.all(['dart', 'hauler', 'police', 'sedan', 'suv', 'van', 'taxi', 'truck']
    .map((k) => one(k, k + '.glb')));
}

// Fit an NPC car model to a target length, wheels on the ground, front +Z.
function fitNPC(model, targetLen, groundLocalY) {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = new THREE.Vector3(); box.getSize(size);
  const c = new THREE.Vector3(); box.getCenter(c);
  const s = targetLen / (size.z || 1);
  model.scale.setScalar(s);
  model.position.set(-c.x * s, groundLocalY - box.min.y * s, -c.z * s);
  model.traverse((o) => { if (o.isMesh) { o.castShadow = true; if (o.material) o.material.envMapIntensity = 1.0; } });
  return model;
}

const _npcPool = ['sedan', 'suv', 'van', 'taxi'];
// Real CC0 traffic car (random pick). rnd() -> [0,1). Null if models not loaded.
export function makeTrafficCar(rnd) {
  const src = _models[_npcPool[(rnd() * _npcPool.length) | 0]];
  if (!src) return null;
  const g = new THREE.Group();
  g.add(fitNPC(src.clone(true), 4.0, -0.5));
  return g;
}
// Real CC0 police car with roof light-bar (userData.lights for the blinker).
export function makePoliceCar() {
  const src = _models.police;
  if (!src) return null;
  const g = new THREE.Group();
  g.add(fitNPC(src.clone(true), 4.2, -0.5));
  const redM = new THREE.MeshBasicMaterial({ color: 0xff3b3b, transparent: true });
  const blueM = new THREE.MeshBasicMaterial({ color: 0x3b7bff, transparent: true });
  const r = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.14, 0.26), redM);
  const b = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.14, 0.26), blueM);
  r.position.set(-0.26, 0.85, 0); b.position.set(0.26, 0.85, 0);
  g.add(r); g.add(b); g.userData.lights = [r, b];
  return g;
}

// Scale/centre/orient a model clone so it fits the physics chassis (front -> -Z).
function fitModel(model, T, faceY) {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = new THREE.Vector3(); box.getSize(size);
  const center = new THREE.Vector3(); box.getCenter(center);
  const s = (T.body.l * 1.2) / (size.z || 1);
  model.scale.setScalar(s);
  model.position.set(-center.x * s, -box.min.y * s - T.body.h * 0.5, -center.z * s);
  model.traverse((o) => { if (o.isMesh) { o.castShadow = true; if (o.material) o.material.envMapIntensity = 1.0; } });
  const wrap = new THREE.Group();
  wrap.rotation.y = faceY;   // per-model facing so the front points -Z (our forward)
  wrap.add(model);
  return wrap;
}

// Two hand-tuned vehicle profiles with materially different feel.
export const VEHICLE_TYPES = {
  // Nimble hatchback: light, quick off the line, grippy, tight fast steering.
  // Speeds are in m/s (Rapier currentVehicleSpeed is m/s in this build).
  dart: {
    name: 'Vireo Dart',
    body: { w: 1.7, h: 0.65, l: 3.7 },
    mass: 900,
    wheelRadius: 0.36, wheelBase: 1.3, track: 0.82, wheelY: -0.22,
    engineForce: 5200, brakeForce: 95, reverseForce: 2600, linDamp: 0.06,
    maxSteer: 0.60, steerSpeed: 4.4,
    suspStiffness: 34, suspRelax: 2.5, suspCompress: 1.9, suspRest: 0.32, maxTravel: 0.18,
    maxSuspForce: 35000,
    frictionSlip: 2.6, sideFriction: 0.95,
    topSpeed: 26, color: 0xff5d5d, // ~94 km/h
  },
  // Heavy truck: sluggish accel, big momentum, wide understeery slow steering.
  hauler: {
    name: 'Brunderk Hauler',
    body: { w: 2.3, h: 1.05, l: 5.4 },
    mass: 2600,
    wheelRadius: 0.55, wheelBase: 1.9, track: 1.05, wheelY: -0.35,
    engineForce: 8200, brakeForce: 150, reverseForce: 3800, linDamp: 0.1,
    maxSteer: 0.44, steerSpeed: 2.3,
    suspStiffness: 46, suspRelax: 2.6, suspCompress: 2.0, suspRest: 0.55, maxTravel: 0.3,
    maxSuspForce: 110000,
    frictionSlip: 2.0, sideFriction: 1.2,
    topSpeed: 19, color: 0xE0A43B, // ~68 km/h
  },
};

export class Vehicle {
  constructor(RAPIER, world, scene, typeKey, pos, heading = 0) {
    this.RAPIER = RAPIER; this.world = world;
    this.type = VEHICLE_TYPES[typeKey];
    this.typeKey = typeKey;
    const T = this.type;

    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, heading, 0));
    // rest ride height: chassis centre sits a full uncompressed suspension + radius above ground
    const rideY = -T.wheelY + T.suspRest + T.wheelRadius;
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y ?? rideY, pos.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setLinearDamping(T.linDamp)
      .setAngularDamping(1.1) // resist spin/roll for stable arcade handling
      .setCcdEnabled(true)    // continuous collision so fast cars can't tunnel through walls
      .setCanSleep(false);
    this.body = world.createRigidBody(bodyDesc);

    const half = { x: T.body.w / 2, y: T.body.h / 2, z: T.body.l / 2 };
    const colDesc = RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z)
      .setDensity(0) // all mass comes from setAdditionalMassProperties below
      .setCollisionGroups(group(PHYS.vehicleGroup, PHYS.worldGroup | PHYS.vehicleGroup | PHYS.playerGroup | PHYS.npcGroup))
      .setFriction(0.6);
    this.collider = world.createCollider(colDesc, this.body);
    // Explicit mass + lowered centre of mass so the vehicle resists rollover.
    const m = T.mass;
    const w = T.body.w, h = T.body.h, l = T.body.l;
    const inertia = {
      x: m / 12 * (h * h + l * l),
      y: m / 12 * (w * w + l * l),
      z: m / 12 * (w * w + h * h),
    };
    this.body.setAdditionalMassProperties(
      m, { x: 0, y: -h * 0.5, z: 0 }, inertia, { x: 0, y: 0, z: 0, w: 1 }, true
    );

    this.vc = world.createVehicleController(this.body);
    const dir = { x: 0, y: -1, z: 0 };
    const axle = { x: 1, y: 0, z: 0 };
    const hw = T.track, hl = T.wheelBase;
    const cp = (x, z) => ({ x, y: T.wheelY, z });
    // The controller's forward (positive throttle) is chassis local -Z, so the
    // FRONT (steered) wheels sit at -Z and the driven wheels at +Z (rear).
    // wheel order: 0 FL, 1 FR (front, steered) · 2 RL, 3 RR (rear, driven)
    this.wheelPos = [cp(-hw, -hl), cp(hw, -hl), cp(-hw, hl), cp(hw, hl)];
    for (const p of this.wheelPos) {
      this.vc.addWheel(p, dir, axle, T.suspRest, T.wheelRadius);
    }
    for (let i = 0; i < 4; i++) {
      this.vc.setWheelSuspensionStiffness(i, T.suspStiffness);
      this.vc.setWheelSuspensionRelaxation(i, T.suspRelax);
      this.vc.setWheelSuspensionCompression(i, T.suspCompress);
      this.vc.setWheelMaxSuspensionTravel(i, T.maxTravel);
      this.vc.setWheelMaxSuspensionForce(i, T.maxSuspForce);
      this.vc.setWheelFrictionSlip(i, T.frictionSlip);
      this.vc.setWheelSideFrictionStiffness(i, T.sideFriction);
    }

    this.steer = 0;
    this.occupied = false;
    this.mesh = buildVehicleMesh(T);
    scene.add(this.mesh);
    this.wheelMeshes = this.mesh.userData.wheels;
    this._wheelRot = 0;
  }

  get heading() {
    // The raycast controller's forward (positive throttle / currentVehicleSpeed)
    // is the chassis local -Z, so heading — used by camera, minimap and the mesh —
    // must point that way too, or throttle drives against the visuals.
    const r = this.body.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    return Math.atan2(f.x, f.z);
  }
  get position() { const t = this.body.translation(); return new THREE.Vector3(t.x, t.y, t.z); }
  get speed() { return this.vc.currentVehicleSpeed(); }   // m/s, +ve = forward
  get speedMS() { return this.vc.currentVehicleSpeed(); }  // m/s (alias for clarity)
  get speedKmh() { return this.vc.currentVehicleSpeed() * 3.6; }
  get speedAbs() { const v = this.body.linvel(); return Math.hypot(v.x, v.z); } // total planar speed
  // Signed speed along the heading (drive) direction — robust during turns/drifts,
  // unlike currentVehicleSpeed which collapses when the car yaws away from its velocity.
  get forwardSpeed() { const v = this.body.linvel(); const h = this.heading; return v.x * Math.sin(h) + v.z * Math.cos(h); }

  // control input: throttle [-1..1], steerInput [-1..1], handbrake bool
  control(dt, throttle, steerInput, handbrake) {
    const T = this.type;
    // steering easing
    const targetSteer = steerInput * T.maxSteer;
    this.steer += (targetSteer - this.steer) * Math.min(1, dt * T.steerSpeed);
    this.vc.setWheelSteering(0, this.steer);
    this.vc.setWheelSteering(1, this.steer);

    // Use true forward speed (not the yaw-sensitive currentVehicleSpeed) so that
    // hard cornering never gets misread as "reversing" and brakes the car.
    const fwd = this.forwardSpeed;
    let engine = 0, brake = 0;
    const overTop = Math.abs(fwd) > T.topSpeed;
    if (throttle > 0.02) {
      if (fwd < -2.5) { brake = T.brakeForce; } // genuinely rolling backward -> brake to stop first
      else engine = overTop ? 0 : throttle * T.engineForce;
    } else if (throttle < -0.02) {
      if (fwd > 2.5) brake = T.brakeForce; // genuinely rolling forward -> brake to stop first
      else engine = throttle * T.reverseForce; // throttle<0 -> negative engine force -> reverse
    } else {
      brake = 6; // light engine braking
    }

    // Un-stick assist: if you're giving it gas but not moving, you're wedged on
    // something — dig out with extra torque so the car never feels stuck.
    if (Math.abs(throttle) > 0.1 && this.speedAbs < 0.9) this._stuckT = (this._stuckT || 0) + dt;
    else this._stuckT = 0;
    if (this._stuckT > 0.9) engine *= 2.1;

    // Auto-recover from a flip/high-center so a bad bump never ends the drive.
    const rot = this.body.rotation();
    const upY = 1 - 2 * (rot.x * rot.x + rot.z * rot.z);
    if (upY < 0.35) this._flipT = (this._flipT || 0) + dt; else this._flipT = 0;
    if (this._flipT > 1.6) {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, this.heading, 0));
      const t = this.body.translation();
      this.body.setTranslation({ x: t.x, y: t.y + 0.6, z: t.z }, true);
      this.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this._flipT = 0;
    }

    // rear-wheel drive
    this.vc.setWheelEngineForce(2, engine);
    this.vc.setWheelEngineForce(3, engine);
    const hb = handbrake ? T.brakeForce * 2.2 : 0;
    this.vc.setWheelBrake(0, brake);
    this.vc.setWheelBrake(1, brake);
    this.vc.setWheelBrake(2, brake + hb);
    this.vc.setWheelBrake(3, brake + hb);

    // reduce sideways grip on handbrake for slides
    const side = handbrake ? T.sideFriction * 0.35 : T.sideFriction;
    this.vc.setWheelSideFrictionStiffness(2, side);
    this.vc.setWheelSideFrictionStiffness(3, side);
  }

  idle() {
    for (let i = 0; i < 4; i++) { this.vc.setWheelEngineForce(i, 0); this.vc.setWheelBrake(i, this.type.brakeForce); }
  }

  step(dt) {
    this.vc.updateVehicle(dt, this.RAPIER.QueryFilterFlags?.EXCLUDE_KINEMATIC ?? 0, undefined,
      (c) => c !== this.collider);
  }

  render() {
    const t = this.body.translation();
    const r = this.body.rotation();
    this.mesh.position.set(t.x, t.y, t.z);
    this.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    // wheels (procedural body only; GLB models have wheels baked in)
    this._wheelRot -= this.speedMS * 0.06;
    for (let i = 0; i < this.wheelMeshes.length; i++) {
      const wm = this.wheelMeshes[i];
      const susp = this.vc.wheelSuspensionLength(i) ?? this.type.suspRest;
      wm.position.y = this.type.wheelY - (susp - this.type.suspRest);
      wm.rotation.set(0, i < 2 ? this.steer : 0, 0);
      wm.children[0].rotation.x = this._wheelRot;
    }
  }
}

function buildCarBody(T, mat) {
  // Side silhouette (fraction of length x, fraction of body height y). Front is
  // at x=1; we extrude across the width and rotate so front faces -Z.
  const L = T.body.l, H = T.body.h * 1.55, W = T.body.w * 0.96;
  const pts = [
    [0.00, 0.10], [0.00, 0.46], [0.10, 0.54], [0.30, 0.60],
    [0.36, 0.92], [0.52, 1.00], [0.66, 0.97], [0.78, 0.54],
    [0.90, 0.48], [1.00, 0.42], [1.00, 0.10]
  ];
  const s = new THREE.Shape();
  const px = (f) => (f - 0.5) * L, py = (f) => f * H;
  s.moveTo(px(pts[0][0]), py(pts[0][1]));
  for (let i = 1; i < pts.length; i++) s.lineTo(px(pts[i][0]), py(pts[i][1]));
  s.lineTo(px(pts[0][0]), py(pts[0][1]));
  const geo = new THREE.ExtrudeGeometry(s, { depth: W, bevelEnabled: true, bevelThickness: 0.07, bevelSize: 0.07, bevelSegments: 2, steps: 1 });
  geo.translate(0, 0, -W / 2);  // centre on width
  geo.rotateY(Math.PI / 2);     // length -> Z (front to -Z), width -> X
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.position.y = -T.body.h * 0.5;
  return mesh;
}

function buildVehicleMesh(T) {
  const g = new THREE.Group();
  const isHauler = T.name.includes('Hauler');
  // Prefer the real CC0 GLB model when loaded; keep the procedural body as fallback.
  const src = _models[isHauler ? 'hauler' : 'dart'];
  if (src) {
    // Kenney hauler faces +Z (needs a 180 flip); the user's Porsche faces -Z already.
    g.add(fitModel(src.clone(true), T, isHauler ? Math.PI : 0));
    g.userData.wheels = [];
    return g;
  }
  const bodyMat = new THREE.MeshStandardMaterial({ color: T.color, roughness: 0.22, metalness: 0.85, envMapIntensity: 1.1 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x0c1016, roughness: 0.06, metalness: 0.5, envMapIntensity: 1.3 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x15181f, roughness: 0.5, metalness: 0.3 });

  const chassis = new THREE.Mesh(new THREE.BoxGeometry(T.body.w, T.body.h, T.body.l), bodyMat);
  chassis.castShadow = true; chassis.position.y = 0.05;
  if (isHauler) {
    g.add(chassis);
    // lower body skirt
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(T.body.w * 1.04, T.body.h * 0.5, T.body.l * 0.96), trimMat);
    skirt.position.y = -T.body.h * 0.28; g.add(skirt);
    // tall cab
    const cab = new THREE.Mesh(new THREE.BoxGeometry(T.body.w * 0.86, T.body.h * 1.2, T.body.l * 0.42), glassMat);
    cab.position.set(0, T.body.h * 0.62 + 0.05, -T.body.l * 0.18); cab.castShadow = true; g.add(cab);
    // cargo box
    const cargo = new THREE.Mesh(new THREE.BoxGeometry(T.body.w * 1.02, T.body.h * 1.4, T.body.l * 0.5), trimMat);
    cargo.position.set(0, T.body.h * 0.6, T.body.l * 0.22); cargo.castShadow = true; g.add(cargo);
  } else {
    // sculpted sports-car body: extruded side silhouette (sloped hood, raked
    // windshield, curved roof) rather than stacked boxes.
    const body = buildCarBody(T, bodyMat);
    g.add(body);
    // glass canopy over the cabin
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(T.body.w * 0.78, T.body.h * 0.6, T.body.l * 0.34), glassMat);
    canopy.position.set(0, T.body.h * 0.82, -T.body.l * 0.02); canopy.castShadow = true; g.add(canopy);
    // rear spoiler
    const bar = new THREE.Mesh(new THREE.BoxGeometry(T.body.w * 0.92, 0.07, 0.3), trimMat);
    bar.position.set(0, T.body.h * 0.72, T.body.l * 0.46); bar.castShadow = true; g.add(bar);
    for (const sx of [-1, 1]) { const st = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.22, 0.1), trimMat); st.position.set(sx * T.body.w * 0.34, T.body.h * 0.58, T.body.l * 0.46); g.add(st); }
    // side mirrors
    for (const sx of [-1, 1]) { const mr = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.08, 0.16), bodyMat); mr.position.set(sx * T.body.w * 0.52, T.body.h * 0.7, -T.body.l * 0.14); g.add(mr); }
  }
  // headlights (front, local -Z) + tail lights (rear, +Z)
  const hlMat = new THREE.MeshBasicMaterial({ color: 0xfff2c0 });
  const tlMat = new THREE.MeshBasicMaterial({ color: 0xff3b36 });
  for (const sx of [-1, 1]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.14, 0.06), hlMat);
    hl.position.set(sx * T.body.w * 0.32, 0.06, -T.body.l / 2); g.add(hl);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.12, 0.05), tlMat);
    tl.position.set(sx * T.body.w * 0.32, 0.1, T.body.l / 2); g.add(tl);
  }

  // wheels — indices match physics: 0/1 front (-Z), 2/3 rear (+Z)
  const wheels = [];
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x0d0f13, roughness: 0.9 });
  const hubMat = new THREE.MeshStandardMaterial({ color: 0xb8c0cc, metalness: 0.7, roughness: 0.3 });
  const hw = T.track, hl2 = T.wheelBase;
  const positions = [[-hw, -hl2], [hw, -hl2], [-hw, hl2], [hw, hl2]];
  for (const [x, z] of positions) {
    const wg = new THREE.Group();
    const tire = new THREE.Mesh(new THREE.CylinderGeometry(T.wheelRadius, T.wheelRadius, 0.28, 16), tireMat);
    tire.rotation.z = Math.PI / 2; tire.castShadow = true;
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(T.wheelRadius * 0.5, T.wheelRadius * 0.5, 0.3, 8), hubMat);
    hub.rotation.z = Math.PI / 2;
    tire.add(hub);
    wg.add(tire);
    wg.position.set(x, T.wheelY, z);
    g.add(wg);
    wheels.push(wg);
  }
  g.userData.wheels = wheels;
  return g;
}
