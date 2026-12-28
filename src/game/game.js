// Game controller: rendering, input, local movement prediction, network events,
// camera, cinematic mode, physics, occlusion culling, and HUD updates.
import * as THREE from 'three';
import {
  GAME,
  WEAPONS,
  ARENA,
  groundHeight,
  resolvePlayerCollisions,
  forwardOf,
  rightOf,
  clamp,
  classAttackTiming,
  classAttackStamina,
  classHitStop,
  classImpactPower,
  classRunSpeed,
  classMaxHealth,
  classMaxStamina,
} from '../shared/config.js';
import { buildTextureLibrary } from '../gfx/textures.js';
import { buildArena } from '../gfx/arenaBuilder.js';
import { createPostFX } from '../gfx/postfx.js';
import { buildWeaponMaterials } from '../gfx/weapons.js';
import { createCharacterFactory } from '../character/rig.js';
import { DecalSystem } from '../fx/decals.js';
import { ParticleFX } from '../fx/particles.js';
import { PhysicsWorld } from '../physics/world.js';
import { OcclusionCuller } from '../core/occlusion.js';
import { detectQuality } from '../core/quality.js';
import { PlayerView } from './playerView.js';
import { cameraViewMethods, aimFallback } from './cameraView.js';

const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
// Scratch objects reused every frame (single Game instance per page).
const _fwd = { x: 0, z: 0 };
const _right = { x: 0, z: 0 };

function steerCurve(v) {
  const a = Math.abs(v);
  if (a <= 0.06) return 0;
  const t = (a - 0.06) / 0.94;
  return Math.sign(v) * t * t * (3 - 2 * t);
}
const LOOK_SENS = 0.0024;
const PITCH_MIN = 0.04;
const PITCH_MAX = 1.05;
const STEER_YAW_RATE = 2.5;
const STEER_PITCH_RATE = 1.15;
// Movement speed multipliers while parrying, stunned or in hit-stun.
const PARRY_MOVE_MULT = 0.5;
const STUN_MOVE_MULT = 0.45;
const HIT_MOVE_MULT = 1.6;

export class Game {
  constructor(canvas, ui) {
    this.canvas = canvas;
    this.ui = ui || {};
    this.net = null;
    this.views = new Map();
    this.snapshot = null;
    this.phase = 'menu';
    this.roomCode = null;
    this.controlsEnabled = false;
    this.sessionActive = false;
    this.showStats = false;
    this.manualCinematic = false;
    this.cinematicActive = false;
    this.forceRespawn = false;
    this.serverOffset = 0;
    this.serverOffsetInit = false;
    this.localAttackInfo = null;

    this.local = {
      id: null,
      x: 0,
      z: 0,
      rot: 0,
      vx: 0,
      vz: 0,
      camYaw: 0,
      camPitch: 0.36,
      camDist: 7.9,
      aim: 0,
      alive: false,
      blocking: false,
      hp: 100,
      stamina: 100,
      respawnIn: 0,
      seq: 0,
      dodgeActiveUntil: 0,
      dodgeReadyAt: 0,
      dodgeDirX: 0,
      dodgeDirZ: 1,
      dodging: false,
      shake: 0,
      kickPitch: 0,
      kickRoll: 0,
      knockX: 0,
      knockZ: 0,
      knockUntil: 0,
    };
    this.keys = new Set();
    this.pointerLocked = false;
    this.lockFailed = false;
    this.lockEverWorked = false;
    this.controlsAllowed = false;
    this.paused = false;
    this._autoLockTried = false;
    this._ignoreUnlock = false;
    this.touch = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    this.pointer = { x: 0, y: 0, seen: false, lastMoveAt: -1e9 };
    this.crosshairEl = null;
    this._crosshairKey = '';
    this.lastStateAt = 0;
    this.lastHudAt = 0;
    this.lastStatsAt = 0;
    this.hudDirty = true;
    this.time = 0;
    this.lastFrame = 0;
    this.reducedMotion = false;
    this.qualityInfo = null;
    this.tier = 'high';
    this.minPixelRatio = 0.5;
    this.maxPixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    this.pixelRatio = this.maxPixelRatio;
    this.stats = {
      fps: 60,
      ms: 16,
      calls: 0,
      triangles: 0,
      occluded: 0,
      pixelRatio: this.pixelRatio,
      views: 0,
      bodies: 0,
      drops: 0,
      tier: 'high',
    };
    this._tmpV = new THREE.Vector3();
    this._tmpV2 = new THREE.Vector3();
    this._tmpV3 = new THREE.Vector3();
    // Reused per-frame scratch objects, so the frame loop allocates no objects.
    this._colOut = { x: 0, z: 0 };
    this._dirOut = { dx: 0, dz: 0, hasInput: false, ix: 0, iz: 0 };
    this._moveCtx = { x: 0, z: 0, rot: 0, vx: 0, vz: 0, aim: 0, dodging: false };
    this._pushList = [];
    this._camInfo = { focus: 0, cinematic: false };
    // Frame-time ring buffer for the FPS readout and adaptive resolution.
    this._ft = new Float32Array(60);
    this._ftN = 0;
    this._ftI = 0;
    this._ftSum = 0;
    // Occlusion state: true once at least one cull ran in the current session.
    this._occlusionActive = false;
    this._hudState = null;
    // Reused by onSnapshot so a 20 Hz snapshot allocates no Set or key array.
    this._present = new Set();
    this._gone = [];
    // Host id from the last snapshot, to notice a host handover mid-round.
    this.snapshotHostId = null;
  }

  async init() {
    const canvas = this.canvas;
    // Respect the system reduced-motion setting: the ragdoll still falls, with less throw and spin.
    this.reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    // Pick a render tier before any material is compiled.
    this.qualityInfo = detectQuality(renderer);
    this.tier = this.qualityInfo.tier;
    const low = this.tier === 'low';
    const dpr = window.devicePixelRatio || 1;
    // Low tier (phones, weak GPUs): render at 0.5x and cap at 0.8x. High tier
    // caps at 1.2x. The adaptive scale in _updateStats can lower either further.
    this.minPixelRatio = low ? 0.3 : 0.6;
    this.maxPixelRatio = low ? Math.min(dpr, 0.8) : Math.min(dpr, 1.4);
    this.basePixelRatio = low ? Math.min(this.maxPixelRatio, 0.5) : Math.min(this.maxPixelRatio, 1.2);
    this.renderScale = 1;
    this.pixelRatio = this.basePixelRatio;
    this.stats.tier = this.tier;
    this.stats.pixelRatio = this.pixelRatio;
    renderer.setPixelRatio(this.pixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = low ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.info.autoReset = false;
    this.renderer = renderer;

    const scene = new THREE.Scene();
    this.scene = scene;
    const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.08, 190);
    camera.position.set(0, 8, 13);
    this.camera = camera;

    // Textures are generated procedurally; give the loading screen a chance to paint.
    await new Promise((r) => setTimeout(r, 30));
    this.lib = await buildTextureLibrary(renderer);
    this.arena = buildArena(scene, renderer, camera, this.lib, { tier: this.tier });
    this.post = createPostFX(renderer, scene, camera, { tier: this.tier });
    this.weaponMats = buildWeaponMaterials(this.lib, this.arena.csm, low);
    this.charFactory = createCharacterFactory({ csm: this.arena.csm, weaponMats: this.weaponMats, lite: low });
    // Load the rigged fighter models before any player enters the scene. If a model
    // fails, the factory falls back to a simple stand-in fighter.
    await this.charFactory.preload();
    this.decals = new DecalSystem(scene, this.lib.decals);
    this.particles = new ParticleFX(scene);
    this.physics = new PhysicsWorld({
      scene,
      arena: this.arena,
      lib: this.lib,
      csm: this.arena.csm,
      weaponMats: this.weaponMats,
    });
    this.occlusion = new OcclusionCuller();

    this._bindInput();
    window.addEventListener('resize', () => this.resize());
    this.resize();

    this.lastFrame = performance.now();
    this.lastHudAt = 0;
    this.lastStatsAt = 0;
    renderer.setAnimationLoop((t) => this._loop(t));
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.post.setSize(w, h, this.pixelRatio);
    this.arena.resize();
  }

