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
  scene.add(new THREE.HemisphereLight(0xdae8f5, 0x72725f, 1.15));
  const sun = new THREE.DirectionalLight(0xfff2d4, 1.7);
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

  // ---- ground (earthy Pune ground tone) ----
  const ground = new THREE.Mesh(
    new THREE.BoxGeometry(half * 2 + 60, 2, half * 2 + 60),
    new THREE.MeshStandardMaterial({ color: 0x7c7a5e, roughness: 1 })
  );
  ground.position.y = -1; ground.receiveShadow = true; scene.add(ground);
  const gBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(half + 30, 1, half + 30).setFriction(1.0)
    .setCollisionGroups(group(PHYS.worldGroup, 0xffff)), gBody);

  // ---- roads (sidewalks + merged ribbon + dashed centre + solid edge lines) ----
  const roadPos = [], markPos = [], edgePos = [], walkPos = [];
  for (const r of MAP.roads) {
    const pts = r.p, hwid = r.w / 2;
    const SW = 2.0; // sidewalk width
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, z1] = pts[i], [x2, z2] = pts[i + 1];
      let dx = x2 - x1, dz = z2 - z1; const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
      const px = -dz * hwid, pz = dx * hwid; // perpendicular
      // quad (two triangles) for the ribbon
      pushQuad(roadPos, x1 + px, z1 + pz, x1 - px, z1 - pz, x2 - px, z2 - pz, x2 + px, z2 + pz, 0.02);
      // sidewalk strips just outside both kerbs — frames the road against the ground
      for (const s of [1, -1]) {
        const i0 = hwid * s, i1 = (hwid + SW) * s;
        pushQuad(walkPos,
          x1 - dz * i0, z1 + dx * i0, x1 - dz * i1, z1 + dx * i1,
          x2 - dz * i1, z2 + dx * i1, x2 - dz * i0, z2 + dx * i0, 0.07);
      }
      // solid white edge lines just inside both kerbs — clear road demarcation
      const ew = 0.22, eo = hwid - 0.35; // edge-line half width, offset from centre
      for (const s of [1, -1]) {
        const ox = -dz * (eo * s), oz = dx * (eo * s);       // line centre offset
        const wx = -dz * ew, wz = dx * ew;                    // line half-width perp
        pushQuad(edgePos,
          x1 + ox + wx, z1 + oz + wz, x1 + ox - wx, z1 + oz - wz,
          x2 + ox - wx, z2 + oz - wz, x2 + ox + wx, z2 + oz + wz, 0.035);
      }
      // dashed centre line for wider two-way roads
      if (r.w >= 6 && !r.o) {
        for (let d = 0; d < len - 2; d += 6) {
          const a = d / len, b = Math.min(1, (d + 3) / len);
          const mw = 0.28;
          pushQuad(markPos,
            x1 + dx * len * a - dz * mw, z1 + dz * len * a + dx * mw,
            x1 + dx * len * a + dz * mw, z1 + dz * len * a - dx * mw,
            x1 + dx * len * b + dz * mw, z1 + dz * len * b - dx * mw,
            x1 + dx * len * b - dz * mw, z1 + dz * len * b + dx * mw, 0.04);
        }
      }
    }
  }
  addTriMesh(scene, walkPos, new THREE.MeshStandardMaterial({ color: 0x9aa0a8, roughness: 0.96 }), true);
  addTriMesh(scene, roadPos, new THREE.MeshStandardMaterial({ color: 0x33363d, roughness: 0.93 }), true);
  addTriMesh(scene, edgePos, new THREE.MeshBasicMaterial({ color: 0xeef0f2 }), false);
  addTriMesh(scene, markPos, new THREE.MeshBasicMaterial({ color: 0xf0c64e }), false);

  // ---- buildings: window-textured facades + roofs (merged) + convex-hull colliders ----
  const winTex = makeWindowTexture();
  const TINTS = [0xd9d2c6, 0xcf9e7e, 0xb9c2cc, 0xd8c9a2, 0xc2cacf, 0xcdb9a6]; // concrete/brick/grey/sandstone
  const ROOF = [0x4a4e54, 0x585048, 0x44484e, 0x5a4e46];
  const WIN_W = 3.6, WIN_H = 3.3; // metres per window cell (UV tiling)
  const wall = { pos: [], nor: [], uv: [], col: [] };
  const roof = { pos: [], nor: [], col: [] };
  const buildingBoxes = [];
  const tmpC = new THREE.Color();

  MAP.buildings.forEach((b, bi) => {
    const poly = b.poly, h = b.h, n = poly.length;
    let minx = Infinity, maxx = -Infinity, minz = Infinity, maxz = -Infinity, cx = 0, cz = 0;
    for (const [x, z] of poly) { minx = Math.min(minx, x); maxx = Math.max(maxx, x); minz = Math.min(minz, z); maxz = Math.max(maxz, z); cx += x; cz += z; }
    cx /= n; cz /= n;
    buildingBoxes.push({ x: (minx + maxx) / 2, z: (minz + maxz) / 2, w: maxx - minx, d: maxz - minz });

    tmpC.setHex(TINTS[(bi * 7) % TINTS.length]);
    const cr = tmpC.r, cg = tmpC.g, cb = tmpC.b;
    const vh = h / WIN_H;

    for (let i = 0; i < n; i++) {
      const [ax, az] = poly[i], [bx, bz] = poly[(i + 1) % n];
      let ex = bx - ax, ez = bz - az; const L = Math.hypot(ex, ez); if (L < 0.01) continue; ex /= L; ez /= L;
      // outward normal (flip toward away-from-centroid)
      let nx = ez, nz = -ex;
      const mx = (ax + bx) / 2, mz = (az + bz) / 2;
      if (nx * (mx - cx) + nz * (mz - cz) < 0) { nx = -nx; nz = -nz; }
      const uw = L / WIN_W;
      // two triangles: A0,B0,B1 / A0,B1,A1
      pushWall(wall, ax, 0, az, bx, 0, bz, bx, h, bz, ax, h, az, nx, nz, uw, vh, cr, cg, cb);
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

  const wallMesh = new THREE.Mesh(attrGeom(wall, true), new THREE.MeshStandardMaterial({
    map: winTex, vertexColors: true, roughness: 0.78, metalness: 0.08, side: THREE.DoubleSide }));
  wallMesh.castShadow = true; wallMesh.receiveShadow = true; wallMesh.frustumCulled = false;
  scene.add(wallMesh);
  const roofMesh = new THREE.Mesh(attrGeom(roof, false), new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.95, side: THREE.DoubleSide }));
  roofMesh.castShadow = true; roofMesh.receiveShadow = true; roofMesh.frustumCulled = false;
  scene.add(roofMesh);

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

  return { graph, buildingBoxes, isClear, spawn, half, sidewalkY: 0, roads: MAP.roads, meta: MAP.meta, sunFollow };
}

// ---------- helpers ----------
function pushQuad(arr, ax, az, bx, bz, cx, cz, dx, dz, y) {
  arr.push(ax, y, az, bx, y, bz, cx, y, cz, ax, y, az, cx, y, cz, dx, y, dz);
}
function addTriMesh(scene, posArr, mat, receive) {
  if (!posArr.length) return;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(posArr), 3));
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
function pushWall(W, ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, nx, nz, uw, vh, r, g, b) {
  const P = W.pos, N = W.nor, U = W.uv, C = W.col;
  const v = [[ax, ay, az, 0, 0], [bx, by, bz, uw, 0], [cx, cy, cz, uw, vh], [dx, dy, dz, 0, vh]];
  for (const i of [0, 1, 2, 0, 2, 3]) {
    P.push(v[i][0], v[i][1], v[i][2]); N.push(nx, 0, nz); U.push(v[i][3], v[i][4]); C.push(r, g, b);
  }
}
// Build a BufferGeometry from flat arrays (pos, nor, col, optional uv).
function attrGeom(A, withUv) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(A.pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(A.nor), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(A.col), 3));
  if (withUv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(A.uv), 2));
  return g;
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

