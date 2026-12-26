// Procedural weapon trail: a ribbon of recent blade samples, additive and HDR so bloom catches it.
import * as THREE from 'three';

const MAX_SAMPLES = 26;
const LIFE = 0.17;

export class WeaponTrail {
  constructor(scene, colorHex = 0x9fe8ff) {
    this.samples = [];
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

  addSample(baseWorld, tipWorld, time) {
    this.samples.unshift({ bx: baseWorld.x, by: baseWorld.y, bz: baseWorld.z, tx: tipWorld.x, ty: tipWorld.y, tz: tipWorld.z, t: time });
    if (this.samples.length > MAX_SAMPLES) this.samples.length = MAX_SAMPLES;
  }

  update(time) {
    this.time = time;
    // Age out old samples.
    while (this.samples.length && time - this.samples[this.samples.length - 1].t > this.life) {
      this.samples.pop();
    }
    while (this.samples.length && time - this.samples[0].t > this.life * 1.3) {
      this.samples.shift();
    }
    const n = this.samples.length;
    if (n < 2) {
      this.geometry.setDrawRange(0, 0);
      this.mesh.visible = false;
      return;
    }
    for (let i = 0; i < n; i++) {
      const s = this.samples[i];
      const age = Math.max(0, time - s.t);
      const f = Math.max(0, 1 - age / this.life);
      const a = f * f * (3 - 2 * f);
      const o = i * 6;
      this.positions[o] = s.bx;
      this.positions[o + 1] = s.by;
      this.positions[o + 2] = s.bz;
      this.positions[o + 3] = s.tx;
      this.positions[o + 4] = s.ty;
      this.positions[o + 5] = s.tz;
      // Ramp the newest sample in quickly so the head of the trail is bright.
      const head = Math.min(1, (time - this.samples[0].t) / 0.045 + 0.25);
      this.alphas[i * 2] = a * 0.55 * head;
      this.alphas[i * 2 + 1] = a * head;
    }
    this.posAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.geometry.setDrawRange(0, (n - 1) * 6);
    this.mesh.visible = true;
  }

  clear() {
    this.samples.length = 0;
    this.geometry.setDrawRange(0, 0);
    this.mesh.visible = false;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
    if (this.mesh.parent) this.mesh.parent.remove(this.mesh);
  }
}
