// Procedural animation for the humanoid rig.
// - target-space blend tree (idle / walk / run / strafe)
// - two-bone IK for planted feet and for hands that hold the weapon
// - animation state machine: idle, move, attack, block, parry, hit, stun, death
// - root motion on heavy attacks, weapon trails, balance lean, and face morphs
import * as THREE from 'three';
import {
  GAME,
  WEAPONS,
  groundHeight,
  attackTiming,
} from '../shared/config.js';
import { REST, ARM_LENGTHS, LEG_LENGTHS } from './rig.js';
import { GRIP_RADIUS } from '../gfx/weapons.js';

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const easeInOut = (t) => t * t * (3 - 2 * t);

const _hip = new THREE.Vector3();
const _parentQ = new THREE.Quaternion();
const _invParentQ = new THREE.Quaternion();
const _toTarget = new THREE.Vector3();
const _dirT = new THREE.Vector3();
const _endPoint = new THREE.Vector3();
const _perp = new THREE.Vector3();
const _knee = new THREE.Vector3();
const _upDir = new THREE.Vector3();
const _lowDir = new THREE.Vector3();
const _qU = new THREE.Quaternion();
const _qL = new THREE.Quaternion();
const _qTmp = new THREE.Quaternion();
const _footQ = new THREE.Quaternion();
const _footTilt = new THREE.Quaternion();
const _targetWS = new THREE.Vector3();
const _poleW = new THREE.Vector3();
const _vTmp = new THREE.Vector3();

/** World-space two-bone IK. Rest direction of both bones is -Y. */
function solveLimb(upper, lower, targetWorld, poleWorld, L1, L2, groupQuat, isFoot = false, footBone = null, footTiltX = 0) {
  upper.getWorldPosition(_hip);
  upper.parent.getWorldQuaternion(_parentQ);
  _toTarget.copy(targetWorld).sub(_hip);
  let d = _toTarget.length();
  if (d < 1e-5) {
    _toTarget.set(0, -1, 0);
    d = 1e-5;
  }
  _dirT.copy(_toTarget).multiplyScalar(1 / d);
  const maxD = L1 + L2 - 0.006;
  const cd = clamp(d, 0.14, maxD);
  _endPoint.copy(_hip).addScaledVector(_dirT, cd);
  _perp.copy(poleWorld).addScaledVector(_dirT, -poleWorld.dot(_dirT));
  if (_perp.lengthSq() < 1e-6) _perp.set(0, 0, 1);
  _perp.normalize();
  const a = (L1 * L1 - L2 * L2 + cd * cd) / (2 * cd);
  const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
  _knee.copy(_hip).addScaledVector(_dirT, a).addScaledVector(_perp, h);
  _upDir.copy(_knee).sub(_hip).normalize();
  _lowDir.copy(_endPoint).sub(_knee).normalize();

  _qU.setFromUnitVectors(DOWN, _upDir);
  _qL.setFromUnitVectors(DOWN, _lowDir);

  _invParentQ.copy(_parentQ).invert();
  upper.quaternion.copy(_invParentQ).multiply(_qU);
  _qTmp.copy(_qU).invert();
  lower.quaternion.copy(_qTmp).multiply(_qL);

  if (isFoot && footBone) {
    // Keep the sole flat on the ground, rotated into the character's facing.
    _footTilt.setFromAxisAngle(new THREE.Vector3(1, 0, 0), footTiltX);
    _footQ.copy(groupQuat).multiply(_footTilt);
    _qTmp.copy(_qL).invert();
    footBone.quaternion.copy(_qTmp).multiply(_footQ);
  }
}

/** Pull a grip target toward the right shoulder if the arm cannot reach it. */
function pullGripIntoReach(grip, dir, sx, sy, sz, maxReach = 0.525) {
  _vTmp.copy(grip).addScaledVector(dir, 0.07);
  _vTmp.x -= sx;
  _vTmp.y -= sy;
  _vTmp.z -= sz;
  const d = _vTmp.length();
  if (d > maxReach) {
    grip.addScaledVector(_vTmp.multiplyScalar(1 / d), maxReach - d);
  }
}

