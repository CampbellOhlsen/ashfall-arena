// Lightweight Verlet ragdoll (15 particles, 23 distance constraints).
// - active mode: springs toward the animated skeleton pose, so a hit staggers the body
//   and it recovers on its own after a short time
// - limp mode: no springs, used for deaths until respawn
import * as THREE from 'three';
import { GAME, PILLARS, groundHeight } from '../shared/config.js';

const UP = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _dir = new THREE.Vector3();

// particle indices
const P_PELVIS = 0;
const P_CHEST = 1;
const P_HEAD = 2;
const P_SH_L = 3;
const P_EL_L = 4;
const P_HA_L = 5;
const P_SH_R = 6;
const P_EL_R = 7;
const P_HA_R = 8;
const P_HI_L = 9;
const P_KN_L = 10;
const P_FT_L = 11;
const P_HI_R = 12;
const P_KN_R = 13;
const P_FT_R = 14;

export const RAGDOLL_JOINTS = [
  { bone: 'pelvis', offset: [0, 0, 0], r: 0.16, mass: 1.2, vel: 0.85 },
  { bone: 'chest', offset: [0, 0.02, 0], r: 0.17, mass: 1.25, vel: 1.12 },
  { bone: 'head', offset: [0, 0.1, 0], r: 0.15, mass: 0.8, vel: 1.3 },
  { bone: 'upperArmL', offset: [0, 0, 0], r: 0.08, mass: 0.7, vel: 1.0 },
  { bone: 'lowerArmL', offset: [0, 0, 0], r: 0.07, mass: 0.6, vel: 1.1 },
  { bone: 'handL', offset: [0, 0.04, 0.02], r: 0.06, mass: 0.45, vel: 1.25 },
  { bone: 'upperArmR', offset: [0, 0, 0], r: 0.08, mass: 0.7, vel: 1.0 },
  { bone: 'lowerArmR', offset: [0, 0, 0], r: 0.07, mass: 0.6, vel: 1.1 },
  { bone: 'handR', offset: [0, 0.04, 0.02], r: 0.06, mass: 0.45, vel: 1.25 },
  { bone: 'upperLegL', offset: [0, 0, 0], r: 0.095, mass: 0.9, vel: 0.8 },
  { bone: 'lowerLegL', offset: [0, 0, 0], r: 0.08, mass: 0.75, vel: 0.65 },
  { bone: 'footL', offset: [0, 0.035, 0.07], r: 0.075, mass: 0.6, vel: 0.5 },
  { bone: 'upperLegR', offset: [0, 0, 0], r: 0.095, mass: 0.9, vel: 0.8 },
  { bone: 'lowerLegR', offset: [0, 0, 0], r: 0.08, mass: 0.75, vel: 0.65 },
  { bone: 'footR', offset: [0, 0.035, 0.07], r: 0.075, mass: 0.6, vel: 0.5 },
];

// [a, b, stiffness]
const LINKS = [
  [P_PELVIS, P_CHEST, 1.0],
  [P_CHEST, P_HEAD, 0.85],
  [P_CHEST, P_SH_L, 0.9],
  [P_CHEST, P_SH_R, 0.9],
  [P_SH_L, P_EL_L, 1.0],
  [P_EL_L, P_HA_L, 1.0],
  [P_SH_R, P_EL_R, 1.0],
  [P_EL_R, P_HA_R, 1.0],
  [P_PELVIS, P_HI_L, 0.9],
  [P_PELVIS, P_HI_R, 0.9],
  [P_HI_L, P_KN_L, 1.0],
  [P_KN_L, P_FT_L, 1.0],
  [P_HI_R, P_KN_R, 1.0],
  [P_KN_R, P_FT_R, 1.0],
  // Cross braces keep the torso from folding like paper.
  [P_SH_L, P_SH_R, 0.55],
  [P_HI_L, P_HI_R, 0.6],
  [P_PELVIS, P_SH_L, 0.45],
  [P_PELVIS, P_SH_R, 0.45],
  [P_CHEST, P_HI_L, 0.4],
  [P_CHEST, P_HI_R, 0.4],
  [P_SH_L, P_HI_L, 0.35],
  [P_SH_R, P_HI_R, 0.35],
];

const SEGMENT_DEFS = [
  [P_PELVIS, P_CHEST, 0.155, 'torso'],
  [P_CHEST, P_HEAD, 0.085, 'suit'],
  [P_CHEST, P_SH_L, 0.08, 'shoulder'],
  [P_CHEST, P_SH_R, 0.08, 'shoulder'],
  [P_SH_L, P_EL_L, 0.07, 'armUpper'],
  [P_EL_L, P_HA_L, 0.064, 'armLower'],
  [P_SH_R, P_EL_R, 0.07, 'armUpper'],
  [P_EL_R, P_HA_R, 0.064, 'armLower'],
  [P_PELVIS, P_HI_L, 0.1, 'cloth'],
  [P_HI_L, P_KN_L, 0.094, 'legUpper'],
  [P_KN_L, P_FT_L, 0.08, 'legLower'],
  [P_PELVIS, P_HI_R, 0.1, 'cloth'],
  [P_HI_R, P_KN_R, 0.094, 'legUpper'],
  [P_KN_R, P_FT_R, 0.08, 'legLower'],
];

