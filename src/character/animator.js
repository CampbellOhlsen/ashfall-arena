// Animation state machine for the rigged GLB fighters.
// Body motion comes from the model's built-in animation clips, played through an
// AnimationMixer. Gameplay timing is untouched: attack clips are time-scaled to the
// exact windup/active/recover window in shared/config.js, so hitboxes, parries and
// reach stay the same as before.
import * as THREE from 'three';
import { GAME, WEAPONS, classAttackTiming, classRunSpeed } from '../shared/config.js';
import { GRIP_RADIUS } from '../gfx/weapons.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Weapon -> animation clip names from the KayKit Character Animations pack
// (Rig_Medium_CombatMelee). Clip timing is stretched over the class attack window.
const ATTACK_CLIPS = {
  sword: { light: 'Melee_1H_Attack_Slice_Diagonal', heavy: 'Melee_1H_Attack_Chop' },
  axe: { light: 'Melee_1H_Attack_Slice_Horizontal', heavy: 'Melee_2H_Attack_Chop' },
  hammer: { light: 'Melee_2H_Attack_Chop', heavy: 'Melee_2H_Attack_Slice' },
  spear: { light: 'Melee_1H_Attack_Stab', heavy: 'Melee_2H_Attack_Stab' },
};

const _tip = new THREE.Vector3();
const _base = new THREE.Vector3();

