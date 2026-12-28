// Animation state machine for the rigged GLB fighters.
// The vinish.dev knights carry Idle, Walk and Run clips. Attacks, the block, the
// parry, hit reactions, stun and the roll tuck are posed in code by turning the arm,
// spine and leg bones over the exact windup/active/recover window in shared/config.js,
// so gameplay timing, hitboxes, parries and reach stay exactly as they were.
import * as THREE from 'three';
import { GAME, WEAPONS, classAttackTiming, classRunSpeed } from '../shared/config.js';
import { GRIP_RADIUS } from '../gfx/weapons.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const easeOut = (t) => 1 - (1 - t) * (1 - t);
const easeIn = (t) => t * t;

// ---------------------------------------------------------------------------
// Code poses. The knight faces +Z; +X is its left side.
//   spine / chest / head: Euler triples [x, y, z] in radians from rest (order YXZ).
//     x > 0 leans forward, y > 0 twists to the left.
//   armR / armL: direction the UPPER arm points, as a vector [x, y, z] in the model
//     frame. elbowR / elbowL: direction of the forearm. blade: direction the weapon
//     points (it is held in Hand_R, so the hand is turned to aim the blade).
//     legR / legL: thigh direction. kneeR / kneeL: shin direction.
//     Directions are normalised when applied.
// Rest: the arms hang down and out at (minus / plus 0.64, -0.77, 0); legs straight
// down; the weapon points up and a little forward.
// ---------------------------------------------------------------------------
const SWINGS = {
  sword: {
    // Quick diagonal slash: blade up over the right shoulder, down and across to the left.
    light: {
      w: { armR: [-0.4, 0.2, -0.9], elbowR: [-0.25, 0.8, -0.55], blade: [-0.3, 0.6, -0.74], spine: [-0.06, -0.3, 0], chest: [-0.03, -0.22, 0], armL: [0.5, -0.45, 0.74], elbowL: [0.1, 0.2, 0.97] },
      s: { armR: [0.2, -0.35, 0.92], elbowR: [0.45, -0.6, 0.66], blade: [0.45, -0.5, 0.74], spine: [0.22, 0.35, 0], chest: [0.1, 0.28, 0], armL: [0.6, -0.7, -0.38], elbowL: [0.55, -0.8, -0.2] },
    },
    // Heavy overhead chop: both hands up high behind the head, then down the middle.
    heavy: {
      w: { armR: [-0.22, 0.6, -0.77], elbowR: [-0.12, 0.95, -0.28], blade: [0, 0.78, -0.63], spine: [-0.2, -0.18, 0], chest: [-0.14, -0.12, 0], armL: [0.24, 0.6, -0.77], elbowL: [0.12, 0.95, -0.28] },
      s: { armR: [0, -0.45, 0.89], elbowR: [0, -0.55, 0.83], blade: [0, -0.62, 0.78], spine: [0.42, 0.12, 0], chest: [0.22, 0.08, 0], armL: [0.03, -0.5, 0.86], elbowL: [0.02, -0.6, 0.8] },
    },
  },
  axe: {
    // Light: wide horizontal cut, drawn back on the right, then swept across the front.
    light: {
      w: { armR: [-0.9, -0.05, -0.43], elbowR: [-0.8, 0.05, -0.6], blade: [-0.9, 0.2, -0.39], spine: [-0.04, -0.5, 0], chest: [0, -0.3, 0], armL: [0.5, -0.5, 0.7], elbowL: [0.05, 0.15, 0.99] },
      s: { armR: [0.25, -0.15, 0.96], elbowR: [0.7, -0.2, 0.69], blade: [0.8, -0.15, 0.58], spine: [0.16, 0.45, 0], chest: [0.08, 0.3, 0], armL: [0.65, -0.6, -0.46], elbowL: [0.6, -0.75, -0.25] },
    },
    // Heavy: both hands overhead, down the middle.
    heavy: {
      w: { armR: [-0.22, 0.62, -0.75], elbowR: [-0.12, 0.95, -0.26], blade: [0, 0.82, -0.57], spine: [-0.24, -0.15, 0], chest: [-0.15, -0.1, 0], armL: [0.22, 0.62, -0.75], elbowL: [0.12, 0.95, -0.26] },
      s: { armR: [0, -0.42, 0.91], elbowR: [0, -0.52, 0.85], blade: [0, -0.6, 0.8], spine: [0.42, 0.12, 0], chest: [0.24, 0.08, 0], armL: [0, -0.46, 0.89], elbowL: [0, -0.56, 0.83] },
    },
  },
  hammer: {
    // Light: one-handed overhead-diagonal smash.
    light: {
      w: { armR: [-0.32, 0.55, -0.77], elbowR: [-0.22, 0.9, -0.38], blade: [-0.15, 0.75, -0.64], spine: [-0.14, -0.25, 0], chest: [-0.08, -0.18, 0], armL: [0.35, -0.45, 0.82], elbowL: [0.1, 0.2, 0.97] },
      s: { armR: [0.1, -0.45, 0.89], elbowR: [0.2, -0.6, 0.77], blade: [0.2, -0.62, 0.76], spine: [0.32, 0.28, 0], chest: [0.18, 0.2, 0], armL: [0.55, -0.65, -0.52], elbowL: [0.5, -0.8, -0.32] },
    },
    // Heavy: both hands high overhead, full-weight drop.
    heavy: {
      w: { armR: [-0.22, 0.62, -0.75], elbowR: [-0.12, 0.96, -0.25], blade: [0, 0.84, -0.54], spine: [-0.28, -0.12, 0], chest: [-0.18, -0.08, 0], armL: [0.22, 0.62, -0.75], elbowL: [0.12, 0.96, -0.25] },
      s: { armR: [0, -0.4, 0.92], elbowR: [0, -0.48, 0.88], blade: [0, -0.55, 0.84], spine: [0.48, 0.1, 0], chest: [0.28, 0.06, 0], armL: [0, -0.42, 0.9], elbowL: [0, -0.5, 0.87] },
    },
  },
  spear: {
    // Light: spear held level, cocked at the ribs, then a straight thrust forward.
    light: {
      w: { armR: [-0.5, -0.5, -0.7], elbowR: [-0.3, -0.1, 0.95], blade: [0.03, 0.1, 0.99], spine: [-0.05, -0.4, 0], chest: [0, -0.28, 0], armL: [0.35, -0.45, 0.82], elbowL: [0.2, -0.2, 0.96] },
      s: { armR: [-0.1, -0.02, 0.99], elbowR: [-0.06, -0.02, 0.99], blade: [0, 0.02, 1], spine: [0.2, 0.38, 0], chest: [0.08, 0.28, 0], armL: [0.55, -0.45, -0.7], elbowL: [0.55, -0.65, -0.53] },
    },
    // Heavy: longer wind-up, deeper lunge behind the thrust.
    heavy: {
      w: { armR: [-0.52, -0.45, -0.72], elbowR: [-0.35, -0.05, 0.93], blade: [0.02, 0.12, 0.99], spine: [-0.12, -0.55, 0], chest: [-0.05, -0.34, 0], armL: [0.35, -0.45, 0.82], elbowL: [0.2, -0.2, 0.96] },
      s: { armR: [-0.05, 0.04, 0.99], elbowR: [-0.02, 0.03, 1], blade: [0, 0, 1], spine: [0.32, 0.5, 0], chest: [0.12, 0.34, 0], armL: [0.6, -0.4, -0.69], elbowL: [0.6, -0.6, -0.53] },
    },
  },
};

