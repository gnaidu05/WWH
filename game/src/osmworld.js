import * as THREE from 'three';
import { PHYS } from './config.js';
import { group } from './physics.js';
import MAP from './punawale.json';

// Builds the real Punawale (Pune) district from bundled OpenStreetMap data:
// drivable road ribbons, extruded building footprints with collision, a
// navigation graph (shared OSM nodes = intersections) that the traffic and
// police AI drive on, and a player-following sun so shadows stay crisp across
// the ~2km map. Returns the same worldData shape as the procedural builder.
export function buildOSMWorld(scene, RAPIER, world) {
  const half = MAP.meta.half;

  // ---- sky / fog / light (bright hazy daytime for map legibility) ----
  scene.background = makeSkyTexture();
  scene.fog = new THREE.Fog(0xc3d2e0, 170, 470);
  scene.add(new THREE.HemisphereLight(0xdae8f5, 0x72725f, 0.7));
  const sun = new THREE.DirectionalLight(0xfff2d4, 1.15);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const S = 140; // shadow frustum follows the player
  Object.assign(sun.shadow.camera, { left: -S, right: S, top: S, bottom: -S, near: 1, far: 420 });
  sun.shadow.bias = -0.0005;
  scene.add(sun); scene.add(sun.target);
  const sunFollow = (x, z) => {
    sun.position.set(x + 90, 160, z + 60);
    sun.target.position.set(x, 0, z);
  };
  sunFollow(0, 0);

  // ---- ground (real grass PBR material) ----
  const rep = (half * 2 + 60) / 6;
  const grass = loadPBR('grass', rep);
  const ground = new THREE.Mesh(
    new THREE.BoxGeometry(half * 2 + 60, 2, half * 2 + 60),
    new THREE.MeshStandardMaterial({ color: 0xcfd4c2, map: grass.map, normalMap: grass.normalMap, roughnessMap: grass.roughnessMap, roughness: 1,
      polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 })
  );
  ground.position.y = -1; ground.receiveShadow = true; scene.add(ground);
  const gBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(half + 30, 1, half + 30).setFriction(1.0)
    .setCollisionGroups(group(PHYS.worldGroup, 0xffff)), gBody);

  // ---- roads (sidewalks + merged ribbon + dashed centre + solid edge lines) ----
  const roadPos = [], markPos = [], edgePos = [], walkPos = [];
  for (const r of MAP.roads) {
    const pts = r.p, hwid = Math.max(r.w, 4.5) / 2; // modest widening; asphalt+markings read as a road
    const SW = 1.2; // sidewalk width
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, z1] = pts[i], [x2, z2] = pts[i + 1];
      let dx = x2 - x1, dz = z2 - z1; const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
      const px = -dz * hwid, pz = dx * hwid; // perpendicular
      // quad (two triangles) for the ribbon
      pushQuad(roadPos, x1 + px, z1 + pz, x1 - px, z1 - pz, x2 - px, z2 - pz, x2 + px, z2 + pz, 0.04);
      // sidewalk strips just outside both kerbs — frames the road against the ground
      for (const s of [1, -1]) {
        const i0 = hwid * s, i1 = (hwid + SW) * s;
        pushQuad(walkPos,
          x1 - dz * i0, z1 + dx * i0, x1 - dz * i1, z1 + dx * i1,
          x2 - dz * i1, z2 + dx * i1, x2 - dz * i0, z2 + dx * i0, 0.07);
      }
      // solid white edge lines just inside both kerbs — clear road demarcation
      const ew = 0.32, eo = hwid - 0.45; // edge-line half width, offset from centre
      for (const s of [1, -1]) {
        const ox = -dz * (eo * s), oz = dx * (eo * s);       // line centre offset
        const wx = -dz * ew, wz = dx * ew;                    // line half-width perp
        pushQuad(edgePos,
          x1 + ox + wx, z1 + oz + wz, x1 + ox - wx, z1 + oz - wz,
          x2 + ox - wx, z2 + oz - wz, x2 + ox + wx, z2 + oz + wz, 0.06);
      }
      // dashed centre line for wider two-way roads
      if (r.w >= 5 && !r.o) {
        for (let d = 0; d < len - 2; d += 6) {
          const a = d / len, b = Math.min(1, (d + 3) / len);
          const mw = 0.32;
          pushQuad(markPos,
            x1 + dx * len * a - dz * mw, z1 + dz * len * a + dx * mw,
            x1 + dx * len * a + dz * mw, z1 + dz * len * a - dx * mw,
            x1 + dx * len * b + dz * mw, z1 + dz * len * b - dx * mw,
            x1 + dx * len * b - dz * mw, z1 + dz * len * b + dx * mw, 0.065);
        }
      }
    }
  }
  const asphalt = loadPBR('asphalt', 0, false);
  addTriMesh(scene, walkPos, new THREE.MeshStandardMaterial({ color: 0xb6bcc4, roughness: 0.96, envMapIntensity: 0.3, side: THREE.DoubleSide }), true);
  addTriMesh(scene, roadPos, new THREE.MeshStandardMaterial({ color: 0x33353a, map: asphalt.map, normalMap: asphalt.normalMap, roughnessMap: asphalt.roughnessMap, roughness: 1, metalness: 0, envMapIntensity: 0.15, side: THREE.DoubleSide }), true, 0.14);
  addTriMesh(scene, edgePos, new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }), false);
  addTriMesh(scene, markPos, new THREE.MeshBasicMaterial({ color: 0xf5c93e, side: THREE.DoubleSide }), false);

  // ---- buildings: real photographic NYC facades (user-supplied) + roofs ----
  // Six facade textures; each building is assigned one and its walls merged into
  // that facade's mesh (6 draw calls) so the whole city reads as real buildings.
  const FACADES = [];
  for (let i = 0; i < 6; i++) {
    const t = _texLoader.load(import.meta.env.BASE_URL + `tex/facade${i}.jpg`);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    FACADES.push(t);
  }
  const ROOF = [0x4a4e54, 0x585048, 0x44484e, 0x5a4e46];
  const FACADE_M = 12; // metres per facade tile (keeps window rows ~floor-sized)
  const walls = Array.from({ length: 6 }, () => ({ pos: [], nor: [], uv: [], col: [] }));
  const roof = { pos: [], nor: [], col: [] };
  const buildingBoxes = [];
  const tmpC = new THREE.Color();

  MAP.buildings.forEach((b, bi) => {
    const poly = b.poly, h = b.h, n = poly.length;
    let minx = Infinity, maxx = -Infinity, minz = Infinity, maxz = -Infinity, cx = 0, cz = 0;
    for (const [x, z] of poly) { minx = Math.min(minx, x); maxx = Math.max(maxx, x); minz = Math.min(minz, z); maxz = Math.max(maxz, z); cx += x; cz += z; }
    cx /= n; cz /= n;
    buildingBoxes.push({ x: (minx + maxx) / 2, z: (minz + maxz) / 2, w: maxx - minx, d: maxz - minz });

    const fi = (bi * 3 + ((h > 24) ? 1 : 0)) % 6;   // vary facade; taller buildings bias to a different set
    const wall = walls[fi];
    const shade = 0.82 + (bi % 5) * 0.045;            // subtle per-building brightness variation
    const vh = Math.max(1, Math.round(h / FACADE_M));

    for (let i = 0; i < n; i++) {
      const [ax, az] = poly[i], [bx, bz] = poly[(i + 1) % n];
      let ex = bx - ax, ez = bz - az; const L = Math.hypot(ex, ez); if (L < 0.01) continue; ex /= L; ez /= L;
      let nx = ez, nz = -ex;
      const mx = (ax + bx) / 2, mz = (az + bz) / 2;
      if (nx * (mx - cx) + nz * (mz - cz) < 0) { nx = -nx; nz = -nz; }
      const uw = Math.max(1, Math.round(L / FACADE_M));
      pushWall(wall, ax, 0, az, bx, 0, bz, bx, h, bz, ax, h, az, nx, nz, uw, vh, shade, shade, shade);
    }
    // roof cap
    const contour = poly.map(p => new THREE.Vector2(p[0], p[1]));
    let tris = [];
    try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch (e) { tris = []; }
    tmpC.setHex(ROOF[(bi * 3) % ROOF.length]);
    for (const [a, bb, c] of tris) {
      for (const idx of [a, bb, c]) {
        roof.pos.push(poly[idx][0], h, poly[idx][1]);
        roof.nor.push(0, 1, 0);
        roof.col.push(tmpC.r, tmpC.g, tmpC.b);
      }
    }

    // convex-hull collider (bottom+top ring); fall back to AABB box
    const hp = [];
    for (const [x, z] of poly) { hp.push(x, 0, z, x, h, z); }
    let made = false;
    try {
      const desc = RAPIER.ColliderDesc.convexHull(new Float32Array(hp));
      if (desc) { world.createCollider(desc.setCollisionGroups(group(PHYS.worldGroup, 0xffff)), world.createRigidBody(RAPIER.RigidBodyDesc.fixed())); made = true; }
    } catch (e) { /* degenerate */ }
    if (!made) {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation((minx + maxx) / 2, h / 2, (minz + maxz) / 2));
      world.createCollider(RAPIER.ColliderDesc.cuboid((maxx - minx) / 2, h / 2, (maxz - minz) / 2).setCollisionGroups(group(PHYS.worldGroup, 0xffff)), body);
    }
  });

  for (let i = 0; i < 6; i++) {
    if (!walls[i].pos.length) continue;
    const m = new THREE.Mesh(attrGeom(walls[i], true), new THREE.MeshStandardMaterial({
      map: FACADES[i], vertexColors: true, roughness: 0.82, metalness: 0.06, envMapIntensity: 0.4, side: THREE.DoubleSide }));
    m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
    scene.add(m);
  }
  const roofMesh = new THREE.Mesh(attrGeom(roof, false), new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.95, side: THREE.DoubleSide }));
  roofMesh.castShadow = true; roofMesh.receiveShadow = true; roofMesh.frustumCulled = false;
  scene.add(roofMesh);


  // ---- green areas + water (recognisable map features) ----
  const greenArr = { pos: [] }, waterArr = { pos: [] }, pitchArr = { pos: [] };
  for (const a of (MAP.areas || [])) {
    const dst = a.k === 'water' ? waterArr : a.k === 'pitch' ? pitchArr : greenArr;
    const y = a.k === 'water' ? 0.015 : 0.018;
    const contour = a.poly.map(p => new THREE.Vector2(p[0], p[1]));
    let tris = []; try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch (e) {}
    for (const [i, j, k] of tris) for (const idx of [i, j, k]) dst.pos.push(a.poly[idx][0], y, a.poly[idx][1]);
  }
  addTriMesh(scene, greenArr.pos, new THREE.MeshStandardMaterial({ color: 0x5f7a40, roughness: 1 }), true);
  addTriMesh(scene, pitchArr.pos, new THREE.MeshStandardMaterial({ color: 0x6f9147, roughness: 1 }), true);
  addTriMesh(scene, waterArr.pos, new THREE.MeshStandardMaterial({ color: 0x3f7fa6, roughness: 0.35, metalness: 0.2 }), true);

  // ---- trees: tree-lined streets + fill green areas (instanced) ----
  const rng = mulberry(9823);
  const clearB = (x, z, r) => { for (const b of buildingBoxes) if (Math.abs(x - b.x) < b.w / 2 + r && Math.abs(z - b.z) < b.d / 2 + r) return false; return true; };
  const inPoly = (x, z, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, zi] = poly[i], [xj, zj] = poly[j]; if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / (zj - zi) + xi)) c = !c; } return c; };
  const trees = [];
  // along roads, on the far side of the sidewalk
  for (const r of MAP.roads) {
    const off = Math.max(r.w, 4.5) / 2 + 3.4;
    for (let i = 0; i < r.p.length - 1; i++) {
      const [x1, z1] = r.p[i], [x2, z2] = r.p[i + 1];
      let dx = x2 - x1, dz = z2 - z1; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
      for (let d = 4; d < L - 2; d += 11) {
        for (const s of [1, -1]) {
          if (rng() < 0.6) {
            const tx = x1 + dx * d - dz * off * s, tz = z1 + dz * d + dx * off * s;
            if (clearB(tx, tz, 1.5)) trees.push([tx, tz, 0.95 + rng() * 0.7]);
          }
        }
      }
    }
  }
  // fill green areas
  for (const a of (MAP.areas || [])) {
    if (a.k === 'water') continue;
    let minx = 1e9, maxx = -1e9, minz = 1e9, maxz = -1e9;
    for (const [x, z] of a.poly) { minx = Math.min(minx, x); maxx = Math.max(maxx, x); minz = Math.min(minz, z); maxz = Math.max(maxz, z); }
    const n = Math.min(120, Math.floor((maxx - minx) * (maxz - minz) / 260));
    for (let t = 0; t < n; t++) {
      const x = minx + rng() * (maxx - minx), z = minz + rng() * (maxz - minz);
      if (inPoly(x, z, a.poly) && clearB(x, z, 1)) trees.push([x, z, 0.9 + rng() * 0.7]);
    }
  }
  // scatter trees across the open land so it doesn't feel empty (avoid buildings + roads)
  const roadSegs = [];
  for (const r of MAP.roads) for (let i = 0; i < r.p.length - 1; i++) roadSegs.push([r.p[i][0], r.p[i][1], r.p[i + 1][0], r.p[i + 1][1], Math.max(r.w, 4.5) / 2 + 2]);
  const nearRoad = (x, z) => { for (const [ax, az, bx, bz, w] of roadSegs) { const dxs = bx - ax, dzs = bz - az, l2 = dxs * dxs + dzs * dzs || 1; let t = ((x - ax) * dxs + (z - az) * dzs) / l2; t = Math.max(0, Math.min(1, t)); const cx = ax + t * dxs, cz = az + t * dzs; if ((x - cx) ** 2 + (z - cz) ** 2 < w * w) return true; } return false; };
  const step = 26;
  for (let gx = -half + 10; gx < half; gx += step) {
    for (let gz = -half + 10; gz < half; gz += step) {
      if (rng() < 0.5) continue;
      const x = gx + (rng() - 0.5) * step, z = gz + (rng() - 0.5) * step;
      if (clearB(x, z, 2) && !nearRoad(x, z)) trees.push([x, z, 0.8 + rng() * 0.9]);
    }
  }
  addTrees(scene, trees);

  // ---- landmark labels: named POIs + named buildings (3D sprites) ----
  const labels = [];
  for (const po of (MAP.pois || [])) labels.push({ x: po.x, z: po.z, y: 6, text: po.nm, cat: po.c });
  for (const b of MAP.buildings) if (b.nm) {
    let cx = 0, cz = 0; for (const [x, z] of b.poly) { cx += x; cz += z; } cx /= b.poly.length; cz /= b.poly.length;
    labels.push({ x: cx, z: cz, y: b.h + 4, text: b.nm, cat: 'building' });
  }
  for (const L of labels) { const s = makeLabel(L.text, L.cat); s.position.set(L.x, L.y, L.z); scene.add(s); }


  // ---- perimeter walls ----
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x10161e, roughness: 1 });
  for (const [wx, wz, ww, wd] of [[0, half, half * 2, 3], [0, -half, half * 2, 3], [half, 0, 3, half * 2], [-half, 0, 3, half * 2]]) {
    const wm = new THREE.Mesh(new THREE.BoxGeometry(ww, 10, wd), wallMat); wm.position.set(wx, 5, wz); scene.add(wm);
    const wb = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(wx, 5, wz));
    world.createCollider(RAPIER.ColliderDesc.cuboid(ww / 2, 5, wd / 2).setCollisionGroups(group(PHYS.worldGroup, 0xffff)), wb);
  }

  // ---- navigation graph ----
  const nodes = MAP.nodes.map(([x, z], i) => ({ x, z, neighbors: MAP.neighbors[i], index: i }));
  const graph = {
    nodes,
    lanePos(a, b, offset = 1.7) {
      let dx = b.x - a.x, dz = b.z - a.z; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      // right of travel = (dz, -dx)
      return { x: b.x + dz * offset, z: b.z - dx * offset };
    },
    nearest(x, z) {
      let bi = 0, bd = Infinity;
      for (let i = 0; i < nodes.length; i++) { const d = (nodes[i].x - x) ** 2 + (nodes[i].z - z) ** 2; if (d < bd) { bd = d; bi = i; } }
      return bi;
    },
  };

  function isClear(x, z, r = 2.5) {
    for (const b of buildingBoxes) if (Math.abs(x - b.x) < b.w / 2 + r && Math.abs(z - b.z) < b.d / 2 + r) return false;
    return true;
  }

  // player spawn: the road node nearest Punawale centre (origin)
  const sn = nodes[graph.nearest(0, 0)];
  const spawn = { x: sn.x, z: sn.z };

  return { graph, buildingBoxes, isClear, spawn, half, sidewalkY: 0, roads: MAP.roads, buildings: MAP.buildings, areas: MAP.areas || [], pois: MAP.pois || [], labels, meta: MAP.meta, sunFollow };
}