const SPHERE_DEFS = [
  [P_PELVIS, 0.165, 'pelvis'],
  [P_CHEST, 0.185, 'torso'],
  [P_HEAD, 0.16, 'head'],
  [P_HA_L, 0.062, 'hand'],
  [P_HA_R, 0.062, 'hand'],
  [P_FT_L, 0.08, 'boot'],
  [P_FT_R, 0.08, 'boot'],
];

export class Ragdoll {
  constructor(scene, rig) {
    this.scene = scene;
    this.rig = rig;
    this.group = new THREE.Group();
    this.group.name = 'ragdoll';
    this.group.visible = false;
    scene.add(this.group);

    this.particles = RAGDOLL_JOINTS.map((j) => ({
      x: 0, y: 0, z: 0, px: 0, py: 0, pz: 0,
      r: j.r, w: 1 / j.mass, vel: j.vel,
    }));
    this.targets = RAGDOLL_JOINTS.map(() => new THREE.Vector3());
    this.constraints = LINKS.map(([a, b, stiffness]) => ({ a, b, stiffness, rest: 0.3 }));
    this.active = false;
    this.limp = false;
    this.activeRemaining = 0;
    this.spring = 20;
    this.simTime = 0;

    // Materials for the visual body pieces.
    const m = rig.mats;
    const armor = rig.armor;
    const mats = {
      torso: armor === 'vanguard' ? m.leather : m.armor,
      suit: m.suit,
      shoulder: armor === 'vanguard' ? m.leather : m.armor,
      armUpper: m.suit,
      armLower: armor === 'vanguard' ? m.leather : m.armor,
      cloth: m.cloth,
      legUpper: m.suit,
      legLower: armor === 'vanguard' ? m.leather : m.armor,
      pelvis: armor === 'vanguard' ? m.cloth : m.armor,
      head: armor === 'vanguard' ? m.cloth2 : m.armor,
      hand: m.leather,
      boot: m.leather,
    };

    this.cylGeo = new THREE.CylinderGeometry(1, 1, 1, 7, 1);
    this.sphereGeo = new THREE.SphereGeometry(1, 10, 7);
    this.segments = SEGMENT_DEFS.map(([a, b, radius, matKey]) => {
      const mesh = new THREE.Mesh(this.cylGeo, mats[matKey]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return { mesh, a, b, radius };
    });
    this.spheres = SPHERE_DEFS.map(([idx, radius, matKey]) => {
      const mesh = new THREE.Mesh(this.sphereGeo, mats[matKey]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return { mesh, idx, radius };
    });
  }

  /** Sample the current animated skeleton into target joint positions. */
  sampleTargets() {
    const bones = this.rig.bones;
    for (let i = 0; i < RAGDOLL_JOINTS.length; i++) {
      const j = RAGDOLL_JOINTS[i];
      const t = this.targets[i];
      const bone = bones[j.bone];
      t.set(j.offset[0], j.offset[1], j.offset[2]);
      bone.localToWorld(t);
    }
  }

  _initFromTargets(vx, vz, lift) {
    this.sampleTargets();
    const sub = 1 / 120;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const t = this.targets[i];
      p.x = t.x;
      p.y = t.y;
      p.z = t.z;
      // Initial velocity: the hit direction, plus a per-joint multiplier so the
      // upper body whips more than the feet.
      p.px = p.x - vx * p.vel * sub;
      p.py = p.y - lift * p.vel * sub;
      p.pz = p.z - vz * p.vel * sub;
    }
    for (const c of this.constraints) {
      const A = this.particles[c.a];
      const B = this.particles[c.b];
      c.rest = Math.max(0.08, Math.hypot(B.x - A.x, B.y - A.y, B.z - A.z));
    }
  }

  _setActiveVisual(hidden) {
    this.rig.setSkeletonVisible(!hidden);
    this.rig.weaponGroup.visible = !hidden;
  }

  /** Start an active hit reaction (stagger, then recover). */
  activateHit(impulseX, impulseZ, strength = 3.2, lift = 1.0) {
    if (this.limp) return;
    this._initFromTargets(impulseX * strength, impulseZ * strength, lift);
    this.active = true;
    this.limp = false;
    this.activeRemaining = GAME.activeRagdollMs / 1000;
    this.group.visible = true;
    this._setActiveVisual(true);
    this._syncMeshes();
  }

  /** Convert to a limp ragdoll (death). Reuses live particles if an active reaction is running. */
  becomeLimp(impulseX, impulseZ, strength = 3.8, lift = 2.0) {
    if (this.active || this.limp) {
      const sub = 1 / 120;
      for (const p of this.particles) {
        p.px -= impulseX * strength * p.vel * sub;
        p.py -= lift * p.vel * sub;
        p.pz -= impulseZ * strength * p.vel * sub;
      }
    } else {
      this._initFromTargets(impulseX * strength, impulseZ * strength, lift);
    }
    this.active = false;
    this.limp = true;
    this.activeRemaining = 0;
    this.group.visible = true;
    this._setActiveVisual(true);
  }

  reset() {
    this.active = false;
    this.limp = false;
    this.activeRemaining = 0;
    this.group.visible = false;
  }

  update(dt) {
    if (!this.group.visible) return;
    dt = Math.min(dt, 0.05);
    this.simTime += dt;

    if (this.active && !this.limp) {
      this.activeRemaining -= dt;
      if (this.activeRemaining <= 0) {
        this.active = false;
        this.group.visible = false;
        this._setActiveVisual(false);
        return;
      }
      this.sampleTargets();
    }

    const steps = Math.max(1, Math.min(3, Math.ceil(dt / (1 / 80))));
    const h = dt / steps;
    for (let s = 0; s < steps; s++) {
      this._integrate(h);
      for (let it = 0; it < 4; it++) this._solveConstraints();
      this._collide(h);
    }
    this._syncMeshes();
  }

  _integrate(h) {
    const active = this.active && !this.limp;
    const damping = active ? 0.965 : 0.992;
    const gravity = -19.0;
    const springBlend = active ? 1 - Math.exp(-this.spring * h) : 0;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const vx = (p.x - p.px) * damping;
      const vy = (p.y - p.py) * damping;
      const vz = (p.z - p.pz) * damping;
      p.px = p.x;
      p.py = p.y;
      p.pz = p.z;
      p.x += vx;
      p.y += vy + gravity * h * h;
      p.z += vz;
      if (active) {
        const t = this.targets[i];
        p.x += (t.x - p.x) * springBlend;
        p.y += (t.y - p.y) * springBlend;
        p.z += (t.z - p.z) * springBlend;
      }
    }
  }

