// Game controller: rendering, input, local movement prediction, network events,
// camera, cinematic mode, physics, occlusion culling, and HUD updates.
import * as THREE from 'three';
import {
  GAME,
  WEAPONS,
  PILLARS,
  ARENA,
  groundHeight,
  resolvePlayerCollisions,
  forwardOf,
  rightOf,
  clamp,
  attackTiming,
  attackStamina,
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

const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const FLOOR = 0;
const LOOK_SENS = 0.0024;
const PITCH_MIN = 0.04;
const PITCH_MAX = 1.05;
const STEER_YAW_RATE = 2.5;
const STEER_PITCH_RATE = 1.15;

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
    this.autoCinematic = false;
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
    this.frameTimes = [];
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
    this._hudState = null;
    this._boundHandlers = [];
  }

  async init() {
    const canvas = this.canvas;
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
    this.minPixelRatio = low ? 0.45 : 0.6;
    this.maxPixelRatio = low ? Math.min(dpr, 0.85) : Math.min(dpr, 1.4);
    this.pixelRatio = low ? Math.min(this.maxPixelRatio, 0.62) : Math.min(this.maxPixelRatio, 1.2);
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
    this.weaponMats = buildWeaponMaterials(this.lib, this.arena.csm);
    this.charFactory = createCharacterFactory({ lib: this.lib, csm: this.arena.csm, weaponMats: this.weaponMats });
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

  _on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this._boundHandlers.push([target, type, fn, opts]);
  }

  // -----------------------------------------------------------------------
  // Input
  // -----------------------------------------------------------------------

  _bindInput() {
    const canvas = this.canvas;

    this._on(window, 'keydown', (e) => {
      const active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
      if (e.code === 'F3') {
        e.preventDefault();
        this.showStats = !this.showStats;
        return;
      }
      if (e.code === 'KeyC' && !e.repeat) {
        if (this.sessionActive && (this.phase === 'playing' || this.manualCinematic)) {
          this.manualCinematic = !this.manualCinematic;
          this.ui.toast?.(this.manualCinematic ? 'Cinematic camera on' : 'Cinematic camera off');
        }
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
    });

    this._on(window, 'keyup', (e) => {
      this.keys.delete(e.code);
    });

    this._on(window, 'blur', () => {
      this.keys.clear();
      this._stopLocalBlock(true);
      this.pointer.seen = false;
    });

    this._on(document, 'mouseleave', () => {
      this.pointer.seen = false;
    });

    this._on(canvas, 'contextmenu', (e) => e.preventDefault());

    // Every click still attacks. The same press captures the mouse when it is not
    // captured yet; if capture is blocked (embedded preview frames), cursor steering
    // takes over so mouse look never competes with attacking.
    this._on(canvas, 'pointerdown', (e) => {
      if (!this.controlsEnabled) return;
      if (e.button !== 0 && e.button !== 2) return;
      if (!this.pointerLocked) this._requestPointerLock();
      if (e.button === 0) this._primaryAttack();
      else this._startBlock();
    });

    this._on(window, 'pointermove', (e) => {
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

    this._on(window, 'pointerup', (e) => {
      if (e.button === 2) this._stopLocalBlock(true);
    });

    this._on(canvas, 'wheel', (e) => {
      if (!this.controlsEnabled) return;
      e.preventDefault();
      this.local.camDist = clamp(this.local.camDist + Math.sign(e.deltaY) * 0.45, 5.6, 10.5);
    }, { passive: false });

    this._on(document, 'pointerlockchange', () => {
      const locked = document.pointerLockElement === canvas;
      const wasLocked = this.pointerLocked;
      this.pointerLocked = locked;
      this.ui.setMouseLock?.(locked && !this.touch);
      if (locked) {
        this.lockEverWorked = true;
        this.lockFailed = false;
        this._ignoreUnlock = false;
        this._resumeFromPause();
      } else {
        this._stopLocalBlock(true);
        const ignored = this._ignoreUnlock;
        this._ignoreUnlock = false;
        // Esc released the mouse while a round is live: pause and show "Click to resume".
        if (wasLocked && !ignored && !this.touch && this.controlsAllowed && this.phase === 'playing') {
          this._enterPause();
        }
      }
    });

    this._on(document, 'pointerlockerror', () => {
      if (!this.pointerLocked) {
        this.lockFailed = true;
        // Capture is not available (for example in an embedded preview frame):
        // resume right away and let cursor steering turn the view.
        this._resumeFromPause();
      }
    });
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
    const curve = (v) => {
      const a = Math.abs(v);
      if (a <= 0.06) return 0;
      const t = (a - 0.06) / 0.94;
      return Math.sign(v) * t * t * (3 - 2 * t);
    };
    const fade = idle < 140 ? 1 : Math.max(0, 1 - (idle - 140) / 240);
    const sx = curve(nx);
    const sy = curve(ny);
    if (sx !== 0) st.camYaw -= sx * STEER_YAW_RATE * fade * dt;
    if (sy !== 0) st.camPitch = clamp(st.camPitch + sy * STEER_PITCH_RATE * fade * dt, PITCH_MIN, PITCH_MAX);
  }

  setControlsEnabled(enabled) {
    const wasAllowed = this.controlsAllowed;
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
      void wasAllowed;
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

  async playMenuMusic() {
    // Reserved for future audio; no audio assets ship with this version.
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
      weapon: p.weapon,
      armor: p.armor,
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
    this.phase = snap.phase;
    this.snapshot = snap;

    const present = new Set();
    for (const p of snap.players) {
      present.add(p.id);
      let view = this.views.get(p.id);
      const isLocal = p.id === this.local.id;

      // Rebuild the visual when the loadout changes (lobby or while dead).
      if (view && (view.weapon !== p.weapon || view.armor !== p.armor)) {
        const wasDead = view.animator.dead;
        this._disposeView(p.id);
        view = null;
        if (isLocal) {
          this.forceRespawn = this.forceRespawn || wasDead;
        }
      }
      if (!view) {
        view = this._createView(p);
        if (isLocal) this.forceRespawn = true;
      }
      if (!isLocal && (p.x !== view.tx || p.z !== view.tz) && !view.initialized) {
        view.setPosition(p.x, p.z, p.rot);
      }

      if (isLocal) {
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
          view.setStunned(now + 160);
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
      } else {
        view.applySnapshot(p, now);
      }
      view.name = p.name;
      view.slot = p.slot;
    }

    // Drop views for players who left.
    for (const id of [...this.views.keys()]) {
      if (!present.has(id)) this._disposeView(id);
    }

    if (snap.phase !== 'playing' && this.local.blocking) {
      this._stopLocalBlock(false);
    }
    this.hudDirty = true;
  }

  onRoundStart(msg) {
    this._syncServerClock({ t: msg.t0 });
    this.decals.clear();
    this.physics.resetProps();
    this.forceRespawn = true;
    this.localAttackInfo = null;
    this.manualCinematic = false;
    const st = this.local;
    st.vx = 0;
    st.vz = 0;
    st.blocking = false;
    st.respawnIn = 0;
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
      const fake = { x: msg.x, z: msg.z, rot: msg.rot, hp: GAME.maxHealth, st: GAME.maxStamina, alive: true };
      this._teleportLocal(fake, view, true);
      this.forceRespawn = false;
    } else {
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
    const reasons = { stamina: 'Not enough stamina', stunned: 'You are stunned', blocking: 'Lower your guard first', busy: 'Still recovering', dodging: 'Cannot attack while dodging' };
    if (reasons[msg.reason]) this.ui.toast?.(reasons[msg.reason]);
  }

  onDodge(msg) {
    const view = this.views.get(msg.id);
    if (!view) return;
    view.animator.cancelAttack();
    view.activeAttackSeq = null;
    const gy = groundHeight(view.x, view.z);
    this.particles.dust(view.x, gy + 0.15, view.z, 7);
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

    this.particles.sparks(msg.x, msg.y, msg.z, 28, msg.dirX * 1.5, msg.dirZ * 1.5);
    this.decals.impact(msg.x, msg.z, 0.95);

    if (attacker) {
      attacker.flash = Math.max(attacker.flash, 0.55);
      attacker.setStunned(now + stun);
      if (isAttackerLocal) {
        this._stopLocalBlock(false);
        if (this.localAttackInfo) this.localAttackInfo.cancelled = true;
        this.ui.toast?.('Parried! You are stunned');
      }
    }
    if (defender) {
      defender.flash = Math.max(defender.flash, 0.4);
      defender.onParried(now);
    }
    const camDist = attacker ? this.camera.position.distanceTo(this._tmpV.set(attacker.x, attacker.y + 1.3, attacker.z)) : 99;
    if (camDist < 9) this.local.shake = Math.max(this.local.shake, 0.22);
    this.ui.parryFeedback?.({ parried: isAttackerLocal, parriedSomeone: isDefenderLocal, x: msg.x, y: msg.y, z: msg.z });
  }

  onHit(msg) {
    const now = this.serverNow();
    const attacker = this.views.get(msg.attacker);
    const target = this.views.get(msg.target);
    const isAttackerLocal = msg.attacker === this.local.id;
    const isTargetLocal = msg.target === this.local.id;
    if (isAttackerLocal && this.localAttackInfo) this.localAttackInfo.hit = true;

    // Parries already produced their own sparks/timing in onParry.
    if (msg.parried) return;

    const hitX = msg.hx;
    const hitY = msg.hy;
    const hitZ = msg.hz;

    if (msg.blocked && !msg.guardBroken) {
      this.particles.sparks(hitX, hitY, hitZ, 12, msg.dirX * 0.8, msg.dirZ * 0.8);
      if (target) target.flash = Math.max(target.flash, 0.38);
      this.ui.hitFeedback?.(msg, isAttackerLocal, isTargetLocal);
      return;
    }

    if (msg.blocked && msg.guardBroken) {
      this.particles.sparks(hitX, hitY, hitZ, 20, msg.dirX * 1.2, msg.dirZ * 1.2);
      this.decals.impact(msg.tx, msg.tz, 0.9);
      if (target) {
        target.flash = Math.max(target.flash, 0.85);
        target.setStunned(now + GAME.guardBreakStunMs);
      }
      if (isTargetLocal) {
        this._stopLocalBlock(false);
        this.ui.toast?.('Guard broken!');
      }
      this.ui.hitFeedback?.(msg, isAttackerLocal, isTargetLocal);
      if (this.camera.position.distanceTo(this._tmpV.set(msg.tx, groundHeight(msg.tx, msg.tz) + 1.2, msg.tz)) < 9) {
        this.local.shake = Math.max(this.local.shake, 0.32);
      }
      return;
    }

    // Clean hit.
    const strength = clamp(2.2 + msg.damage * 0.055 + (msg.heavy ? 1.2 : 0), 2.2, 5.8);
    if (target) {
      this.particles.blood(hitX, hitY, hitZ, msg.dirX, msg.dirZ, msg.killed ? 34 : 18, msg.heavy ? 1.25 : 1);
      this.decals.blood(msg.tx + (Math.random() - 0.5) * 0.8, msg.tz + (Math.random() - 0.5) * 0.8, msg.killed ? 1.75 : 0.95 + Math.random() * 0.25);
      if (msg.killed) {
        this.decals.blood(msg.tx + (Math.random() - 0.5) * 1.3, msg.tz + (Math.random() - 0.5) * 1.3, 1.25 + Math.random() * 0.4);
      }
      // Weapon scratches on a nearby pillar add environmental wear.
      const mark = this.decals.addNearPillar(hitX, hitZ, hitY, this.localAttackInfo && isAttackerLocal && this.localAttackInfo.heavy ? 'impact' : 'scratch', msg.heavy ? 1.05 : 0.8, 2.4);
      void mark;
      if (msg.killed) {
        if (!target.deadHandled) target.die(msg.dirX, msg.dirZ, strength + 0.8, 2.2);
      } else {
        target.onHitReact(msg.dirX, msg.dirZ, strength, now, false);
      }
    }

    if (isTargetLocal) {
      this.local.hp = msg.health;
      this._stopLocalBlock(false);
      if (msg.killed) {
        this.local.alive = false;
        this.local.vx = 0;
        this.local.vz = 0;
      }
      this.local.shake = Math.max(this.local.shake, msg.killed ? 0.55 : 0.32);
      this.ui.hitFeedback?.(msg, false, true);
    } else if (isAttackerLocal) {
      this.ui.hitFeedback?.(msg, true, false);
    }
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
    }
    this.ui.killFeed?.(msg);
    this.hudDirty = true;
  }

  onNotice(msg) {
    if (msg.event === 'join') this.ui.toast?.(`${msg.name} joined the room`);
    else if (msg.event === 'leave') this.ui.toast?.(`${msg.name} left the room`);
  }

  onError(msg) {
    if (msg && msg.message) this.ui.toast?.(msg.message, 'error');
  }

  onDisconnect(reason) {
    this.clearSession();
    this.ui.disconnected?.(reason || 'Connection lost');
  }

  clearSession() {
    this.setControlsEnabled(false);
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
    this.forceRespawn = false;
    this.localAttackInfo = null;
    this.serverOffsetInit = false;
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
    if (anim.state === 'attack' && anim.attack && now - anim.attack.t0 < anim.attack.timing.total * 1000) return;
    if (anim.state === 'stun' || anim.state === 'hit' || anim.state === 'parry') return;

    const heavy = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const weapon = view.weapon;
    const cost = attackStamina(weapon, heavy);
    if (st.stamina + 0.6 < cost) {
      this.ui.toast?.('Not enough stamina');
      return;
    }
    const timing = attackTiming(weapon, heavy);
    st.stamina = Math.max(0, st.stamina - cost);
    st.seq += 1;
    const seq = st.seq;
    anim.startAttack({ weapon, heavy, t0: now, aim: st.aim, timing });
    view.activeAttackSeq = seq;
    this.localAttackInfo = { seq, hit: false, cancelled: false, resolved: false, weapon, heavy, t0: now };
    this._send({ type: 'attack', seq, heavy, aim: +st.aim.toFixed(3) });
  }

  _startBlock() {
    if (!this._canAct()) return;
    const st = this.local;
    const view = this.views.get(st.id);
    if (!view) return;
    const anim = view.animator;
    if (st.blocking) return;
    if (anim.state === 'stun' || anim.state === 'hit' || anim.state === 'parry') return;
    if (st.stamina <= 2) return;
    if (this.localAttackInfo && !this.localAttackInfo.resolved) this.localAttackInfo.cancelled = true;
    st.blocking = true;
    anim.setBlocking(true);
    view.activeAttackSeq = null;
    view.animator.blocking = true;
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
    const f = forwardOf(this.local.camYaw);
    const r = rightOf(this.local.camYaw);
    let dx = f.x * iz + r.x * ix;
    let dz = f.z * iz + r.z * ix;
    const l = Math.hypot(dx, dz);
    if (l > 1e-5) {
      dx /= l;
      dz /= l;
    }
    return { dx, dz, hasInput: l > 1e-5, ix, iz };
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
    const dir = this._inputWorldDir();
    let dx = dir.dx;
    let dz = dir.dz;
    if (!dir.hasInput) {
      dx = Math.sin(st.rot);
      dz = Math.cos(st.rot);
    }
    st.stamina = Math.max(0, st.stamina - GAME.dodgeStamina);
    st.dodgeActiveUntil = nowPerf + GAME.dodgeMs;
    st.dodgeReadyAt = nowPerf + GAME.dodgeCooldownMs;
    st.dodgeDirX = dx;
    st.dodgeDirZ = dz;
    st.vx = dx * 10.8;
    st.vz = dz * 10.8;
    if (st.blocking) this._stopLocalBlock(false);
    if (this.localAttackInfo && !this.localAttackInfo.resolved) this.localAttackInfo.cancelled = true;
    anim.cancelAttack();
    view.activeAttackSeq = null;
    this.particles.dust(st.x, groundHeight(st.x, st.z) + 0.15, st.z, 6);
    this._send({ type: 'dodge', dx, dz });
  }

  _updateLocalMovement(dt, now, view) {
    const st = this.local;
    const canAct = this._canAct();
    const nowPerf = performance.now();

    if (!canAct) {
      st.vx *= Math.exp(-dt * 14);
      st.vz *= Math.exp(-dt * 14);
      st.dodging = false;
      st.aim = clamp(0.6 - st.camPitch * 1.9, -1, 1);
      if (this.phase === 'playing') {
        st.x = clamp(st.x + st.vx * dt, -ARENA.radius, ARENA.radius);
        st.z = clamp(st.z + st.vz * dt, -ARENA.radius, ARENA.radius);
      }
      return;
    }

    const animState = view.animator.state;
    const dodging = nowPerf < st.dodgeActiveUntil;
    st.dodging = dodging;
    if (dodging) {
      st.vx = st.dodgeDirX * 10.8;
      st.vz = st.dodgeDirZ * 10.8;
    } else {
      const dir = this._inputWorldDir();
      let maxSpeed = GAME.runSpeed;
      if (st.blocking) maxSpeed *= GAME.blockMoveMult;
      else if (animState === 'attack' && view.animator.attack) {
        maxSpeed *= view.animator.attack.heavy ? GAME.heavyMoveMult : GAME.attackMoveMult;
      } else if (animState === 'parry') {
        maxSpeed *= 0.5;
      }
      if (animState === 'stun') maxSpeed = 0.45;
      else if (animState === 'hit') maxSpeed = Math.min(maxSpeed, 1.6);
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

    let nx = st.x + st.vx * dt;
    let nz = st.z + st.vz * dt;
    const safe = resolvePlayerCollisions(nx, nz, ARENA.playerRadius);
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
  // Camera
  // -----------------------------------------------------------------------

  _collideCamera(from, desired) {
    // from and desired are Vector3. Shorten the camera boom if a pillar or the outer
    // ruin ring blocks the view.
    const dx = desired.x - from.x;
    const dy = desired.y - from.y;
    const dz = desired.z - from.z;
    let tHit = 1.0;
    const A = dx * dx + dz * dz;
    if (A > 1e-6) {
      for (const p of PILLARS) {
        const fx = from.x - p.x;
        const fz = from.z - p.z;
        const r = p.r + 0.34;
        const B = 2 * (fx * dx + fz * dz);
        const C = fx * fx + fz * fz - r * r;
        const disc = B * B - 4 * A * C;
        if (disc < 0) continue;
        const sq = Math.sqrt(disc);
        const t = (-B - sq) / (2 * A);
        if (t > 0.05 && t < tHit) tHit = t;
      }
      // Keep the camera inside the outer ruin ring.
      const endR = Math.hypot(desired.x, desired.z);
      if (endR > 22.2) {
        // Solve |from.xz + t*dir.xz| = 22.2 for the smaller root near the end.
        const b = 2 * (from.x * dx + from.z * dz);
        const c = from.x * from.x + from.z * from.z - 22.2 * 22.2;
        const disc = b * b - 4 * A * c;
        if (disc > 0) {
          const sq = Math.sqrt(disc);
          const t1 = (-b - sq) / (2 * A);
          const t2 = (-b + sq) / (2 * A);
          const t = t1 > 0.05 ? t1 : t2;
          if (t > 0.05 && t < tHit) tHit = t;
        }
      }
    }
    const t = Math.max(0.16, tHit - 0.04);
    const x = from.x + dx * t;
    const y = from.y + dy * t;
    const z = from.z + dz * t;
    return { x, y: Math.max(y, groundHeight(x, z) + 0.35), z };
  }

  // The reticle sits on the camera's centre aim point: a fixed 50% / 50% of the screen.
  // The camera looks along the character's forward direction, and the attack aim is
  // computed from that same centre ray, so reticle, facing and hit height always agree.
  _updateCrosshair() {
    if (this._crosshairKey === 'center') return;
    const el = this.crosshairEl || (this.crosshairEl = document.getElementById('crosshair'));
    if (!el) return;
    this._crosshairKey = 'center';
    el.style.left = '50%';
    el.style.top = '50%';
  }

  /**
   * Attack height (aim) taken from the screen-centre aim ray: where the camera's centre
   * ray crosses the weapon-reach plane in front of the fighter. The same value drives
   * the HUD readout and the command sent to the server, where it sets the swing height
   * used by the hit test (tipAt in shared/config.js).
   */
  _updateAimFromCamera(view) {
    const st = this.local;
    const fallback = () => clamp(0.6 - st.camPitch * 1.9, -1, 1);
    if (!view || !this.camera) {
      st.aim = fallback();
      return;
    }
    const w = WEAPONS[view.weapon] || WEAPONS.sword;
    const gy = groundHeight(view.x, view.z);
    const f = forwardOf(st.rot);
    const cam = this.camera;
    cam.getWorldDirection(this._tmpV2);
    const denom = this._tmpV2.x * f.x + this._tmpV2.z * f.z;
    if (denom <= 0.05) {
      st.aim = fallback();
      return;
    }
    const planeX = view.x + f.x * w.range;
    const planeZ = view.z + f.z * w.range;
    const t = ((planeX - cam.position.x) * f.x + (planeZ - cam.position.z) * f.z) / denom;
    const tipY = cam.position.y + this._tmpV2.y * t;
    st.aim = clamp((tipY - gy - 1.2) / 0.62, -1, 1);
  }

  _updateCamera(dt, nowPerf) {
    const cam = this.camera;
    const st = this.local;
    const view = st.id ? this.views.get(st.id) : null;

    // Shake decays independently of camera mode.
    st.shake = Math.max(0, st.shake - dt * 1.8);
    let shakeX = 0;
    let shakeY = 0;
    if (st.shake > 0.001) {
      const s = st.shake * st.shake * 0.35;
      shakeX = (Math.random() - 0.5) * s;
      shakeY = (Math.random() - 0.5) * s;
    }

    const hasSession = !!st.id && this.sessionActive;
    const autoCine = hasSession && this.phase === 'ended';
    const cinematic = hasSession && (this.manualCinematic || autoCine);
    this.cinematicActive = cinematic;

    if (!hasSession || this.phase === 'lobby' || (this.phase !== 'playing' && this.phase !== 'ended')) {
      // Menu/lobby orbit around the arena.
      const t = this.time;
      const ang = t * 0.055 + 0.7;
      const rad = 14.2 + Math.sin(t * 0.09) * 0.9;
      cam.position.set(Math.sin(ang) * rad, 5.6 + Math.sin(t * 0.12) * 0.6, Math.cos(ang) * rad);
      cam.lookAt(0, 1.9, 0);
      cam.fov = 55;
      cam.updateProjectionMatrix();
      this.cinematicFocus = 15;
      return { focus: 15, cinematic: false };
    }

    if (cinematic) {
      // Cinematic orbit around the center of the action.
      let cx = 0;
      let cy = 1.2;
      let cz = 0;
      let n = 0;
      for (const p of this.snapshot?.players || []) {
        const v = this.views.get(p.id);
        if (!v) continue;
        if (p.alive || n === 0) {
          cx += v.x;
          cz += v.z;
          cy += groundHeight(v.x, v.z) + 1.1;
          n++;
        }
      }
      if (n > 0) {
        cx /= n;
        cz /= n;
        cy /= n;
      }
      const t = this.time;
      const ang = t * 0.12 + 0.9;
      const rad = 8.8 + Math.sin(t * 0.13) * 1.1;
      cam.position.set(cx + Math.sin(ang) * rad, cy + 2.9 + Math.sin(t * 0.19) * 0.55, cz + Math.cos(ang) * rad);
      // Keep the orbit from clipping into a pillar.
      const safe = this._collideCamera(this._tmpV.set(cx, cy, cz), cam.position);
      cam.position.set(safe.x, Math.max(safe.y, cy + 1.2), safe.z);
      cam.lookAt(cx, cy + 0.25, cz);
      cam.fov = 46;
      cam.updateProjectionMatrix();
      const focus = cam.position.distanceTo(this._tmpV.set(cx, cy + 0.3, cz));
      return { focus: Math.max(3, focus), cinematic: true };
    }

    // Third-person follow camera.
    const targetX = view ? view.x : st.x;
    const targetZ = view ? view.z : st.z;
    const gy = groundHeight(targetX, targetZ);
    const target = this._tmpV.set(targetX, gy + 1.5, targetZ);
    const f = forwardOf(st.camYaw);
    const r = rightOf(st.camYaw);
    const dist = st.camDist;
    const horiz = Math.cos(st.camPitch) * dist;
    const vert = Math.sin(st.camPitch) * dist;
    const shoulder = 0.42;
    const from = this._tmpV2.set(target.x + r.x * shoulder, target.y, target.z + r.z * shoulder);
    const desired = new THREE.Vector3(
      from.x - f.x * horiz + shakeX,
      from.y + vert + 0.25 + shakeY,
      from.z - f.z * horiz,
    );
    const safe = this._collideCamera(from, desired);
    cam.position.set(safe.x, safe.y, safe.z);
    cam.lookAt(target.x + f.x * 1.0 + r.x * shoulder, target.y + 0.12, target.z + f.z * 1.0 + r.z * shoulder);
    if (cam.fov !== 58) {
      cam.fov = 58;
      cam.updateProjectionMatrix();
    }
    return { focus: 0, cinematic: false };
  }

  // -----------------------------------------------------------------------
  // Occlusion culling
  // -----------------------------------------------------------------------

  _occlusionCull() {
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
    // Also skip small prop LODs that are completely hidden behind a pillar.
    for (const prop of this.physics.props) {
      const b = prop.body;
      const hidden = this.occlusion.isPropOccluded(camPos, b.position.x, b.position.y, b.position.z, 0.38);
      prop.lod.visible = !hidden;
      if (hidden) count++;
    }
    this.stats.occluded = count;
  }

  // -----------------------------------------------------------------------
  // HUD and stats
  // -----------------------------------------------------------------------

  _buildHud() {
    const st = this.local;
    const snap = this.snapshot;
    const view = st.id ? this.views.get(st.id) : null;
    const self = snap ? snap.players.find((p) => p.id === st.id) : null;
    return {
      connected: !!st.id && this.sessionActive,
      phase: this.phase,
      room: this.roomCode,
      selfId: st.id,
      hostId: snap?.hostId || null,
      host: !!snap && snap.hostId === st.id,
      me: {
        hp: Math.round(st.hp),
        stamina: Math.round(st.stamina),
        alive: st.alive,
        blocking: st.blocking,
        waiting: !st.alive && this.phase === 'playing',
        respawnIn: self?.respawnIn || 0,
        weapon: view?.weapon || self?.weapon || 'sword',
        armor: view?.armor || self?.armor || 'vanguard',
        aim: st.aim,
        dodging: st.dodging,
        cinematic: this.cinematicActive,
        manualCinematic: this.manualCinematic,
      },
      timeLeft: snap?.timeLeft || 0,
      timeLeftMs: snap?.timeLeftMs || 0,
      scoreLimit: snap?.scoreLimit || GAME.scoreLimit,
      roundSeconds: snap?.roundSeconds || GAME.roundSeconds,
      players: (snap?.players || []).map((p) => ({
        id: p.id,
        name: p.name,
        slot: p.slot,
        host: p.host,
        weapon: p.weapon,
        armor: p.armor,
        score: p.score,
        kills: p.kills,
        deaths: p.deaths,
        alive: p.alive,
        hp: p.hp,
        respawnIn: p.respawnIn,
      })),
      winnerId: snap?.winnerId ?? null,
      isDraw: !!snap?.isDraw,
      stats: this.showStats ? this.stats : null,
      statsVisible: this.showStats,
    };
  }

  _updateHud(nowPerf) {
    if (!this.hudDirty && nowPerf - this.lastHudAt < 90) return;
    this.lastHudAt = nowPerf;
    this.hudDirty = false;
    this._hudState = this._buildHud();
    this.ui.updateHud?.(this._hudState);
  }

  _updateStats(rawDt, nowPerf) {
    // Use the real (unclamped) frame time so the readout and adaptive controller
    // see real hitches instead of the simulation's 50 ms clamp.
    const ms = Math.min(Math.max(rawDt, 0.0001) * 1000, 2000);
    this.frameTimes.push(ms);
    if (this.frameTimes.length > 60) this.frameTimes.shift();
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.stats.fps = avg > 0 ? 1000 / avg : 0;
    this.stats.ms = avg;
    this.stats.pixelRatio = this.pixelRatio;
    this.stats.views = this.views.size;
    this.stats.bodies = this.physics.world.bodies.length;
    this.stats.drops = this.physics.drops.length;

    // The render resolution is fixed for the whole session. Resizing the canvas or
    // a render target while a round is live clears the drawing buffer and makes
    // the frame flash black, so the size only follows real window resizes.

    if (nowPerf - this.lastStatsAt > 250) {
      this.lastStatsAt = nowPerf;
      this.ui.updateStats?.({ ...this.stats, visible: this.showStats });
    }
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
      const localView = this.views.get(st.id);
      this._updateMouseSteer(dt, nowPerf);
      if (localView) {
        this._updateLocalMovement(dt, now, localView);
        const prevState = localView.animator.state;
        const ctx = {
          x: st.x,
          z: st.z,
          rot: st.rot,
          vx: st.vx,
          vz: st.vz,
          aim: st.aim,
          dodging: st.dodging,
        };
        const rm = localView.update(dt, now, ctx);
        // Root motion on heavy attacks is part of the swing and is predicted locally.
        if (rm > 0 && this.phase === 'playing' && st.alive) {
          const nx = st.x + Math.sin(st.rot) * rm;
          const nz = st.z + Math.cos(st.rot) * rm;
          const safe = resolvePlayerCollisions(nx, nz, ARENA.playerRadius);
          st.x = safe.x;
          st.z = safe.z;
          localView.x = localView.tx = st.x;
          localView.z = localView.tz = st.z;
          localView.rig.group.position.x = st.x;
          localView.rig.group.position.z = st.z;
        }
        // When a local swing ends without contact, leave a scratch if a pillar was in reach.
        if (prevState === 'attack' && localView.animator.state !== 'attack') {
          const info = this.localAttackInfo;
          if (info && !info.hit && !info.cancelled) {
            const w = WEAPONS[info.weapon] || WEAPONS.sword;
            const reach = Math.max(1.4, w.range - 0.35);
            const px = st.x + Math.sin(st.rot) * reach;
            const pz = st.z + Math.cos(st.rot) * reach;
            const mark = this.decals.addNearPillar(px, pz, 1.35 + st.aim * 0.35, 'scratch', info.heavy ? 1.05 : 0.85, 1.5);
            void mark;
          }
          this.localAttackInfo = null;
        }
        this._sendState();
      }

      // Remote players advance with snapshot interpolation.
      const pushList = [];
      for (const [id, view] of this.views) {
        if (id !== st.id) view.update(dt, now, null);
        const alive = this.phase === 'playing' ? view.animator.dead === false : false;
        pushList.push({ id, x: view.x, z: view.z, active: alive });
      }
      this.physics.step(dt, pushList);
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
}