export class CharacterAnimator {
  constructor(rig, { trail = null } = {}) {
    this.rig = rig;
    this.bones = rig.bones;
    this.trail = trail;
    this.weaponId = rig.weaponId;
    this.weaponLen = (WEAPONS[this.weaponId] || WEAPONS.sword).range - GRIP_RADIUS;

    this.state = 'idle';
    this.blocking = false;
    this.attack = null;
    this.dead = false;
    this.stunUntil = 0;
    this.hitUntil = 0;
    this.parryUntil = 0;

    this.animTime = 0;
    this.movePhase = 0;
    this.leanX = 0;
    this.leanZ = 0;
    this.pain = 0;
    this.rage = 0;
    this.rootMotion = 0;
    this.lastNow = 0;
    this.dodgeLean = 0;
  }

  // ---- state machine --------------------------------------------------

  startAttack({ weapon, heavy = false, t0, aim = 0, timing = null }) {
    if (this.dead) return;
    const wid = weapon || this.weaponId;
    const w = WEAPONS[wid] || WEAPONS.sword;
    const tm = timing || attackTiming(wid, heavy);
    this.weaponId = wid;
    this.weaponLen = w.range - GRIP_RADIUS;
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
  }

  cancelAttack() {
    if (this.state !== 'attack') return;
    this.attack = null;
    this.state = this.blocking ? 'block' : 'idle';
    this.rootMotion = 0;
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
  }

  hitReact(t0, hitUntil = null) {
    if (this.dead) return;
    this.attack = null;
    this.blocking = false;
    this.state = 'hit';
    this.hitUntil = hitUntil != null ? hitUntil : t0 + GAME.hitReactMs;
  }

  parry(now) {
    if (this.dead) return;
    this.attack = null;
    this.state = 'parry';
    this.parryUntil = now + 320;
  }

  setStunned(until) {
    if (this.dead) return;
    this.attack = null;
    this.blocking = false;
    this.stunUntil = Math.max(this.stunUntil, until);
    this.state = 'stun';
  }

  die() {
    if (this.dead) return;
    this.dead = true;
    this.state = 'death';
    this.attack = null;
    this.blocking = false;
    this.rootMotion = 0;
    if (this.trail) this.trail.clear();
    this.rig.weaponGroup.visible = false;
  }

  revive() {
    this.dead = false;
    this.state = 'idle';
    this.attack = null;
    this.blocking = false;
    this.stunUntil = 0;
    this.hitUntil = 0;
    this.parryUntil = 0;
    this.rootMotion = 0;
    this.pain = 0;
    this.rage = 0;
    this.leanX = 0;
    this.leanZ = 0;
    if (this.trail) this.trail.clear();
    this.rig.weaponGroup.visible = true;
    this.rig.setSkeletonVisible(true);
    this.rig.setFace(0, 0);
    this.rig.setFlash(0);
  }

  // ---- per-frame update -----------------------------------------------

