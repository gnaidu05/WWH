// On-screen driving/on-foot controls (touch + mouse), feeding the Input layer.
// Driving: a steering wheel (drag to steer) + gas/brake pedals + handbrake.
// On foot: a thumb joystick + run/jump buttons. Enter/exit, map and camera buttons
// are shared. Works alongside the keyboard, so nothing else in the game changes.
export class TouchControls {
  constructor(input) {
    this.input = input;
    this.steer = 0;       // -1..1 current wheel value
    this.mode = 'foot';
    const root = document.createElement('div');
    root.id = 'touch';
    root.innerHTML = `
      <div id="tc-look"></div>
      <div class="tc-drive">
        <div id="wheel"><div id="wheel-img">
          <svg viewBox="0 0 100 100" width="100%" height="100%">
            <circle cx="50" cy="50" r="46" fill="none" stroke="#e8eef7" stroke-width="7" opacity="0.92"/>
            <circle cx="50" cy="50" r="15" fill="#e8eef7" opacity="0.92"/>
            <rect x="46" y="50" width="8" height="34" rx="3" fill="#e8eef7" opacity="0.92"/>
            <rect x="16" y="46" width="34" height="8" rx="3" fill="#e8eef7" opacity="0.92"/>
            <rect x="50" y="46" width="34" height="8" rx="3" fill="#e8eef7" opacity="0.92"/>
          </svg></div></div>
        <div class="tc-pedals">
          <div class="tc-pedal brake" data-hold="brake">⬇<small>BRAKE</small></div>
          <div class="tc-pedal gas" data-hold="gas">⬆<small>GAS</small></div>
        </div>
        <div class="tc-side">
          <div class="tc-btn" data-hold="Space">HAND<br>BRAKE</div>
          <div class="tc-btn" data-press="KeyF">EXIT</div>
        </div>
      </div>
      <div class="tc-foot">
        <div id="stick"><div id="stick-knob"></div></div>
        <div class="tc-side">
          <div class="tc-btn" data-hold="ShiftLeft">RUN</div>
          <div class="tc-btn" data-press="Space">JUMP</div>
          <div class="tc-btn" data-press="KeyF">ENTER</div>
        </div>
      </div>
      <div class="tc-top">
        <div class="tc-btn sm" data-press="KeyM">MAP</div>
      </div>`;
    document.getElementById('app').appendChild(root);
    this.root = root;
    this.wheel = root.querySelector('#wheel');
    this.wheelImg = root.querySelector('#wheel-img');
    this.stick = root.querySelector('#stick');
    this.knob = root.querySelector('#stick-knob');

    this._bindHoldPressButtons(root);
    this._bindWheel();
    this._bindStick();
    this._bindLook(root.querySelector('#tc-look'));
    this.setMode('foot');
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.root.classList.toggle('driving', mode === 'drive');
    // release any held virtual inputs on mode switch
    this.input.setVMove(0, 0);
    this.steer = 0; this.wheelImg.style.transform = 'rotate(0deg)';
    this._gas = this._brake = false;
  }

  _bindHoldPressButtons(root) {
    root.querySelectorAll('[data-hold]').forEach(el => {
      const code = el.dataset.hold;
      const dn = (e) => { e.preventDefault(); el.classList.add('on'); this._setHold(code, true); };
      const up = (e) => { e.preventDefault(); el.classList.remove('on'); this._setHold(code, false); };
      el.addEventListener('pointerdown', dn);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('pointerleave', up);
    });
    root.querySelectorAll('[data-press]').forEach(el => {
      const code = el.dataset.press;
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); el.classList.add('on'); this.input.vPress(code); });
      const up = () => el.classList.remove('on');
      el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('pointerleave', up);
    });
  }

  _setHold(code, on) {
    if (code === 'gas') { this._gas = on; }
    else if (code === 'brake') { this._brake = on; }
    else { on ? this.input.vKeyDown(code) : this.input.vKeyUp(code); }
    this._applyDriveMove();
  }
  _applyDriveMove() {
    if (this.mode !== 'drive') return;
    const y = this._gas ? 1 : (this._brake ? -1 : 0);
    this.input.setVMove(this.steer, y);
  }

  _bindWheel() {
    // Rotary wheel: steer by rotating the finger around the wheel's centre.
    // Accumulating the per-move angle delta means full lock is reachable both
    // ways with a small motion, independent of where the wheel sits on screen.
    let active = null, lastAng = 0;
    const MAXROT = 2.0; // radians of finger rotation for full steering lock
    const ang = (e) => {
      const r = this.wheel.getBoundingClientRect();
      return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
    };
    this.wheel.addEventListener('pointerdown', (e) => {
      e.preventDefault(); active = e.pointerId; lastAng = ang(e);
      this.wheel.setPointerCapture(e.pointerId);
    });
    this.wheel.addEventListener('pointermove', (e) => {
      if (active !== e.pointerId) return;
      const a = ang(e); let d = a - lastAng;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      lastAng = a;
      this.steer = Math.max(-1, Math.min(1, this.steer + d / MAXROT));
      this.wheelImg.style.transform = `rotate(${this.steer * 130}deg)`;
      this._applyDriveMove();
    });
    const end = (e) => {
      if (active !== e.pointerId) return; active = null;
      this.steer = 0; this.wheelImg.style.transform = 'rotate(0deg)'; this._applyDriveMove();
    };
    this.wheel.addEventListener('pointerup', end);
    this.wheel.addEventListener('pointercancel', end);
  }

  _bindStick() {
    let active = null, cx = 0, cy = 0; const R = 48;
    this.stick.addEventListener('pointerdown', (e) => {
      e.preventDefault(); active = e.pointerId;
      const r = this.stick.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2;
      this.stick.setPointerCapture(e.pointerId);
    });
    this.stick.addEventListener('pointermove', (e) => {
      if (active !== e.pointerId) return;
      let dx = e.clientX - cx, dy = e.clientY - cy;
      const d = Math.hypot(dx, dy) || 1; if (d > R) { dx = dx / d * R; dy = dy / d * R; }
      this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      if (this.mode === 'foot') this.input.setVMove(dx / R, -dy / R); // up = forward
    });
    const end = (e) => {
      if (active !== e.pointerId) return; active = null;
      this.knob.style.transform = 'translate(0,0)';
      if (this.mode === 'foot') this.input.setVMove(0, 0);
    };
    this.stick.addEventListener('pointerup', end);
    this.stick.addEventListener('pointercancel', end);
  }

  // drag on empty screen area to rotate the camera (touch devices only;
  // desktop keeps mouse-look via pointer lock)
  _bindLook(el) {
    el.style.pointerEvents = this.input.isTouch ? 'auto' : 'none';
    let id = null, lx = 0, ly = 0;
    el.addEventListener('pointerdown', (e) => { id = e.pointerId; lx = e.clientX; ly = e.clientY; el.setPointerCapture(e.pointerId); });
    el.addEventListener('pointermove', (e) => {
      if (id !== e.pointerId) return;
      this.input.addLook(e.clientX - lx, e.clientY - ly); lx = e.clientX; ly = e.clientY;
    });
    const end = (e) => { if (id === e.pointerId) id = null; };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  }

  // keep controls in sync with drive/foot each frame
  update(state) { this.setMode(state.mode); }
}