// ---------- helpers ----------
function mulberry(seed) {
  return function () { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// Instanced trees (trunk + foliage) at [x,z,scale] positions.
export function addTrees(scene, list) {
  if (!list.length) return;
  const dummy = new THREE.Object3D(), col = new THREE.Color();
  const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.14, 0.26, 2.6, 8),
    new THREE.MeshStandardMaterial({ color: 0x5a4632, map: makeBarkTexture(), roughness: 0.95 }), list.length);
  // Rounder, irregular canopy with a leafy texture (vs a flat faceted blob).
  const fgeo = new THREE.IcosahedronGeometry(1.5, 2);
  const pa = fgeo.attributes.position;
  for (let i = 0; i < pa.count; i++) {
    const nx = pa.getX(i), ny = pa.getY(i), nz = pa.getZ(i);
    const n = 1 + (Math.sin(nx * 5.1) * Math.cos(nz * 4.3) + Math.sin(ny * 6.2)) * 0.12;
    pa.setXYZ(i, nx * n, ny * n * 0.92, nz * n);
  }
  fgeo.computeVertexNormals();
  const leaf = makeLeafTexture();
  const foliage = new THREE.InstancedMesh(fgeo,
    new THREE.MeshStandardMaterial({ map: leaf, roughness: 0.9 }), list.length);
  foliage.castShadow = true;
  list.forEach(([x, z, s], i) => {
    dummy.position.set(x, 1.3 * s, z); dummy.rotation.set(0, i * 1.7, 0); dummy.scale.set(s, s * 1.08, s);
    dummy.updateMatrix(); trunk.setMatrixAt(i, dummy.matrix);
    dummy.position.set(x, 2.6 * s + 1.0 * s, z); dummy.rotation.set((i % 3) * 0.2, i * 1.7, 0);
    dummy.scale.set(s * (0.85 + (i % 5) * 0.09), s * (0.95 + (i % 4) * 0.08), s * (0.85 + (i % 3) * 0.1));
    dummy.updateMatrix(); foliage.setMatrixAt(i, dummy.matrix);
    col.setHSL(0.25 + (i % 7) * 0.014, 0.45 + (i % 3) * 0.06, 0.34 + (i % 4) * 0.035); foliage.setColorAt(i, col);
  });
  trunk.instanceMatrix.needsUpdate = true; foliage.instanceMatrix.needsUpdate = true;
  if (foliage.instanceColor) foliage.instanceColor.needsUpdate = true;
  trunk.frustumCulled = false; foliage.frustumCulled = false;
  scene.add(trunk); scene.add(foliage);
}
// Mottled leaf texture for foliage.
function makeLeafTexture() {
  const s = 128, c = document.createElement('canvas'); c.width = c.height = s;
  const x = c.getContext('2d');
  x.fillStyle = '#4f7a34'; x.fillRect(0, 0, s, s);
  for (let i = 0; i < 2200; i++) {
    const g = 70 + Math.random() * 90;
    x.fillStyle = `rgba(${30 + Math.random() * 40},${g},${30 + Math.random() * 30},${0.4 + Math.random() * 0.4})`;
    x.beginPath(); x.arc(Math.random() * s, Math.random() * s, 1 + Math.random() * 2.5, 0, 6.28); x.fill();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 2); t.anisotropy = 4;
  return t;
}
// Vertical bark streaks for trunks.
function makeBarkTexture() {
  const s = 64, c = document.createElement('canvas'); c.width = c.height = s;
  const x = c.getContext('2d');
  x.fillStyle = '#5a4632'; x.fillRect(0, 0, s, s);
  for (let i = 0; i < 40; i++) { const v = 30 + Math.random() * 50; x.strokeStyle = `rgba(${v},${v * 0.75},${v * 0.5},0.5)`; x.lineWidth = 1 + Math.random(); x.beginPath(); const px = Math.random() * s; x.moveTo(px, 0); x.lineTo(px + (Math.random() - 0.5) * 6, s); x.stroke(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}
// Floating text label as a camera-facing sprite.
const LABEL_ICON = { temple: '🛕', bank: '🏦', hospital: '✚', food: '🍽', hotel: '🛏', school: '🎓', fuel: '⛽', pharmacy: '✚', shop: '🛍', building: '🏢', poi: '📍' };
function makeLabel(text, cat) {
  const pad = 14, fs = 30, icon = LABEL_ICON[cat] || '📍';
  const mc = document.createElement('canvas'); const mx = mc.getContext('2d');
  mx.font = `600 ${fs}px -apple-system, "Segoe UI", Roboto, sans-serif`;
  const label = icon + '  ' + text;
  const w = Math.ceil(mx.measureText(label).width) + pad * 2;
  const h = fs + pad * 2;
  mc.width = w; mc.height = h;
  mx.font = `600 ${fs}px -apple-system, "Segoe UI", Roboto, sans-serif`;
  mx.fillStyle = 'rgba(8,16,24,0.82)'; roundRect(mx, 0, 0, w, h, 12); mx.fill();
  mx.strokeStyle = 'rgba(255,255,255,0.22)'; mx.lineWidth = 2; roundRect(mx, 1, 1, w - 2, h - 2, 11); mx.stroke();
  mx.fillStyle = '#eaf2ff'; mx.textBaseline = 'middle'; mx.fillText(label, pad, h / 2 + 2);
  const tex = new THREE.CanvasTexture(mc); tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: true, depthWrite: false, sizeAttenuation: true }));
  const sc = 0.03; spr.scale.set(w * sc, h * sc, 1);
  spr.renderOrder = 5;
  return spr;
}
function roundRect(x, px, py, w, h, r) { x.beginPath(); x.moveTo(px + r, py); x.arcTo(px + w, py, px + w, py + h, r); x.arcTo(px + w, py + h, px, py + h, r); x.arcTo(px, py + h, px, py, r); x.arcTo(px, py, px + w, py, r); x.closePath(); }

