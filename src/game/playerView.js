// One player in the 3D scene: rig, animator, weapon trail and interpolated network state.
import * as THREE from 'three';
import {
  GAME,
  WEAPONS,
  PLAYER_COLORS,
  groundHeight,
  lerpAngle,
  classAttackTiming,
  classMaxHealth,
  classMaxStamina,
  classRagdollKick,
} from '../shared/config.js';
import { CharacterAnimator } from '../character/animator.js';
import { WeaponTrail } from '../fx/trails.js';

// Scratch objects for copying ragdoll body transforms into skeleton bones.
const _one = new THREE.Vector3(1, 1, 1);
const _mat = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
const _tv = new THREE.Vector3();
const _tq = new THREE.Quaternion();
const _ts = new THREE.Vector3();

// Part order is top-down along the skeleton, so a parent bone is placed before its children.
const RAGDOLL_LAYOUT = [
  { key: 'pelvis', bone: 'pelvis', mass: 5.0, shapes: [{ type: 'box', half: [0.16, 0.12, 0.13] }] },
  { key: 'chest', bone: 'chest', mass: 7.0, shapes: [{ type: 'box', half: [0.18, 0.21, 0.13] }] },
  { key: 'head', bone: 'head', mass: 2.2, shapes: [{ type: 'sphere', radius: 0.155 }] },
  { key: 'upperArmL', bone: 'upperArmL', parent: 'chest', mass: 1.6, shapes: [{ type: 'sphere', radius: 0.078 }] },
  { key: 'lowerArmL', bone: 'lowerArmL', parent: 'upperArmL', mass: 1.2, end: 'handL', shapes: [{ type: 'sphere', radius: 0.066 }, { type: 'sphere', radius: 0.058, atEnd: true }] },
  { key: 'upperArmR', bone: 'upperArmR', parent: 'chest', mass: 1.6, shapes: [{ type: 'sphere', radius: 0.078 }] },
  { key: 'lowerArmR', bone: 'lowerArmR', parent: 'upperArmR', mass: 1.2, end: 'handR', shapes: [{ type: 'sphere', radius: 0.066 }, { type: 'sphere', radius: 0.058, atEnd: true }] },
  { key: 'upperLegL', bone: 'upperLegL', parent: 'pelvis', mass: 2.6, shapes: [{ type: 'sphere', radius: 0.098 }] },
  { key: 'lowerLegL', bone: 'lowerLegL', parent: 'upperLegL', mass: 2.0, end: 'footL', shapes: [{ type: 'sphere', radius: 0.08 }, { type: 'sphere', radius: 0.068, atEnd: true }] },
  { key: 'upperLegR', bone: 'upperLegR', parent: 'pelvis', mass: 2.6, shapes: [{ type: 'sphere', radius: 0.098 }] },
  { key: 'lowerLegR', bone: 'lowerLegR', parent: 'upperLegR', mass: 2.0, end: 'footR', shapes: [{ type: 'sphere', radius: 0.08 }, { type: 'sphere', radius: 0.068, atEnd: true }] },
];
const RAGDOLL_JOINTS = [
  ['pelvis', 'chest'], ['chest', 'head'],
  ['chest', 'upperArmL'], ['upperArmL', 'lowerArmL'],
  ['chest', 'upperArmR'], ['upperArmR', 'lowerArmR'],
  ['pelvis', 'upperLegL'], ['upperLegL', 'lowerLegL'],
  ['pelvis', 'upperLegR'], ['upperLegR', 'lowerLegR'],
];

export class PlayerView {
  constructor({ id, name, slot, cls, weapon, isLocal, scene, charFactory }) {
    this.id = id;
    this.name = name;
    this.slot = slot;
    this.cls = cls;
    this.weapon = weapon;
    this.isLocal = isLocal;
    this.scene = scene;
    this.colorCss = '#' + new THREE.Color(PLAYER_COLORS[slot % PLAYER_COLORS.length]).getHexString();

    this.trail = new WeaponTrail(scene, (WEAPONS[weapon] || WEAPONS.sword).trail);
    this.rig = charFactory.build({ cls, weapon, color: PLAYER_COLORS[slot % PLAYER_COLORS.length] });
    scene.add(this.rig.group);
    this.animator = new CharacterAnimator(this.rig, { trail: this.trail });

    // Network/interpolated state.
    this.x = 0;
    this.z = 0;
    this.rot = 0;
    this.y = 0;
    this.tx = 0;
    this.tz = 0;
    this.trot = 0;
    this.vx = 0;
    this.vz = 0;
    this.hp = classMaxHealth(cls);
    this.stamina = classMaxStamina(cls);
    this.alive = true;
    this.blocking = false;
    this.aim = 0;
    this.dodging = false;
    // Active dodge roll: { yaw, start, until, dirX, dirZ } on the server-synchronised clock.
    this.roll = null;
    this.lastRollStart = -1e9;
    this.initialized = false;
    this.deadHandled = false;
    this.activeAttackSeq = null;
    this.flash = 0;
    this.occluded = false;
    this.removed = false;
    this.ragdoll = null;
    // Reused per-frame objects (no allocation in update()).
    this._animCtx = { rot: 0, vx: 0, vz: 0, aim: 0, stamina: 0, health: 0, dodging: false, rollK: 0 };
    this._physRec = { id, x: 0, z: 0, active: false };
  }

