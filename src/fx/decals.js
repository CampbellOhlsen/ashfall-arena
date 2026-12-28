// Pooled decals: blood splatter, weapon scratches, and impact cracks.
// The 96 slots are drawn with three InstancedMeshes (one per decal type), so any
// number of visible decals costs at most three draw calls instead of up to 96.
import * as THREE from 'three';
import { PILLARS, baseGround, groundHeight } from '../shared/config.js';

const Q_GROUND = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
const Q_Y = new THREE.Quaternion();
const Q_Z = new THREE.Quaternion();
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

const TYPES = ['blood', 'scratch', 'impact'];
const TYPE_INDEX = { blood: 0, scratch: 1, impact: 2 };

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);
const _mat = new THREE.Matrix4();
const _hidden = new THREE.Matrix4().makeScale(0, 0, 0);

export class DecalSystem {
  constructor(scene, textures) {
    this.scene = scene;
    this.max = 96;
    this.cursor = 0;
    this.count = 0;
    const geo = new THREE.PlaneGeometry(1, 1);
    this.geo = geo;
    // -1 = unused slot, otherwise index into TYPES.
    this.slotType = new Int8Array(this.max).fill(-1);
    this.live = { blood: 0, scratch: 0, impact: 0 };
    this.materials = {
      blood: new THREE.MeshBasicMaterial({
        map: textures.blood,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
        toneMapped: true,
      }),
      scratch: new THREE.MeshBasicMaterial({
        map: textures.scratch,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
        toneMapped: true,
      }),
      impact: new THREE.MeshBasicMaterial({
        map: textures.impact,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
        toneMapped: true,
      }),
    };
    this.instances = {};
    for (const type of TYPES) {
      const inst = new THREE.InstancedMesh(geo, this.materials[type], this.max);
      inst.name = `decals-${type}`;
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.frustumCulled = false;
      inst.renderOrder = 1;
      inst.visible = false;
      for (let i = 0; i < this.max; i++) inst.setMatrixAt(i, _hidden);
      inst.instanceMatrix.needsUpdate = true;
      scene.add(inst);
      this.instances[type] = inst;
    }
  }

  /** Claim the next ring-buffer slot for `type`. */
  _next(type) {
    const slot = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    this.count = Math.min(this.max, this.count + 1);
    const prev = this.slotType[slot];
    const next = TYPE_INDEX[type];
    if (prev !== -1 && prev !== next) {
      // Hide the old decal of another type that lived in this slot.
      const oldType = TYPES[prev];
      this.live[oldType] -= 1;
      const oldInst = this.instances[oldType];
      oldInst.setMatrixAt(slot, _hidden);
      oldInst.instanceMatrix.needsUpdate = true;
      if (this.live[oldType] <= 0) oldInst.visible = false;
    }
    if (prev !== next) {
      this.live[type] += 1;
      this.slotType[slot] = next;
    }
    this.instances[type].visible = this.live[type] > 0;
    return slot;
  }

  _write(type, slot) {
    const inst = this.instances[type];
    _mat.compose(_pos, _quat, _scale);
    inst.setMatrixAt(slot, _mat);
    inst.instanceMatrix.needsUpdate = true;
  }

  addGround(type, x, z, size = 1.0, rot = Math.random() * Math.PI * 2) {
    const slot = this._next(type);
    const y = groundHeight(x, z) + 0.018 + (this.cursor % 5) * 0.0012;
    _pos.set(x, y, z);
    Q_Y.setFromAxisAngle(Y_AXIS, rot);
    _quat.copy(Q_Y).multiply(Q_GROUND);
    _scale.set(size, size * (0.82 + Math.random() * 0.3), 1);
    // Keep the material shared; encode slight variation by scaling only.
    this._write(type, slot);
    return slot;
  }

  blood(x, z, size = 1.1) {
    return this.addGround('blood', x, z, size);
  }

  impact(x, z, size = 0.85) {
    return this.addGround('impact', x, z, size);
  }

  scratch(x, z, size = 1.0, rot = null) {
    // Scratches are long and narrow; orient roughly along a random weapon angle.
    return this.addGround('scratch', x, z, size, rot == null ? Math.random() * Math.PI : rot);
  }

  /** Scratch or impact mark on the inward-facing surface of a pillar. */
  addOnPillar(pillar, angleWorld, height, type = 'scratch', size = 0.8) {
    const slot = this._next(type);
    const nx = Math.sin(angleWorld);
    const nz = Math.cos(angleWorld);
    // Pillar tapers from r at the bottom to 0.9r at the top.
    const taper = Math.max(0.9, 1 - (height / Math.max(1, pillar.height)) * 0.1);
    const rr = pillar.r * taper + 0.035;
    _pos.set(pillar.x + nx * rr, baseGround(pillar.x, pillar.z) + height, pillar.z + nz * rr);
    Q_Y.setFromAxisAngle(Y_AXIS, Math.atan2(nx, nz));
    Q_Z.setFromAxisAngle(Z_AXIS, (Math.random() - 0.5) * 0.9);
    _quat.copy(Q_Y).multiply(Q_Z);
    _scale.set(size, size * (0.7 + Math.random() * 0.4), 1);
    this._write(type, slot);
    return slot;
  }

  /** Find the nearest pillar to a world point and add a mark on the side facing it. */
  addNearPillar(x, z, height, type = 'scratch', size = 0.8, maxDist = 3.2) {
    let best = null;
    let bestD = maxDist;
    for (const p of PILLARS) {
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    if (!best) return null;
    const dx = x - best.x;
    const dz = z - best.z;
    const ang = Math.atan2(dx, dz);
    return this.addOnPillar(best, ang, Math.min(height, best.height - 0.4), type, size);
  }

  clear() {
    for (const type of TYPES) {
      const inst = this.instances[type];
      for (let i = 0; i < this.max; i++) inst.setMatrixAt(i, _hidden);
      inst.instanceMatrix.needsUpdate = true;
      inst.visible = false;
      this.live[type] = 0;
    }
    this.slotType.fill(-1);
    this.cursor = 0;
    this.count = 0;
  }
}