// Roll clip. KayKit Character Animations 1.1 has no forward-roll clip: its Dodge_Forward
// (a low, fast forward lunge) is the closest clip. The tumble itself is done on the rig's
// roll pivot in PlayerView, so the fighter visibly drops low, rolls over and stands up.
const ROLL_CLIP = 'Dodge_Forward';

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
    this._rollKey = '';
    if (this.trail) this.trail.clear();
    this._forceNextClip();
    this._playOneShot('Death_A', { timeScale: 1, fade: 0.08, key: 'death' });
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
    if (this.mixer) this.mixer.stopAllAction();
    this.current = null;
    this.currentKey = '';
    this.currentName = '';
    this._rollKey = '';
    this.rig.weaponGroup.visible = true;
    this.rig.setFlash(0);
    this._forceNextClip();
  }

  _forceNextClip() {
    this.currentKey = '';
  }

  // ---- clip control ---------------------------------------------------

  _action(name) {
    const clip = this.clipMap.get(name);
    if (!clip) return null;
    let a = this.mixer.existingAction(clip);
    if (!a) a = this.mixer.clipAction(clip);
    return a;
  }

  /**
   * Switch to a looping clip. Returns the action, or null when the clip is missing.
   */
  _playLoop(name, { timeScale = 1, fade = 0.18, key = null } = {}) {
    if (!this.mixer) return null;
    const k = key || `loop:${name}`;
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

  /**
   * Play a one-shot clip. `startAt` is seconds into the clip to jump to.
   */
  _playOneShot(name, { timeScale = 1, fade = 0.08, key = null, startAt = 0 } = {}) {
    if (!this.mixer) return null;
    const k = key || `once:${name}`;
    if (k === this.currentKey && this.current) return this.current;
    const next = this._action(name);
    if (!next) return null;
    next.reset();
    next.enabled = true;
    next.setLoop(THREE.LoopOnce, 1);
    next.clampWhenFinished = true;
    next.setEffectiveTimeScale(timeScale);
    next.setEffectiveWeight(1);
    next.play();
    if (startAt > 0) next.time = Math.min(startAt * timeScale, Math.max(0, next.getClip().duration - 0.01));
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

  _clipDuration(name) {
    const c = this.clipMap.get(name);
    return c ? c.duration : 0.6;
  }

  // ---- per-frame update -----------------------------------------------

  /**
   * @param {number} dt seconds
   * @param {number} now server-synchronised time in ms
   * @param {object} ctx { rot, vx, vz, aim, stamina, health, dodging }
   * @returns {number} root motion distance to apply this frame (local player only)
   */
  update(dt, now, ctx = {}) {
    this.lastNow = now;
    this.animTime += dt;
    dt = Math.min(dt, 0.05);

    if (this.dead) {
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
      this._updateClips(now, state, atk, atkSecRaw, ctx, effSpeed, localFwd, localRight, run);
      this.mixer.update(frozen ? 0 : dt);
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

  _updateClips(now, state, atk, atkSec, ctx, effSpeed, localFwd, localRight, run) {
    if (state === 'death') return this._playOneShot('Death_A', { timeScale: 1, fade: 0.08, key: 'death' });
    // A roll cancels the swing/guard, so it takes over as soon as the dodge window is on.
    if (this._tryRollClip(ctx, now)) return;
    if (state === 'attack' && atk) return this._clipAttack(atk, atkSec);
    if (state === 'block') return this._playLoop('Melee_Blocking', { timeScale: 1, fade: 0.1 });
    if (state === 'parry') return this._clipTimed('Melee_Block_Hit', 0.32, 0.04, `parry:${Math.round(this.parryUntil)}`);
    if (state === 'hit') {
      const clip = this.hitStrong ? 'Hit_B' : 'Hit_A';
      return this._clipTimed(clip, Math.max(0.2, (this.hitUntil - now) / 1000), 0.05, `hit:${this.hitStrong ? 'B' : 'A'}:${Math.round(this.hitUntil)}`);
    }
    if (state === 'stun') return this._clipTimed('Hit_B', Math.max(0.25, (this.stunUntil - now) / 1000), 0.08, `stun:${Math.round(this.stunUntil)}`);
    this._clipLocomotion(effSpeed, localFwd, localRight, run);
  }

  _clipAttack(atk, atkSec) {
    const set = ATTACK_CLIPS[atk.weaponId] || ATTACK_CLIPS.sword;
    const name = atk.heavy ? set.heavy : set.light;
    const key = `atk:${atk.t0}:${name}`;
    if (this.currentKey === key) return;
    const dur = this._clipDuration(name);
    const ts = dur > 0.05 ? dur / atk.timing.total : 1;
    // Start part-way in when the server event arrived late, so the visible swing
    // stays lined up with the active hit window.
    const startAt = clamp(atkSec, 0, atk.timing.total);
    this._playOneShot(name, { timeScale: ts, fade: 0.06, key, startAt });
  }

  /** One-shot clip stretched over a fixed duration (parry, hit, stun). */
  _clipTimed(name, seconds, fade, key) {
    const dur = this._clipDuration(name);
    this._playOneShot(name, { timeScale: dur / seconds, fade, key });
  }

  /**
   * Roll: the closest clip (Dodge_Forward) stretched over the 280 ms roll window while
   * the dodge i-frames are active. One key per roll, so the clip plays once, fast, and
   * locomotion takes over again the moment the roll ends. Works in every roll direction;
   * the direction is applied as a body yaw/tumble on the rig's roll pivot in PlayerView.
   */
  _tryRollClip(ctx, now) {
    if (!ctx.dodging) {
      this._rollKey = '';
      return false;
    }
    if (!this._rollKey) this._rollKey = `roll:${Math.round(now)}`;
    this._clipTimed(ROLL_CLIP, GAME.dodgeMs / 1000, 0.04, this._rollKey);
    return true;
  }

  /** Locomotion blend tree: idle, walk, run, strafe, backpedal. */
  _clipLocomotion(effSpeed, localFwd, localRight, run) {
    if (effSpeed < 0.3) {
      this._playLoop('Idle_A', { timeScale: 1, fade: 0.2 });
      return;
    }
    const absF = Math.abs(localFwd);
    const absR = Math.abs(localRight);
    if (absR > absF * 1.15) {
      const name = localRight > 0 ? 'Running_Strafe_Right' : 'Running_Strafe_Left';
      this._playLoop(name, { timeScale: clamp(effSpeed / 3.6, 0.55, 1.5), fade: 0.14 });
    } else if (localFwd < -0.25) {
      this._playLoop('Walking_Backwards', { timeScale: clamp(effSpeed / GAME.walkSpeed, 0.55, 1.5), fade: 0.14 });
    } else if (effSpeed < 3.1) {
      this._playLoop('Walking_A', { timeScale: clamp(effSpeed / GAME.walkSpeed, 0.6, 1.7), fade: 0.16 });
    } else {
      this._playLoop('Running_A', { timeScale: clamp((effSpeed / run) * 1.15, 0.7, 1.45), fade: 0.16 });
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