// Guard: shield arm up across the front, weapon held ready.
const GUARD = { blade: [-0.15, 0.65, 0.74], armR: [-0.5, -0.55, 0.67], elbowR: [-0.2, 0.3, 0.93], armL: [0.25, -0.45, 0.86], elbowL: [-0.3, 0.55, 0.78], spine: [0.06, -0.12, 0], chest: [0.04, -0.08, 0] };
// Parry: a sharp push of the shield arm.
const PARRY = { blade: [-0.1, 0.7, 0.71], armR: [-0.5, -0.55, 0.67], elbowR: [-0.2, 0.3, 0.93], armL: [0.05, -0.3, 0.95], elbowL: [-0.1, 0.45, 0.89], spine: [0.02, 0.12, 0], chest: [0, 0.1, 0] };
// Hit reaction: knocked back and off balance, arms thrown out.
const HIT = { blade: [-0.6, 0.45, 0.66], armR: [-0.85, -0.35, -0.4], elbowR: [-0.6, 0.1, 0.79], armL: [0.85, -0.35, 0.4], elbowL: [0.7, 0.1, 0.71], spine: [-0.3, 0.12, 0], chest: [-0.26, 0.08, 0], head: [-0.3, 0.2, 0] };
// Stunned: hunched over, arms hanging, knees slack.
const STUN = { blade: [-0.3, -0.45, 0.84], armR: [-0.6, -0.75, 0.28], elbowR: [-0.45, -0.85, 0.28], armL: [0.6, -0.75, 0.28], elbowL: [0.45, -0.85, 0.28], spine: [0.36, 0.15, 0], chest: [0.3, 0.1, 0], head: [0.42, -0.1, 0], legR: [-0.08, -0.93, 0.36], kneeR: [-0.05, -0.97, 0.22], legL: [0.08, -0.93, 0.36], kneeL: [0.05, -0.97, 0.22] };
// Roll tuck: knees up, arms in, head down (scaled by how far into the roll we are).
const TUCK = { blade: [-0.2, 0.2, 0.96], armR: [-0.35, -0.6, 0.72], elbowR: [0.1, 0.35, 0.93], armL: [0.35, -0.6, 0.72], elbowL: [-0.1, 0.35, 0.93], spine: [0.6, 0, 0], chest: [0.4, 0, 0], head: [0.35, 0, 0], legR: [-0.12, -0.42, 0.9], kneeR: [-0.06, -0.9, -0.43], legL: [0.12, -0.42, 0.9], kneeL: [0.06, -0.9, -0.43] };

