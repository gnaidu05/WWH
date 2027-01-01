import * as THREE from 'three';
import { PHYS } from './config.js';
import { group } from './physics.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { addTriMesh, pushQuad, pushWall, attrGeom, loadPBR, addTrees } from './osmworld.js';

// A clean, designed grid city: wide drivable roads on a grid, realistic
// facade buildings on the blocks, tree-lined sidewalks and street furniture.
// Returns the same worldData shape the rest of the game expects.
export async function buildGridWorld(scene, RAPIER, world) {
  const G = 7;            // blocks per side
  const SP = 96;          // spacing between parallel roads
  const HW = 6;           // road half-width (12 m road)
  const SW = 3;           // sidewalk width
  const half = (G * SP) / 2 + 60;
  const coords = []; for (let i = 0; i <= G; i++) coords.push(i * SP - (G * SP) / 2);
  const rng = mulberry(20260101);

  // ---- sky / fog / light (rainy noir mood) ----
  scene.fog = new THREE.Fog(0x3a414c, 70, 300);
  scene.add(new THREE.HemisphereLight(0x8a96ab, 0x2a2e36, 0.4));
  const sun = new THREE.DirectionalLight(0xaebccf, 0.7);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  const S = 150; Object.assign(sun.shadow.camera, { left: -S, right: S, top: S, bottom: -S, near: 1, far: 460 });
  sun.shadow.bias = -0.0005; scene.add(sun); scene.add(sun.target);
  const sunFollow = (x, z) => { sun.position.set(x + 90, 160, z + 60); sun.target.position.set(x, 0, z); };
  sunFollow(0, 0);

  // ---- ground ----
  const rep = (half * 2 + 60) / 6;
  const grass = loadPBR('grass', rep);
  const ground = new THREE.Mesh(new THREE.BoxGeometry(half * 2 + 60, 2, half * 2 + 60),
    new THREE.MeshStandardMaterial({ color: 0xaca287, map: grass.map, normalMap: grass.normalMap, roughnessMap: grass.roughnessMap, roughness: 1, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
  ground.position.y = -1; ground.receiveShadow = true; scene.add(ground);
  const gBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(half + 30, 1, half + 30).setFriction(1.0)
    .setCollisionGroups(group(PHYS.worldGroup, 0xffff)), gBody);

  // ---- roads (grid) ----
  const roadPos = [], markPos = [], edgePos = [], walkPos = [];
  const roads = [];
  const seg = (x1, z1, x2, z2) => {
    let dx = x2 - x1, dz = z2 - z1; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    const px = -dz * HW, pz = dx * HW;
    pushQuad(roadPos, x1 + px, z1 + pz, x1 - px, z1 - pz, x2 - px, z2 - pz, x2 + px, z2 + pz, 0.04);
    for (const s of [1, -1]) { const i0 = HW * s, i1 = (HW + SW) * s; pushQuad(walkPos, x1 - dz * i0, z1 + dx * i0, x1 - dz * i1, z1 + dx * i1, x2 - dz * i1, z2 + dx * i1, x2 - dz * i0, z2 + dx * i0, 0.06); }
    const ew = 0.3, eo = HW - 0.5;
    for (const s of [1, -1]) { const ox = -dz * eo * s, oz = dx * eo * s, wx = -dz * ew, wz = dx * ew; pushQuad(edgePos, x1 + ox + wx, z1 + oz + wz, x1 + ox - wx, z1 + oz - wz, x2 + ox - wx, z2 + oz - wz, x2 + ox + wx, z2 + oz + wz, 0.065); }
    for (let d = 4; d < L - 4; d += 7) { const a = d / L, b = Math.min(1, (d + 3.5) / L), mw = 0.35; pushQuad(markPos, x1 + dx * L * a - dz * mw, z1 + dz * L * a + dx * mw, x1 + dx * L * a + dz * mw, z1 + dz * L * a - dx * mw, x1 + dx * L * b + dz * mw, z1 + dz * L * b - dx * mw, x1 + dx * L * b - dz * mw, z1 + dz * L * b + dx * mw, 0.07); }
    roads.push({ p: [[x1, z1], [x2, z2]], w: 12, o: 0, nm: '' });
  };
  for (const z of coords) seg(coords[0], z, coords[G], z);   // horizontal roads
  for (const x of coords) seg(x, coords[0], x, coords[G]);   // vertical roads
  const asphalt = loadPBR('asphalt', 0, false);
  addTriMesh(scene, walkPos, new THREE.MeshStandardMaterial({ color: 0x6b7077, roughness: 0.6, metalness: 0.1, envMapIntensity: 0.5, side: THREE.DoubleSide }), true);
  addTriMesh(scene, roadPos, new THREE.MeshStandardMaterial({ color: 0x23262b, map: asphalt.map, normalMap: asphalt.normalMap, roughnessMap: asphalt.roughnessMap, roughness: 0.42, metalness: 0.2, envMapIntensity: 0.9, side: THREE.DoubleSide }), true, 0.14);
  addTriMesh(scene, edgePos, new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }), false);
  addTriMesh(scene, markPos, new THREE.MeshBasicMaterial({ color: 0xf5c93e, side: THREE.DoubleSide }), false);

  // ---- buildings on the blocks ----
  const FACADES = [];
  const texLoader = new THREE.TextureLoader();
  for (let i = 0; i < 6; i++) { const t = texLoader.load(import.meta.env.BASE_URL + `tex/facade${i}.jpg`); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; FACADES.push(t); }
  const walls = Array.from({ length: 6 }, () => ({ pos: [], nor: [], uv: [], col: [] }));
  const roof = { pos: [], nor: [], col: [] };
  const buildingBoxes = [];
  let bi = 0;
  const addBuilding = (x0, z0, x1, z1, h, fi, shade) => {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    buildingBoxes.push({ x: cx, z: cz, w: Math.abs(x1 - x0), d: Math.abs(z1 - z0) });
    const poly = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    const wall = walls[fi]; const vh = Math.max(1, Math.round(h / 12));
    for (let i = 0; i < 4; i++) {
      const [ax, az] = poly[i], [bx, bz] = poly[(i + 1) % 4];
      let ex = bx - ax, ez = bz - az; const L = Math.hypot(ex, ez); if (L < 0.01) continue; ex /= L; ez /= L;
      let nx = ez, nz = -ex; const mx = (ax + bx) / 2, mz = (az + bz) / 2; if (nx * (mx - cx) + nz * (mz - cz) < 0) { nx = -nx; nz = -nz; }
      const uw = Math.max(1, Math.round(L / 12));
      pushWall(wall, ax, 0, az, bx, 0, bz, bx, h, bz, ax, h, az, nx, nz, uw, vh, shade, shade, shade);
    }
    roof.pos.push(x0, h, z0, x1, h, z0, x1, h, z1, x0, h, z0, x1, h, z1, x0, h, z1);
    for (let k = 0; k < 6; k++) roof.nor.push(0, 1, 0);
    const rc = 0.26 + (bi % 3) * 0.02; for (let k = 0; k < 6; k++) roof.col.push(rc, rc, rc + 0.02);
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(cx, h / 2, cz));
    world.createCollider(RAPIER.ColliderDesc.cuboid(Math.abs(x1 - x0) / 2, h / 2, Math.abs(z1 - z0) / 2).setCollisionGroups(group(PHYS.worldGroup, 0xffff)), body);
    bi++;
  };
  const M = HW + SW + 2; // setback from road centre to building
  for (let i = 0; i < G; i++) for (let j = 0; j < G; j++) {
    const xa = coords[i] + M, xb = coords[i + 1] - M, za = coords[j] + M, zb = coords[j + 1] - M;
    if (xb - xa < 10 || zb - za < 10) continue;
    // subdivide the block into 1-2 x 1-2 buildings with small gaps
    const nx = 1 + (rng() < 0.6 ? 1 : 0), nz = 1 + (rng() < 0.6 ? 1 : 0);
    const gap = 2;
    for (let a = 0; a < nx; a++) for (let b = 0; b < nz; b++) {
      const bx0 = xa + (xb - xa) * a / nx + gap / 2, bx1 = xa + (xb - xa) * (a + 1) / nx - gap / 2;
      const bz0 = za + (zb - za) * b / nz + gap / 2, bz1 = za + (zb - za) * (b + 1) / nz - gap / 2;
      const h = 10 + rng() * rng() * 34;     // period low/mid-rise, few taller
      const fi = [2, 3, 0, 1, 3, 2][bi % 6]; // favour brick / stone / concrete (period), skip modern glass
      addBuilding(bx0, bz0, bx1, bz1, h, fi, 0.76 + (bi % 5) * 0.04);
    }
  }
  for (let i = 0; i < 6; i++) { if (!walls[i].pos.length) continue; const m = new THREE.Mesh(attrGeom(walls[i], true), new THREE.MeshStandardMaterial({ map: FACADES[i], vertexColors: true, roughness: 0.82, metalness: 0.06, envMapIntensity: 0.4, side: THREE.DoubleSide })); m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; scene.add(m); }
  const roofMesh = new THREE.Mesh(attrGeom(roof, false), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide })); roofMesh.castShadow = true; roofMesh.frustumCulled = false; scene.add(roofMesh);

  // ---- nav graph (grid of intersections) ----
  const N = G + 1;
  const nodes = [];
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) nodes.push({ x: coords[i], z: coords[j], neighbors: [], index: i * N + j });
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const k = i * N + j; const nb = nodes[k].neighbors;
    if (i > 0) nb.push((i - 1) * N + j); if (i < N - 1) nb.push((i + 1) * N + j);
    if (j > 0) nb.push(i * N + (j - 1)); if (j < N - 1) nb.push(i * N + (j + 1));
  }
  const graph = {
    nodes,
    lanePos(a, b, offset = 2.2) { let dx = b.x - a.x, dz = b.z - a.z; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l; return { x: b.x + dz * offset, z: b.z - dx * offset }; },
    nearest(x, z) { let bi2 = 0, bd = Infinity; for (let i = 0; i < nodes.length; i++) { const d = (nodes[i].x - x) ** 2 + (nodes[i].z - z) ** 2; if (d < bd) { bd = d; bi2 = i; } } return bi2; },
  };
  const isClear = (x, z, r = 2.5) => { for (const b of buildingBoxes) if (Math.abs(x - b.x) < b.w / 2 + r && Math.abs(z - b.z) < b.d / 2 + r) return false; return true; };

  // ---- trees + street furniture along the sidewalks ----
  const trees = [];
  const treeOff = HW + SW + 1.2;
  for (const z of coords) for (let d = coords[0] + 14; d < coords[G] - 14; d += 17) for (const s of [1, -1]) { const tx = d, tz = z + treeOff * s; if (isClear(tx, tz, 2)) trees.push([tx, tz, 0.9 + rng() * 0.6]); }
  for (const x of coords) for (let d = coords[0] + 22; d < coords[G] - 22; d += 17) for (const s of [1, -1]) { const tx = x + treeOff * s, tz = d; if (isClear(tx, tz, 2)) trees.push([tx, tz, 0.9 + rng() * 0.6]); }
  addTrees(scene, trees);

  await placeFurniture(scene, coords, G, HW, SW, rng);

  // ---- spawn on an actual road intersection (not inside a block) ----
  const sn = nodes[graph.nearest(0, 0)];
  const spawn = { x: sn.x, z: sn.z + 6 };
  return { graph, buildingBoxes, isClear, spawn, half, sidewalkY: 0, roads, buildings: [], areas: [], pois: [], labels: [], meta: { half, name: 'Grid City' }, sunFollow };
}