  /** Initial placement (welcome / respawn). */
  setPosition(x, z, rot) {
    this.x = this.tx = x;
    this.z = this.tz = z;
    this.rot = this.trot = rot;
    this.y = groundHeight(x, z);
    this.rig.group.position.set(x, this.y, z);
    this.rig.group.rotation.y = rot;
    this.initialized = true;
  }

  /** Apply authoritative snapshot fields. */
  applySnapshot(p, now) {
    if (!p) return;
    this._applyFields(p);
    if (!this.isLocal) this._applyRemoteTarget(p);
    this._applyRevive(p);
    this.alive = p.alive;
    this.blocking = !!p.blk;
    if (!this.isLocal) this._applyRemoteAction(p, now);
  }

  _applyFields(p) {
    this.hp = p.hp;
    this.stamina = p.st;
    this.weapon = p.weapon;
    if (p.cls) this.cls = p.cls;
    this.aim = p.aim || 0;
    this.dodging = !!p.dodge;
    if (p.id != null) this.slot = p.slot ?? this.slot;
  }

  /** Local movement is predicted, so only remote players interpolate to snapshot positions. */
  _applyRemoteTarget(p) {
    this.tx = p.x;
    this.tz = p.z;
    this.trot = p.rot;
    this.snapVx = p.vx || 0;
    this.snapVz = p.vz || 0;
    const jump = Math.hypot(this.tx - this.x, this.tz - this.z);
    if (!this.initialized || jump > 5.5) {
      this.setPosition(p.x, p.z, p.rot);
    }
  }

  _applyRevive(p) {
    if (!(p.alive && (this.deadHandled || !this.alive))) return;
    this.revive();
    if (this.isLocal) {
      this.x = this.tx = p.x;
      this.z = this.tz = p.z;
      this.rot = this.trot = p.rot;
      this.y = groundHeight(p.x, p.z);
    }
  }

  /** Remote swing, death fallback, stun and block timers from the snapshot. */
  _applyRemoteAction(p, now) {
    if (p.atk) {
      const seq = p.atk.seq;
      if (!this.animator.dead && (this.animator.state !== 'attack' || this.activeAttackSeq !== seq)) {
        const timing = classAttackTiming(p.atk.cls || this.cls, p.atk.heavy);
        this.animator.startAttack({
          weapon: p.atk.weapon,
          heavy: p.atk.heavy,
          t0: p.atk.t0,
          aim: p.aim || 0,
          timing,
        });
        this.activeAttackSeq = seq;
      }
    }
    if (!p.alive) {
      // Fallback death if the hit event was missed.
      if (!this.deadHandled) this.die();
      return;
    }
    if (p.stun) {
      const until = now + GAME.stunGraceMs;
      if (this.animator.state !== 'stun' || until > this.animator.stunUntil) {
        this.animator.setStunned(until);
      }
    }
    if (p.blk) this.animator.setBlocking(true);
    else if (this.animator.blocking && this.animator.state !== 'hit' && this.animator.state !== 'attack') this.animator.setBlocking(false);
    if (p.dodge && !this.roll && now - this.lastRollStart > GAME.dodgeCooldownMs - 20) {
      // Fallback when the dodge event was missed: roll along the snapshot velocity, or facing.
      this.startRoll(p.vx || 0, p.vz || 0, now);
    }
  }

  // ---- Dodge roll --------------------------------------------------------

