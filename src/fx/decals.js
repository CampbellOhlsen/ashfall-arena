// Pooled decals: blood splatter, weapon scratches, and impact cracks.
import * as THREE from 'three';
import { PILLARS, baseGround, groundHeight } from '../shared/config.js';

const Q_GROUND = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
const Q_Y = new THREE.Quaternion();
const Q_Z = new THREE.Quaternion();
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const NORMAL = new THREE.Vector3();

export class DecalSystem {
  constructor(scene, textures) {
    this.scene = scene;
    this.max = 96;
    this.cursor = 0;
    this.count = 0;
    const geo = new THREE.PlaneGeometry(1, 1);
    this.meshes = [];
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
    for (let i = 0; i < this.max; i++) {
      const mesh = new THREE.Mesh(geo, this.materials.blood);
      mesh.visible = false;
      mesh.frustumCulled = true;
      mesh.renderOrder = 1;
      scene.add(mesh);
      this.meshes.push(mesh);
    }
  }

  _next(type) {
    const mesh = this.meshes[this.cursor];
    this.cursor = (this.cursor + 1) % this.max;
    this.count = Math.min(this.max, this.count + 1);
    mesh.material = this.materials[type];
    mesh.visible = true;
    return mesh;
  }

  addGround(type, x, z, size = 1.0, rot = Math.random() * Math.PI * 2, opacity = 1) {
    const mesh = this._next(type);
    const y = groundHeight(x, z) + 0.018 + (this.cursor % 5) * 0.0012;
    mesh.position.set(x, y, z);
    Q_Y.setFromAxisAngle(Y_AXIS, rot);
    mesh.quaternion.copy(Q_Y).multiply(Q_GROUND);
    mesh.scale.set(size, size * (0.82 + Math.random() * 0.3), 1);
    // Keep the material shared; encode slight variation by scaling only.
    void opacity;
    return mesh;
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
    const mesh = this._next(type);
    const nx = Math.sin(angleWorld);
    const nz = Math.cos(angleWorld);
    // Pillar tapers from r at the bottom to 0.9r at the top.
    const taper = Math.max(0.9, 1 - (height / Math.max(1, pillar.height)) * 0.1);
    const rr = pillar.r * taper + 0.035;
    mesh.position.set(pillar.x + nx * rr, baseGround(pillar.x, pillar.z) + height, pillar.z + nz * rr);
    Q_Y.setFromAxisAngle(Y_AXIS, Math.atan2(nx, nz));
    Q_Z.setFromAxisAngle(Z_AXIS, (Math.random() - 0.5) * 0.9);
    mesh.quaternion.copy(Q_Y).multiply(Q_Z);
    mesh.scale.set(size, size * (0.7 + Math.random() * 0.4), 1);
    return mesh;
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
    for (const m of this.meshes) m.visible = false;
    this.cursor = 0;
    this.count = 0;
  }
}

void NORMAL;
