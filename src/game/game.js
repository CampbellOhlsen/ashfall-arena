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
    this.adaptiveWindow = [];
    this.adaptiveTime = 0;
    this.adaptiveEnabledAt = 0;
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
    this.post = createPostFX(renderer, scene, camera, {
      tier: this.tier,
    });
    this.weaponMats = buildWeaponMaterials(this.lib, this.arena.csm);
    this.charFactory = createCharacterFactory({ lib: this.lib, csm: this.arena.csm, weaponMats: this.weaponMats });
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
    // Give shader compilation a moment to settle before adaptive resolution reacts.
    this.adaptiveEnabledAt = performance.now() + 2500;
    renderer.setAnimationLoop((t) => this._loop(t));
  }