  /**
   * Start the visible dodge roll. `t0` is on the server-synchronised clock (msg.t0), the same
   * clock update() receives as `now`, so every client plays the roll at the same time.
   */
  startRoll(dx, dz, t0) {
    if (this.ragdoll || this.animator.dead) return;
    const l = Math.hypot(dx || 0, dz || 0);
    const dirX = l > 1e-4 ? dx / l : Math.sin(this.rot);
    const dirZ = l > 1e-4 ? dz / l : Math.cos(this.rot);
    const start = Number.isFinite(t0) ? t0 : performance.now();
    if (start < this.lastRollStart) this.lastRollStart = start - GAME.dodgeCooldownMs; // clock reset
    this.roll = { yaw: Math.atan2(dirX, dirZ), start, until: start + GAME.dodgeMs, dirX, dirZ };
    this.lastRollStart = start;
  }

  /** End the roll and put the rig back into its standing pose. */
  endRoll() {
    this.roll = null;
    const pivot = this.rig.rollPivot;
    const holder = this.rig.rollHolder;
    if (pivot) {
      pivot.rotation.x = 0;
      pivot.position.y = this.rig.rollPivotBaseY;
    }
    if (holder) holder.scale.setScalar(this.rig.modelScale);
    this.rig.group.rotation.y = this.rot;
  }

  /**
   * Roll pose for this frame: the fighter turns to face the roll direction, drops low and
   * tumbles one full turn forward about its body centre, then comes back up upright facing
   * the camera again. The tumble is eased over the exact dodge window (280 ms), so the
   * distance, timing and i-frames of the old dash are unchanged.
   */
  _applyRollPose(now) {
    const pivot = this.rig.rollPivot;
    const holder = this.rig.rollHolder;
    const roll = this.roll;
    if (!roll) {
      this.rig.group.rotation.y = this.rot;
      return;
    }
    if (!pivot || !holder) {
      // Plain stand-in fighter without a full rig: nothing to tumble.
      this.rig.group.rotation.y = this.rot;
      return;
    }
    const dur = Math.max(1, roll.until - roll.start);
    const t = (now - roll.start) / dur;
    if (t >= 1) {
      this.endRoll();
      return;
    }
    const u = t < 0 ? 0 : t > 1 ? 1 : t;
    // Face the roll direction at once, hold it, then turn back to the camera facing while
    // standing up in the last 15% of the roll.
    if (u < 0.85) {
      this.rig.group.rotation.y = roll.yaw;
    } else {
      const k = (u - 0.85) / 0.15;
      this.rig.group.rotation.y = lerpAngle(roll.yaw, this.rot, k * k * (3 - 2 * k));
    }
    // One eased forward somersault about the body centre; the body tucks in and drops low
    // (never below the floor) while it is upside down, then opens back up.
    const ease = u * u * (3 - 2 * u);
    const tuck = Math.sin(Math.PI * u);
    const crouch = 1 - 0.26 * tuck;
    pivot.rotation.x = ease * Math.PI * 2;
    pivot.position.y = this.rig.rollPivotBaseY * crouch;
    holder.scale.setScalar(this.rig.modelScale * crouch);
  }

  /** Attack event from the server (accepted swing). */
  onAttackEvent(e, now) {
    const timing = classAttackTiming(e.cls || this.cls, e.heavy);
    if (this.isLocal) {
      if (this.animator.state === 'attack' && this.activeAttackSeq === e.seq) {
        // Already predicted locally; align the timing with the server's accepted swing.
        this.animator.attack.timing = timing;
        this.animator.attack.t0 = e.t0;
        this.animator.attack.weaponId = e.weapon;
        return;
      }
    }
    if (this.animator.dead) return;
    this.animator.startAttack({ weapon: e.weapon, heavy: e.heavy, t0: e.t0, aim: e.aim || 0, timing });
    this.activeAttackSeq = e.seq;
  }

  onAttackRejected(seq) {
    if (this.isLocal && this.activeAttackSeq === seq && this.animator.state === 'attack') {
      this.animator.cancelAttack();
      this.activeAttackSeq = null;
    }
  }

  onHitReact(now, until = null, strong = false) {
    if (this.animator.dead) return;
    this.flash = Math.max(this.flash, 0.85);
    this.animator.hitReact(now, until, strong);
    this.activeAttackSeq = null;
    this.blocking = false;
  }

  /** Pause the pose briefly on weapon contact (local and remote both get this). */
  freezeImpact(now, ms) {
    if (!this.animator.dead) this.animator.freeze(now, ms);
  }