// Load the street-furniture GLBs once and scatter clones along the sidewalks.
async function placeFurniture(scene, coords, G, HW, SW, rng) {
  const A = import.meta.env.BASE_URL + 'models/furniture/';
  const loader = new GLTFLoader();
  const load = (f) => new Promise((res) => loader.load(A + f, (g) => res(g.scene), undefined, () => res(null)));
  const [lamppost, trafficlight, hydrant, trashcan, busstop, parkmeter] = await Promise.all(
    ['lamppost.glb', 'trafficlight.glb', 'hydrant.glb', 'trashcan.glb', 'busstop.glb', 'parkmeter.glb'].map(load));
  const prep = (src, targetH) => {
    if (!src) return null;
    const box = new THREE.Box3().setFromObject(src); const sz = new THREE.Vector3(); box.getSize(sz);
    const s = targetH / (sz.y || targetH);
    return { src, s, miny: box.min.y };
  };
  const P = { lamp: prep(lamppost, 6), light: prep(trafficlight, 5.5), hyd: prep(hydrant, 0.95), trash: prep(trashcan, 1.1), bus: prep(busstop, 3), meter: prep(parkmeter, 1.2) };
  const put = (p, x, z, ry) => {
    if (!p) return;
    const o = p.src.clone(true); o.scale.setScalar(p.s); o.position.set(x, -p.miny * p.s, z); o.rotation.y = ry;
    o.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.frustumCulled = false; } }); scene.add(o);
  };
  const off = HW + SW * 0.5;
  // lamp posts + occasional hydrant/trash/meter along every road
  for (const z of coords) for (let d = coords[0] + 20; d < coords[G] - 20; d += 34) for (const s of [1, -1]) {
    put(P.lamp, d, z + off * s, 0);
    const r = rng(); if (r < 0.14) put(P.hyd, d + 8, z + off * s, 0); else if (r < 0.26) put(P.trash, d + 8, z + off * s, rng() * 6); else if (r < 0.33) put(P.meter, d + 8, z + off * s, 0);
  }
  for (const x of coords) for (let d = coords[0] + 37; d < coords[G] - 20; d += 34) for (const s of [1, -1]) {
    put(P.lamp, x + off * s, d, Math.PI / 2);
    if (rng() < 0.12) put(P.trash, x + off * s, d + 8, rng() * 6);
  }
  // traffic lights near intersections, bus stops occasionally
  for (let i = 1; i < G; i++) for (let j = 1; j < G; j++) {
    if (rng() < 0.5) put(P.light, coords[i] + (HW + 1), coords[j] + (HW + 1), rng() * 6);
    if (rng() < 0.08) put(P.bus, coords[i] + (HW + SW), coords[j] + 20, 0);
  }
}

function mulberry(seed) { return function () { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