  /**
   * @param {number} dt seconds
   * @param {number} now server-synchronised time in ms
   * @param {object} ctx { rot, vx, vz, aim, stamina, health, dodging }
   * @returns {number} root motion distance to apply this frame (local player only)
   */
  update(dt, now, ctx) {
    this.lastNow = now;
    this.animTime += dt;
    if (this.dead) {
      this.rootMotion = 0;
      return 0;
    }
    dt = Math.min(dt, 0.05);

    // Expire timed states.
    if (this.state === 'attack' && this.attack) {
      const t = now - this.attack.t0;
      if (t >= this.attack.timing.total * 1000 + 40) {
        this.attack = null;
        this.state = this.blocking ? 'block' : 'idle';
      }
    }
    if (this.state === 'hit' && now >= this.hitUntil) this.state = this.blocking ? 'block' : 'idle';
    if (this.state === 'stun' && now >= this.stunUntil) this.state = this.blocking ? 'block' : 'idle';
    if (this.state === 'parry' && now >= this.parryUntil) this.state = this.blocking ? 'block' : 'idle';
    if (this.state === 'block' && !this.blocking) this.state = 'idle';

    const state = this.state;
    const group = this.rig.group;
    const bones = this.bones;
    const rig = this.rig;
    const rot = ctx.rot || 0;
    const animScale = state === 'stun' ? 0.22 : state === 'hit' ? 0.35 : state === 'parry' ? 0.45 : 1;
    const vx = (ctx.vx || 0) * animScale;
    const vz = (ctx.vz || 0) * animScale;
    const fwdX = Math.sin(rot);
    const fwdZ = Math.cos(rot);
    // Facing +Z (rot 0), the character's right is -X. Keep localRight positive
    // for motion toward that right side so strafe blends match A/D movement.
    const rightX = -Math.cos(rot);
    const rightZ = Math.sin(rot);
    const localFwd = vx * fwdX + vz * fwdZ;
    const localRight = vx * rightX + vz * rightZ; // toward the character's right (local -X)
    const effSpeed = Math.hypot(vx, vz);
    const run = GAME.runSpeed;
    const wF = clamp(localFwd / run, 0, 1.2);
    const wB = clamp(-localFwd / run, 0, 1.2);
    const wR = clamp(localRight / run, 0, 1.2);
    const wL = clamp(-localRight / run, 0, 1.2);
    const amount = clamp(effSpeed / GAME.walkSpeed, 0, 1);
    const idleW = clamp(1 - effSpeed / GAME.walkSpeed, 0, 1);
    const cycleRate = 9.0 + clamp(effSpeed / run, 0, 1.15) * 4.4;
    this.movePhase += dt * cycleRate * clamp(effSpeed / 0.45, 0, 1);
    const phase = this.movePhase;

    // Pose modifiers from the state machine.
    let crouch = 0;
    let pitchExtra = 0;
    let twist = 0;
    let rollExtra = 0;
    let headExtra = 0;
    let aimIdle = clamp(ctx.aim || 0, -1, 1);
    let extraSwayX = 0;

    const isBlock = state === 'block';
    const isAttack = state === 'attack' && this.attack;
    const atk = isAttack ? this.attack : null;
    const atkElapsed = atk ? now - atk.t0 : 0;
    const atkSec = atk ? clamp(atkElapsed / 1000, 0, atk.timing.total + 0.15) : 0;
    const weaponArc = atk ? (WEAPONS[atk.weaponId] || WEAPONS.sword).arc * (atk.heavy ? 1.08 : 1) : 0;

    if (isBlock) {
      crouch = 0.06;
      pitchExtra = 0.08;
      twist = 0.14;
    } else if (isAttack) {
      crouch = 0.045 + (atk.heavy ? 0.03 : 0);
      const tm = atk.timing;
      if (weaponArc < 1) {
        // Spear: wind up twisted right, then drive the shoulder through.
        if (atkSec < tm.windup) twist = -0.34 * smoothstep(0, tm.windup, atkSec);
        else if (atkSec < tm.windup + tm.active) twist = -0.34 + 0.52 * smoothstep(0, 1, (atkSec - tm.windup) / tm.active);
        else twist = 0.18 * (1 - smoothstep(0, 1, (atkSec - tm.windup - tm.active) / tm.recover));
        pitchExtra = 0.08 + (atk.heavy ? 0.08 : 0) + 0.06 * Math.sin(clamp(atkSec / tm.total, 0, 1) * Math.PI);
      } else {
        if (atkSec < tm.windup) twist = (weaponArc / 2 + 0.36) * -0.42 * smoothstep(0, tm.windup, atkSec);
        else if (atkSec < tm.windup + tm.active) twist = (-(weaponArc / 2) + weaponArc * ((atkSec - tm.windup) / tm.active)) * 0.42;
        else twist = (weaponArc / 2) * 0.42 * (1 - smoothstep(0, 1, (atkSec - tm.windup - tm.active) / tm.recover));
        pitchExtra = 0.07 + (atk.heavy ? 0.1 : 0) + 0.07 * Math.sin(clamp(atkSec / tm.total, 0, 1) * Math.PI);
      }
    } else if (state === 'parry') {
      crouch = 0.035;
      twist = -0.26;
      rollExtra = 0.06;
      pitchExtra = 0.04;
    } else if (state === 'hit') {
      const hp = clamp(1 - (this.hitUntil - now) / GAME.hitReactMs, 0, 1);
      const ha = Math.sin(Math.min(1, hp) * Math.PI);
      crouch = 0.03 + 0.02 * ha;
      pitchExtra = -0.3 * ha;
      twist = 0.2 * ha;
      rollExtra = 0.16 * ha;
      extraSwayX = 0.03 * ha;
    } else if (state === 'stun') {
      crouch = 0.085;
      pitchExtra = 0.3;
      rollExtra = 0.13 * Math.sin(this.animTime * 2.7);
      headExtra = 0.3;
      extraSwayX = Math.sin(this.animTime * 2.2) * 0.035;
    } else {
      // Idle breathing layered into the locomotion blend tree.
      pitchExtra = 0.018 * Math.sin(this.animTime * 1.7) * idleW;
      rollExtra = Math.sin(phase) * 0.018 * amount;
    }

    const dodgeTarget = ctx.dodging ? 1 : 0;
    this.dodgeLean += (dodgeTarget - this.dodgeLean) * (1 - Math.exp(-dt * 14));
    if (this.dodgeLean > 0.02) {
      crouch += 0.12 * this.dodgeLean;
      pitchExtra += 0.26 * this.dodgeLean;
    }

    // Balance lean (procedural): strafe and acceleration lean, smoothed.
    const targetLeanZ = clamp(localRight / run, -1.2, 1.2) * 0.11 + Math.sin(phase) * 0.022 * amount;
    const targetLeanX = clamp(localFwd / run, -1, 1.2) * 0.065 + (isAttack ? 0.035 : 0);
    const leanK = 1 - Math.exp(-dt * 8);
    this.leanZ += (targetLeanZ - this.leanZ) * leanK;
    this.leanX += (targetLeanX - this.leanX) * leanK;

    // ---- Reset core bones ------------------------------------------------
    _footTilt.identity();
    bones.root.position.set(0, 0, 0);
    bones.root.quaternion.identity();
    bones.pelvis.quaternion.identity();
    // Pelvis drops at full stride so the IK legs can always reach the ground.
    const bob =
      -0.03 -
      0.075 * amount -
      crouch -
      0.035 * Math.abs(Math.sin(phase)) * amount +
      0.008 * Math.sin(this.animTime * 1.7) * idleW -
      0.02 * this.dodgeLean;
    const swayX =
      Math.sin(phase) * 0.017 * amount -
      clamp(localRight / run, -1, 1) * 0.024 +
      extraSwayX +
      (state === 'stun' ? Math.sin(this.animTime * 2.2) * 0.03 : 0);
    const swayZ = clamp(localFwd / run, -1, 1) * 0.018;
    bones.pelvis.position.set(REST.pelvis[0] + swayX, REST.pelvis[1] + bob, REST.pelvis[2] + swayZ);

    bones.spine.rotation.set(
      this.leanX * 0.55 + pitchExtra * 0.45,
      twist * 0.42,
      this.leanZ * 0.55 + rollExtra * 0.42 + Math.sin(phase) * 0.03 * amount,
    );
    bones.chest.rotation.set(this.leanX * 0.45 + pitchExtra * 0.55, twist * 0.58, this.leanZ * 0.45 + rollExtra * 0.58);
    bones.neck.rotation.set(-pitchExtra * 0.3 + headExtra * 0.35, -twist * 0.35, -this.leanZ * 0.25);
    bones.head.rotation.set(
      -this.leanX * 0.35 - pitchExtra * 0.22 + headExtra - (isAttack ? atk.aim * 0.06 : aimIdle * 0.1),
      -twist * 0.42,
      -this.leanZ * 0.25,
    );

    // Reset limbs before updating matrices so IK starts from known positions.
    bones.upperArmL.quaternion.identity();
    bones.lowerArmL.quaternion.identity();
    bones.handL.quaternion.identity();
    bones.upperArmR.quaternion.identity();
    bones.lowerArmR.quaternion.identity();
    bones.handR.quaternion.identity();
    bones.upperLegL.quaternion.identity();
    bones.lowerLegL.quaternion.identity();
    bones.footL.quaternion.identity();
    bones.upperLegR.quaternion.identity();
    bones.lowerLegR.quaternion.identity();
    bones.footR.quaternion.identity();
    group.updateMatrixWorld(true);

    // ---- Leg IK: feet follow the real ground height ----------------------
    const guardStance = isBlock || state === 'parry' ? 1 : 0;
    const attackStance = isAttack ? 0.55 : 0;
    const stance = guardStance + attackStance;
    const gq = group.quaternion;
    for (const side of ['L', 'R']) {
      const sign = side === 'L' ? 1 : -1;
      const legOff = side === 'L' ? 0 : Math.PI;
      const strideF = 0.34 * (wF - wB);
      const strideSide = 0.16 * (wR - wL);
      const zOff = stance * (side === 'L' ? 0.075 : -0.05) + (side === 'L' ? 0.015 : -0.015);
      const fz = zOff + Math.sin(phase + legOff) * strideF;
      const lateral = -Math.sin(phase + legOff) * strideSide - clamp(localRight / run, -1, 1) * 0.06;
      const xOff = sign * (0.115 + 0.035 * stance) + lateral;
      const lift =
        Math.max(0, Math.cos(phase + legOff)) * (0.085 * (wF + wB) + 0.07 * (wR + wL));
      const lateralLift = Math.max(0, Math.cos(phase + legOff + Math.PI * 0.5)) * 0.05 * (wR + wL);
      // Find the ground under the target foot (uneven stones and dais steps).
      _vTmp.set(xOff, 0, fz).applyQuaternion(gq).add(group.position);
      const groundLocal = groundHeight(_vTmp.x, _vTmp.z) - group.position.y;
      const targetLocalY = groundLocal + 0.032 + lift + lateralLift + 0.02 * this.dodgeLean;
      _targetWS.set(xOff, targetLocalY, fz).applyQuaternion(gq).add(group.position);
      _poleW.set(sign * 0.22, 0.12, 1.0).normalize().applyQuaternion(gq);
      solveLimb(
        bones[`upperLeg${side}`],
        bones[`lowerLeg${side}`],
        _targetWS,
        _poleW,
        LEG_LENGTHS.upper,
        LEG_LENGTHS.lower,
        gq,
        true,
        bones[`foot${side}`],
        0,
      );
    }

    // ---- Weapon pose ------------------------------------------------------
    const pose = this.computeWeaponPose(now, ctx, {
      phase,
      amount,
      bob,
      idleGripY: 1.005 + bob * 0.55,
      idleGripZ: 0.09,
      state,
      atk,
      atkSec,
      weaponArc,
    });

    // ---- Arm IK: hands follow the animated weapon / swing naturally ------
    for (const side of ['L', 'R']) {
      const sign = side === 'L' ? 1 : -1;
      const localTarget = side === 'R' ? pose.handR : pose.handL;
      _targetWS.copy(localTarget).applyQuaternion(gq).add(group.position);
      _poleW.set(sign * 0.85, -0.35, -0.65).normalize().applyQuaternion(gq);
      solveLimb(
        bones[`upperArm${side}`],
        bones[`lowerArm${side}`],
        _targetWS,
        _poleW,
        ARM_LENGTHS.upper,
        ARM_LENGTHS.lower,
        gq,
        false,
      );
    }

    // ---- Apply weapon transform (character-local) -------------------------
    rig.weaponGroup.position.copy(pose.pos);
    rig.weaponGroup.quaternion.copy(pose.quat);
    rig.weaponGroup.visible = true;

    // ---- Weapon trail ------------------------------------------------------
    if (this.trail) {
      const trailTime = now / 1000;
      if (isAttack && atk) {
        const tm = atk.timing;
        const t = atkSec;
        if (t >= tm.windup - 0.015 && t <= tm.windup + tm.active * 0.98) {
          _vTmp.copy(pose.pos).addScaledVector(pose.dir, this.weaponLen);
          const tipW = group.localToWorld(_vTmp.clone());
          _targetWS.copy(pose.pos).addScaledVector(pose.dir, Math.min(0.55, this.weaponLen * 0.32));
          const baseW = group.localToWorld(_targetWS.clone());
          this.trail.addSample(baseW, tipW, trailTime);
        }
      }
      this.trail.update(trailTime);
    }

    // ---- Face morph targets (pain / rage) ---------------------------------
    let painT = 0;
    let rageT = 0;
    const health = ctx.health != null ? ctx.health : 100;
    if (state === 'hit') painT = 0.95;
    else if (state === 'stun') painT = 0.5;
    else if (state === 'parry') painT = 0.35;
    if (health < 35) painT = Math.max(painT, 0.35);
    if (isAttack) rageT = 0.85;
    else if (isBlock) rageT = 0.35;
    else if (ctx.dodging) rageT = 0.3;
    if (health < 35) rageT = Math.max(rageT, 0.5);
    const faceK = 1 - Math.exp(-dt * 14);
    this.pain += (painT - this.pain) * faceK;
    this.rage += (rageT - this.rage) * faceK;
    rig.setFace(this.pain, this.rage);

    // ---- Root motion on attacks -------------------------------------------
    let rm = 0;
    if (atk && atk.lungeDist > 0.001) {
      const tm = atk.timing;
      const ws = tm.windup * 0.55;
      const we = tm.windup + tm.active * 0.85;
      const nowS = now / 1000;
      const prevS = nowS - dt;
      const uNow = clamp((nowS - atk.t0 / 1000 - ws) / (we - ws), 0, 1);
      const uPrev = clamp((prevS - atk.t0 / 1000 - ws) / (we - ws), 0, 1);
      rm = (easeInOut(uNow) - easeInOut(uPrev)) * atk.lungeDist;
    }
    this.rootMotion = rm;
    return rm;
  }