  die() {
    if (this.deadHandled) return;
    this.deadHandled = true;
    this.flash = Math.max(this.flash, 0.9);
    this.endRoll();
    this.animator.die();
    this.alive = false;
    this.activeAttackSeq = null;
  }

  revive() {
    this.endRagdoll();
    this.endRoll();
    this.animator.revive();
    this.deadHandled = false;
    this.alive = true;
    this.hp = classMaxHealth(this.cls);
    this.stamina = classMaxStamina(this.cls);
    this.flash = 0;
    this.activeAttackSeq = null;
    this.rig.group.visible = true;
  }

  setStunned(until) {
    if (this.animator.dead) return;
    this.animator.setStunned(until);
    this.blocking = false;
    this.activeAttackSeq = null;
  }

  onParried(now) {
    if (this.animator.dead) return;
    this.animator.parry(now);
    this.activeAttackSeq = null;
  }

  setOccluded(hidden) {
    if (this.occluded === hidden) return;
    this.occluded = hidden;
    this.rig.group.visible = !hidden;
    if (hidden) this.trail.mesh.visible = false;
  }

  /**
   * @param {number} dt
   * @param {number} now server-synchronised ms
   * @param {object} ctx local context for prediction: { x, z, rot, vx, vz, aim, dodging }
   * @returns {number} root motion distance (local player only)
   */
  update(dt, now, ctx) {
    if (this.removed) return 0;
    if (this.ragdoll) {
      const rg = this.ragdoll;
      this.flash = Math.max(0, this.flash - dt * 5.2);
      this.rig.setFlash(this.flash * 0.95);
      if (rg.mode === 'sim') {
        const rec = rg.physics.ragdolls.get(this.id);
        if (rec) {
          for (const { key, body } of rec.bodies) {
            const d = rg.display.get(key);
            if (!d) continue;
            d.pos.set(body.position.x, body.position.y, body.position.z);
            d.quat.set(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);
          }
          rg.settled = rec.settled;
          this._applyRagdollWorld(rg.display);
        }
      } else if (rg.targets) {
        const k = rg.gotPose ? 1 - Math.exp(-dt * 26) : 1;
        for (let i = 0; i < rg.defs.length; i++) {
          const arr = rg.targets[i];
          const d = rg.display.get(rg.defs[i].key);
          if (!arr || !d) continue;
          _tv.set(arr[0], arr[1], arr[2]);
          _tq.set(arr[3], arr[4], arr[5], arr[6]);
          if (!rg.gotPose) {
            d.pos.copy(_tv);
            d.quat.copy(_tq);
          } else {
            d.pos.lerp(_tv, k);
            d.quat.slerp(_tq, k);
          }
        }
        rg.gotPose = true;
        this._applyRagdollWorld(rg.display);
      }
      return 0;
    }
    if (this.isLocal && ctx) {
      this.x = this.tx = ctx.x;
      this.z = this.tz = ctx.z;
      this.rot = this.trot = ctx.rot;
      this.vx = ctx.vx || 0;
      this.vz = ctx.vz || 0;
    } else if (this.initialized) {
      const k = 1 - Math.exp(-dt * 15);
      this.x += (this.tx - this.x) * k;
      this.z += (this.tz - this.z) * k;
      this.rot = lerpAngle(this.rot, this.trot, 1 - Math.exp(-dt * GAME.turnLerpRemote));
      const ivx = (this.tx - this.x) * 6 + this.snapVx * 0.4;
      const ivz = (this.tz - this.z) * 6 + this.snapVz * 0.4;
      this.vx += (ivx - this.vx) * Math.min(1, dt * 10);
      this.vz += (ivz - this.vz) * Math.min(1, dt * 10);
    }
    this.y = groundHeight(this.x, this.z);

    // Flash decays quickly.
    this.flash = Math.max(0, this.flash - dt * 5.2);
    this.rig.setFlash(this.flash * 0.95);

    // Dead bodies stay where they fell while the death clip plays.
    const canMoveGroup = !this.animator.dead;
    if (canMoveGroup) {
      this.rig.group.position.set(this.x, this.y, this.z);
      this._applyRollPose(now);
    }

    // The animator keeps running while dead so the death clip plays to its last frame.
    const ac = this._animCtx;
    ac.rot = this.rot;
    ac.vx = this.vx;
    ac.vz = this.vz;
    ac.aim = this.isLocal && ctx ? ctx.aim : this.aim;
    ac.stamina = this.stamina;
    ac.health = this.hp;
    ac.dodging = this.isLocal && ctx ? ctx.dodging : this.dodging;
    // Tuck amount for the roll pose: 0 at the start and end of the 280 ms roll, 1 midway.
    let rollK = 0;
    if (this.roll) {
      const dur = Math.max(1, this.roll.until - this.roll.start);
      const u = Math.max(0, Math.min(1, (now - this.roll.start) / dur));
      rollK = Math.sin(Math.PI * u);
    }
    ac.rollK = rollK;
    const rootMotion = this.animator.update(dt, now, ac) || 0;
    return rootMotion;
  }

