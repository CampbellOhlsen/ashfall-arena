// Procedural weapon trail: a ribbon of recent blade samples, additive and HDR so bloom catches it.
// Samples live in a fixed ring buffer, so adding a sample and updating the ribbon never
// allocates objects or shifts arrays during a swing.
import * as THREE from 'three';

const MAX_SAMPLES = 26;
const LIFE = 0.17;

export class WeaponTrail {
  constructor(scene, colorHex = 0x9fe8ff) {
    // Ring buffer: `head` is the newest sample, `count` the number of live samples.
    this.head = 0;
    this.count = 0;
    this.bx = new Float32Array(MAX_SAMPLES);
    this.by = new Float32Array(MAX_SAMPLES);
    this.bz = new Float32Array(MAX_SAMPLES);
    this.tx = new Float32Array(MAX_SAMPLES);
    this.ty = new Float32Array(MAX_SAMPLES);
    this.tz = new Float32Array(MAX_SAMPLES);
    this.st = new Float32Array(MAX_SAMPLES);
    this.life = LIFE;
    this.time = 0;
    const vertCount = MAX_SAMPLES * 2;
    this.positions = new Float32Array(vertCount * 3);
    this.alphas = new Float32Array(vertCount);
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr = new THREE.BufferAttribute(this.alphas, 1);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('aAlpha', this.alphaAttr);
    const index = [];
    for (let i = 0; i < MAX_SAMPLES - 1; i++) {
      const a = i * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    geo.setIndex(index);
    geo.setDrawRange(0, 0);
    this.geometry = geo;

    const color = new THREE.Color(colorHex).multiplyScalar(2.1);
    this.material = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: color } },
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vAlpha;
        void main() {
          gl_FragColor = vec4(uColor * (0.55 + vAlpha * 0.9), clamp(vAlpha, 0.0, 1.0));
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: true,
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  addSample(bx, by, bz, tx, ty, tz, time) {
    this.head = (this.head + MAX_SAMPLES - 1) % MAX_SAMPLES;
    this.bx[this.head] = bx;
    this.by[this.head] = by;
    this.bz[this.head] = bz;
    this.tx[this.head] = tx;
    this.ty[this.head] = ty;
    this.tz[this.head] = tz;
    this.st[this.head] = time;
    if (this.count < MAX_SAMPLES) this.count += 1;
  }

  _idx(i) {
    return (this.head + i) % MAX_SAMPLES;
  }

  update(time) {
    this.time = time;
    // Age out old samples from the oldest end.
    while (this.count > 0 && time - this.st[this._idx(this.count - 1)] > this.life) {
      this.count -= 1;
    }
    // Drop a stale newest sample (for example after a pause).
    while (this.count > 0 && time - this.st[this.head] > this.life * 1.3) {
      this.head = (this.head + 1) % MAX_SAMPLES;
      this.count -= 1;
    }
    const n = this.count;
    if (n < 2) {
      this.geometry.setDrawRange(0, 0);
      this.mesh.visible = false;
      return;
    }
    const headTime = this.st[this.head];
    const head = Math.min(1, (time - headTime) / 0.045 + 0.25);
    for (let i = 0; i < n; i++) {
      const k = (this.head + i) % MAX_SAMPLES;
      const age = Math.max(0, time - this.st[k]);
      const f = Math.max(0, 1 - age / this.life);
      const a = f * f * (3 - 2 * f);
      const o = i * 6;
      this.positions[o] = this.bx[k];
      this.positions[o + 1] = this.by[k];
      this.positions[o + 2] = this.bz[k];
      this.positions[o + 3] = this.tx[k];
      this.positions[o + 4] = this.ty[k];
      this.positions[o + 5] = this.tz[k];
      // Ramp the newest sample in quickly so the head of the trail is bright.
      this.alphas[i * 2] = a * 0.55 * head;
      this.alphas[i * 2 + 1] = a * head;
    }
    this.posAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.geometry.setDrawRange(0, (n - 1) * 6);
    this.mesh.visible = true;
  }

  clear() {
    this.count = 0;
    this.head = 0;
    this.geometry.setDrawRange(0, 0);
    this.mesh.visible = false;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
    if (this.mesh.parent) this.mesh.parent.remove(this.mesh);
  }
}
