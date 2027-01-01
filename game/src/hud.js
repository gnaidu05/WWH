// DOM + canvas HUD: minimap, health bar, wanted stars, cash, speedometer,
// mission objective panel, toasts, and interaction prompt.
export class HUD {
  constructor(worldData) {
    this.wd = worldData;
    const root = document.getElementById('hud');
    root.innerHTML = `
      <div id="minimap-wrap"><canvas id="minimap" width="190" height="190"></canvas></div>
      <div id="street"></div>
      <div class="hud-tr">
        <div id="wanted-wrap"><span class="stars" id="stars"></span></div>
        <div id="cash">$0</div>
      </div>
      <div class="hud-bl" style="left: 220px; bottom: 16px;">
        <div class="label">Health</div>
        <div class="bar" id="hpbar"><i style="width:100%"></i></div>
      </div>
      <div class="hud-br">
        <div id="speedo">0<small>km/h</small></div>
        <div id="gearline"></div>
      </div>
      <div class="hud-tl"><div id="objective" class="hidden">
        <div class="obj-title">Objective</div><div class="obj-body"></div></div></div>
      <div id="mtimer" class="hidden"><span class="mt-label">TIME</span><span class="mt-val">0:00</span></div>
      <div id="nav"><span class="nav-arrow">▲</span><span class="nav-d"><b>DESTINATION</b><span class="nav-dist">—</span></span></div>
      <div id="toast"></div>
      <div id="prompt"></div>
      <div id="controls"></div>
      <div id="attrib">Punawale, Pune · Map data © OpenStreetMap contributors (ODbL)</div>
      <div class="pausewrap hidden" id="pausewrap"><div class="pausecard">
        <h2>PAUSED</h2><p>Press P or Esc to resume · progress autosaves</p></div></div>
      <div id="fullmap-wrap" class="hidden">
        <canvas id="fullmap"></canvas>
        <div id="fullmap-bar"><b>PUNAWALE, PUNE</b><span id="fullmap-street"></span>
          <span class="fm-hint">scroll to zoom · M or Esc to close</span></div>
      </div>
    `;
    this.mm = document.getElementById('minimap');
    this.ctx2d = this.mm.getContext('2d');
    this.starsEl = document.getElementById('stars');
    this.cashEl = document.getElementById('cash');
    this.hpbar = document.getElementById('hpbar');
    this.speedo = document.getElementById('speedo');
    this.gearline = document.getElementById('gearline');
    this.objective = document.getElementById('objective');
    this.objBody = this.objective.querySelector('.obj-body');
    this.objTitle = this.objective.querySelector('.obj-title');
    this.toastEl = document.getElementById('toast');
    this.promptEl = document.getElementById('prompt');
    this.pauseEl = document.getElementById('pausewrap');
    this.controlsEl = document.getElementById('controls');
    this.mtimer = document.getElementById('mtimer');
    this.navEl = document.getElementById('nav');
    this.navArrow = this.navEl.querySelector('.nav-arrow');
    this.navDist = this.navEl.querySelector('.nav-dist');
    this.streetEl = document.getElementById('street');
    this._streetT = 0;
    // full map overlay
    this.fullWrap = document.getElementById('fullmap-wrap');
    this.fullCanvas = document.getElementById('fullmap');
    this.fullCtx = this.fullCanvas.getContext('2d');
    this.fullStreet = document.getElementById('fullmap-street');
    this.mapSpanM = 500; // metres shown across the full map
    this.mapOpen = false;
    this.fullCanvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.mapSpanM = Math.max(160, Math.min(2200, this.mapSpanM * (e.deltaY > 0 ? 1.15 : 0.87)));
    }, { passive: false });
    this.mtimerVal = this.mtimer.querySelector('.mt-val');
    this._toastT = 0;
    this._lastLevel = -1;
    this._lastMode = null;
  }

  toast(title, sub = '', ms = 1400) {
    this.toastEl.innerHTML = `${title}${sub ? `<span class="sub">${sub}</span>` : ''}`;
    this.toastEl.classList.add('show');
    this._toastT = performance.now() + ms;
  }
  setObjective(title, body) {
    if (!body) { this.objective.classList.add('hidden'); return; }
    this.objective.classList.remove('hidden');
    this.objTitle.textContent = title || 'Objective';
    this.objBody.textContent = body;
  }
  setPrompt(text) {
    if (!text) { this.promptEl.classList.remove('show'); return; }
    this.promptEl.innerHTML = text;
    this.promptEl.classList.add('show');
  }
  setPaused(on) { this.pauseEl.classList.toggle('hidden', !on); }

  update(ctx, fps) {
    const st = ctx.state;
    // stars
    if (ctx.wanted.level !== this._lastLevel) {
      let s = '';
      for (let i = 0; i < 5; i++) s += `<span class="${i < ctx.wanted.level ? 'star-on' : 'star-off'}">★</span>`;
      this.starsEl.innerHTML = s;
      this._lastLevel = ctx.wanted.level;
    }
    // cash + hp
    this.cashEl.textContent = '$' + st.cash.toLocaleString();
    const hp = Math.max(0, Math.round(st.health));
    this.hpbar.firstElementChild.style.width = hp + '%';
    this.hpbar.classList.toggle('low', hp <= 30);
    // speed
    if (st.mode === 'drive') {
      const kmh = Math.round(Math.abs(st.vehicle.speedKmh));
      this.speedo.innerHTML = `${kmh}<small>km/h</small>`;
      this.gearline.textContent = st.vehicle.type.name + (Math.abs(fps) ? `  ·  ${Math.round(fps)} fps` : '');
    } else {
      this.speedo.innerHTML = `${Math.round(ctx.player.speed2d * 3.6)}<small>km/h</small>`;
      this.gearline.textContent = `On foot  ·  ${Math.round(fps)} fps`;
    }
    // prompt for enter/exit
    if (st.mode === 'foot' && ctx.findNearestVehicle()) this.setPrompt('<b>F</b> — Get in vehicle');
    else if (st.mode === 'drive') this.setPrompt('<b>F</b> — Get out');
    else this.setPrompt('');

    // mode-aware on-screen controls
    if (st.mode !== this._lastMode) {
      this._lastMode = st.mode;
      this.controlsEl.innerHTML = st.mode === 'drive'
        ? `<span class="ck">Driving</span> <b>W</b> accelerate · <b>S</b> brake / reverse · <b>A</b>/<b>D</b> steer · <b>Space</b> handbrake · <b>F</b> exit car · <b>M</b> map`
        : `<span class="ck">On foot</span> <b>W A S D</b> move · <b>Shift</b> run · <b>Space</b> jump · <b>F</b> get in vehicle · <b>M</b> map`;
    }

    // prominent mission timer
    const tleft = ctx.missions.activeTimer();
    if (tleft == null) { this.mtimer.classList.add('hidden'); }
    else {
      this.mtimer.classList.remove('hidden');
      const m = Math.floor(tleft / 60), s = Math.floor(tleft % 60);
      this.mtimerVal.textContent = `${m}:${s.toString().padStart(2, '0')}`;
      this.mtimer.classList.toggle('low', tleft <= 15);
    }

    // navigation readout: distance + arrow pointing to the destination
    if (ctx.nav && ctx.nav.destNode != null) {
      const pp = st.mode === 'drive' ? st.vehicle.position : ctx.player.position;
      const d = ctx.nav.distanceM;
      this.navDist.textContent = d >= 1000 ? (d / 1000).toFixed(1) + ' km' : Math.round(d) + ' m';
      const heading = st.mode === 'drive' ? st.vehicle.heading : ctx.player.heading;
      const bearing = Math.atan2(ctx.nav.destPos.x - pp.x, ctx.nav.destPos.z - pp.z);
      this.navArrow.style.transform = `rotate(${(bearing - heading) * 180 / Math.PI}deg)`;
    }

    // current street name (nearest named road), throttled
    if (performance.now() > this._streetT) {
      this._streetT = performance.now() + 300;
      const pp = st.mode === 'drive' ? st.vehicle.position : ctx.player.position;
      const nm = this.nearestStreet(ctx, pp.x, pp.z);
      if (nm !== this._streetName) {
        this._streetName = nm;
        this.streetEl.textContent = nm || '';
        this.streetEl.style.opacity = nm ? '1' : '0';
      }
    }

    // toast timeout
    if (this._toastT && performance.now() > this._toastT) { this.toastEl.classList.remove('show'); this._toastT = 0; }

    this.drawMinimap(ctx);
  }

  setMapOpen(on) {
    this.mapOpen = on;
    this.fullWrap.classList.toggle('hidden', !on);
    if (on) { this.fullCanvas.width = window.innerWidth; this.fullCanvas.height = window.innerHeight; }
  }

  // Full-screen top-down map (roads, footprints, water, parks, landmarks, route).
  drawFullMap(ctx) {
    if (!this.mapOpen) return;
    const cv = this.fullCanvas;
    if (cv.width !== window.innerWidth || cv.height !== window.innerHeight) { cv.width = window.innerWidth; cv.height = window.innerHeight; }
    const c = this.fullCtx, W = cv.width, H = cv.height, wd = ctx.worldData;
    const pp = ctx.state.mode === 'drive' ? ctx.state.vehicle.position : ctx.player.position;
    const scale = Math.min(W, H) / this.mapSpanM;
    const tx = (x) => W / 2 + (x - pp.x) * scale, tz = (z) => H / 2 + (z - pp.z) * scale;
    const poly = (pts, close) => { c.beginPath(); for (let i = 0; i < pts.length; i++) { const X = tx(pts[i][0]), Y = tz(pts[i][1]); i ? c.lineTo(X, Y) : c.moveTo(X, Y); } if (close) c.closePath(); };
    const vis = (x, z, pad = 40) => { const X = tx(x), Y = tz(z); return X > -pad && X < W + pad && Y > -pad && Y < H + pad; };

    c.fillStyle = '#e9eae3'; c.fillRect(0, 0, W, H);
    // parks + water
    for (const a of wd.areas) { poly(a.poly, true); c.fillStyle = a.k === 'water' ? '#a7d2ea' : '#cde2b4'; c.fill(); }
    // roads: grey casing then white fill
    c.lineJoin = c.lineCap = 'round';
    for (let pass = 0; pass < 2; pass++) for (const r of wd.roads) {
      if (r.p.length < 2) continue;
      c.lineWidth = Math.max(1.5, r.w * scale) + (pass === 0 ? 3 : 0);
      c.strokeStyle = pass === 0 ? '#bdbdb4' : '#ffffff';
      poly(r.p, false); c.stroke();
    }
    // building footprints
    c.fillStyle = '#d7d3c7'; c.strokeStyle = '#b3afa2'; c.lineWidth = 1;
    for (const b of wd.buildings) { if (!vis(b.poly[0][0], b.poly[0][1], 80)) continue; poly(b.poly, true); c.fill(); if (scale > 0.25) c.stroke(); }
    // major named streets
    c.font = '600 13px -apple-system, "Segoe UI", Roboto, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    const seen = new Set();
    for (const r of wd.roads) {
      if (!r.nm || r.w < 6 || seen.has(r.nm)) continue;
      const mid = r.p[(r.p.length / 2) | 0]; if (!vis(mid[0], mid[1], 0)) continue;
      seen.add(r.nm); const X = tx(mid[0]), Y = tz(mid[1]);
      const w = c.measureText(r.nm).width;
      c.fillStyle = 'rgba(255,255,255,0.82)'; c.fillRect(X - w / 2 - 4, Y - 9, w + 8, 18);
      c.fillStyle = '#3a3a33'; c.fillText(r.nm, X, Y + 1);
    }
    // landmarks
    c.textAlign = 'left';
    for (const po of wd.pois) {
      if (!vis(po.x, po.z, 10)) continue; const X = tx(po.x), Y = tz(po.z);
      c.fillStyle = '#e0603a'; c.beginPath(); c.arc(X, Y, 4.5, 0, 6.2832); c.fill();
      c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.stroke();
      c.fillStyle = '#2a2a24'; c.font = '600 12px sans-serif'; c.fillText(po.nm, X + 8, Y);
    }
    // route + destination
    if (ctx.nav) {
      if (ctx.nav.route && ctx.nav.route.length > 1) {
        c.strokeStyle = '#189e84'; c.lineWidth = 4; c.beginPath();
        ctx.nav.route.forEach((pt, i) => { const X = tx(pt.x), Y = tz(pt.z); i ? c.lineTo(X, Y) : c.moveTo(X, Y); }); c.stroke();
      }
      const dx = tx(ctx.nav.destPos.x), dy = tz(ctx.nav.destPos.z);
      c.fillStyle = '#189e84'; c.beginPath(); c.arc(dx, dy, 7, 0, 6.2832); c.fill(); c.strokeStyle = '#fff'; c.lineWidth = 2; c.stroke();
    }
    // player marker
    const heading = ctx.state.mode === 'drive' ? ctx.state.vehicle.heading : ctx.player.heading;
    c.save(); c.translate(W / 2, H / 2); c.rotate(-heading);
    c.fillStyle = '#2f6bff'; c.beginPath(); c.moveTo(0, -12); c.lineTo(8, 9); c.lineTo(0, 4); c.lineTo(-8, 9); c.closePath(); c.fill();
    c.strokeStyle = '#fff'; c.lineWidth = 2; c.stroke(); c.restore();
    this.fullStreet.textContent = this._streetName ? ' · ' + this._streetName : '';
  }

  // Nearest named road to (x,z), within ~22m; '' if none.
  nearestStreet(ctx, x, z) {
    let best = '', bd = 22 * 22;
    for (const r of (ctx.worldData.roads || [])) {
      if (!r.nm) continue;
      const p = r.p;
      for (let i = 0; i < p.length - 1; i++) {
        const d = segDist2(x, z, p[i][0], p[i][1], p[i + 1][0], p[i + 1][1]);
        if (d < bd) { bd = d; best = r.nm; }
      }
    }
    return best;
  }

  drawMinimap(ctx) {
    const c = this.ctx2d, W = 190, H = 190;
    const viewM = 360;            // metres of map shown across the minimap
    const scale = W / viewM;
    const pp = ctx.state.mode === 'drive' ? ctx.state.vehicle.position : ctx.player.position;
    const toMap = (x, z) => ({ mx: W / 2 + (x - pp.x) * scale, my: H / 2 + (z - pp.z) * scale });

    c.clearRect(0, 0, W, H);
    c.fillStyle = '#0a1424'; c.fillRect(0, 0, W, H);

    // real road network from the OSM data (only segments near the player)
    const roads = ctx.worldData.roads || [];
    c.strokeStyle = '#33507a'; c.lineJoin = 'round'; c.lineCap = 'round';
    const R = viewM * 0.65;
    for (const r of roads) {
      const pts = r.p;
      c.lineWidth = Math.max(1, r.w * scale * 0.8);
      let drawing = false;
      c.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const [x, z] = pts[i];
        if (Math.abs(x - pp.x) > R || Math.abs(z - pp.z) > R) { drawing = false; continue; }
        const m = toMap(x, z);
        if (!drawing) { c.moveTo(m.mx, m.my); drawing = true; } else c.lineTo(m.mx, m.my);
      }
      c.stroke();
    }

    // navigation route (bright cyan) + destination marker
    if (ctx.nav && ctx.nav.route && ctx.nav.route.length > 1) {
      c.strokeStyle = '#2fe8c8'; c.lineWidth = 3; c.beginPath();
      ctx.nav.route.forEach((pt, i) => { const m = toMap(pt.x, pt.z); i ? c.lineTo(m.mx, m.my) : c.moveTo(m.mx, m.my); });
      c.stroke();
      const dm = toMap(ctx.nav.destPos.x, ctx.nav.destPos.z);
      c.fillStyle = '#2fe8c8'; c.beginPath(); c.arc(dm.mx, dm.my, 5, 0, Math.PI * 2); c.fill();
      c.strokeStyle = '#0a1424'; c.lineWidth = 1.5; c.stroke();
    }

    // landmark POIs (small amber squares)
    const R2 = viewM * 0.6;
    c.fillStyle = '#ffcf6b';
    for (const po of (ctx.worldData.pois || [])) {
      if (Math.abs(po.x - pp.x) > R2 || Math.abs(po.z - pp.z) > R2) continue;
      const { mx, my } = toMap(po.x, po.z);
      c.fillRect(mx - 2, my - 2, 4, 4);
    }

    // mission markers
    for (const m of ctx.missions.markers()) {
      const { mx, my } = toMap(m.x, m.z);
      c.fillStyle = m.color || '#ffd166';
      c.beginPath(); c.arc(mx, my, 4, 0, Math.PI * 2); c.fill();
    }
    // police blips
    c.fillStyle = '#5b8bff';
    for (const p of ctx.wanted.police) {
      const { mx, my } = toMap(p.pos.x, p.pos.z);
      c.beginPath(); c.arc(mx, my, 3, 0, Math.PI * 2); c.fill();
    }
    // player arrow
    const heading = ctx.state.mode === 'drive' ? ctx.state.vehicle.heading : ctx.player.heading;
    c.save();
    c.translate(W / 2, H / 2);
    c.rotate(-heading);
    c.fillStyle = '#7bffb0';
    c.beginPath(); c.moveTo(0, -6); c.lineTo(4, 5); c.lineTo(-4, 5); c.closePath(); c.fill();
    c.restore();

    // frame ring
    c.strokeStyle = 'rgba(255,255,255,.12)'; c.lineWidth = 2;
    c.strokeRect(1, 1, W - 2, H - 2);
  }
}

// Squared distance from point (px,pz) to segment (ax,az)-(bx,bz).
function segDist2(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az; const l2 = dx * dx + dz * dz || 1;
  let t = ((px - ax) * dx + (pz - az) * dz) / l2; t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx, cz = az + t * dz;
  return (px - cx) ** 2 + (pz - cz) ** 2;
}
