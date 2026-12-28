// Pooled particle system for sparks, blood drops and dust puffs.
// All MAX particle slots are allocated once; spawning and retiring particles does
// no object allocation and no array splice, so bursts never cause GC hitches.
import * as THREE from 'three';
import { groundHeight } from '../shared/config.js';

const MAX = 260;

export class ParticleFX {
  constructor(scene) {
    this.active = 0;
    this._lastCount = 0;
    this._overwrite = 0;
    this.positions = new Float32Array(MAX * 3);
    this.colors = new Float32Array(MAX * 3);
    this.sizes = new Float32Array(MAX);
    this.alphas = new Float32Array(MAX);
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.colAttr = new THREE.BufferAttribute(this.colors, 3);
    this.sizeAttr = new THREE.BufferAttribute(this.sizes, 1);
    this.alphaAttr = new THREE.BufferAttribute(this.alphas, 1);
    for (const a of [this.posAttr, this.colAttr, this.sizeAttr, this.alphaAttr]) a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('aColor', this.colAttr);
    geo.setAttribute('aSize', this.sizeAttr);
    geo.setAttribute('aAlpha', this.alphaAttr);
    geo.setDrawRange(0, 0);
    this.material = new THREE.ShaderMaterial({
      uniforms: { uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.75) } },
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aAlpha;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = min(aSize * uPixelRatio * (300.0 / max(1.0, -mv.z)), 28.0 * uPixelRatio);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          if (d > 0.5) discard;
          float a = smoothstep(0.5, 0.12, d) * vAlpha;
          gl_FragColor = vec4(vColor, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: true,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 7;
    scene.add(this.points);

    // Fixed pool of particle records, reused for the whole session.
    this.pool = [];
    for (let i = 0; i < MAX; i++) {
      this.pool.push({
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        life: 0, maxLife: 1, size: 2,
        cr: 1, cg: 1, cb: 1,
        gravity: 12, drag: 0.985, groundBounce: false, glow: 1,
      });
    }
  }

  _spawn(x, y, z, vx, vy, vz, life, size, cr, cg, cb, gravity, drag, groundBounce, glow) {
    let p;
    if (this.active < MAX) {
      p = this.pool[this.active++];
    } else {
      // Pool is full: overwrite the next slot in turn (oldest particles first).
      this._overwrite = (this._overwrite + 1) % MAX;
      p = this.pool[this._overwrite];
    }
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.life = life; p.maxLife = life;
    p.size = size;
    p.cr = cr; p.cg = cg; p.cb = cb;
    p.gravity = gravity; p.drag = drag; p.groundBounce = groundBounce; p.glow = glow;
  }

  sparks(x, y, z, count = 14, baseVx = 0, baseVz = 0, force = 1) {
    const boost = 0.7 + Math.min(3, Math.max(1, force)) * 0.32;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = (2.2 + Math.random() * 4.5) * boost;
      this._spawn(
        x + (Math.random() - 0.5) * 0.12,
        y + (Math.random() - 0.5) * 0.12,
        z + (Math.random() - 0.5) * 0.12,
        Math.cos(a) * s * 0.7 + baseVx * 0.8,
        1.2 + Math.random() * 3.8,
        Math.sin(a) * s * 0.7 + baseVz * 0.8,
        0.26 + Math.random() * 0.34,
        (2.0 + Math.random() * 3.0) * (0.85 + 0.15 * boost),
        4.8, 2.2, 0.7,
        13, 0.985, true, 1,
      );
    }
  }

  blood(x, y, z, dirX = 0, dirZ = 0, count = 18, force = 1) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = (0.8 + Math.random() * 2.6) * force;
      this._spawn(
        x + (Math.random() - 0.5) * 0.25,
        y + (Math.random() - 0.5) * 0.25,
        z + (Math.random() - 0.5) * 0.25,
        dirX * (1.2 + Math.random() * 2.2) * force + Math.cos(a) * s,
        0.8 + Math.random() * 2.8 * force,
        dirZ * (1.2 + Math.random() * 2.2) * force + Math.sin(a) * s,
        0.45 + Math.random() * 0.45,
        2.2 + Math.random() * 3.8,
        0.52, 0.025, 0.02,
        16, 0.985, false, 0.2,
      );
    }
  }

  dust(x, y, z, count = 8) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 0.4 + Math.random() * 1.3;
      this._spawn(
        x + (Math.random() - 0.5) * 0.4,
        y + Math.random() * 0.15,
        z + (Math.random() - 0.5) * 0.4,
        Math.cos(a) * s,
        0.4 + Math.random() * 0.9,
        Math.sin(a) * s,
        0.45 + Math.random() * 0.5,
        4 + Math.random() * 6,
        0.34, 0.3, 0.25,
        -0.2, 0.95, false, 0.6,
      );
    }
  }

  update(dt) {
    dt = Math.min(dt, 0.05);
    const pool = this.pool;
    // Integrate and retire dead particles with a swap-remove (no splice).
    for (let i = this.active - 1; i >= 0; i--) {
      const p = pool[i];
      p.life -= dt;
      if (p.life <= 0) {
        const last = pool[this.active - 1];
        pool[this.active - 1] = p;
        pool[i] = last;
        this.active--;
        continue;
      }
      p.vy -= p.gravity * dt;
      p.vx *= p.drag;
      p.vy *= p.drag;
      p.vz *= p.drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.groundBounce) {
        const gy = groundHeight(p.x, p.z) + 0.03;
        if (p.y < gy) {
          p.y = gy;
          p.vy = Math.abs(p.vy) * 0.32;
          p.vx *= 0.55;
          p.vz *= 0.55;
        }
      }
    }
    const n = this.active;
    for (let i = 0; i < n; i++) {
      const p = pool[i];
      const f = Math.max(0, p.life / p.maxLife);
      this.positions[i * 3] = p.x;
      this.positions[i * 3 + 1] = p.y;
      this.positions[i * 3 + 2] = p.z;
      const k = (0.35 + 0.65 * f) * p.glow;
      this.colors[i * 3] = p.cr * k;
      this.colors[i * 3 + 1] = p.cg * k;
      this.colors[i * 3 + 2] = p.cb * k;
      this.sizes[i] = p.size * (0.55 + 0.45 * f);
      this.alphas[i] = Math.min(1, f * 1.6);
    }
    // Nothing alive now or last frame: nothing to upload.
    if (n === 0 && this._lastCount === 0) return;
    // Clear alpha on slots that were active last frame but are now free.
    for (let i = n; i < Math.min(MAX, this._lastCount); i++) this.alphas[i] = 0;
    this._lastCount = n;
    this.points.geometry.setDrawRange(0, n);
    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
  }
}