  // ---- Procedural weapon + hand targets ---------------------------------

  computeWeaponPose(now, ctx, p) {
    const { phase, amount, bob, idleGripY, idleGripZ, state, atk, atkSec, weaponArc } = p;
    const w = WEAPONS[this.weaponId] || WEAPONS.sword;
    const aimIdle = clamp(ctx.aim || 0, -1, 1);
    const aim = atk ? atk.aim : aimIdle;

    // Idle / locomotion carry pose (one-handed at the right side).
    const baseDirById = {
      sword: [-0.24, 0.74, 0.56],
      axe: [-0.3, 0.68, 0.52],
      hammer: [-0.2, 0.78, 0.5],
      spear: [-0.08, 0.36, 0.92],
    };
    const idleDir = new THREE.Vector3(...(baseDirById[this.weaponId] || baseDirById.sword));
    idleDir.x += Math.sin(phase) * 0.05 * amount;
    idleDir.y += Math.sin(this.animTime * 2.1) * 0.015 * amount;
    idleDir.normalize();
    const idleGrip = new THREE.Vector3(
      -0.3,
      idleGripY + Math.abs(Math.cos(phase)) * 0.028 * amount,
      idleGripZ + Math.sin(phase) * 0.075 * amount + 0.02,
    );
    const qIdle = new THREE.Quaternion().setFromUnitVectors(UP, idleDir);
    const idleHandR = idleGrip.clone().addScaledVector(idleDir, 0.07);
    const idleHandL = new THREE.Vector3(
      0.32,
      0.94 + bob * 0.45 + Math.abs(Math.sin(phase)) * 0.02,
      0.07 - Math.sin(phase) * 0.17 * amount,
    );

    let pos = idleGrip.clone();
    let quat = qIdle.clone();
    let dir = idleDir.clone();
    let handR = idleHandR;
    let handL = idleHandL;

    const gripR = GRIP_RADIUS + 0.0;
    const supportDist = this.weaponId === 'spear' ? 0.2 : -0.12;

    if (state === 'block') {
      const tremor = ctx.stamina != null && ctx.stamina < 30 ? Math.sin(this.animTime * 34) * 0.007 : 0;
      dir = new THREE.Vector3(0.64 + Math.sin(this.animTime * 1.6) * 0.015 + tremor, 0.7, 0.28).normalize();
      pos = new THREE.Vector3(-0.08 + tremor, 1.2 + aimIdle * 0.03 + bob * 0.3 + tremor * 0.6, 0.43);
      quat = new THREE.Quaternion().setFromUnitVectors(UP, dir);
      pullGripIntoReach(pos, dir, -0.245, 1.46, 0);
      handR = pos.clone().addScaledVector(dir, 0.07);
      handL = pos.clone().addScaledVector(dir, 0.3);
    } else if (state === 'parry') {
      const pp = clamp(1 - (this.parryUntil - now) / 320, 0, 1);
      const flick = Math.sin(pp * Math.PI) * 0.12;
      dir = new THREE.Vector3(0.84 + flick, 0.48, 0.2).normalize();
      pos = new THREE.Vector3(-0.02, 1.34 + bob * 0.2, 0.44 + flick * 0.3);
      quat = new THREE.Quaternion().setFromUnitVectors(UP, dir);
      pullGripIntoReach(pos, dir, -0.245, 1.46, 0);
      handR = pos.clone().addScaledVector(dir, 0.07);
      handL = pos.clone().addScaledVector(dir, 0.24);
    } else if (state === 'stun') {
      dir = new THREE.Vector3(-0.12 + Math.sin(this.animTime * 2.2) * 0.08, -0.42, 0.86).normalize();
      pos = new THREE.Vector3(-0.37 + Math.sin(this.animTime * 2.2) * 0.03, 0.88, 0.2 + Math.sin(this.animTime * 1.9) * 0.03);
      quat = new THREE.Quaternion().setFromUnitVectors(UP, dir);
      handR = pos.clone().addScaledVector(dir, 0.07);
      handL = new THREE.Vector3(0.31, 0.9 + Math.sin(this.animTime * 2.4) * 0.04, 0.17);
    } else if (state === 'hit') {
      const hp = clamp(1 - (this.hitUntil - now) / GAME.hitReactMs, 0, 1);
      const ha = Math.sin(Math.min(1, hp) * Math.PI);
      dir = new THREE.Vector3(-0.3, 0.5 + 0.12 * ha, 0.62).normalize();
      pos = new THREE.Vector3(-0.34 - 0.06 * ha, 1.0 + 0.06 * ha + bob * 0.35, 0.05 + 0.13 * ha);
      quat = new THREE.Quaternion().setFromUnitVectors(UP, dir);
      handR = pos.clone().addScaledVector(dir, 0.07);
      handL = new THREE.Vector3(0.3, 0.98 + 0.1 * ha, 0.15 + 0.08 * ha);
    } else if (state === 'attack' && atk) {
      const tm = atk.timing;
      const heavy = atk.heavy;
      const support = this.weaponId === 'spear' ? supportDist : -0.12;
      if (weaponArc < 1) {
        // ---- Spear thrust ------------------------------------------------
        const dW = new THREE.Vector3(0, aim * 0.12 + 0.05, 1).normalize();
        const gW = new THREE.Vector3(-0.28, 1.28 + aim * 0.18, 0.02 - (heavy ? 0.03 : 0));
        const qW = new THREE.Quaternion().setFromUnitVectors(UP, dW);
        if (atkSec < tm.windup) {
          const pe = easeInOut(clamp(atkSec / tm.windup, 0, 1));
          pos.lerpVectors(idleGrip, gW, pe);
          quat.slerpQuaternions(qIdle, qW, pe);
          dir.copy(idleDir).lerp(dW, pe).normalize();
          pullGripIntoReach(pos, dir, -0.245, 1.46, 0);
          handR = pos.clone().addScaledVector(dir, 0.07);
          handL = pos.clone().addScaledVector(dir, support).add(new THREE.Vector3(0.03, 0, 0));
        } else if (atkSec < tm.windup + tm.active) {
          const pp = clamp((atkSec - tm.windup) / tm.active, 0, 1);
          const lateral = -(pp - 0.5) * 0.34;
          dir = new THREE.Vector3(lateral * 0.58, aim * 0.12 + 0.03, 1).normalize();
          pos = new THREE.Vector3(lateral * 0.35 - 0.08, 1.22 + aim * 0.2 + 0.015 * Math.sin(pp * Math.PI), 0.06 + pp * (GRIP_RADIUS - 0.06) + 0.02);
          quat = new THREE.Quaternion().setFromUnitVectors(UP, dir);
          pullGripIntoReach(pos, dir, -0.245, 1.46, 0);
          handR = pos.clone().addScaledVector(dir, 0.07);
          handL = pos.clone().addScaledVector(dir, support).add(new THREE.Vector3(0.04, 0, 0));
        } else {
          const pr = smoothstep(0, 1, clamp((atkSec - tm.windup - tm.active) / tm.recover, 0, 1));
          const lateralEnd = -0.17;
          const dF = new THREE.Vector3(lateralEnd * 0.58, aim * 0.12 + 0.03, 1).normalize();
          const gF = new THREE.Vector3(lateralEnd * 0.35 - 0.08, 1.22 + aim * 0.2, 0.44);
          const qF = new THREE.Quaternion().setFromUnitVectors(UP, dF);
          pos.lerpVectors(gF, idleGrip, pr);
          quat.slerpQuaternions(qF, qIdle, pr);
          dir.copy(dF).lerp(idleDir, pr).normalize();
          pullGripIntoReach(pos, dir, -0.245, 1.46, 0);
          handR = pos.clone().addScaledVector(dir, 0.07);
          handL = pos.clone().addScaledVector(dir, support).add(new THREE.Vector3(0.03, 0, 0));
        }
      } else {
        // ---- Slash (sword, axe, hammer) ----------------------------------
        const dW = new THREE.Vector3(Math.sin(-weaponArc / 2 - 0.36), aim * 0.22 + 0.1, Math.cos(-weaponArc / 2 - 0.36)).normalize();
        const gW = new THREE.Vector3(dW.x * 0.36 - 0.05, 1.4 + aim * 0.18 + (heavy ? 0.07 : 0), dW.z * 0.36 + 0.02);
        const qW = new THREE.Quaternion().setFromUnitVectors(UP, dW);
        if (atkSec < tm.windup) {
          const pe = easeInOut(clamp(atkSec / tm.windup, 0, 1));
          pos.lerpVectors(idleGrip, gW, pe);
          pos.y += Math.sin(pe * Math.PI) * 0.05;
          quat.slerpQuaternions(qIdle, qW, pe);
          dir.copy(idleDir).lerp(dW, pe).normalize();
          pullGripIntoReach(pos, dir, -0.245, 1.46, 0);
          handR = pos.clone().addScaledVector(dir, 0.07);
          handL = pos.clone().addScaledVector(dir, support).add(new THREE.Vector3(0.03, 0, 0));
        } else if (atkSec < tm.windup + tm.active) {
          const pp = clamp((atkSec - tm.windup) / tm.active, 0, 1);
          const angle = (pp - 0.5) * weaponArc;
          dir = new THREE.Vector3(Math.sin(angle), aim * 0.22 + 0.05, Math.cos(angle)).normalize();
          pos = new THREE.Vector3(dir.x * 0.38 - 0.04, 1.24 + aim * 0.2 + 0.04 * Math.sin(pp * Math.PI) - (heavy ? 0.03 : 0), dir.z * 0.38 + 0.02);
          quat = new THREE.Quaternion().setFromUnitVectors(UP, dir);
          pullGripIntoReach(pos, dir, -0.245, 1.46, 0);
          handR = pos.clone().addScaledVector(dir, 0.07);
          handL = pos.clone().addScaledVector(dir, support).add(new THREE.Vector3(0.03, 0, 0));
        } else {
          const pr = smoothstep(0, 1, clamp((atkSec - tm.windup - tm.active) / tm.recover, 0, 1));
          const aF = weaponArc / 2 + 0.24;
          const dF = new THREE.Vector3(Math.sin(aF), aim * 0.2 + 0.05, Math.cos(aF)).normalize();
          const gF = new THREE.Vector3(dF.x * 0.4 - 0.04, 1.24 + aim * 0.2, dF.z * 0.4 + 0.03);
          const qF = new THREE.Quaternion().setFromUnitVectors(UP, dF);
          pos.lerpVectors(gF, idleGrip, pr);
          quat.slerpQuaternions(qF, qIdle, pr);
          dir.copy(dF).lerp(idleDir, pr).normalize();
          pullGripIntoReach(pos, dir, -0.245, 1.46, 0);
          handR = pos.clone().addScaledVector(dir, 0.07);
          handL = pos.clone().addScaledVector(dir, support).add(new THREE.Vector3(0.03, 0, 0));
        }
      }
    }

    return { pos, quat, dir, handR, handL, aim };
  }
}