const POSE_KEYS = ['spine', 'chest', 'head', 'armR', 'elbowR', 'blade', 'armL', 'elbowL', 'legR', 'kneeR', 'legL', 'kneeL'];
const _tip = new THREE.Vector3();
const _base = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _qModel = new THREE.Quaternion();
const _qChain = new THREE.Quaternion();
const _qChain2 = new THREE.Quaternion();
const _qParent = new THREE.Quaternion();
const _qGroupInv = new THREE.Quaternion();
const _qChest = new THREE.Quaternion();
const _tgt = new THREE.Vector3();
const _downR = new THREE.Vector3(-0.64, -0.77, 0);
const _downL = new THREE.Vector3(0.64, -0.77, 0);
const _down = new THREE.Vector3(0, -1, 0);
// Fallback rest direction of the weapon tip (the rig supplies the real one as restDir.blade).
const _bladeRest = new THREE.Vector3(0, 0.939, 0.343);

const REST = {};

// Scratch pose buffers. Pose blending runs on every frame of a swing, so the result
// goes into one shared buffer per kind instead of a new object and arrays each frame.
// _applyPose reads the result straight away, before the next call can overwrite it.
const _mixOut = {};
const _scaleOut = {};
for (const key of POSE_KEYS) {
  _mixOut[key] = [0, 0, 0];
  _scaleOut[key] = [0, 0, 0];
}

/** Blend two pose dicts: t = 0 gives a, t = 1 gives b. Missing keys are zero. */
function mixPose(a, b, t) {
  for (const key of POSE_KEYS) {
    const pa = a[key];
    const pb = b[key];
    const o = _mixOut[key];
    const ax = pa ? pa[0] : 0;
    const ay = pa ? pa[1] : 0;
    const az = pa ? pa[2] : 0;
    const bx = pb ? pb[0] : 0;
    const by = pb ? pb[1] : 0;
    const bz = pb ? pb[2] : 0;
    o[0] = ax + (bx - ax) * t;
    o[1] = ay + (by - ay) * t;
    o[2] = az + (bz - az) * t;
  }
  return _mixOut;
}

