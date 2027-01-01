import * as THREE from 'three';
import { initPhysics } from './physics.js';
import { Input } from './input.js';
import { buildOSMWorld } from './osmworld.js';
import { buildGridWorld } from './gridworld.js';
import { Player } from './player.js';
import { loadCharacterModel, setCharacterFocus } from './character.js';
import { Vehicle, loadVehicleModels } from './vehicles.js';
import { ChaseCamera } from './camera.js';
import { TouchControls } from './touch.js';
import { Rain } from './rain.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { TrafficSystem } from './traffic.js';
import { PedSystem } from './peds.js';
import { WantedSystem } from './wanted.js';
import { HUD } from './hud.js';
import { MissionSystem } from './missions.js';
import { NavSystem } from './nav.js';
import { SaveSystem } from './save.js';

const loadingMsg = document.getElementById('loading-msg');
const setMsg = (m) => { if (loadingMsg) loadingMsg.textContent = m; };

async function boot() {
  setMsg('Starting physics…');
  const { RAPIER, world } = await initPhysics();

  // ---- renderer / scene / camera ----
  const canvas = document.getElementById('scene');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.6));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.5;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 500);

  // image-based lighting from a real CC0 sky (Poly Haven) — gives paint/metal
  // true reflections and a photographic sky. Loads async; a gradient sky shows
  // until it arrives.
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  new RGBELoader().load(import.meta.env.BASE_URL + 'hdr/sky.hdr', (hdr) => {
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    scene.environment = pmrem.fromEquirectangular(hdr).texture;
    scene.background = hdr;
    scene.backgroundBlurriness = 0.0;
    scene.environmentIntensity = 0.4;
  });

  // post-processing: subtle bloom + tone mapping
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.28, 0.6, 0.9);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    composer.setSize(window.innerWidth, window.innerHeight);
  });

  setMsg('Building city district…');
  setMsg('Building city…');
  const worldData = await buildGridWorld(scene, RAPIER, world);
  setMsg('Loading vehicles…');
  await loadVehicleModels();
  await loadCharacterModel();
  const input = new Input(canvas);
  const touchControls = new TouchControls(input);
  const chase = new ChaseCamera(camera, worldData.buildingBoxes);
  const rain = new Rain(scene);

  // ---- entities ----
  const player = new Player(RAPIER, world, scene, worldData.spawn);

  // Park vehicles on real road nodes near the Punawale spawn, aligned to the road.
  const g0 = worldData.graph;
  const startNode = g0.nodes[g0.nearest(worldData.spawn.x, worldData.spawn.z)];
  const nearNodes = [];
  { const seen = new Set([startNode.index]); const q = [startNode];
    while (q.length && nearNodes.length < 4) { const n = q.shift();
      for (const ni of n.neighbors) { if (!seen.has(ni)) { seen.add(ni); const nn = g0.nodes[ni]; nearNodes.push(nn); q.push(nn); } } } }
  const roadHeading = (n) => { const nb = g0.nodes[n.neighbors[0]]; return nb ? Math.atan2(-(nb.x - n.x), -(nb.z - n.z)) : 0; };
  const vSpots = [nearNodes[0] || startNode, nearNodes[1] || startNode, nearNodes[2] || startNode];
  const vehicles = [
    new Vehicle(RAPIER, world, scene, 'dart', { x: vSpots[0].x, z: vSpots[0].z }, roadHeading(vSpots[0])),
    new Vehicle(RAPIER, world, scene, 'hauler', { x: vSpots[1].x, z: vSpots[1].z }, roadHeading(vSpots[1])),
    new Vehicle(RAPIER, world, scene, 'dart', { x: vSpots[2].x, z: vSpots[2].z }, roadHeading(vSpots[2])),
  ];

  setMsg('Spawning traffic & pedestrians…');
  const traffic = new TrafficSystem(RAPIER, world, scene, worldData);
  const peds = new PedSystem(RAPIER, world, scene, worldData);
  const wanted = new WantedSystem(RAPIER, world, scene, worldData);
  const hud = new HUD(worldData);
  const missions = new MissionSystem(scene, worldData);
  const nav = new NavSystem(scene, worldData);
  const save = new SaveSystem();

  // ---- game state ----
  const state = {
    mode: 'foot',          // 'foot' | 'drive'
    vehicle: null,         // current Vehicle
    health: 100,
    cash: 0,
    paused: false,
    mapOpen: false,
    time: 0,
  };

  const ctx = {
    RAPIER, world, scene, camera, renderer, input, chase,
    player, vehicles, worldData, traffic, peds, wanted, hud, missions, nav, save, state,
    enterVehicle, exitVehicle, addCash, damage, respawnPlayer, findNearestVehicle,
  };

  function addCash(n) { state.cash += n; }
  function damage(n) {
    state.health = Math.max(0, state.health - n);
    if (state.health <= 0) respawnPlayer();
  }
  function respawnPlayer() {
    // wasted -> respawn at spawn, drop wanted, keep cash
    if (state.mode === 'drive') exitVehicle(true);
    state.health = 100;
    wanted.clear();
    hud.toast('WASTED', 'You woke up back downtown');
    player.teleport(worldData.spawn.x, worldData.spawn.z, 2);
  }

  function findNearestVehicle(maxDist = 3.2) {
    const p = player.position; let best = null, bd = maxDist;
    for (const v of vehicles) {
      if (v.occupied) continue;
      const d = Math.hypot(v.position.x - p.x, v.position.z - p.z);
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }

  function enterVehicle(v) {
    state.mode = 'drive';
    state.vehicle = v;
    v.occupied = true;
    player.setEnabled(false);
    chase.yaw = v.heading + Math.PI;
  }
  function exitVehicle(silent) {
    const v = state.vehicle;
    if (!v) return;
    v.occupied = false;
    v.idle();
    // place player beside the driver door
    const h = v.heading;
    const side = new THREE.Vector3(Math.cos(h), 0, -Math.sin(h)); // vehicle's left
    const p = v.position;
    let ex = p.x + side.x * 2.2, ez = p.z + side.z * 2.2;
    if (!worldData.isClear(ex, ez, 0.6)) { ex = p.x - side.x * 2.2; ez = p.z - side.z * 2.2; }
    player.setEnabled(true);
    player.teleport(ex, ez, v.position.y + 1);
    state.mode = 'foot';
    state.vehicle = null;
  }

  // Try to resume from save
  const resumed = save.load(ctx);
  if (resumed) hud.toast('CHECKPOINT', 'Session resumed');

  missions.init(ctx);
  nav.init(ctx);

  // ---- fixed-step loop ----
  const FIXED = 1 / 60;
  let acc = 0;
  let last = 0;
  let fpsAcc = 0, fpsFrames = 0, fps = 60;
  world.timestep = FIXED;

  // hide loading
  const loadingEl = document.getElementById('loading');
  loadingEl.classList.add('hidden');
  setTimeout(() => loadingEl.remove(), 700);
  input.requestLock();

  function frame(nowMs) {
    requestAnimationFrame(frame);
    const now = nowMs / 1000;
    let dt = last ? now - last : FIXED;
    last = now;
    dt = Math.min(dt, 0.1);
    state.time += dt;

    const _cpu0 = performance.now();
    input.beginFrame();
    touchControls.update(state);

    // map toggle (M); Esc closes the map first, otherwise pauses
    if (input.justPressed('KeyM')) { state.mapOpen = !state.mapOpen; hud.setMapOpen(state.mapOpen); }
    if (input.justPressed('KeyP') || input.justPressed('Escape')) {
      if (state.mapOpen && input.justPressed('Escape')) { state.mapOpen = false; hud.setMapOpen(false); }
      else { state.paused = !state.paused; hud.setPaused(state.paused); }
    }

    if (!state.paused && !state.mapOpen) {
      // --- input-driven control ---
      handleInteract();
      const camYaw = updateControlAndCamera(dt);

      // --- fixed physics steps ---
      acc += dt;
      let steps = 0;
      while (acc >= FIXED && steps < 5) {
        stepControls(FIXED);
        traffic.update(FIXED, ctx);
        peds.update(FIXED, ctx);
        wanted.update(FIXED, ctx);
        // Vehicle controllers raycast + apply forces to their chassis, which
        // world.step() then integrates — so updateVehicle must run first.
        for (const v of vehicles) v.step(FIXED);
        world.step();
        acc -= FIXED; steps++;
      }

      // --- post-physics gameplay ---
      missions.update(dt, ctx);
      nav.update(dt, ctx);
      wanted.postStep(dt, ctx);

      // crash damage: a big single-frame speed drop means a real impact
      if (state.mode === 'drive') {
        const sp = state.vehicle.speedAbs;
        if (state._lastVS !== undefined) {
          const drop = state._lastVS - sp;
          if (drop > 9) damage(Math.min(35, (drop - 9) * 3));
        }
        state._lastVS = sp;
      } else state._lastVS = undefined;

      // slow health regen once you're clean
      if (wanted.level === 0 && state.health < 100) state.health = Math.min(100, state.health + 6 * dt);
    }

    // --- render sync ---
    const focus = state.mode === 'drive' ? state.vehicle.position : player.position;
    worldData.sunFollow(focus.x, focus.z);
    setCharacterFocus(focus);
    rain.update(dt, camera);
    player.render(state.time);
    for (const v of vehicles) v.render();
    traffic.render();
    peds.render(dt);
    wanted.render();
    missions.render(state.time);
    nav.render(state.time);

    // fps
    fpsFrames++; fpsAcc += dt;
    if (fpsAcc >= 0.5) {
      fps = fpsFrames / fpsAcc; fpsFrames = 0; fpsAcc = 0;
      maybeAdaptQuality(fps);
    }

    hud.update(ctx, fps);
    window.__fps = Math.round(fps);
    // CPU (simulation + gameplay + hud) cost, excluding GPU render. Smoothed.
    const _cpu = performance.now() - _cpu0;
    window.__cpuMs = (window.__cpuMs || _cpu) * 0.9 + _cpu * 0.1;
    composer.render();
    if (state.mapOpen) hud.drawFullMap(ctx);
    input.endFrame();

    // autosave every ~20s
    if (Math.floor(state.time / 20) !== frame._lastSave) {
      frame._lastSave = Math.floor(state.time / 20);
      if (frame._lastSave > 0) save.save(ctx);
    }
  }
  frame._lastSave = 0;

  // If sustained framerate is low on weaker hardware, step quality down once.
  let _qualityTier = 0, _lowStreak = 0;
  function maybeAdaptQuality(currentFps) {
    if (window.__ready !== true) return;
    if (currentFps < 45) _lowStreak++; else _lowStreak = 0;
    if (_lowStreak >= 4 && _qualityTier < 2) {
      _qualityTier++;
      if (_qualityTier === 1) {
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.0));
        sunLower();
      } else {
        renderer.shadowMap.enabled = false;
        scene.traverse(o => { if (o.isMesh) o.castShadow = false; });
        renderer.shadowMap.needsUpdate = true;
      }
      _lowStreak = 0;
    }
  }
  function sunLower() {
    // shrink shadow map resolution
    const sun = scene.children.find(c => c.isDirectionalLight);
    if (sun && sun.shadow) { sun.shadow.mapSize.set(1024, 1024); sun.shadow.map?.dispose(); sun.shadow.map = null; }
  }

  function handleInteract() {
    if (input.justPressed('KeyF')) {
      if (state.mode === 'foot') {
        const v = findNearestVehicle();
        if (v) enterVehicle(v);
      } else {
        exitVehicle();
      }
    }
  }

  let _throttle = 0, _steer = 0, _hand = false;
  function updateControlAndCamera(dt) {
    chase.addMouse(input.mouseDX, input.mouseDY);
    if (state.mode === 'foot') {
      const yaw = chase.updateFoot(player.chest, dt);
      return yaw;
    } else {
      const v = state.vehicle;
      chase.updateVehicle(v.position, v.heading, v.speedMS, dt);
      return chase.yaw;
    }
  }

  function stepControls(fdt) {
    if (state.mode === 'foot') {
      player.update(fdt, input, chase.yaw);
    } else {
      const v = state.vehicle;
      const mv = input.moveAxis();
      const throttle = mv.y;             // W/S
      const steer = -mv.x;               // A/D  (A = left)
      const hand = input.down('Space');
      v.control(fdt, throttle, steer, hand);
    }
  }

  frame(0);

  // expose for verifier/debug
  window.__game = ctx;
  window.__ready = true;
}

boot().catch((e) => {
  console.error(e);
  setMsg('Boot error: ' + (e?.message || e));
  window.__bootError = String(e?.stack || e);
});