export function pushQuad(arr, ax, az, bx, bz, cx, cz, dx, dz, y) {
  arr.push(ax, y, az, bx, y, bz, cx, y, cz, ax, y, az, cx, y, cz, dx, y, dz);
}
export function addTriMesh(scene, posArr, mat, receive, uvScale) {
  if (!posArr.length) return;
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array(posArr);
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (uvScale) {
    const uv = new Float32Array(pos.length / 3 * 2);
    for (let i = 0, j = 0; i < pos.length; i += 3, j += 2) { uv[j] = pos[i] * uvScale; uv[j + 1] = pos[i + 2] * uvScale; }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  }
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, mat);
  if (receive) mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  scene.add(mesh);
}
// Merge geometries using position+normal only (recomputes normals).
function mergeGeoms(geoms) {
  let vc = 0;
  for (const g of geoms) vc += g.attributes.position.count;
  const pos = new Float32Array(vc * 3);
  let o = 0;
  for (const g of geoms) {
    const p = g.attributes.position;
    const idx = g.index ? g.index.array : null;
    if (idx) { for (let k = 0; k < idx.length; k++) { const v = idx[k]; pos[o++] = p.getX(v); pos[o++] = p.getY(v); pos[o++] = p.getZ(v); } }
    else { for (let k = 0; k < p.count; k++) { pos[o++] = p.getX(k); pos[o++] = p.getY(k); pos[o++] = p.getZ(k); } }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, o), 3));
  out.computeVertexNormals();
  return out;
}

