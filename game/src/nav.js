import * as THREE from 'three';

// Turn-by-turn style navigation on the real road graph: a START point, a clear
// DESTINATION, a shortest-path route drawn on the ground and the minimap, a live
// distance read-out, and an arrival ("you've arrived") state that then sets a new
// destination. This gives the game a proper start and end point to drive between.
export class NavSystem {
  constructor(scene, worldData) {
    this.scene = scene; this.wd = worldData; this.g = worldData.graph;
    this.route = [];          // [{x,z}] polyline for minimap + world line
    this.destNode = null;     // graph node index
    this.destPos = { x: 0, z: 0 };
    this.distanceM = 0;
    this.arrived = 0;
    this._rng = 24681357;
    this.routeMesh = null;
    this.destBeam = buildBeam(0x28e0c0, 24, 2.2);   // tall — visible from across the map
    this.startBeam = buildBeam(0x49d86a, 5, 1.4);    // small ground marker
    scene.add(this.destBeam); scene.add(this.startBeam);
  }
  rnd() { this._rng = (this._rng * 1664525 + 1013904223) >>> 0; return this._rng / 4294967296; }

  init(ctx) {
    this.ctx = ctx;
    const s = this.wd.spawn;
    this.startBeam.position.set(s.x, 0, s.z);
    this.startIdx = this.g.nearest(s.x, s.z);
    this.pickDestination(this.startIdx);
  }

  // choose a road node far from `fromIdx` in a random-ish direction, build the route
  pickDestination(fromIdx) {
    const nodes = this.g.nodes;
    const from = nodes[fromIdx];
    let best = fromIdx, bestScore = -1;
    const ang = this.rnd() * Math.PI * 2, want = this.wd.half * 0.6;
    const tx = from.x + Math.cos(ang) * want, tz = from.z + Math.sin(ang) * want;
    for (let t = 0; t < 140; t++) {
      const i = (this.rnd() * nodes.length) | 0; const n = nodes[i];
      if (!n.neighbors.length) continue;
      const far = Math.hypot(n.x - from.x, n.z - from.z);
      const near = -Math.hypot(n.x - tx, n.z - tz);
      const score = far * 0.4 + near; // far from start, near the random target bearing
      if (far > 250 && score > bestScore) { bestScore = score; best = i; }
    }
    this.destNode = best;
    this.destPos = { x: nodes[best].x, z: nodes[best].z };
    this.destBeam.position.set(this.destPos.x, 0, this.destPos.z);
    this.buildRoute(fromIdx, best);
  }

  // Dijkstra shortest path by edge length, then draw it.
  buildRoute(a, b) {
    const nodes = this.g.nodes;
    const dist = new Float64Array(nodes.length).fill(Infinity);
    const prev = new Int32Array(nodes.length).fill(-1);
    dist[a] = 0;
    const seen = new Uint8Array(nodes.length);
    // simple array-based priority selection (graph is ~1k nodes)
    for (let it = 0; it < nodes.length; it++) {
      let u = -1, ud = Infinity;
      for (let i = 0; i < nodes.length; i++) if (!seen[i] && dist[i] < ud) { ud = dist[i]; u = i; }
      if (u < 0 || u === b) break;
      seen[u] = 1;
      const nu = nodes[u];
      for (const v of nu.neighbors) {
        const w = Math.hypot(nodes[v].x - nu.x, nodes[v].z - nu.z);
        if (dist[u] + w < dist[v]) { dist[v] = dist[u] + w; prev[v] = u; }
      }
    }
    const path = [];
    let cur = b;
    while (cur !== -1) { path.unshift({ x: nodes[cur].x, z: nodes[cur].z }); cur = prev[cur]; }
    this.route = path.length > 1 ? path : [{ x: nodes[a].x, z: nodes[a].z }, this.destPos];
    this.drawRouteLine();
  }

  drawRouteLine() {
    if (this.routeMesh) { this.scene.remove(this.routeMesh); this.routeMesh.geometry.dispose(); }
    const pos = [];
    const hw = 1.1;
    for (let i = 0; i < this.route.length - 1; i++) {
      const a = this.route[i], b = this.route[i + 1];
      let dx = b.x - a.x, dz = b.z - a.z; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      const px = -dz * hw, pz = dx * hw;
      pos.push(a.x + px, 0.08, a.z + pz, a.x - px, 0.08, a.z - pz, b.x - px, 0.08, b.z - pz,
               a.x + px, 0.08, a.z + pz, b.x - px, 0.08, b.z - pz, b.x + px, 0.08, b.z + pz);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    this.routeMesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
      color: 0x28e0c0, transparent: true, opacity: 0.55, depthWrite: false }));
    this.routeMesh.frustumCulled = false;
    this.scene.add(this.routeMesh);
  }

  playerPos(ctx) { return ctx.state.mode === 'drive' ? ctx.state.vehicle.position : ctx.player.position; }

  update(dt, ctx) {
    const pp = this.playerPos(ctx);
    this.distanceM = Math.hypot(this.destPos.x - pp.x, this.destPos.z - pp.z);
    // fade the start pin once you've left it
    this.startBeam.visible = Math.hypot(this.wd.spawn.x - pp.x, this.wd.spawn.z - pp.z) < 60;
    if (this.distanceM < 14 && this.arrived <= 0) {
      this.arrived = 2;
      ctx.addCash(1500);
      ctx.hud.toast('DESTINATION REACHED', '+$1,500 · new destination set');
      // next leg starts from here
      this.pickDestination(this.g.nearest(pp.x, pp.z));
    }
    this.arrived = Math.max(0, this.arrived - dt);
  }

  render(t) {
    for (const beam of [this.destBeam, this.startBeam]) {
      if (!beam.visible) continue;
      beam.rotation.y = t * 1.3;
      beam.userData.ring.scale.setScalar(1 + Math.sin(t * 3) * 0.14);
      beam.userData.beam.material.opacity = 0.26 + Math.sin(t * 4) * 0.08;
    }
  }
}

function buildBeam(color, h = 22, r = 2.0) {
  const g = new THREE.Group();
  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(r, r, h, 20, 1, true),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false }));
  beam.position.y = h / 2; g.add(beam);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(r + 0.2, 0.16, 8, 28),
    new THREE.MeshBasicMaterial({ color }));
  ring.rotation.x = Math.PI / 2; ring.position.y = 0.3; g.add(ring);
  g.userData = { beam, ring, color };
  return g;
}