/** Euler triple of `pose[key]` (zero when missing) as a quaternion. */
function setEuler(pose, key, q) {
  const a = pose[key];
  _euler.set(a ? a[0] : 0, a ? a[1] : 0, a ? a[2] : 0, 'YXZ');
  return q.setFromEuler(_euler);
}

/** Turn `q` from the bone's rest direction to the pose direction for `key`. */
function aimBone(rest, pose, key, q, fallback) {
  const a = pose[key];
  const r = rest[key] || fallback;
  _tgt.set(a ? a[0] : 0, a ? a[1] : 0, a ? a[2] : 0);
  if (_tgt.lengthSq() < 1e-6) return q.identity();
  _tgt.normalize();
  return q.setFromUnitVectors(r, _tgt);
}

/** Turn `q` so the weapon (a child of Hand_R) points along the pose blade direction. */
function aimBlade(rest, pose, q) {
  const a = pose.blade;
  _tgt.set(a ? a[0] : 0, a ? a[1] : 0, a ? a[2] : 0);
  if (_tgt.lengthSq() < 1e-6) _tgt.copy(_bladeRest);
  _tgt.normalize();
  return q.setFromUnitVectors(rest.blade || _bladeRest, _tgt);
}

/** Scale a pose dict by amp: 0 gives rest, 1 gives the full pose. */
function scalePose(pose, amp) {
  for (const key of POSE_KEYS) {
    const p = pose[key];
    const o = _scaleOut[key];
    o[0] = p ? p[0] * amp : 0;
    o[1] = p ? p[1] * amp : 0;
    o[2] = p ? p[2] * amp : 0;
  }
  return _scaleOut;
}

export class CharacterAnimator {
  constructor(rig, { trail = null } = {}) {
    this.rig = rig;
    this.trail = trail;
    this.weaponId = rig.weaponId;
    this.weaponLen = Math.max(0.3, (WEAPONS[this.weaponId] || WEAPONS.sword).range - GRIP_RADIUS);
    this.mixer = rig.mixer || null;
    this.clipMap = new Map();
    if (rig.clips) for (const c of rig.clips) this.clipMap.set(c.name, c);
    this.current = null;
    this.currentKey = '';
    this.currentName = '';

    this.state = 'idle';
    this.blocking = false;
    this.attack = null;
    this.dead = false;
    this.stunUntil = 0;
    this.hitUntil = 0;
    this.hitStrong = false;
    this.parryUntil = 0;
    this.freezeUntil = 0;

    this.animTime = 0;
    this.rootMotion = 0;
    this.lastNow = 0;
    // Bones turned by the code pose this frame (cleared back to rest at the next one).
    this._posed = [];
  }

  // ---- state machine --------------------------------------------------

  startAttack({ weapon, heavy = false, t0, aim = 0, timing = null }) {
    if (this.dead) return;
    const wid = weapon || this.weaponId;
    const w = WEAPONS[wid] || WEAPONS.sword;
    const tm = timing || classAttackTiming(this.rig.cls, heavy);
    this.weaponId = wid;
    this.weaponLen = Math.max(0.3, w.range - GRIP_RADIUS);
    this.attack = {
      weaponId: wid,
      heavy,
      t0,
      aim: clamp(aim || 0, -1, 1),
      timing: tm,
      lungeDist: heavy ? w.heavyLunge : w.lunge,
    };
    this.blocking = false;
    this.state = 'attack';
    this._forceNextClip();
  }

  cancelAttack() {
    if (this.state !== 'attack') return;
    this.attack = null;
    this.state = this.blocking ? 'block' : 'idle';
    this.rootMotion = 0;
    this._forceNextClip();
  }