  // ---- Ragdoll ----------------------------------------------------------

  _boneWorld(key) {
    const bone = this.rig.bones?.[key];
    if (!bone) return null;
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    bone.getWorldPosition(pos);
    bone.getWorldQuaternion(quat);
    return { pos, quat };
  }

  /**
   * Turn the dead fighter into a limp physics body. The room host simulates the fall
   * (`mode: 'sim'`); other clients follow the poses the host sends (`mode: 'remote'`).
   * Returns false when the rig has no skeleton (plain fallback death clip is kept).
   */
  startRagdoll(physics, info = {}) {
    if (this.ragdoll) return true;
    if (!this.rig.bones) return false;
    // A ragdoll captures the standing skeleton: undo any roll pose first, then refresh
    // the world matrices once so every captured bone position is current.
    this.endRoll();
    this.rig.group.updateMatrixWorld(true);
    const base = {};
    for (const def of RAGDOLL_LAYOUT) {
      const world = this._boneWorld(def.bone);
      if (!world) return false;
      if (def.end) world.end = this._boneWorld(def.end);
      base[def.key] = world;
    }

    const kick = classRagdollKick(info.cls || this.cls, info.heavy, info.reducedMotion);
    let dirX = Number.isFinite(info.dirX) ? info.dirX : 0;
    let dirZ = Number.isFinite(info.dirZ) ? info.dirZ : 0;
    const dl = Math.hypot(dirX, dirZ);
    if (dl < 1e-4) {
      dirX = Math.sin(this.rot);
      dirZ = Math.cos(this.rot);
    } else {
      dirX /= dl;
      dirZ /= dl;
    }
    const power = Math.max(0, (Number.isFinite(info.power) ? info.power : 4.4) - 4.4);
    const reduced = !!info.reducedMotion;
    const spread = (0.22 + 0.1 * power) * (reduced ? 0.3 : 1);
    const damping = reduced ? { linear: 0.62, angular: 1.2 } : { linear: 0.34, angular: 0.8 };

    const defs = [];
    const initPose = new Map();
    const display = new Map();
    for (const def of RAGDOLL_LAYOUT) {
      const w = base[def.key];
      initPose.set(def.key, { pos: w.pos.clone(), quat: w.quat.clone() });
      display.set(def.key, { pos: w.pos.clone(), quat: w.quat.clone() });
      defs.push({ key: def.key, bone: this.rig.bones[def.bone] });
    }
    const { specBodies, joints } = this._ragdollSpec(base, spread, kick.spin);

    this.ragdoll = {
      physics,
      mode: info.mode === 'sim' ? 'sim' : 'remote',
      authority: info.mode === 'sim',
      info,
      defs,
      initPose,
      display,
      targets: null,
      gotPose: false,
      settled: false,
      sentSettled: false,
      lastSentAt: 0,
    };

    if (this.rig.mixer) this.rig.mixer.stopAllAction();
    if (this.trail) this.trail.clear();
    this.animator.attack = null;
    this.animator.dead = true;
    this.animator.state = 'death';
    if (this.rig.weaponGroup) this.rig.weaponGroup.visible = false;
    // A thrown body can leave its standing bounding sphere: skip frustum culling while limp.
    this.ragdoll.cullMeshes = [];
    this.rig.group.traverse((o) => {
      if (o.isMesh) {
        this.ragdoll.cullMeshes.push([o, o.frustumCulled]);
        o.frustumCulled = false;
      }
    });

    if (this.ragdoll.mode === 'sim') {
      this.ragdoll.rec = physics.createRagdoll(this.id, {
        bodies: specBodies,
        joints,
        velocity: [dirX * kick.speed, kick.up, dirZ * kick.speed],
        damping,
      });
    } else {
      this._applyRagdollWorld(this.ragdoll.initPose);
    }
    return true;
  }

