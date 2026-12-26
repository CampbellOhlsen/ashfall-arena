// Small CPU particle pool for sparks, blood drops, and dust puffs.
import * as THREE from 'three';
import { groundHeight } from '../shared/config.js';

const MAX = 260;

export class ParticleFX {
  constructor(scene) {
    this.particles = [];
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
    // Points outside the initial draw range are unused.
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
          gl_PointSize = aSize * uPixelRatio * (300.0 / max(1.0, -mv.z));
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
    this.cursor = 0;
    this.activeCount = 0;
  }

  _spawn({ x, y, z, vx, vy, vz, life, size, color, gravity = 12, drag = 0.985, groundBounce = false, glow = 1 }) {
    if (this.particles.length >= MAX) {
      // Overwrite the oldest slot.
      this.particles.shift();
    }
    this.particles.push({
      x, y, z, vx, vy, vz, life, maxLife: life, size, color, gravity, drag, groundBounce, glow,
    });
  }

  sparks(x, y, z, count = 14, baseVx = 0, baseVz = 0) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 2.2 + Math.random() * 4.5;
      this._spawn({
        x: x + (Math.random() - 0.5) * 0.12,
        y: y + (Math.random() - 0.5) * 0.12,
        z: z + (Math.random() - 0.5) * 0.12,
        vx: Math.cos(a) * s * 0.7 + baseVx * 0.8,
        vy: 1.2 + Math.random() * 3.8,
        vz: Math.sin(a) * s * 0.7 + baseVz * 0.8,
        life: 0.28 + Math.random() * 0.32,
        size: 2.4 + Math.random() * 3.6,
        color: [4.8, 2.2, 0.7],
        gravity: 13,
        groundBounce: true,
      });
    }
  }

  blood(x, y, z, dirX = 0, dirZ = 0, count = 18, force = 1) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = (0.8 + Math.random() * 2.6) * force;
      this._spawn({
        x: x + (Math.random() - 0.5) * 0.25,
        y: y + (Math.random() - 0.5) * 0.25,
        z: z + (Math.random() - 0.5) * 0.25,
        vx: dirX * (1.2 + Math.random() * 2.2) * force + Math.cos(a) * s,
        vy: 0.8 + Math.random() * 2.8 * force,
        vz: dirZ * (1.2 + Math.random() * 2.2) * force + Math.sin(a) * s,
        life: 0.45 + Math.random() * 0.45,
        size: 2.2 + Math.random() * 3.8,
        color: [0.52, 0.025, 0.02],
        gravity: 16,
        glow: 0.2,
        groundBounce: false,
      });
    }
  }

  dust(x, y, z, count = 8) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 0.4 + Math.random() * 1.3;
      this._spawn({
        x: x + (Math.random() - 0.5) * 0.4,
        y: y + Math.random() * 0.15,
        z: z + (Math.random() - 0.5) * 0.4,
        vx: Math.cos(a) * s,
        vy: 0.4 + Math.random() * 0.9,
        vz: Math.sin(a) * s,
        life: 0.45 + Math.random() * 0.5,
        size: 4 + Math.random() * 6,
        color: [0.34, 0.3, 0.25],
        gravity: -0.2,
        drag: 0.95,
        glow: 0.6,
      });
    }
  }

  update(dt) {
    dt = Math.min(dt, 0.05);
    // Integrate and drop dead particles.
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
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
    const n = this.particles.length;
    for (let i = 0; i < n; i++) {
      const p = this.particles[i];
      const f = Math.max(0, p.life / p.maxLife);
      this.positions[i * 3] = p.x;
      this.positions[i * 3 + 1] = p.y;
      this.positions[i * 3 + 2] = p.z;
      const k = (0.35 + 0.65 * f) * p.glow;
      this.colors[i * 3] = p.color[0] * k;
      this.colors[i * 3 + 1] = p.color[1] * k;
      this.colors[i * 3 + 2] = p.color[2] * k;
      this.sizes[i] = p.size * (0.55 + 0.45 * f);
      this.alphas[i] = Math.min(1, f * 1.6);
    }
    // Push dead slots far away so they do not render at the origin.
    for (let i = n; i < Math.min(MAX, this._lastCount || 0); i++) {
      this.alphas[i] = 0;
    }
    this._lastCount = n;
    this.points.geometry.setDrawRange(0, n);
    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
  }
}