  setBlocking(active) {
    if (this.dead) return;
    if (active) {
      if (this.state === 'hit' || this.state === 'stun') return;
      if (this.state === 'attack') this.attack = null;
      this.blocking = true;
      if (this.state !== 'parry') this.state = 'block';
    } else {
      this.blocking = false;
      if (this.state === 'block') this.state = 'idle';
    }
    this._forceNextClip();
  }

  hitReact(t0, hitUntil = null, strong = false) {
    if (this.dead) return;
    this.attack = null;
    this.blocking = false;
    this.state = 'hit';
    this.hitStrong = !!strong;
    this.hitUntil = hitUntil != null ? hitUntil : t0 + GAME.hitReactMs;
    this._forceNextClip();
  }

  /** Hold the current pose for a few milliseconds on impact (weapon stop). */
  freeze(now, ms) {
    if (ms > 0) this.freezeUntil = Math.max(this.freezeUntil, now + ms);
  }

  parry(now) {
    if (this.dead) return;
    this.attack = null;
    this.state = 'parry';
    this.parryUntil = now + 320;
    this._forceNextClip();
  }

  setStunned(until) {
    if (this.dead) return;
    // A clean hit reaction already covers its short hit-stun; only switch to the
    // stunned pose for longer stuns (parry, guard break) or when no reaction plays.
    if (this.state === 'hit' && until <= this.hitUntil + 220) return;
    this.attack = null;
    this.blocking = false;
    this.stunUntil = Math.max(this.stunUntil, until);
    this.state = 'stun';
    this._forceNextClip();
  }

  die() {
    if (this.dead) return;
    this.dead = true;
    this.state = 'death';
    this.attack = null;
    this.blocking = false;
    this.rootMotion = 0;
    this.clearPose();
    if (this.trail) this.trail.clear();
    this._forceNextClip();
    this.rig.weaponGroup.visible = true;
  }

  revive() {
    this.dead = false;
    this.state = 'idle';
    this.attack = null;
    this.blocking = false;
    this.stunUntil = 0;
    this.hitUntil = 0;
    this.hitStrong = false;
    this.parryUntil = 0;
    this.freezeUntil = 0;
    this.rootMotion = 0;
    if (this.trail) this.trail.clear();
    this.clearPose();
    if (this.mixer) this.mixer.stopAllAction();
    this.current = null;
    this.currentKey = '';
    this.currentName = '';
    this.rig.weaponGroup.visible = true;
    this.rig.setFlash(0);
    this._forceNextClip();
  }

  _forceNextClip() {
    this.currentKey = '';
  }

  // ---- clip control (locomotion: Idle, Walk, Run) -----------------------

  _action(name) {
    const clip = this.clipMap.get(name);
    if (!clip) return null;
    let a = this.mixer.existingAction(clip);
    if (!a) a = this.mixer.clipAction(clip);
    return a;
  }