  /**
   * Physics bodies and joints for the ragdoll layout from a set of bone poses
   * (`base[key] = { pos, quat, end? }`). `spread` and `spin` add the random push of a
   * fresh kill; the handover path passes 0 for both, so a limp body simply keeps falling.
   */
  _ragdollSpec(base, spread, spin) {
    const rnd = (n) => (Math.random() * 2 - 1) * n;
    const specBodies = [];
    for (const def of RAGDOLL_LAYOUT) {
      const w = base[def.key];
      const shapes = [];
      for (const sh of def.shapes) {
        if (sh.atEnd && w.end) {
          shapes.push({
            type: sh.type,
            radius: sh.radius,
            offset: [w.end.pos.x - w.pos.x, w.end.pos.y - w.pos.y, w.end.pos.z - w.pos.z],
          });
        } else {
          shapes.push(sh);
        }
      }
      specBodies.push({
        key: def.key,
        pos: [w.pos.x, w.pos.y, w.pos.z],
        quat: [w.quat.x, w.quat.y, w.quat.z, w.quat.w],
        mass: def.mass,
        shapes,
        velSpread: [rnd(spread), rnd(spread * 0.4), rnd(spread)],
        spin: [rnd(spin), rnd(spin * 0.6), rnd(spin)],
      });
    }
    const joints = [];
    for (const [parent, child] of RAGDOLL_JOINTS) {
      const w = base[child];
      if (w) joints.push({ parent, child, pivot: [w.pos.x, w.pos.y, w.pos.z] });
    }
    return { specBodies, joints };
  }

  /**
   * Start simulating a body that was following another client's poses (the room host
   * left mid-round and this client is the new host). The bodies are created at the
   * pose the client already shows, with no extra push, so the fall carries on from
   * where the last relayed pose left it. Returns false when there is nothing to take over.
   */
  takeOverRagdoll() {
    const rg = this.ragdoll;
    if (!rg || rg.mode === 'sim' || rg.settled || !rg.physics) return false;
    const base = {};
    for (const def of RAGDOLL_LAYOUT) {
      const d = rg.display.get(def.key);
      if (!d) return false;
      base[def.key] = d;
    }
    const { specBodies, joints } = this._ragdollSpec(base, 0, 0);
    rg.rec = rg.physics.createRagdoll(this.id, {
      bodies: specBodies,
      joints,
      velocity: [0, 0, 0],
      damping: { linear: 0.34, angular: 0.8 },
    });
    rg.mode = 'sim';
    rg.authority = true;
    rg.targets = null;
    rg.gotPose = false;
    rg.sentSettled = false;
    rg.lastSentAt = 0;
    return true;
  }

  /** Remote clients apply each pose sent by the host; motion is smoothed between poses. */
  applyRagdollPose(parts, settled = false) {
    const rg = this.ragdoll;
    if (!rg || !Array.isArray(parts)) return;
    rg.targets = parts;
    if (settled) rg.settled = true;
  }

  _applyRagdollWorld(poseMap) {
    const rg = this.ragdoll;
    if (!rg) return;
    for (const def of rg.defs) {
      const p = poseMap.get(def.key);
      const bone = def.bone;
      if (!p || !bone || !bone.parent) continue;
      _mat.compose(p.pos, p.quat, _one);
      bone.parent.updateWorldMatrix(true, false);
      _inv.copy(bone.parent.matrixWorld).invert();
      _mat.premultiply(_inv);
      _mat.decompose(bone.position, bone.quaternion, _ts);
    }
  }

  endRagdoll() {
    const rg = this.ragdoll;
    if (!rg) return;
    if (rg.physics) rg.physics.removeRagdoll(this.id);
    if (rg.cullMeshes) for (const [mesh, culled] of rg.cullMeshes) mesh.frustumCulled = culled;
    this.ragdoll = null;
  }

  /** Display pose for debugging and tests: [x, y, z, qx, qy, qz, qw] per part. */
  ragdollPose() {
    const rg = this.ragdoll;
    if (!rg) return null;
    return rg.defs.map((def) => {
      const d = rg.display.get(def.key);
      return d ? [d.pos.x, d.pos.y, d.pos.z, d.quat.x, d.quat.y, d.quat.z, d.quat.w] : null;
    });
  }

  dispose() {
    this.removed = true;
    this.roll = null;
    this.endRagdoll();
    this.scene.remove(this.rig.group);
    this.trail.dispose();
    this.rig.dispose();
  }
}
