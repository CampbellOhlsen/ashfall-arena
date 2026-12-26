// One player in the 3D scene: rig, animator, trail, ragdoll, interpolated network state.
import * as THREE from 'three';
import {
  GAME,
  WEAPONS,
  PLAYER_COLORS,
  groundHeight,
  lerpAngle,
  attackTiming,
} from '../shared/config.js';
import { CharacterAnimator } from '../character/animator.js';
import { WeaponTrail } from '../fx/trails.js';

// Deaths and hit reactions now play on the model skeleton (Death_A / Hit_A), so the
// old capsule ragdoll is not used. Keep the same tiny interface as a no-op.
const NO_RAGDOLL = {
  active: false,
  limp: false,
  activateHit() {},
  becomeLimp() {},
  reset() {},
  update() {},
  dispose() {},
};

export class PlayerView {
  constructor({ id, name, slot, weapon, armor, isLocal, scene, charFactory }) {
    this.id = id;
    this.name = name;
    this.slot = slot;
    this.weapon = weapon;
    this.armor = armor;
    this.isLocal = isLocal;
    this.scene = scene;
    this.colorCss = '#' + new THREE.Color(PLAYER_COLORS[slot % PLAYER_COLORS.length]).getHexString();

    this.trail = new WeaponTrail(scene, (WEAPONS[weapon] || WEAPONS.sword).trail);
    this.rig = charFactory.build({ armor, weapon, color: PLAYER_COLORS[slot % PLAYER_COLORS.length] });
    scene.add(this.rig.group);
    this.animator = new CharacterAnimator(this.rig, { trail: this.trail });
    this.ragdoll = NO_RAGDOLL;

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
    this.hp = 100;
    this.stamina = 100;
    this.alive = true;
    this.blocking = false;
    this.stunned = false;
    this.aim = 0;
    this.dodging = false;
    this.initialized = false;
    this.deadHandled = false;
    this.activeAttackSeq = null;
    this.lastSnapshotT = 0;
    this.lastSnapshotAt = 0;
    this.lastAttack = null;
    this.flash = 0;
    this.occluded = false;
    this.removed = false;
    this.lowStaminaT = 0;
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
    this.ragdoll.reset();
  }