  /** Switch to a looping clip. Returns the action, or null when the clip is missing. */
  _playLoop(name, timeScale = 1, fade = 0.18) {
    if (!this.mixer) return null;
    const k = `loop:${name}`;
    if (k === this.currentKey && this.current) {
      this.current.timeScale = timeScale;
      return this.current;
    }
    const next = this._action(name);
    if (!next) return null;
    next.reset();
    next.enabled = true;
    next.setLoop(THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = false;
    next.setEffectiveTimeScale(timeScale);
    next.setEffectiveWeight(1);
    next.play();
    if (this.current && this.current !== next) {
      this.current.crossFadeTo(next, fade, false);
      next.play();
    } else if (!this.current) {
      next.fadeIn(fade);
    }
    this.current = next;
    this.currentKey = k;
    this.currentName = name;
    return next;
  }

  // ---- code poses -------------------------------------------------------

  /** Put every bone turned by a code pose back to its rest orientation. */
  clearPose() {
    if (!this._posed.length) return;
    const rest = this.rig.restQuat || {};
    for (const key of this._posed) {
      const bone = this.rig.bones?.[key];
      if (!bone) continue;
      const q = rest[key];
      if (q) bone.quaternion.copy(q);
      else bone.quaternion.identity();
    }
    this._posed.length = 0;
  }

  /** True while a code pose is driving the limbs this frame. */
  get posing() {
    return this._posed.length > 0;
  }

  /**
   * Orient one bone so its model-space orientation is qModel. The parents' current
   * (already posed) orientation is read from the scene graph, so limb chains compose
   * like a real skeleton: shoulder -> forearm -> hand. Rest orientations of this rig
   * are the identity, so a model-space rotation is also the bone's local rotation
   * when its parents are at rest.
   */
  _poseBone(key, qModel) {
    const bone = this.rig.bones?.[key];
    if (!bone || !bone.parent) return;
    bone.parent.updateWorldMatrix(true, false);
    bone.parent.getWorldQuaternion(_qParent);
    _qParent.premultiply(_qGroupInv); // parent orientation in the model's frame
    bone.quaternion.copy(_qParent.invert()).multiply(qModel);
    this._posed.push(key);
  }

  /** Apply a pose dict (spine Euler triples; limb directions) to the rig bones. */
  _applyPose(pose) {
    // The model's world rotation is the same for every bone, so invert it once.
    this.rig.group.getWorldQuaternion(_qGroupInv).invert();
    // Spine chain: spine -> chest -> head (angles are relative to the parent bone).
    setEuler(pose, 'spine', _qChain);
    this._poseBone('spine', _qChain);
    setEuler(pose, 'chest', _qModel);
    _qChest.copy(_qChain).multiply(_qModel);
    this._poseBone('chest', _qChest);
    setEuler(pose, 'head', _qModel);
    _qChain2.copy(_qChest).multiply(_qModel);
    this._poseBone('head', _qChain2);
    // Limbs: turn each bone from its rest direction to the pose direction.
    const rest = this.rig.restDir || {};
    aimBone(rest, pose, 'armR', _qChain, _downR); this._poseBone('upperArmR', _qChain);
    aimBone(rest, pose, 'elbowR', _qChain, _downR); this._poseBone('lowerArmR', _qChain);
    // The weapon is a child of Hand_R, so turn the hand bone to aim the blade.
    aimBlade(rest, pose, _qChain);
    this._poseBone('handR', _qChain);
    aimBone(rest, pose, 'armL', _qChain, _downL); this._poseBone('upperArmL', _qChain);
    aimBone(rest, pose, 'elbowL', _qChain, _downL); this._poseBone('lowerArmL', _qChain);
    this._poseBone('handL', _qChain);
    aimBone(rest, pose, 'legR', _qChain, _down); this._poseBone('upperLegR', _qChain);
    aimBone(rest, pose, 'kneeR', _qChain, _down); this._poseBone('lowerLegR', _qChain);
    aimBone(rest, pose, 'legL', _qChain, _down); this._poseBone('upperLegL', _qChain);
    aimBone(rest, pose, 'kneeL', _qChain, _down); this._poseBone('lowerLegL', _qChain);
  }

  /** Attack pose: windup to the ready pose, fast swing to the strike pose, recover. */
  _attackPose(atk, atkSec) {
    const set = (SWINGS[atk.weaponId] || SWINGS.sword)[atk.heavy ? 'heavy' : 'light'];
    const tm = atk.timing;
    const wEnd = Math.max(0.02, tm.windup);
    const aEnd = wEnd + Math.max(0.02, tm.active);
    const rEnd = Math.max(aEnd + 0.02, tm.total);
    if (atkSec <= wEnd) return mixPose(REST, set.w, easeOut(clamp(atkSec / wEnd, 0, 1)));
    if (atkSec <= aEnd) return mixPose(set.w, set.s, easeIn(clamp((atkSec - wEnd) / (aEnd - wEnd), 0, 1)));
    return mixPose(set.s, REST, easeOut(clamp((atkSec - aEnd) / (rEnd - aEnd), 0, 1)));
  }

  /** Pick the code pose for the current state, or null when clips drive the body. */
  _statePose(now, state, atk, atkSec, ctx) {
    if (ctx.rollK > 0) return scalePose(TUCK, ctx.rollK);
    if (state === 'attack' && atk) return this._attackPose(atk, atkSec);
    if (state === 'block') return GUARD;
    if (state === 'parry') {
      const t = 320 - Math.max(0, this.parryUntil - now);
      return scalePose(PARRY, easeOut(clamp(t / 60, 0, 1)));
    }
    if (state === 'hit') {
      const rem = Math.max(0, this.hitUntil - now);
      const amp = clamp(rem / 110, 0, 1) * (this.hitStrong ? 1.25 : 1);
      return scalePose(HIT, amp);
    }
    if (state === 'stun') {
      const rem = Math.max(0, this.stunUntil - now);
      return scalePose(STUN, clamp(rem / 180, 0, 1));
    }
    return null;
  }

  // ---- per-frame update -----------------------------------------------

  /**
   * @param {number} dt seconds
   * @param {number} now server-synchronised time in ms
   * @param {object} ctx { rot, vx, vz, aim, stamina, health, dodging, rollK }
   * @returns {number} root motion distance to apply this frame (local player only)
   */
  update(dt, now, ctx = {}) {
    this.lastNow = now;
    this.animTime += dt;
    dt = Math.min(dt, 0.05);
    if (ctx.rollK === undefined) ctx.rollK = 0;

    if (this.dead) {
      // Dead and ragdolled: the physics bodies drive the bones.
      this.clearPose();
      if (this.mixer) this.mixer.update(dt);
      this.rootMotion = 0;
      return 0;
    }

    this._expireTimedStates(now);

    const state = this.state;
    const rig = this.rig;
    const rot = ctx.rot || 0;
    const animScale = state === 'stun' ? 0.22 : state === 'hit' ? 0.35 : state === 'parry' ? 0.45 : 1;
    const vx = (ctx.vx || 0) * animScale;
    const vz = (ctx.vz || 0) * animScale;
    const fwdX = Math.sin(rot);
    const fwdZ = Math.cos(rot);
    // Facing +Z (rot 0), the character's right is -X.
    const rightX = -Math.cos(rot);
    const rightZ = Math.sin(rot);
    const localFwd = vx * fwdX + vz * fwdZ;
    const localRight = vx * rightX + vz * rightZ;
    const effSpeed = Math.hypot(vx, vz);
    const run = classRunSpeed(rig.cls);

    const isAttack = state === 'attack' && this.attack;
    const atk = isAttack ? this.attack : null;
    const atkSecRaw = atk ? Math.max(0, (now - atk.t0) / 1000) : 0;
    const frozen = now < this.freezeUntil;

    if (this.mixer) {
      // Clear last frame's code pose first so the clips can write those bones again.
      this.clearPose();
      const pose = this._statePose(now, state, atk, atkSecRaw, ctx);
      // Keep the locomotion clip running under a code pose so the body still breathes
      // and steps, then lay the pose over the limb bones.
      this._clipLocomotion(effSpeed, localFwd, localRight, run);
      this.mixer.update(frozen ? 0 : dt);
      if (pose && !frozen) this._applyPose(pose);
    } else {
      this._updateFallback(dt, state, atk, atkSecRaw, effSpeed);
    }

    if (this.trail) this._updateTrail(rig, atk, atkSecRaw, now);

    // Root motion on attacks (unchanged from the original controller).
    const rm = frozen ? 0 : this._computeRootMotion(atk, dt, now);
    this.rootMotion = rm;
    return rm;
  }

  /** Drop an attack, hit, stun, parry or block state once its timer has run out. */
  _expireTimedStates(now) {
    const back = this.blocking ? 'block' : 'idle';
    if (this.state === 'attack' && this.attack) {
      const t = now - this.attack.t0;
      if (t >= this.attack.timing.total * 1000 + 40) {
        this.attack = null;
        this.state = back;
      }
    }
    if (this.state === 'hit' && now >= this.hitUntil) this.state = back;
    if (this.state === 'stun' && now >= this.stunUntil) this.state = back;
    if (this.state === 'parry' && now >= this.parryUntil) this.state = back;
    if (this.state === 'block' && !this.blocking) this.state = 'idle';
  }

  /** Weapon trail samples the real weapon mesh position while the swing is active. */
  _updateTrail(rig, atk, atkSec, now) {
    const trailTime = now / 1000;
    if (atk) {
      const tm = atk.timing;
      if (atkSec >= tm.windup - 0.015 && atkSec <= tm.windup + tm.active * 0.98) {
        rig.group.updateMatrixWorld(true);
        rig.weaponGroup.localToWorld(_tip.set(0, this.weaponLen, 0));
        rig.weaponGroup.localToWorld(_base.set(0, Math.min(0.55, this.weaponLen * 0.32), 0));
        this.trail.addSample(_base.x, _base.y, _base.z, _tip.x, _tip.y, _tip.z, trailTime);
      }
    }
    this.trail.update(trailTime);
  }

  _computeRootMotion(atk, dt, now) {
    if (!atk || atk.lungeDist <= 0.001) return 0;
    const tm = atk.timing;
    const ws = tm.windup * 0.55;
    const we = tm.windup + tm.active * 0.85;
    const nowS = now / 1000;
    const prevS = nowS - dt;
    const easeInOut = (t) => t * t * (3 - 2 * t);
    const uNow = clamp((nowS - atk.t0 / 1000 - ws) / (we - ws), 0, 1);
    const uPrev = clamp((prevS - atk.t0 / 1000 - ws) / (we - ws), 0, 1);
    return (easeInOut(uNow) - easeInOut(uPrev)) * atk.lungeDist;
  }

  /** Locomotion blend tree: idle, walk, run, strafe and backpedal use the three clips. */
  _clipLocomotion(effSpeed, localFwd, localRight, run) {
    if (effSpeed < 0.3) {
      this._playLoop('Idle', 1, 0.2);
      return;
    }
    const absF = Math.abs(localFwd);
    const absR = Math.abs(localRight);
    if (absR > absF * 1.15) {
      // No strafe clip: the run cycle, slowed, reads as a side step.
      this._playLoop('Run', clamp(effSpeed / 3.6, 0.4, 0.95), 0.14);
    } else if (localFwd < -0.25) {
      this._playLoop('Walk', clamp(effSpeed / GAME.walkSpeed, 0.55, 1.3), 0.14);
    } else if (effSpeed < 3.1) {
      this._playLoop('Walk', clamp(effSpeed / GAME.walkSpeed, 0.6, 1.7), 0.16);
    } else {
      this._playLoop('Run', clamp((effSpeed / run) * 1.15, 0.7, 1.45), 0.16);
    }
  }

  _updateFallback(dt, state, atk, atkSec, effSpeed) {
    const arms = this.rig.fallbackArms;
    if (!arms) return;
    const armR = arms.armR;
    const armL = arms.armL;
    const t = this.animTime;
    // Simple procedural stand-in so the game still works without the GLB models.
    let swing = 0;
    let lean = 0;
    if (state === 'attack' && atk) {
      const p = clamp(atkSec / atk.timing.total, 0, 1);
      swing = -1.5 + 2.6 * (p < 0.45 ? 0 : (p - 0.45) / 0.55);
      lean = Math.sin(p * Math.PI) * 0.3;
    } else if (state === 'block') {
      swing = -1.1;
      lean = 0.12;
    } else if (state === 'parry') {
      swing = -1.3;
    } else if (state === 'hit' || state === 'stun') {
      swing = 0.4;
      lean = -0.28;
    } else if (state === 'death') {
      swing = 0.9;
      lean = -1.1;
    }
    const stride = clamp(effSpeed / 3, 0, 1) * Math.sin(t * 10);
    armR.rotation.x = -0.35 + swing + stride * 0.35;
    armL.rotation.x = -stride * 0.45;
    this.rig.weaponGroup.rotation.x = 0.55 + lean;
    this.rig.weaponGroup.visible = true;
  }
}