  // -----------------------------------------------------------------------
  // Input
  // -----------------------------------------------------------------------

  _bindInput() {
    this._bindKeyboard();
    this._bindPointer();
    this._bindPointerLock();
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => this._onKeyDown(e));
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this._stopLocalBlock(true);
      this.pointer.seen = false;
    });
    document.addEventListener('mouseleave', () => {
      this.pointer.seen = false;
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _onKeyDown(e) {
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
    if (e.code === 'F3') {
      e.preventDefault();
      this.showStats = !this.showStats;
      return;
    }
    if (e.code === 'KeyC' && !e.repeat) {
      this._toggleCinematic();
      return;
    }
    if (MOVE_KEYS.has(e.code) || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      if (e.code.startsWith('Arrow')) e.preventDefault();
      this.keys.add(e.code);
      return;
    }
    if (e.code === 'Space') {
      if (this.controlsEnabled) e.preventDefault();
      if (!e.repeat) this._triggerDodge();
    }
  }

  _toggleCinematic() {
    if (!this.sessionActive || (this.phase !== 'playing' && !this.manualCinematic)) return;
    this.manualCinematic = !this.manualCinematic;
    this.ui.toast?.(this.manualCinematic ? 'Cinematic camera on' : 'Cinematic camera off');
  }

  _bindPointer() {
    const canvas = this.canvas;
    // Every click still attacks. The same press captures the mouse when it is not
    // captured yet; if capture is blocked (embedded preview frames), cursor steering
    // takes over so mouse look never competes with attacking.
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.controlsEnabled) return;
      if (e.button !== 0 && e.button !== 2) return;
      if (!this.pointerLocked) this._requestPointerLock();
      if (e.button === 0) this._primaryAttack();
      else this._startBlock();
    });
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      this.pointer.x = e.clientX;
      this.pointer.y = e.clientY;
      this.pointer.seen = true;
      this.pointer.lastMoveAt = performance.now();
      if (!this.controlsEnabled || !this.pointerLocked) return;
      const dx = e.movementX || 0;
      const dy = e.movementY || 0;
      if (dx === 0 && dy === 0) return;
      this._lookBy(dx, dy);
    });
    window.addEventListener('pointerup', (e) => {
      if (e.button === 2) this._stopLocalBlock(true);
    });
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.controlsEnabled) return;
        e.preventDefault();
        this.local.camDist = clamp(this.local.camDist + Math.sign(e.deltaY) * 0.45, 5.6, 10.5);
      },
      { passive: false },
    );
  }

  _bindPointerLock() {
    document.addEventListener('pointerlockchange', () => this._onPointerLockChange());
    document.addEventListener('pointerlockerror', () => {
      if (!this.pointerLocked) {
        this.lockFailed = true;
        // Capture is not available (for example in an embedded preview frame):
        // resume right away and let cursor steering turn the view.
        this._resumeFromPause();
      }
    });
  }

  _onPointerLockChange() {
    const locked = document.pointerLockElement === this.canvas;
    const wasLocked = this.pointerLocked;
    this.pointerLocked = locked;
    this.ui.setMouseLock?.(locked && !this.touch);
    if (locked) {
      this.lockEverWorked = true;
      this.lockFailed = false;
      this._ignoreUnlock = false;
      this._resumeFromPause();
      return;
    }
    this._stopLocalBlock(true);
    const ignored = this._ignoreUnlock;
    this._ignoreUnlock = false;
    // Esc released the mouse while a round is live: pause and show "Click to resume".
    if (wasLocked && !ignored && !this.touch && this.controlsAllowed && this.phase === 'playing') {
      this._enterPause();
    }
  }

  _enterPause() {
    if (this.paused || this.touch) return;
    this.paused = true;
    this.controlsEnabled = false;
    this.keys.clear();
    this._stopLocalBlock(true);
    this.pointer.seen = false;
    this.ui.setPaused?.(true);
  }

  _resumeFromPause() {
    if (!this.paused) {
      this.controlsEnabled = this.controlsAllowed;
      return;
    }
    this.paused = false;
    this.controlsEnabled = this.controlsAllowed;
    this.ui.setPaused?.(false);
    this.pointer.seen = false;
    this.pointer.lastMoveAt = -1e9;
  }

  /** Called when the pause overlay is clicked: capture the mouse again (or resume without it). */
  resume() {
    if (!this.paused) {
      if (this.controlsEnabled && !this.pointerLocked) this._requestPointerLock();
      return;
    }
    if (this.touch) {
      this._resumeFromPause();
      return;
    }
    this._requestPointerLock();
    // If capture does not start (blocked or unsupported), resume anyway; cursor
    // steering then turns the view so mouse look never stops working.
    clearTimeout(this._resumeTimer);
    this._resumeTimer = setTimeout(() => {
      if (this.paused) this._resumeFromPause();
    }, 400);
  }

  _exitPointerLock() {
    if (!this.pointerLocked && document.pointerLockElement !== this.canvas) return;
    this._ignoreUnlock = true;
    try {
      document.exitPointerLock?.();
    } catch {
      this._ignoreUnlock = false;
    }
  }

  _lookBy(dx, dy) {
    // Facing +Z (yaw 0), screen-right is -X, so turning right decreases yaw.
    this.local.camYaw -= dx * LOOK_SENS;
    this.local.camPitch = clamp(this.local.camPitch + dy * LOOK_SENS, PITCH_MIN, PITCH_MAX);
  }

  _requestPointerLock() {
    if (this.touch) return;
    if (typeof this.canvas.requestPointerLock !== 'function') {
      this.lockFailed = true;
      return;
    }
    try {
      const p = this.canvas.requestPointerLock();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          if (!this.pointerLocked) {
            this.lockFailed = true;
            this._resumeFromPause();
          }
        });
      }
    } catch {
      this.lockFailed = true;
    }
  }

  // Cursor steering for when the mouse cannot be captured (for example inside an
  // embedded preview frame). Moving the mouse off-centre turns the view; clicks
  // stay free for attacks. Not used after the user has pressed Esc to free a
  // captured mouse; the next click on the arena captures it again.
  _updateMouseSteer(dt, nowPerf) {
    const st = this.local;
    if (!this.controlsEnabled || this.pointerLocked || this.paused || this.phase !== 'playing' || this.manualCinematic) return;
    if (this.lockEverWorked && !this.lockFailed) return;
    if (!this.pointer.seen) return;
    const idle = nowPerf - this.pointer.lastMoveAt;
    if (idle > 380) return;
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    const nx = clamp((this.pointer.x - w * 0.5) / (w * 0.5), -1, 1);
    const ny = clamp((this.pointer.y - h * 0.5) / (h * 0.5), -1, 1);
    const fade = idle < 140 ? 1 : Math.max(0, 1 - (idle - 140) / 240);
    const sx = steerCurve(nx);
    const sy = steerCurve(ny);
    if (sx !== 0) st.camYaw -= sx * STEER_YAW_RATE * fade * dt;
    if (sy !== 0) st.camPitch = clamp(st.camPitch + sy * STEER_PITCH_RATE * fade * dt, PITCH_MIN, PITCH_MAX);
  }

  setControlsEnabled(enabled) {
    this.controlsAllowed = !!enabled;
    if (!enabled) {
      this.keys.clear();
      this._stopLocalBlock(true);
      if (this.paused) {
        this.paused = false;
        this.ui.setPaused?.(false);
      }
      this.controlsEnabled = false;
      this._autoLockTried = false;
      this._exitPointerLock();
    } else {
      // Ignore the old cursor position until the mouse moves during play.
      this.pointer.seen = false;
      this.pointer.lastMoveAt = -1e9;
      this.controlsEnabled = this.paused ? false : true;
      // Entering the arena: capture the mouse for mouse look. Try once per round (or
      // after the help screen closes); later clicks capture it too.
      if (this.phase === 'playing' && !this.paused && !this.touch && !this.pointerLocked && !this._autoLockTried) {
        this._autoLockTried = true;
        this._requestPointerLock();
      }
    }
    this.canvas.style.cursor = this.controlsEnabled && !this.pointerLocked ? 'crosshair' : 'default';
  }

  // -----------------------------------------------------------------------
  // Session / network events
  // -----------------------------------------------------------------------

  setNet(net) {
    this.net = net;
  }

  _send(obj) {
    if (this.net) this.net.send(obj);
  }

  serverNow() {
    return Date.now() + (this.serverOffsetInit ? this.serverOffset : 0);
  }

  _syncServerClock(snapshot) {
    if (!snapshot || !snapshot.t) return;
    const offset = snapshot.t - Date.now();
    if (!this.serverOffsetInit) {
      this.serverOffset = offset;
      this.serverOffsetInit = true;
    } else {
      // Follow slowly: snapshots arrive at 20 Hz with some jitter.
      this.serverOffset += (offset - this.serverOffset) * 0.25;
    }
  }

  onWelcome(msg) {
    this.sessionActive = true;
    this.roomCode = msg.room;
    this.local.id = msg.you.id;
    this.local.seq = 0;
    this.local.alive = false;
    this.local.deadHandled = false;
    this.forceRespawn = true;
    this.manualCinematic = false;
    this.localAttackInfo = null;
    this._syncServerClock(msg.snapshot);
    this.phase = msg.snapshot.phase;
    const p = msg.snapshot.players.find((x) => x.id === msg.you.id);
    if (p) {
      // Fresh session: place the camera behind our fighter right away.
      this.local.x = p.x;
      this.local.z = p.z;
      this.local.rot = p.rot;
      this.local.camYaw = p.rot;
      this.local.camPitch = 0.36;
    }
    this.onSnapshot(msg.snapshot);
  }

  _createView(p) {
    const isLocal = p.id === this.local.id;
    const view = new PlayerView({
      id: p.id,
      name: p.name,
      slot: p.slot,
      cls: p.cls,
      weapon: p.weapon,
      isLocal,
      scene: this.scene,
      charFactory: this.charFactory,
    });
    view.setPosition(p.x, p.z, p.rot);
    this.views.set(p.id, view);
    return view;
  }

  _disposeView(id) {
    const view = this.views.get(id);
    if (!view) return;
    view.dispose();
    this.physics.removePlayer(id);
    this.views.delete(id);
  }

  _teleportLocal(p, view, respawnEffect = false) {
    const st = this.local;
    st.x = p.x;
    st.z = p.z;
    st.rot = p.rot;
    st.camYaw = p.rot;
    st.vx = 0;
    st.vz = 0;
    st.blocking = false;
    st.knockX = 0;
    st.knockZ = 0;
    st.knockUntil = 0;
    st.kickPitch = 0;
    st.kickRoll = 0;
    st.hp = p.hp;
    st.stamina = p.st;
    st.alive = p.alive;
    this.localAttackInfo = null;
    view.revive();
    view.setPosition(p.x, p.z, p.rot);
    if (respawnEffect) {
      this.particles.dust(p.x, groundHeight(p.x, p.z) + 0.2, p.z, 12);
      st.camPitch = 0.36;
    }
  }

  onSnapshot(snap) {
    if (!snap) return;
    this._syncServerClock(snap);
    const now = this.serverNow();
    const prevPhase = this.phase;
    const prevHostId = this.snapshotHostId;
    this.phase = snap.phase;
    this.snapshot = snap;
    this.snapshotHostId = snap.hostId || null;

    const present = this._present;
    present.clear();
    for (const p of snap.players) {
      present.add(p.id);
      const isLocal = p.id === this.local.id;
      const view = this._ensureView(p, isLocal);
      if (isLocal) this._applyLocalSnapshot(p, view, prevPhase, snap, now);
      else view.applySnapshot(p, now);
      view.name = p.name;
      view.slot = p.slot;
    }

    // Drop views for players who left.
    const gone = this._gone;
    gone.length = 0;
    for (const id of this.views.keys()) if (!present.has(id)) gone.push(id);
    for (const id of gone) this._disposeView(id);

    // The old host left mid-round and this client is the new host: take over the
    // bodies that were still following its poses, so every screen keeps seeing them fall.
    if (this.snapshotHostId && this.snapshotHostId !== prevHostId && this.snapshotHostId === this.local.id) {
      this._takeOverRagdolls();
    }

    if (snap.phase !== 'playing' && this.local.blocking) {
      this._stopLocalBlock(false);
    }
    this.hudDirty = true;
  }

  /** Simulate the dead bodies that are not settled yet locally, then relay their poses. */
  _takeOverRagdolls() {
    for (const view of this.views.values()) {
      const rg = view.ragdoll;
      if (!rg || rg.mode === 'sim' || rg.settled) continue;
      if (view.takeOverRagdoll()) this._sendRagdollPose(view, true);
    }
  }

  /** Find the view for a snapshot player, rebuilding it when the class changes. */
  _ensureView(p, isLocal) {
    let view = this.views.get(p.id);
    if (view && (view.cls !== p.cls || view.weapon !== p.weapon)) {
      const wasDead = view.animator.dead;
      this._disposeView(p.id);
      view = null;
      if (isLocal) this.forceRespawn = this.forceRespawn || wasDead;
    }
    if (!view) {
      view = this._createView(p);
      if (isLocal) this.forceRespawn = true;
    }
    if (!isLocal && !view.initialized && (p.x !== view.tx || p.z !== view.tz)) {
      view.setPosition(p.x, p.z, p.rot);
    }
    return view;
  }

  _applyLocalSnapshot(p, view, prevPhase, snap, now) {
    // Revive / round-start teleport is driven here so prediction starts from the server spawn.
    if (p.alive && (this.forceRespawn || view.animator.dead)) {
      this._teleportLocal(p, view, this.forceRespawn && prevPhase !== 'playing');
      this.forceRespawn = false;
    }
    view.applySnapshot(p, now);
    const st = this.local;
    st.hp = p.hp;
    st.stamina = p.st;
    st.alive = p.alive;
    st.respawnIn = p.respawnIn || 0;
    if (p.stun && p.alive) {
      view.setStunned(now + GAME.stunGraceMs);
      this._stopLocalBlock(false);
    }
    if (!p.alive) {
      st.vx = 0;
      st.vz = 0;
      st.blocking = false;
    }
    if (prevPhase !== 'playing' && snap.phase !== 'playing') {
      // Keep lobby models at their server positions.
      st.x = p.x;
      st.z = p.z;
      st.rot = p.rot;
    }
  }

  onRoundStart(msg) {
    this._syncServerClock({ t: msg.t0 });
    this.decals.clear();
    this.physics.resetProps();
    for (const view of this.views.values()) view.endRagdoll();
    this.forceRespawn = true;
    this.localAttackInfo = null;
    this.manualCinematic = false;
    const st = this.local;
    st.vx = 0;
    st.vz = 0;
    st.blocking = false;
    st.respawnIn = 0;
    st.knockX = 0;
    st.knockZ = 0;
    st.knockUntil = 0;
    st.kickPitch = 0;
    st.kickRoll = 0;
    this.particles.dust(0, 1.0, 0, 6);
    this.ui.roundStart?.();
  }

  onRespawn(msg) {
    const view = this.views.get(msg.id);
    if (!view) return;
    const gy = groundHeight(msg.x, msg.z);
    this.particles.dust(msg.x, gy + 0.25, msg.z, 14);
    if (msg.id === this.local.id) {
      // Next snapshot would also do this, but doing it on the event removes network delay.
      const fake = { x: msg.x, z: msg.z, rot: msg.rot, hp: classMaxHealth(view.cls), st: classMaxStamina(view.cls), alive: true };
      this._teleportLocal(fake, view, true);
      this.forceRespawn = false;
    } else {
      view.revive();
      view.setPosition(msg.x, msg.z, msg.rot);
    }
  }

  onAttack(msg) {
    const view = this.views.get(msg.id);
    if (!view) return;
    const now = this.serverNow();
    view.onAttackEvent(msg, now);
    if (msg.id === this.local.id && this.localAttackInfo && this.localAttackInfo.seq === msg.seq) {
      this.localAttackInfo.t0 = msg.t0;
    }
  }

  onAttackRejected(msg) {
    const view = this.views.get(this.local.id);
    if (view) view.onAttackRejected(msg.seq);
    if (this.localAttackInfo && this.localAttackInfo.seq === msg.seq) this.localAttackInfo.cancelled = true;
    const reasons = { stamina: 'Not enough stamina', stunned: 'You are stunned', blocking: 'Lower your guard first', busy: 'Still recovering', dodging: 'Cannot attack while rolling' };
    if (reasons[msg.reason]) this.ui.toast?.(reasons[msg.reason]);
  }

  onDodge(msg) {
    const view = this.views.get(msg.id);
    if (!view) return;
    view.animator.cancelAttack();
    view.activeAttackSeq = null;
    const gy = groundHeight(view.x, view.z);
    this.particles.dust(view.x, gy + 0.15, view.z, 7);
    // The roll starts for every client at the server's t0 with the same direction, so
    // the local player and all remote players see the same roll at the same place and time.
    view.startRoll(msg.dx, msg.dz, msg.t0);
    if (msg.id === this.local.id) {
      // Confirmed by server; keep prediction aligned.
      this.local.dodgeActiveUntil = performance.now() + Math.max(0, msg.t0 + GAME.dodgeMs - this.serverNow());
    }
  }

  onParry(msg) {
    const now = this.serverNow();
    const attacker = this.views.get(msg.attacker);
    const defender = this.views.get(msg.defender);
    const isAttackerLocal = msg.attacker === this.local.id;
    const isDefenderLocal = msg.defender === this.local.id;
    const stun = Math.max(300, msg.stunUntil - msg.t0);

    this.particles.sparks(msg.x, msg.y, msg.z, 28, msg.dirX * 1.5, msg.dirZ * 1.5, 1.8);
    this.particles.dust(msg.x, msg.y, msg.z, 5);
    this.decals.impact(msg.x, msg.z, 0.95);

    if (attacker) {
      attacker.flash = Math.max(attacker.flash, 0.55);
      attacker.freezeImpact(now, 70);
      attacker.setStunned(now + stun);
      if (isAttackerLocal) {
        this._stopLocalBlock(false);
        if (this.localAttackInfo) this.localAttackInfo.cancelled = true;
        this.ui.toast?.('Parried! You are stunned');
      }
    }
    if (defender) {
      defender.flash = Math.max(defender.flash, 0.4);
      defender.freezeImpact(now, 45);
      defender.onParried(now);
    }
    const camDist = attacker ? this.camera.position.distanceTo(this._tmpV.set(attacker.x, attacker.y + 1.3, attacker.z)) : 99;
    if (camDist < 9) this.local.shake = Math.max(this.local.shake, 0.22);
    this.ui.parryFeedback?.({ parried: isAttackerLocal, parriedSomeone: isDefenderLocal, x: msg.x, y: msg.y, z: msg.z });
  }

  onHit(msg) {
    const now = this.serverNow();
    const target = this.views.get(msg.target);
    const attacker = this.views.get(msg.attacker);
    const isAttackerLocal = msg.attacker === this.local.id;
    const isTargetLocal = msg.target === this.local.id;
    if (isAttackerLocal && this.localAttackInfo) this.localAttackInfo.hit = true;

    // Parries already produced their own sparks/timing in onParry.
    if (msg.parried) return;

    // Impact size comes from the attacker class and swing type, so a heavy overhead
    // lands harder and holds longer than a quick slash.
    const atkCls = msg.cls || attacker?.cls;
    const power = classImpactPower(atkCls, msg.heavy) / 4.4; // duelist light = 1
    const stopMs = classHitStop(atkCls, msg.heavy, msg.blocked);

    if (msg.blocked && !msg.guardBroken) {
      this._onBlockedHit(msg, target, attacker, isAttackerLocal, isTargetLocal, power, stopMs, now);
      return;
    }
    if (msg.blocked && msg.guardBroken) {
      this._onGuardBrokenHit(msg, target, attacker, now, isAttackerLocal, isTargetLocal, power, stopMs);
      return;
    }
    this._onCleanHit(msg, target, attacker, now, power, stopMs);
    if (isAttackerLocal) this._attackerKick(power, 1);
    if (isTargetLocal) this._onLocalHurt(msg, power);
    else if (isAttackerLocal) this.ui.hitFeedback?.(msg, true, false);
  }

  /** Small camera thump for the fighter who lands the hit. */
  _attackerKick(power, scale = 1) {
    const st = this.local;
    const amp = Math.min(0.026, 0.007 + 0.0048 * power) * scale;
    st.kickPitch = Math.min(st.kickPitch || 0, -amp);
    st.kickRoll = (Math.random() * 2 - 1) * amp * 0.65;
  }

  _onBlockedHit(msg, target, attacker, isAttackerLocal, isTargetLocal, power, stopMs, now) {
    this.particles.sparks(msg.hx, msg.hy, msg.hz, Math.round(10 + 4 * power), msg.dirX * 0.8, msg.dirZ * 0.8, power);
    if (power >= 1.3) this.particles.dust(msg.hx, msg.hy, msg.hz, Math.round(2 + power));
    if (attacker) attacker.freezeImpact(now, stopMs);
    if (target) {
      target.freezeImpact(now, stopMs);
      target.flash = Math.max(target.flash, Math.min(0.6, 0.3 + 0.08 * power));
    }
    if (isAttackerLocal) this._attackerKick(power, 0.35);
    this.ui.hitFeedback?.(msg, isAttackerLocal, isTargetLocal);
  }

  _onGuardBrokenHit(msg, target, attacker, now, isAttackerLocal, isTargetLocal, power, stopMs) {
    this.particles.sparks(msg.hx, msg.hy, msg.hz, Math.round(18 + 5 * power), msg.dirX * 1.2, msg.dirZ * 1.2, power);
    this.particles.dust(msg.hx, msg.hy, msg.hz, Math.round(4 + 2 * power));
    this.decals.impact(msg.tx, msg.tz, 0.9);
    if (attacker) attacker.freezeImpact(now, stopMs);
    if (target) {
      target.flash = Math.max(target.flash, 0.85);
      target.freezeImpact(now, stopMs);
      target.setStunned(now + GAME.guardBreakStunMs);
    }
    if (isAttackerLocal) this._attackerKick(power, 1.1);
    if (isTargetLocal) {
      this._stopLocalBlock(false);
      this.local.shake = Math.max(this.local.shake, Math.min(0.6, 0.3 + 0.09 * power));
      this.ui.toast?.('Guard broken!');
    }
    this.ui.hitFeedback?.(msg, isAttackerLocal, isTargetLocal);
    if (this.camera.position.distanceTo(this._tmpV.set(msg.tx, groundHeight(msg.tx, msg.tz) + 1.2, msg.tz)) < 9) {
      this.local.shake = Math.max(this.local.shake, 0.32);
    }
  }

  _onCleanHit(msg, target, attacker, now, power, stopMs) {
    // Weapon stop on contact for both fighters, so the clash reads on both screens.
    if (attacker) attacker.freezeImpact(now, stopMs);
    if (target) target.freezeImpact(now, stopMs);
    // Spark and dust burst at the contact point, scaled by weapon force.
    this.particles.sparks(msg.hx, msg.hy, msg.hz, Math.round(7 + 3 * power), msg.dirX * 1.6, msg.dirZ * 1.6, power);
    if (power >= 1.3) this.particles.dust(msg.hx, msg.hy, msg.hz, Math.round(2 + power));
    this.particles.blood(msg.hx, msg.hy, msg.hz, msg.dirX, msg.dirZ, msg.killed ? 34 : Math.round(16 + 2 * power), msg.heavy ? 1.25 : 1);
    if (!target) return;
    this._cleanHitMarks(msg);
    if (msg.killed) {
      if (!target.deadHandled) target.die();
      return;
    }
    // Stagger length matches the server hit stun; heavier weapons use a heavier clip.
    const remain = msg.stunUntil ? Math.max(0, msg.stunUntil - now) : GAME.hitReactMs;
    const strong = !!msg.heavy || power >= 1.3;
    target.onHitReact(now, now + Math.max(160, remain) + 60, strong);
    target.flash = Math.max(target.flash, Math.min(0.95, 0.62 + 0.12 * power));
  }

  /** Blood at the victim's feet and a weapon mark on a nearby pillar. */
  _cleanHitMarks(msg) {
    this.decals.blood(msg.tx + (Math.random() - 0.5) * 0.8, msg.tz + (Math.random() - 0.5) * 0.8, msg.killed ? 1.75 : 0.95 + Math.random() * 0.25);
    if (msg.killed) {
      this.decals.blood(msg.tx + (Math.random() - 0.5) * 1.3, msg.tz + (Math.random() - 0.5) * 1.3, 1.25 + Math.random() * 0.4);
    }
    const attackerLocal = msg.attacker === this.local.id;
    const mark = this.localAttackInfo && attackerLocal && this.localAttackInfo.heavy ? 'impact' : 'scratch';
    this.decals.addNearPillar(msg.hx, msg.hz, msg.hy, mark, msg.heavy ? 1.05 : 0.8, 2.4);
  }

  _onLocalHurt(msg, power = 1) {
    const st = this.local;
    st.hp = msg.health;
    this._stopLocalBlock(false);
    if (msg.killed) {
      st.alive = false;
      st.vx = 0;
      st.vz = 0;
      st.knockX = 0;
      st.knockZ = 0;
      st.knockUntil = 0;
    } else {
      // Short shove away from the attacker; it stays inside the server's stun speed cap.
      const speed = Math.min(1.15, 0.3 + 0.27 * power);
      const remain = msg.stunUntil ? Math.max(0, msg.stunUntil - this.serverNow()) : GAME.hitReactMs;
      st.knockX = msg.dirX * speed;
      st.knockZ = msg.dirZ * speed;
      st.knockUntil = performance.now() + Math.max(140, Math.min(700, remain));
      st.vx = st.knockX;
      st.vz = st.knockZ;
    }
    st.shake = Math.max(st.shake, msg.killed ? 0.6 : Math.min(0.55, 0.18 + 0.1 * power));
    this.ui.hitFeedback?.(msg, false, true);
  }

  onKill(msg) {
    const victim = this.views.get(msg.victimId);
    const attacker = this.views.get(msg.killerId);
    if (victim) {
      let dx = 0;
      let dz = 1;
      if (attacker) {
        const ddx = victim.x - attacker.x;
        const ddz = victim.z - attacker.z;
        const l = Math.hypot(ddx, ddz) || 1;
        dx = ddx / l;
        dz = ddz / l;
      }
      this.physics.dropWeapon(victim.weapon, victim.x, victim.z, dx * 1.4, dz * 1.4);
      this.particles.dust(victim.x, groundHeight(victim.x, victim.z) + 0.2, victim.z, 8);
      // The room host simulates the ragdoll and sends its poses through the server;
      // every other client follows those poses, so all screens show the same fall.
      if (!victim.ragdoll) {
        if (!victim.deadHandled) victim.die();
        const authority = msg.authority || this.snapshot?.hostId || null;
        const isHost = authority !== null && authority === this.local.id;
        victim.startRagdoll(this.physics, {
          mode: isHost ? 'sim' : 'remote',
          cls: msg.cls || attacker?.cls,
          weapon: msg.weapon,
          heavy: msg.heavy,
          power: msg.power,
          dirX: msg.dirX,
          dirZ: msg.dirZ,
          reducedMotion: this.reducedMotion,
        });
        if (isHost && victim.ragdoll) this._sendRagdollPose(victim, true);
      }
    }
    this.ui.killFeed?.(msg);
    this.hudDirty = true;
  }

  onRagdoll(msg) {
    const view = this.views.get(msg.victimId);
    if (!view || view.alive) return;
    if (!view.ragdoll) {
      if (!view.deadHandled) view.die();
      const ok = view.startRagdoll(this.physics, { mode: 'remote', reducedMotion: this.reducedMotion });
      if (!ok) return;
    }
    view.applyRagdollPose(msg.parts, msg.settled);
  }

  /** Send one ragdoll pose from the host to the other clients. */
  _sendRagdollPose(view, force = false) {
    const rg = view.ragdoll;
    if (!rg || rg.mode !== 'sim' || !rg.authority || rg.sentSettled) return;
    const rec = this.physics.ragdolls.get(view.id);
    if (!rec) return;
    const nowPerf = performance.now();
    if (!force && nowPerf - (rg.lastSentAt || 0) < 40) return;
    rg.lastSentAt = nowPerf;
    const r = (v) => Math.round(v * 1000) / 1000;
    const parts = rec.bodies.map(({ body }) => [
      r(body.position.x),
      r(body.position.y),
      r(body.position.z),
      r(body.quaternion.x),
      r(body.quaternion.y),
      r(body.quaternion.z),
      r(body.quaternion.w),
    ]);
    this._send({ type: 'ragdoll', victimId: view.id, parts, settled: rec.settled });
    if (rec.settled) rg.sentSettled = true;
  }

  _sendRagdollPoses() {
    for (const view of this.views.values()) {
      const rg = view.ragdoll;
      if (!rg || rg.mode !== 'sim' || !rg.authority || rg.sentSettled) continue;
      this._sendRagdollPose(view);
    }
  }

  onNotice(msg) {
    if (msg.event === 'join') this.ui.toast?.(`${msg.name} joined the room`);
    else if (msg.event === 'leave') {
      // A short notice that the opponent left; the room keeps running for everyone else.
      const duel = this.views.size <= 2;
      this.ui.toast?.(duel ? `Opponent left the room (${msg.name} quit)` : `${msg.name} left the room`);
    }
  }

  onError(msg) {
    if (msg && msg.message) this.ui.toast?.(msg.message, 'error');
  }

  onDisconnect(reason) {
    this.clearSession();
    this.ui.disconnected?.(reason || 'Connection lost');
  }

  /**
   * Drop every piece of local session state when quitting to the main menu: pause overlay,
   * pending resume timer, held keys, pointer capture, block, roll and knockback. After this
   * the same page can start a new solo round or room without a reload.
   */
  quitSession() {
    clearTimeout(this._resumeTimer);
    this._resumeTimer = null;
    this.paused = false;
    this.ui.setPaused?.(false);
    this.keys.clear();
    this._ignoreUnlock = false;
    this._stopLocalBlock(false);
    this._exitPointerLock();
    this.pointer.seen = false;
    this.pointer.lastMoveAt = -1e9;
    const st = this.local;
    st.dodging = false;
    st.dodgeActiveUntil = 0;
    st.dodgeReadyAt = 0;
    st.dodgeDirX = 0;
    st.dodgeDirZ = 1;
    st.blocking = false;
    st.vx = 0;
    st.vz = 0;
  }

  clearSession() {
    this.setControlsEnabled(false);
    clearTimeout(this._resumeTimer);
    this._resumeTimer = null;
    for (const id of [...this.views.keys()]) this._disposeView(id);
    this.views.clear();
    this.snapshot = null;
    this.phase = 'menu';
    this.roomCode = null;
    this.sessionActive = false;
    this.manualCinematic = false;
    this.local.id = null;
    this.local.alive = false;
    this.local.blocking = false;
    this.local.vx = 0;
    this.local.vz = 0;
    this.local.dodging = false;
    this.local.dodgeActiveUntil = 0;
    this.local.dodgeReadyAt = 0;
    this.local.knockX = 0;
    this.local.knockZ = 0;
    this.local.knockUntil = 0;
    this.local.kickPitch = 0;
    this.local.kickRoll = 0;
    this.forceRespawn = false;
    this.localAttackInfo = null;
    this.serverOffsetInit = false;
    this.snapshotHostId = null;
  }

  // -----------------------------------------------------------------------
  // Local actions
  // -----------------------------------------------------------------------

  _canAct() {
    return this.controlsEnabled && this.phase === 'playing' && this.local.alive && !!this.local.id;
  }

  _primaryAttack() {
    if (!this._canAct()) return;
    const st = this.local;
    const view = this.views.get(st.id);
    if (!view) return;
    const now = this.serverNow();
    const anim = view.animator;
    if (st.blocking || anim.state === 'block') return;
    // No attacks during a roll: the roll must finish first (server also rejects these).
    if (st.dodging || performance.now() < st.dodgeActiveUntil) return;
    if (anim.state === 'attack' && anim.attack && now - anim.attack.t0 < anim.attack.timing.total * 1000) return;
    if (anim.state === 'stun' || anim.state === 'hit' || anim.state === 'parry') return;

    const heavy = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const cls = view.cls;
    const weapon = view.weapon;
    const cost = classAttackStamina(cls, heavy);
    if (st.stamina + 0.6 < cost) {
      this.ui.toast?.('Not enough stamina');
      return;
    }
    const timing = classAttackTiming(cls, heavy);
    st.stamina = Math.max(0, st.stamina - cost);
    st.seq += 1;
    const seq = st.seq;
    anim.startAttack({ weapon, heavy, t0: now, aim: st.aim, timing });
    view.activeAttackSeq = seq;
    this.localAttackInfo = { seq, hit: false, cancelled: false, resolved: false, weapon, heavy, t0: now };
    this._send({
      type: 'attack',
      seq,
      heavy,
      aim: +st.aim.toFixed(3),
      x: +st.x.toFixed(3),
      z: +st.z.toFixed(3),
      rot: +st.rot.toFixed(3),
    });
  }

  _startBlock() {
    if (!this._canAct()) return;
    const st = this.local;
    const view = this.views.get(st.id);
    if (!view) return;
    const anim = view.animator;
    if (st.blocking) return;
    if (st.dodging || performance.now() < st.dodgeActiveUntil) return;
    if (anim.state === 'stun' || anim.state === 'hit' || anim.state === 'parry') return;
    if (st.stamina <= 2) return;
    if (this.localAttackInfo && !this.localAttackInfo.resolved) this.localAttackInfo.cancelled = true;
    st.blocking = true;
    anim.setBlocking(true);
    view.activeAttackSeq = null;
    this._send({ type: 'block', active: true });
  }

  _stopLocalBlock(send) {
    const st = this.local;
    const was = st.blocking;
    st.blocking = false;
    const view = st.id ? this.views.get(st.id) : null;
    if (view && view.animator.state !== 'hit' && view.animator.state !== 'stun') {
      view.animator.setBlocking(false);
    }
    if (send && was && this.sessionActive) this._send({ type: 'block', active: false });
  }

  _inputWorldDir() {
    let ix = 0;
    let iz = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) iz += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) iz -= 1;
    // rightOf() points along +X, which is screen-left for this camera (facing +Z).
    // So the character's right is -rightOf(): A / ArrowLeft add, D / ArrowRight subtract.
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) ix += 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) ix -= 1;
    const f = forwardOf(this.local.camYaw, _fwd);
    const r = rightOf(this.local.camYaw, _right);
    let dx = f.x * iz + r.x * ix;
    let dz = f.z * iz + r.z * ix;
    const l = Math.hypot(dx, dz);
    if (l > 1e-5) {
      dx /= l;
      dz /= l;
    }
    const out = this._dirOut;
    out.dx = dx;
    out.dz = dz;
    out.hasInput = l > 1e-5;
    out.ix = ix;
    out.iz = iz;
    return out;
  }

  _triggerDodge() {
    if (!this._canAct()) return;
    const st = this.local;
    const view = this.views.get(st.id);
    if (!view) return;
    const anim = view.animator;
    if (anim.state === 'stun' || anim.state === 'hit' || anim.state === 'parry' || anim.state === 'death') return;
    const nowPerf = performance.now();
    if (nowPerf < st.dodgeReadyAt) return;
    if (st.stamina + 0.6 < GAME.dodgeStamina) {
      this.ui.toast?.('Not enough stamina');
      return;
    }
    // Roll along the move direction, or straight ahead when standing still.
    const dir = this._inputWorldDir();
    let dx = dir.dx;
    let dz = dir.dz;
    if (!dir.hasInput) {
      dx = Math.sin(st.rot);
      dz = Math.cos(st.rot);
    }
    // Balance values are the old dash values: 280 ms roll, 10.8 m/s, 420 ms cooldown, 20 stamina.
    st.stamina = Math.max(0, st.stamina - GAME.dodgeStamina);
    st.dodgeActiveUntil = nowPerf + GAME.dodgeMs;
    st.dodgeReadyAt = nowPerf + GAME.dodgeCooldownMs;
    st.dodgeDirX = dx;
    st.dodgeDirZ = dz;
    st.dodging = true;
    st.vx = dx * GAME.dodgeMoveSpeed;
    st.vz = dz * GAME.dodgeMoveSpeed;
    if (st.blocking) this._stopLocalBlock(false);
    if (this.localAttackInfo && !this.localAttackInfo.resolved) this.localAttackInfo.cancelled = true;
    anim.cancelAttack();
    view.activeAttackSeq = null;
    // Start the visible roll now (prediction); the server echoes t0 to align every client.
    view.startRoll(dx, dz, this.serverNow());
    this.particles.dust(st.x, groundHeight(st.x, st.z) + 0.15, st.z, 6);
    this._send({ type: 'dodge', dx, dz });
  }

  _updateLocalMovement(dt, now, view) {
    const st = this.local;
    const canAct = this._canAct();
    const nowPerf = performance.now();

    if (!canAct) {
      this._updateInactiveMovement(dt, st);
      return;
    }

    const animState = view.animator.state;
    const dodging = nowPerf < st.dodgeActiveUntil;
    st.dodging = dodging;
    if (dodging) {
      st.vx = st.dodgeDirX * GAME.dodgeMoveSpeed;
      st.vz = st.dodgeDirZ * GAME.dodgeMoveSpeed;
    } else {
      this._applyMoveVelocity(dt, st, view, animState);
    }
    this._moveWithCollisions(dt, st);
  }

  _updateInactiveMovement(dt, st) {
    st.vx *= Math.exp(-dt * 14);
    st.vz *= Math.exp(-dt * 14);
    st.dodging = false;
    st.aim = aimFallback(st.camPitch);
    if (this.phase === 'playing') {
      st.x = clamp(st.x + st.vx * dt, -ARENA.radius, ARENA.radius);
      st.z = clamp(st.z + st.vz * dt, -ARENA.radius, ARENA.radius);
    }
  }

  _applyMoveVelocity(dt, st, view, animState) {
    if (animState === 'hit' && performance.now() < st.knockUntil) {
      // In hit-stun the shove decays; movement input waits until the stagger ends.
      const k = Math.exp(-dt * 5);
      st.knockX *= k;
      st.knockZ *= k;
      st.vx = st.knockX;
      st.vz = st.knockZ;
      return;
    }
    const dir = this._inputWorldDir();
    const maxSpeed = this._moveSpeed(st, animState, view);
    const targetVx = dir.hasInput ? dir.dx * maxSpeed : 0;
    const targetVz = dir.hasInput ? dir.dz * maxSpeed : 0;
    const k = 1 - Math.exp(-dt * (dir.hasInput ? 13 : 15));
    st.vx += (targetVx - st.vx) * k;
    st.vz += (targetVz - st.vz) * k;
    if (Math.abs(st.vx) < 0.015 && Math.abs(st.vz) < 0.015) {
      st.vx = 0;
      st.vz = 0;
    }
  }

  /** Top speed for the current action state (block, swing, parry, stun, hit). */
  _moveSpeed(st, animState, view) {
    let maxSpeed = classRunSpeed(view.cls);
    if (st.blocking) maxSpeed *= GAME.blockMoveMult;
    else if (animState === 'attack' && view.animator.attack) {
      maxSpeed *= view.animator.attack.heavy ? GAME.heavyMoveMult : GAME.attackMoveMult;
    } else if (animState === 'parry') {
      maxSpeed *= PARRY_MOVE_MULT;
    }
    if (animState === 'stun') return STUN_MOVE_MULT;
    if (animState === 'hit') return Math.min(maxSpeed, HIT_MOVE_MULT);
    return maxSpeed;
  }

  _moveWithCollisions(dt, st) {
    const nx = st.x + st.vx * dt;
    const nz = st.z + st.vz * dt;
    const safe = resolvePlayerCollisions(nx, nz, ARENA.playerRadius, this._colOut);
    // Rebound softly from pillars and the arena edge so we do not keep pushing into them.
    const hitX = Math.abs(safe.x - nx) > 1e-5;
    const hitZ = Math.abs(safe.z - nz) > 1e-5;
    if (hitX) st.vx = 0;
    if (hitZ) st.vz = 0;
    st.x = safe.x;
    st.z = safe.z;
    st.rot = st.camYaw;
  }

  _sendState(force = false) {
    if (!this.local.id || this.phase !== 'playing') return;
    const nowPerf = performance.now();
    if (!force && nowPerf - this.lastStateAt < 1000 / GAME.stateRate) return;
    this.lastStateAt = nowPerf;
    const st = this.local;
    this._send({
      type: 'state',
      x: +st.x.toFixed(3),
      z: +st.z.toFixed(3),
      rot: +st.rot.toFixed(3),
      aim: +st.aim.toFixed(3),
    });
  }

  // -----------------------------------------------------------------------
  // Occlusion culling
  // -----------------------------------------------------------------------

  _occlusionCull() {
    // Only needed while a fight (or the end-screen cinematic) can show fighters and props.
    // On the menu and in the lobby nothing is hidden; reset once and skip the work.
    const needed = this.sessionActive && (this.phase === 'playing' || this.phase === 'ended');
    if (!needed) {
      if (this._occlusionActive) {
        this._occlusionActive = false;
        for (const view of this.views.values()) view.setOccluded(false);
        for (const prop of this.physics.props) this.physics.setPropHidden(prop, false);
        this.stats.occluded = 0;
      }
      return;
    }
    this._occlusionActive = true;
    const camPos = this.camera.position;
    const localId = this.local.id;
    let count = 0;
    for (const [id, view] of this.views) {
      if (id === localId || view.animator.dead) {
        view.setOccluded(false);
        continue;
      }
      const hidden = this.occlusion.isOccluded(camPos, view.x, view.y, view.z, 0.33, 1.85);
      view.setOccluded(hidden);
      if (hidden) count++;
    }
    // Also skip small prop instances that are completely hidden behind a pillar.
    for (const prop of this.physics.props) {
      const b = prop.body;
      const hidden = this.occlusion.isPropOccluded(camPos, b.position.x, b.position.y, b.position.z, 0.38);
      this.physics.setPropHidden(prop, hidden);
      if (hidden) count++;
    }
    this.stats.occluded = count;
  }

  // -----------------------------------------------------------------------
  // Frame loop
  // -----------------------------------------------------------------------

  _loop(nowPerf) {
    const dtRaw = (nowPerf - this.lastFrame) / 1000;
    this.lastFrame = nowPerf;
    const dt = Math.min(Math.max(dtRaw, 0.0005), 0.05);
    this.time += dt;
    const now = this.serverNow();
    const st = this.local;

    // Advance the active session.
    if (this.sessionActive && st.id) {
      this._stepSession(dt, now, nowPerf, st);
    } else {
      // No session: nothing to simulate but the idle physics props.
      this.physics.step(dt, []);
    }

    // Environment and effects.
    this.arena.update(dt, this.time);
    this.particles.update(dt);

    // Camera (server clock not needed here).
    const camInfo = this._updateCamera(dt, nowPerf);
    if (this.phase === 'playing' && !camInfo.cinematic && st.id) {
      // Keep the swing height locked to the crosshair while fighting.
      this._updateAimFromCamera(this.views.get(st.id));
    }
    this._occlusionCull();

    // Post-processing toggles.
    this.post.setCinematic(!!camInfo.cinematic);
    if (camInfo.cinematic) this.post.setFocus(camInfo.focus);

    // Render.
    this.renderer.info.reset();
    this.camera.updateMatrixWorld(true);
    this._updateCrosshair();
    this.arena.csm.update();
    this.post.render(dt);
    this.stats.calls = this.renderer.info.render.calls;
    this.stats.triangles = this.renderer.info.render.triangles;

    this._updateHud(nowPerf);
    this._updateStats(dtRaw, nowPerf);
  }

  _stepSession(dt, now, nowPerf, st) {
    const localView = this.views.get(st.id);
    this._updateMouseSteer(dt, nowPerf);
    if (localView) this._stepLocalView(dt, now, st, localView);
    this._stepRemoteViews(dt, now, st);
    this._sendRagdollPoses();
  }

  _stepLocalView(dt, now, st, localView) {
    this._updateLocalMovement(dt, now, localView);
    const prevState = localView.animator.state;
    const ctx = this._moveCtx;
    ctx.x = st.x;
    ctx.z = st.z;
    ctx.rot = st.rot;
    ctx.vx = st.vx;
    ctx.vz = st.vz;
    ctx.aim = st.aim;
    ctx.dodging = st.dodging;
    const rm = localView.update(dt, now, ctx);
    // Root motion on heavy attacks is part of the swing and is predicted locally.
    if (rm > 0 && this.phase === 'playing' && st.alive) this._applyRootMotion(st, localView, rm);
    // When a local swing ends without contact, leave a scratch if a pillar was in reach.
    if (prevState === 'attack' && localView.animator.state !== 'attack') this._finishLocalSwing(st);
    this._sendState();
  }

  _applyRootMotion(st, localView, rm) {
    const nx = st.x + Math.sin(st.rot) * rm;
    const nz = st.z + Math.cos(st.rot) * rm;
    const safe = resolvePlayerCollisions(nx, nz, ARENA.playerRadius, this._colOut);
    st.x = safe.x;
    st.z = safe.z;
    localView.x = localView.tx = st.x;
    localView.z = localView.tz = st.z;
    localView.rig.group.position.x = st.x;
    localView.rig.group.position.z = st.z;
  }

  _finishLocalSwing(st) {
    const info = this.localAttackInfo;
    if (info && !info.hit && !info.cancelled) {
      const w = WEAPONS[info.weapon] || WEAPONS.sword;
      const reach = Math.max(1.4, w.range - 0.35);
      const px = st.x + Math.sin(st.rot) * reach;
      const pz = st.z + Math.cos(st.rot) * reach;
      this.decals.addNearPillar(px, pz, 1.35 + st.aim * 0.35, 'scratch', info.heavy ? 1.05 : 0.85, 1.5);
    }
    this.localAttackInfo = null;
  }

  _stepRemoteViews(dt, now, st) {
    // Remote players advance with snapshot interpolation.
    const pushList = this._pushList;
    pushList.length = 0;
    for (const [id, view] of this.views) {
      if (id !== st.id) view.update(dt, now, null);
      const alive = this.phase === 'playing' ? view.animator.dead === false : false;
      const rec = view._physRec;
      rec.x = view.x;
      rec.z = view.z;
      rec.active = alive;
      pushList.push(rec);
    }
    this.physics.step(dt, pushList);
  }
}

// Camera, HUD and adaptive-resolution methods live in cameraView.js to keep this
// controller file small; they are bound to Game here.
Object.assign(Game.prototype, cameraViewMethods);