  /** Apply authoritative snapshot fields. */
  applySnapshot(p, now) {
    if (!p) return;
    this.hp = p.hp;
    this.stamina = p.st;
    this.weapon = p.weapon;
    this.armor = p.armor;
    this.aim = p.aim || 0;
    this.dodging = !!p.dodge;
    if (p.id != null) this.slot = p.slot ?? this.slot;

    // Local movement is predicted, so only remote players are interpolated to snapshot positions.
    if (!this.isLocal) {
      this.tx = p.x;
      this.tz = p.z;
      this.trot = p.rot;
      this.snapVx = p.vx || 0;
      this.snapVz = p.vz || 0;
      const jump = Math.hypot(this.tx - this.x, this.tz - this.z);
      if (!this.initialized || jump > 5.5) {
        this.setPosition(p.x, p.z, p.rot);
      }
      this.lastSnapshotT = p.t;
      this.lastSnapshotAt = now;
    }

    // Revive transition.
    if (p.alive && (this.deadHandled || !this.alive)) {
      this.revive();
      if (this.isLocal) {
        this.x = this.tx = p.x;
        this.z = this.tz = p.z;
        this.rot = this.trot = p.rot;
        this.y = groundHeight(p.x, p.z);
      }
    }
    this.alive = p.alive;
    this.blocking = p.blk;

    if (this.isLocal) {
      return;
    }

    // Remote timers/state.
    if (p.atk) {
      const seq = p.atk.seq;
      if (!this.animator.dead && (this.animator.state !== 'attack' || this.activeAttackSeq !== seq)) {
        const timing = attackTiming(p.atk.weapon, p.atk.heavy);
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
      if (!this.deadHandled) {
        // Fallback death if the hit event was missed.
        this.die(0, 0, 2.2, 1.0);
      }
      return;
    }
    if (p.stun) {
      const until = now + 160;
      if (this.animator.state !== 'stun' || until > this.animator.stunUntil) {
        this.animator.setStunned(until);
      }
    }
    if (p.blk) this.animator.setBlocking(true);
    else if (this.animator.blocking && this.animator.state !== 'hit' && this.animator.state !== 'attack') this.animator.setBlocking(false);
  }

  /** Attack event from the server (accepted swing). */
  onAttackEvent(e, now) {
    const timing = attackTiming(e.weapon, e.heavy);
    if (this.isLocal) {
      if (this.animator.state === 'attack' && this.activeAttackSeq === e.seq) {
        // Already predicted locally; align the timing with the server's accepted swing.
        this.animator.attack.timing = timing;
        this.animator.attack.t0 = e.t0;
        this.animator.attack.weaponId = e.weapon;
        this.lastAttack = { seq: e.seq, t0: e.t0, weapon: e.weapon, heavy: e.heavy };
        return;
      }
    }
    if (this.animator.dead) return;
    this.animator.startAttack({ weapon: e.weapon, heavy: e.heavy, t0: e.t0, aim: e.aim || 0, timing });
    this.activeAttackSeq = e.seq;
    this.lastAttack = { seq: e.seq, t0: e.t0, weapon: e.weapon, heavy: e.heavy };
  }

  onAttackRejected(seq) {
    if (this.isLocal && this.activeAttackSeq === seq && this.animator.state === 'attack') {
      this.animator.cancelAttack();
      this.activeAttackSeq = null;
    }
  }

  onHitReact(dirX, dirZ, strength, now, killed = false) {
    if (killed) return; // die() is called separately with the final impulse
    if (this.animator.dead) return;
    this.flash = Math.max(this.flash, 0.85);
    this.animator.hitReact(now, now + GAME.hitReactMs);
    this.activeAttackSeq = null;
    this.blocking = false;
    this.ragdoll.activateHit(dirX, dirZ, strength, 0.85);
  }

  die(dirX, dirZ, strength = 3.6, lift = 2.0) {
    if (this.deadHandled) return;
    this.deadHandled = true;
    this.flash = Math.max(this.flash, 0.9);
    this.animator.die();
    this.ragdoll.becomeLimp(dirX, dirZ, strength, lift);
    this.alive = false;
    this.activeAttackSeq = null;
  }

  revive() {
    this.ragdoll.reset();
    this.animator.revive();
    this.deadHandled = false;
    this.alive = true;
    this.hp = 100;
    this.stamina = 100;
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
    // Hide the animated body only; ragdolls keep simulating and rendering on their own.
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

    // Dead bodies stay where they fell while the ragdoll simulates. An active hit
    // ragdoll still follows the player as they stagger with the animator pose.
    const canMoveGroup = !this.animator.dead;
    if (canMoveGroup) {
      this.rig.group.position.set(this.x, this.y, this.z);
      this.rig.group.rotation.y = this.rot;
    }

    // The animator keeps running while dead so the death clip plays to its last frame.
    const rootMotion =
      this.animator.update(dt, now, {
        rot: this.rot,
        vx: this.vx,
        vz: this.vz,
        aim: this.isLocal && ctx ? ctx.aim : this.aim,
        stamina: this.stamina,
        health: this.hp,
        dodging: this.isLocal && ctx ? ctx.dodging : this.dodging,
      }) || 0;

    // Ragdoll handles active-hit recovery and limp simulation.
    if (this.ragdoll.active || this.ragdoll.limp) {
      this.ragdoll.update(dt);
      if (this.occluded && !this.ragdoll.active && !this.ragdoll.limp) this.ragdoll.group.visible = false;
    }
    return rootMotion;
  }

  /** World-space point for nameplates and camera focus. */
  getHeadPoint() {
    return new THREE.Vector3(this.x, this.y + 2.05, this.z);
  }

  dispose() {
    this.removed = true;
    this.scene.remove(this.rig.group);
    this.trail.dispose();
    this.ragdoll.dispose();
    this.rig.dispose();
  }
}