  _solveConstraints() {
    const ps = this.particles;
    for (const c of this.constraints) {
      const A = ps[c.a];
      const B = ps[c.b];
      let dx = B.x - A.x;
      let dy = B.y - A.y;
      let dz = B.z - A.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
      const diff = ((d - c.rest) / d) * c.stiffness;
      const wa = A.w;
      const wb = B.w;
      const wsum = wa + wb;
      const ca = (wa / wsum) * diff;
      const cb = (wb / wsum) * diff;
      A.x += dx * ca;
      A.y += dy * ca;
      A.z += dz * ca;
      B.x -= dx * cb;
      B.y -= dy * cb;
      B.z -= dz * cb;
    }
  }

  _collide(h) {
    for (const p of this.particles) {
      // Ground (uneven stones and dais steps).
      const gy = groundHeight(p.x, p.z) + p.r * 0.82;
      if (p.y < gy) {
        p.y = gy;
        // Ground friction: kill most tangential velocity on contact.
        const vx = p.x - p.px;
        const vz = p.z - p.pz;
        p.px = p.x - vx * 0.45;
        p.pz = p.z - vz * 0.45;
        if (p.py < p.y) p.py = p.y; // no bounce
      }
      // Solid pillars.
      for (const pil of PILLARS) {
        const dx = p.x - pil.x;
        const dz = p.z - pil.z;
        const minD = pil.r + p.r * 0.8;
        const d2 = dx * dx + dz * dz;
        if (d2 < minD * minD) {
          const d = Math.sqrt(d2) || 1e-5;
          const nx = dx / d;
          const nz = dz / d;
          p.x = pil.x + nx * minD;
          p.z = pil.z + nz * minD;
          p.px = p.px + (p.x - p.px) * 0.35;
          p.pz = p.pz + (p.z - p.pz) * 0.35;
        }
      }
      // Arena edge.
      const rr = Math.hypot(p.x, p.z);
      if (rr > 20.2) {
        const s = 20.2 / rr;
        p.x *= s;
        p.z *= s;
      }
    }
  }

  _syncMeshes() {
    const ps = this.particles;
    for (const seg of this.segments) {
      const A = ps[seg.a];
      const B = ps[seg.b];
      _a.set(A.x, A.y, A.z);
      _b.set(B.x, B.y, B.z);
      _mid.addVectors(_a, _b).multiplyScalar(0.5);
      _dir.copy(_b).sub(_a);
      const len = Math.max(0.05, _dir.length());
      _dir.multiplyScalar(1 / len);
      seg.mesh.position.copy(_mid);
      seg.mesh.quaternion.setFromUnitVectors(UP, _dir);
      seg.mesh.scale.set(seg.radius, len, seg.radius);
    }
    for (const sp of this.spheres) {
      const p = ps[sp.idx];
      sp.mesh.position.set(p.x, p.y, p.z);
      sp.mesh.scale.setScalar(sp.radius);
    }
  }

  dispose() {
    if (this.group.parent) this.group.parent.remove(this.group);
    this.cylGeo.dispose();
    this.sphereGeo.dispose();
  }
}