// Append one wall quad (two triangles) with per-vertex uv + colour.
export function pushWall(W, ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, nx, nz, uw, vh, r, g, b) {
  const P = W.pos, N = W.nor, U = W.uv, C = W.col;
  const v = [[ax, ay, az, 0, 0], [bx, by, bz, uw, 0], [cx, cy, cz, uw, vh], [dx, dy, dz, 0, vh]];
  for (const i of [0, 1, 2, 0, 2, 3]) {
    P.push(v[i][0], v[i][1], v[i][2]); N.push(nx, 0, nz); U.push(v[i][3], v[i][4]); C.push(r, g, b);
  }
}
// Build a BufferGeometry from flat arrays (pos, nor, col, optional uv).
export function attrGeom(A, withUv) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(A.pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(A.nor), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(A.col), 3));
  if (withUv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(A.uv), 2));
  return g;
}
const _texLoader = new THREE.TextureLoader();
// Load a CC0 PBR material (diffuse + normal + roughness) from /public/tex.
export function loadPBR(name, repeat, tileUV = true) {
  const A = import.meta.env.BASE_URL;
  const load = (file, srgb) => {
    const t = _texLoader.load(A + 'tex/' + file);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    if (tileUV && repeat) t.repeat.set(repeat, repeat);
    return t;
  };
  return { map: load(name + '_diff.jpg', true), normalMap: load(name + '_nor.jpg', false), roughnessMap: load(name + '_rough.jpg', false) };
}
// Vertical gradient sky backdrop (deep blue zenith -> hazy horizon).
function makeSkyTexture() {
  const c = document.createElement('canvas'); c.width = 16; c.height = 256;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#6f9fd4'); g.addColorStop(0.55, '#a8c6e0'); g.addColorStop(1, '#d7e2ec');
  x.fillStyle = g; x.fillRect(0, 0, 16, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
// Tiling grass texture (green noise + blades).
function makeGrassTexture() {
  const s = 128, c = document.createElement('canvas'); c.width = c.height = s;
  const x = c.getContext('2d');
  x.fillStyle = '#7f934e'; x.fillRect(0, 0, s, s);
  for (let i = 0; i < 2600; i++) {
    const g = 70 + Math.random() * 90;
    x.fillStyle = `rgba(${40 + Math.random() * 40},${g},${40 + Math.random() * 30},${0.25 + Math.random() * 0.4})`;
    const px = Math.random() * s, py = Math.random() * s;
    x.fillRect(px, py, 1, 1 + Math.random() * 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}
// Tiling asphalt texture (grey noise + faint cracks/tyre streaks).
function makeAsphaltTexture() {
  const s = 128, c = document.createElement('canvas'); c.width = c.height = s;
  const x = c.getContext('2d');
  x.fillStyle = '#5e626a'; x.fillRect(0, 0, s, s);
  for (let i = 0; i < 4000; i++) {
    const v = 70 + Math.random() * 60;
    x.fillStyle = `rgba(${v},${v},${v + 4},${0.22 + Math.random() * 0.3})`;
    x.fillRect(Math.random() * s, Math.random() * s, 1, 1);
  }
  x.strokeStyle = 'rgba(30,30,34,0.25)'; x.lineWidth = 1;
  for (let i = 0; i < 5; i++) { x.beginPath(); x.moveTo(Math.random() * s, 0); x.lineTo(Math.random() * s, s); x.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}
// Height/bump map so windows sit recessed behind raised mullions — real facade relief.
function makeWindowBump() {
  const s = 64, c = document.createElement('canvas'); c.width = c.height = s;
  const x = c.getContext('2d');
  x.fillStyle = '#8a8a8a'; x.fillRect(0, 0, s, s);      // wall (mid height)
  for (let i = 0; i < 80; i++) { const v = 120 + Math.random() * 30; x.fillStyle = `rgb(${v},${v},${v})`; x.fillRect(Math.random() * s, Math.random() * s, 1, 1); } // concrete grain
  const m = 14, w = s - m * 2, hh = s - m * 2;
  x.fillStyle = '#e6e6e6'; x.fillRect(m - 3, m - 3, w + 6, hh + 6); // raised mullion frame
  x.fillStyle = '#2a2a2a'; x.fillRect(m, m, w, hh);     // glass recessed
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}
// Matching roughness map: glass panes smooth (reflect the sky), walls/frames rough.
function makeWindowRough() {
  const s = 64, c = document.createElement('canvas'); c.width = c.height = s;
  const x = c.getContext('2d');
  x.fillStyle = '#d8d8d8'; x.fillRect(0, 0, s, s);      // wall = rough
  const m = 14, w = s - m * 2, hh = s - m * 2;
  x.fillStyle = '#b8b8b8'; x.fillRect(m - 2, m - 2, w + 4, hh + 4); // frame = semi-rough
  x.fillStyle = '#1c1c1c'; x.fillRect(m, m, w, hh);     // glass = smooth -> reflective
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}
// Procedural facade texture: a tiling window cell (wall margin + glass pane + frame).
function makeWindowTexture() {
  const s = 64, c = document.createElement('canvas'); c.width = c.height = s;
  const x = c.getContext('2d');
  x.fillStyle = '#cfd2d7'; x.fillRect(0, 0, s, s);              // wall (tinted per building)
  // subtle wall speckle
  for (let i = 0; i < 60; i++) { x.fillStyle = `rgba(0,0,0,${0.02 + Math.random() * 0.03})`; x.fillRect(Math.random() * s, Math.random() * s, 2, 2); }
  const m = 14, w = s - m * 2, hh = s - m * 2;
  x.fillStyle = '#8f939b'; x.fillRect(m - 2, m - 2, w + 4, hh + 4);  // frame
  // glass with a soft vertical reflection gradient
  const gr = x.createLinearGradient(0, m, 0, m + hh);
  gr.addColorStop(0, '#8496ae'); gr.addColorStop(0.5, '#6a7890'); gr.addColorStop(1, '#586478');
  x.fillStyle = gr; x.fillRect(m, m, w, hh);
  x.strokeStyle = 'rgba(255,255,255,0.18)'; x.lineWidth = 1;
  x.beginPath(); x.moveTo(m + 3, m + hh - 3); x.lineTo(m + w - 3, m + 4); x.stroke(); // glare streak
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}

