// Builds the ruined arena: stone floor, dais, pillars, broken walls, torches,
// volumetric beams, rune glow, instanced grass/rubble, sky, fog, and cascaded sun shadows.
// Static stonework is merged per material and torch lights are pooled, so the whole
// arena costs about 15 draw calls (plus one shadow pass) instead of ~170.
import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PILLARS, ARENA, baseGround, groundHeight, smoothstep } from '../shared/config.js';
import { createLitMaterial } from './materials.js';
import { buildRuneMaterial } from './shaderGraph.js';

function colorizeGeometry(geometry, fn) {
  const pos = geometry.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const c = fn(pos.getX(i), pos.getY(i), pos.getZ(i), i);
    colors[i * 3] = c[0];
    colors[i * 3 + 1] = c[1];
    colors[i * 3 + 2] = c[2];
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function scaleUV(geo, su, sv) {
  const uv = geo.attributes.uv;
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
  return geo;
}

const _euler = new THREE.Euler();
const _quat = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _mat4 = new THREE.Matrix4();

/** Rotate, then translate a geometry in place. */
function applyTRS(geo, px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0) {
  _quat.setFromEuler(_euler.set(rx, ry, rz));
  _mat4.compose(_pos.set(px, py, pz), _quat, _one);
  geo.applyMatrix4(_mat4);
  return geo;
}

/**
 * Normalise a geometry for merging: non-indexed, position/normal/uv (+ colour if asked),
 * with a colour attribute filled in when the target material uses vertex colours.
 */
function prepGeo(geo, withColor, defaultColor = [1, 1, 1]) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  for (const name of Object.keys(g.attributes)) {
    if (!['position', 'normal', 'uv', 'color'].includes(name)) g.deleteAttribute(name);
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  }
  if (withColor) {
    if (!g.attributes.color) colorizeGeometry(g, () => defaultColor);
  } else if (g.attributes.color) {
    g.deleteAttribute('color');
  }
  return g;
}

function mergeParts(parts) {
  if (!parts.length) return null;
  const merged = mergeGeometries(parts, false);
  for (const g of parts) g.dispose();
  return merged;
}

function makeFlameTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 68, 2, 64, 62, 60);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.16, 'rgba(255,245,210,0.98)');
  g.addColorStop(0.38, 'rgba(255,190,90,0.75)');
  g.addColorStop(0.68, 'rgba(255,110,30,0.25)');
  g.addColorStop(1, 'rgba(255,80,10,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(64, 64, 44, 60, 0, 0, Math.PI * 2);
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeBeamMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: 0.5 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vViewDir;
      vec3 safeNormalize(vec3 v) {
        float l2 = dot(v, v);
        return l2 > 1e-8 ? v * inversesqrt(l2) : vec3(0.0, 0.0, 1.0);
      }
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vNormalW = safeNormalize(mat3(modelMatrix) * normal);
        vViewDir = safeNormalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vViewDir;
      vec3 safeNormalize(vec3 v) {
        float l2 = dot(v, v);
        return l2 > 1e-8 ? v * inversesqrt(l2) : vec3(0.0, 0.0, 1.0);
      }
      void main() {
        // Clamp the dot product: floating point can push it just past 1.0, which
        // would make the pow() base negative (NaN) and poison the HDR bloom chain.
        float ndv = clamp(abs(dot(safeNormalize(vNormalW), safeNormalize(vViewDir))), 0.0, 1.0);
        float rim = pow(max(0.0, 1.0 - ndv), 1.7);
        float along = smoothstep(0.0, 0.2, vUv.y) * (1.0 - smoothstep(0.5, 1.0, vUv.y));
        float a = clamp(rim * along, 0.0, 1.0);
        gl_FragColor = vec4(uColor * (0.35 + a * 1.35) * uOpacity, a * uOpacity);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: true,
  });
}

function buildSkydome(low) {
  const geo = new THREE.SphereGeometry(130, low ? 16 : 32, low ? 10 : 20);
  const common = /* glsl */ `
      uniform float uTime;
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uHorizon;
      varying vec3 vDir;
      float hash(vec3 p) {
        p = fract(p * 0.3183099 + 0.1);
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }
  `;
  const noise3 = /* glsl */ `
      float noise(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
                       mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
                       mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
      }
  `;
  const fragFull = /* glsl */ `
      ${common}
      ${noise3}
      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.22, h));
        col = mix(col, uTop, smoothstep(0.18, 0.8, h));
        // Clouds: two fbm layers stretched near the horizon.
        vec3 cp = vec3(d.x * 3.0, d.y * 6.0 + uTime * 0.008, d.z * 3.0);
        float clouds = noise(cp) * 0.6 + noise(cp * 2.1 + 4.0) * 0.3 + noise(cp * 4.3) * 0.1;
        float cloudMask = smoothstep(0.5, 0.72, clouds) * smoothstep(0.02, 0.25, d.y) * (1.0 - smoothstep(0.55, 0.9, d.y));
        col = mix(col, vec3(0.11, 0.14, 0.19), cloudMask * 0.55);
        // Stars.
        vec3 sp = d * 160.0;
        vec3 cell = floor(sp);
        float rnd = hash(cell);
        float star = step(0.992, rnd) * smoothstep(0.7, 0.0, length(fract(sp) - 0.5));
        float twinkle = 0.65 + 0.35 * sin(uTime * 1.7 + rnd * 90.0);
        col += vec3(0.75, 0.85, 1.0) * star * twinkle * smoothstep(0.15, 0.55, d.y) * 0.55;
        // Warm haze low on the horizon.
        col += vec3(0.16, 0.07, 0.025) * pow(max(0.0, 1.0 - clamp(d.y, 0.0, 1.0)), 9.0);
        gl_FragColor = vec4(col, 1.0);
      }
  `;
  const fragLow = /* glsl */ `
      ${common}
      ${noise3}
      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.22, h));
        col = mix(col, uTop, smoothstep(0.18, 0.8, h));
        // One cloud octave is enough at the back of the scene.
        float cloud = noise(vec3(d.x * 3.0, d.y * 6.0 + uTime * 0.008, d.z * 3.0));
        float cloudMask = smoothstep(0.52, 0.74, cloud) * smoothstep(0.02, 0.25, d.y) * (1.0 - smoothstep(0.55, 0.9, d.y));
        col = mix(col, vec3(0.11, 0.14, 0.19), cloudMask * 0.5);
        vec3 sp = d * 130.0;
        vec3 cell = floor(sp);
        float rnd = hash(cell);
        float star = step(0.993, rnd) * smoothstep(0.7, 0.0, length(fract(sp) - 0.5));
        col += vec3(0.75, 0.85, 1.0) * star * smoothstep(0.15, 0.55, d.y) * 0.55;
        col += vec3(0.16, 0.07, 0.025) * pow(max(0.0, 1.0 - h), 9.0);
        gl_FragColor = vec4(col, 1.0);
      }
  `;
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uTop: { value: new THREE.Color(0x050912) },
      uMid: { value: new THREE.Color(0x152535) },
      uHorizon: { value: new THREE.Color(0x3a2a24) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: low ? fragLow : fragFull,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -20;
  return mesh;
}

function buildDust(count) {
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  let s = 9871;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    const a = rand() * Math.PI * 2;
    const r = 2.5 + Math.sqrt(rand()) * 19;
    positions[i * 3] = Math.sin(a) * r;
    positions[i * 3 + 1] = 0.25 + rand() * 7.5;
    positions[i * 3 + 2] = Math.cos(a) * r;
    seeds[i] = rand();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) } },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uPixelRatio;
      attribute float aSeed;
      varying float vA;
      void main() {
        vec3 p = position;
        float drift = 0.35 + aSeed * 0.7;
        p.x += sin(uTime * 0.17 * drift + aSeed * 41.0) * 0.9;
        p.z += cos(uTime * 0.14 * drift + aSeed * 27.0) * 0.9;
        p.y += sin(uTime * 0.21 + aSeed * 63.0) * 0.4 + mod(uTime * 0.07 * drift + aSeed, 1.0) * 0.8;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = (1.6 + aSeed * 2.6) * uPixelRatio * (26.0 / max(1.0, -mv.z));
        gl_Position = projectionMatrix * mv;
        vA = 0.22 + 0.28 * (0.5 + 0.5 * sin(uTime * 0.7 + aSeed * 50.0));
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vA;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.05, d) * vA;
        gl_FragColor = vec4(vec3(0.58, 0.68, 0.9) * a * 1.2, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 3;
  return points;
}

/** All torch flames in one additive point batch (outer + inner flame per torch). */
function buildFlamePoints(flameTex, torches) {
  const count = torches.length * 2;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);
  const kinds = new Float32Array(count);
  const outer = [4.6, 1.55, 0.34];
  const inner = [8.5, 5.0, 1.7];
  torches.forEach((tc, i) => {
    const o = i * 2;
    positions.set([tc.basePos.x, tc.basePos.y + 0.36, tc.basePos.z], o * 3);
    positions.set([tc.basePos.x, tc.basePos.y + 0.29, tc.basePos.z], (o + 1) * 3);
    colors.set(outer, o * 3);
    colors.set(inner, (o + 1) * 3);
    sizes[o] = 1.14;
    sizes[o + 1] = 0.56;
    phases[o] = tc.phase;
    phases[o + 1] = tc.phase + 1.3;
    kinds[o] = 0;
    kinds[o + 1] = 1;
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  geo.setAttribute('aKind', new THREE.BufferAttribute(kinds, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uScale: { value: 600 },
      uMap: { value: flameTex },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uScale;
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aPhase;
      attribute float aKind;
      varying vec3 vColor;
      varying float vKind;
      void main() {
        vec3 p = position;
        float f = 0.84 + 0.10 * sin(uTime * 8.7 + aPhase) + 0.05 * sin(uTime * 21.3 + aPhase * 2.1) + 0.04 * sin(uTime * 3.1 + aPhase * 0.7);
        float innerFlick = 0.88 + 0.16 * sin(uTime * 12.0 + aPhase * 1.7);
        float s = aSize * (aKind > 0.5 ? innerFlick : (0.86 + 0.2 * f));
        p.x += sin(uTime * 12.0 + aPhase) * 0.028;
        p.z += cos(uTime * 9.0 + aPhase * 1.3) * 0.028;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = s * uScale / max(0.25, -mv.z);
        gl_Position = projectionMatrix * mv;
        vColor = aColor * (0.8 + 0.3 * f);
        vKind = aKind;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      varying vec3 vColor;
      varying float vKind;
      void main() {
        vec4 tex = texture2D(uMap, gl_PointCoord);
        float a = tex.a * (vKind > 0.5 ? 1.0 : 0.92);
        gl_FragColor = vec4(tex.rgb * vColor * a, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: true,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 4;
  points.name = 'torch-flames';
  return points;
}

function buildGrassGeometry() {
  const positions = [];
  const colors = [];
  const normals = [];
  for (let b = 0; b < 5; b++) {
    const a = (b / 5) * Math.PI * 2 + b * 0.7;
    const dx = Math.sin(a);
    const dz = Math.cos(a);
    const width = 0.055 + (b % 2) * 0.025;
    const height = 0.38 + (b % 3) * 0.12;
    const bend = (b % 2 === 0 ? 1 : -1) * 0.14;
    const bx = dx * 0.08;
    const bz = dz * 0.08;
    const px = dz * width;
    const pz = -dx * width;
    positions.push(bx - px, 0, bz - pz, bx + px, 0, bz + pz, bx + dx * bend, height, bz + dz * bend);
    const base = [0.35, 0.42, 0.24];
    const tip = [0.8, 0.86, 0.48];
    colors.push(...base, ...base, ...tip);
    normals.push(0, 0.9, 0.35, 0, 0.9, 0.35, 0, 0.9, 0.35);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geo;
}

/** Background, fog, image-based lighting, hemisphere fill and the cascaded sun/moon shadows. */
function createAtmosphere(scene, renderer, camera, low) {
  // Atmosphere ------------------------------------------------------------
  scene.background = new THREE.Color(0x070b12);
  scene.fog = new THREE.FogExp2(0x101a24, 0.021);

  // Image-based lighting for PBR reflections and soft ambient fill. The low tier
  // uses Lambert materials, which ignore the environment map, so skip building it.
  if (!low) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envScene = new RoomEnvironment();
    const envRT = pmrem.fromScene(envScene, 0.04);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.32;
    pmrem.dispose();
    envScene.dispose?.();
  }

  // Low tier has no environment map (Lambert materials), so the hemisphere fill is
  // raised to keep roughly the same overall brightness as the high tier.
  const hemi = new THREE.HemisphereLight(0x9bb4de, 0x2b1c13, low ? 1.3 : 0.62);
  scene.add(hemi);

  // Cascaded sun/moon shadows: 2 splits on high, 1 lightweight cascade on low.
  const moonDir = new THREE.Vector3(-0.42, 0.6, -0.68).normalize();
  const lightDirection = moonDir.clone().negate();
  const csm = new CSM({
    maxFar: low ? 40 : 72,
    cascades: low ? 1 : 2,
    mode: 'practical',
    parent: scene,
    shadowMapSize: low ? 512 : 2048,
    lightDirection,
    camera,
    lightIntensity: 2.35,
    lightNear: 1,
    lightFar: 420,
    lightMargin: 130,
  });
  csm.fade = !low;
  for (const l of csm.lights) {
    l.color.set(0xa9c2ff);
    l.shadow.bias = -0.00035;
    l.shadow.normalBias = 0.035;
    l.shadow.radius = 2;
  }
  csm.updateFrustums();
  return { csm, moonDir };
}

/** Shared arena materials. Tiling is baked into geometry UVs (scaleUV) so every
 *  material can use the shared library textures directly. */
function createArenaMaterials(lib, lit) {
  // Shared materials ------------------------------------------------------
  const groundMat = lit({
    map: lib.floor.map,
    normalMap: lib.floor.normalMap,
    roughnessMap: lib.floor.roughnessMap,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughness: 1.0,
    metalness: 0.0,
    vertexColors: true,
    envMapIntensity: 0.35,
  });

  // One stone material for every wall, pillar, plinth, cap and broken block.
  // Tiling differences are baked into the UVs before merging.
  const stoneMat = lit({
    map: lib.wall.map,
    normalMap: lib.wall.normalMap,
    roughnessMap: lib.wall.roughnessMap,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughness: 1.0,
    metalness: 0.0,
    vertexColors: true,
    envMapIntensity: 0.3,
  });

  const daisTopMat = lit({
    map: lib.floor.map,
    normalMap: lib.floor.normalMap,
    roughnessMap: lib.floor.roughnessMap,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughness: 1.0,
    metalness: 0.0,
    color: 0xbfc2c6,
    envMapIntensity: 0.35,
  });
  const daisSideMat = lit({
    map: lib.wall.map,
    normalMap: lib.wall.normalMap,
    roughnessMap: lib.wall.roughnessMap,
    normalScale: new THREE.Vector2(0.9, 0.9),
    roughness: 1.0,
    metalness: 0.0,
    color: 0x9a9da2,
    envMapIntensity: 0.3,
  });
  const ironMat = lit({
    map: lib.metal.map,
    normalMap: lib.metal.normalMap,
    roughnessMap: lib.metal.roughnessMap,
    color: 0x3b302a,
    metalness: 0.85,
    roughness: 0.9,
    envMapIntensity: 0.7,
  });
  const rubbleMat = lit({
    map: lib.wall.map,
    normalMap: lib.wall.normalMap,
    roughnessMap: lib.wall.roughnessMap,
    normalScale: new THREE.Vector2(1.3, 1.3),
    color: 0x8d8d8a,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.3,
  });
  return { groundMat, stoneMat, daisTopMat, daisSideMat, ironMat, rubbleMat };
}

/** Baked vertex colour for a ground point: pillar AO, dais/rim creases and torch bounce. */
function groundColor(x, z, torchPillars) {
  let ao = 1.0;
  for (const p of PILLARS) {
    const d = Math.hypot(x - p.x, z - p.z);
    ao *= 0.55 + 0.45 * smoothstep(p.r + 0.35, p.r + 2.7, d);
  }
  const r = Math.hypot(x, z);
  // Crease AO around the dais base and where the floor meets the outer ruins.
  ao *= 0.72 + 0.28 * smoothstep(3.5, 5.2, r);
  ao *= 0.78 + 0.22 * smoothstep(18.6, 23.2, r);
  // Baked warm bounce under torches, and a cool tint in shadowed corners.
  let warm = 0;
  for (const p of torchPillars) {
    const d = Math.hypot(x - p.x, z - p.z);
    warm += Math.pow(Math.max(0, 1 - d / 7.5), 2.0);
  }
  warm = Math.min(1.25, warm);
  ao *= 0.93 + 0.07 * Math.sin(x * 0.7 + z * 0.4);
  return [
    Math.min(1.18, ao * (0.87 + warm * 0.36)),
    Math.min(1.12, ao * (0.9 + warm * 0.22)),
    Math.min(1.12, ao * (0.97 + warm * 0.07)),
  ];
}

/** The uneven flagstone floor with baked AO vertex colours. */
function buildGroundMesh(low, groundMat) {
  // Ground ---------------------------------------------------------------
  const gSeg = low ? 88 : 144;
  const groundGeo = new THREE.PlaneGeometry(ARENA.groundSize, ARENA.groundSize, gSeg, gSeg);
  groundGeo.rotateX(-Math.PI / 2);
  scaleUV(groundGeo, 8, 8);
  const pos = groundGeo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const torchPillars = PILLARS.filter((p) => p.torch);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, baseGround(x, z));
    const c = groundColor(x, z, torchPillars);
    colors[i * 3] = c[0];
    colors[i * 3 + 1] = c[1];
    colors[i * 3 + 2] = c[2];
  }
  groundGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  groundGeo.computeVertexNormals();
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.receiveShadow = true;
  ground.name = 'ground';
  return ground;
}

/** Dais discs and their sides, each merged into one mesh. */
function buildDais(group, daisTopMat, daisSideMat) {
  // Dais and steps (discs merged into one mesh, sides into another) --------
  const dais = ARENA.dais;
  const daisTopParts = [];
  const daisSideParts = [];
  const addDisc = (radius, y) => {
    const geo = new THREE.CircleGeometry(radius, 56);
    geo.rotateX(-Math.PI / 2);
    scaleUV(geo, 2.6, 2.6);
    geo.translate(0, y, 0);
    daisTopParts.push(prepGeo(geo, false));
  };
  addDisc(dais.topRadius, dais.topHeight + 0.003);
  addDisc(dais.stepRadius, dais.stepHeight + 0.003);
  const addCylSide = (radius, height, y) => {
    const geo = new THREE.CylinderGeometry(radius, radius + 0.03, height, 56, 1, true);
    scaleUV(geo, 9, 1);
    geo.translate(0, y, 0);
    daisSideParts.push(prepGeo(geo, false));
  };
  addCylSide(dais.topRadius, dais.topHeight, dais.topHeight / 2);
  addCylSide(dais.stepRadius, dais.stepHeight, dais.stepHeight / 2);
  const daisTop = new THREE.Mesh(mergeParts(daisTopParts), daisTopMat);
  daisTop.receiveShadow = true;
  daisTop.name = 'dais-top';
  group.add(daisTop);
  const daisSide = new THREE.Mesh(mergeParts(daisSideParts), daisSideMat);
  daisSide.receiveShadow = true;
  daisSide.castShadow = true;
  daisSide.name = 'dais-side';
  group.add(daisSide);
  return [daisTop, daisSide];
}

/** Glowing rune circle and its counter-rotating inner ring on top of the dais. */
function buildRuneCircle(group, lib, topHeight) {
  // Glowing rune circle built with the shader graph.
  const runeMat = buildRuneMaterial({
    map: lib.rune,
    colorA: 0x4fd8ff,
    colorB: 0xffa14f,
    intensity: 2.6,
    speed: 1.0,
  });
  const runeGeo = new THREE.PlaneGeometry(10.6, 10.6);
  runeGeo.rotateX(-Math.PI / 2);
  const runeMesh = new THREE.Mesh(runeGeo, runeMat);
  runeMesh.position.y = topHeight + 0.016;
  runeMesh.renderOrder = 2;
  group.add(runeMesh);
  // A smaller counter-rotating ring adds depth to the center sigil.
  const runeInnerMat = buildRuneMaterial({
    map: lib.rune,
    colorA: 0xffb24f,
    colorB: 0xff5a2a,
    intensity: 1.8,
    speed: 1.3,
  });
  const runeInnerGeo = new THREE.PlaneGeometry(4.7, 4.7);
  runeInnerGeo.rotateX(-Math.PI / 2);
  const runeInner = new THREE.Mesh(runeInnerGeo, runeInnerMat);
  runeInner.position.y = topHeight + 0.02;
  runeInner.renderOrder = 2;
  group.add(runeInner);
  return { runeMat, runeMesh, runeInner, runeInnerMat };
}

/** Ring of broken walls with tilted top blocks. */
function buildWalls(pushStone, walls) {
  // Walls -----------------------------------------------------------------
  const wallHeights = [5.6, 2.2, 4.8, 1.5, 6.2, 0, 3.6, 5.2, 1.9, 0, 4.5, 2.8];
  for (let i = 0; i < 12; i++) {
    const h = wallHeights[i];
    if (!h) continue;
    const angle = (i / 12) * Math.PI * 2;
    const R = 23.4;
    const geo = new THREE.BoxGeometry(7.6, h, 1.25, 2, 5, 1);
    geo.translate(0, h / 2, 0);
    colorizeGeometry(geo, (x, y) => {
      const f = 0.48 + 0.52 * smoothstep(0, Math.min(h, 4.2), y);
      const n = 0.93 + 0.07 * Math.sin(x * 4.1 + y * 2.3 + i);
      return [f * n, f * n, f * n * 1.02];
    });
    const x = Math.sin(angle) * R;
    const z = Math.cos(angle) * R;
    applyTRS(geo, x, baseGround(x, z) - 0.05, z, 0, angle, 0);
    walls.push({ x, z });
    pushStone(geo, 3, 2);
    // Broken top blocks for a ruined silhouette.
    if (h < 6 && i % 2 === 1) addBrokenTopBlocks(pushStone, i, h, angle, x, z);
  }
}

function addBrokenTopBlocks(pushStone, i, h, angle, x, z) {
  for (let k = 0; k < 3; k++) {
    const s = 0.45 + ((i * 7 + k * 3) % 5) * 0.13;
    const bg = new THREE.BoxGeometry(s * 1.8, s, s * 1.4);
    colorizeGeometry(bg, (_x, y) => {
      const c = 0.62 + 0.25 * smoothstep(-s / 2, s / 2, y);
      return [c, c, c];
    });
    const lx = -2.4 + k * 2.2 + ((i + k) % 3) * 0.2;
    const lz = (i + k) % 2 ? 0.2 : -0.15;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    applyTRS(
      bg,
      x + lx * cosA + lz * sinA,
      h + s * 0.42 - 0.05,
      z - lx * sinA + lz * cosA,
      0.08 * (k - 1),
      angle + 0.2 * k,
      0.15 * (k - 1),
    );
    pushStone(bg, 3, 2);
  }
}

function addPillarShaft(p, ctx, pillarMatrix, shaftH) {
  const shaftGeo = new THREE.CylinderGeometry(p.r * 0.9, p.r, shaftH, 14, 8, false);
  shaftGeo.translate(0, shaftH / 2, 0);
  colorizeGeometry(shaftGeo, (x, y) => {
    const f = 0.46 + 0.54 * smoothstep(0.1, 1.8, y) * (0.86 + 0.14 * smoothstep(shaftH, shaftH - 1.0, y));
    const ch = 0.92 + 0.08 * Math.sin(x * 9 + y * 3 + p.id);
    return [f * ch, f * ch, f * ch * 1.03];
  });
  ctx.pushStone(shaftGeo, 2.2, Math.max(1, shaftH / 2.0), pillarMatrix);
}

function addPillarPlinth(ctx, pillarMatrix) {
  const plinthGeo = new THREE.BoxGeometry(2.25, 0.4, 2.25);
  plinthGeo.translate(0, 0.2, 0);
  colorizeGeometry(plinthGeo, (x, y) => {
    const f = 0.5 + 0.32 * smoothstep(0, 0.4, y);
    return [f, f, f * 1.03];
  });
  ctx.pushStone(plinthGeo, 2, 1.5, pillarMatrix);
}

function addPillarCrown(ctx, pillarMatrix, shaftH) {
  // Shattered crown: a few tilted chunks.
  const spots = [
    [0.15, 0.0, 0.55],
    [-0.3, 0.25, 0.42],
    [0.32, -0.25, 0.36],
    [-0.05, -0.35, 0.5],
  ];
  spots.forEach(([ox, oz, s], k) => {
    const cg = new THREE.DodecahedronGeometry(s, 0);
    colorizeGeometry(cg, (_x, y) => {
      const f = 0.66 + 0.26 * smoothstep(-s, s, y);
      return [f, f, f * 1.02];
    });
    applyTRS(cg, ox, shaftH + 0.16 + ((k * 7) % 3) * 0.12, oz, k * 0.6, k * 1.3, k * 0.4);
    ctx.pushStone(cg, 2, 1.5, pillarMatrix);
  });
}

function addPillarCapital(p, ctx, pillarMatrix, shaftH) {
  const capGeo = new THREE.CylinderGeometry(p.r * 1.24, p.r * 1.04, 0.5, 14, 1);
  capGeo.translate(0, shaftH + 0.25, 0);
  colorizeGeometry(capGeo, (_x, y) => {
    const f = 0.8 + 0.16 * smoothstep(shaftH, shaftH + 0.5, y);
    return [f, f, f * 1.02];
  });
  ctx.pushStone(capGeo, 2, 1.5, pillarMatrix);
  const topGeo = new THREE.BoxGeometry(2.1, 0.24, 2.1);
  topGeo.translate(0, shaftH + 0.62, 0);
  colorizeGeometry(topGeo, () => [0.92, 0.92, 0.95]);
  ctx.pushStone(topGeo, 2, 1.5, pillarMatrix);
}

function addPillarRune(p, ctx, inner, baseR, shaftH) {
  // Glowing rune sigil on the inward face of the pillar (merged into one mesh later).
  const rm = new THREE.PlaneGeometry(0.72, 0.72);
  const rr = p.r + 0.035;
  applyTRS(
    rm,
    p.x + inner.x * rr,
    baseR + Math.min(1.55, shaftH - 0.8),
    p.z + inner.z * rr,
    0,
    Math.atan2(inner.x, inner.z),
    0,
  );
  ctx.pillarRuneParts.push(prepGeo(rm, false));
}

function addPillarTorch(p, ctx, inner, baseR) {
  const tx = p.x + inner.x * (p.r + 0.42);
  const tz = p.z + inner.z * (p.r + 0.42);
  const ty = baseR + p.torchHeight;

  // Iron bracket, brazier bowl and stem -> merged into one iron mesh.
  const arm = new THREE.BoxGeometry(0.09, 0.09, 0.62);
  applyTRS(arm, p.x + inner.x * (p.r + 0.12), ty - 0.22, p.z + inner.z * (p.r + 0.12), 0, Math.atan2(inner.x, inner.z), 0);
  ctx.ironParts.push(prepGeo(arm, false));
  const bowl = new THREE.CylinderGeometry(0.2, 0.12, 0.2, 10, 1, true);
  bowl.translate(tx, ty - 0.06, tz);
  ctx.ironParts.push(prepGeo(bowl, false));
  const stem = new THREE.CylinderGeometry(0.035, 0.045, 0.36, 6);
  stem.translate(tx, ty - 0.25, tz);
  ctx.ironParts.push(prepGeo(stem, false));

  // Volumetric cone, apex at the flame, fading as it widens into the fog.
  // Skipped on the low tier: additive overdraw is expensive on weak GPUs.
  if (!ctx.low) {
    const beamGeo = new THREE.ConeGeometry(2.5, 6.6, 18, 1, true);
    const d = new THREE.Vector3(inner.x * 0.95, -0.36, inner.z * 0.95).normalize();
    const bp = new THREE.Vector3(tx, ty + 0.18, tz).addScaledVector(d, 3.3);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), d);
    beamGeo.applyQuaternion(q);
    beamGeo.translate(bp.x, bp.y, bp.z);
    ctx.beamGeos.push(beamGeo);
  }

  ctx.torches.push({
    phase: p.id * 1.7 + 0.4,
    basePos: new THREE.Vector3(tx, ty + 0.02, tz),
    dirX: inner.x,
    dirZ: inner.z,
  });
}

function buildPillar(p, ctx) {
  const baseR = baseGround(p.x, p.z) - 0.02;
  const pillarMatrix = new THREE.Matrix4().compose(
    new THREE.Vector3(p.x, baseR, p.z),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.angle),
    new THREE.Vector3(1, 1, 1),
  );
  const inner = new THREE.Vector3(-Math.sin(p.angle), 0, -Math.cos(p.angle)); // toward center
  const shaftH = p.broken ? p.height - 0.55 : p.height;
  addPillarShaft(p, ctx, pillarMatrix, shaftH);
  addPillarPlinth(ctx, pillarMatrix);
  if (p.broken) addPillarCrown(ctx, pillarMatrix, shaftH);
  else addPillarCapital(p, ctx, pillarMatrix, shaftH);
  addPillarRune(p, ctx, inner, baseR, shaftH);
  if (p.torch) addPillarTorch(p, ctx, inner, baseR);
}

/** Pillars, torches, runes ------------------------------------------------ */
function buildPillars(ctx) {
  for (const p of PILLARS) buildPillar(p, ctx);
}

/** Instanced grass -------------------------------------------------------- */
function addInstancedGrass(group, low, lit) {
  let s = 20261;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const COUNT = low ? 420 : 900;
  const geo = buildGrassGeometry();
  const mat = lit({
    color: 0x8b9a63,
    roughness: 1.0,
    metalness: 0.0,
    vertexColors: true,
    side: THREE.DoubleSide,
    envMapIntensity: 0.25,
  });
  const grass = new THREE.InstancedMesh(geo, mat, COUNT);
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  let placed = 0;
  let guard = 0;
  while (placed < COUNT && guard++ < COUNT * 12) {
    const a = rand() * Math.PI * 2;
    const r = 4.2 + Math.sqrt(rand()) * 14.8;
    const x = Math.sin(a) * r;
    const z = Math.cos(a) * r;
    let blocked = false;
    for (const p of PILLARS) {
      if (Math.hypot(x - p.x, z - p.z) < p.r + 0.65) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    // Keep a clear fighting ring near the center.
    const clump = 0.55 + 0.45 * Math.sin(x * 0.9 + z * 0.6) * Math.cos(z * 1.1 - x * 0.4);
    if (rand() > clump + 0.28) continue;
    const sc = 0.55 + rand() * 0.85;
    dummy.position.set(x, groundHeight(x, z) - 0.015, z);
    dummy.rotation.set(0, rand() * Math.PI * 2, 0);
    dummy.scale.set(sc, sc * (0.75 + rand() * 0.5), sc);
    dummy.updateMatrix();
    grass.setMatrixAt(placed, dummy.matrix);
    const tint = 0.68 + rand() * 0.36;
    col.setRGB(tint * (0.83 + rand() * 0.2), tint, tint * 0.72);
    grass.setColorAt(placed, col);
    placed++;
  }
  grass.count = placed;
  grass.instanceMatrix.needsUpdate = true;
  if (grass.instanceColor) grass.instanceColor.needsUpdate = true;
  grass.receiveShadow = true;
  grass.castShadow = false;
  grass.frustumCulled = true;
  if (grass.computeBoundingSphere) grass.computeBoundingSphere();
  grass.name = 'grass-instances';
  group.add(grass);
}

/** Instanced rubble ------------------------------------------------------- */
function addInstancedRubble(group, low, rubbleMat) {
  let s = 77123;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const COUNT = low ? 110 : 230;
  const geo = new THREE.DodecahedronGeometry(0.24, 0);
  scaleUV(geo, 0.5, 0.5);
  const rubble = new THREE.InstancedMesh(geo, rubbleMat, COUNT);
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  for (let i = 0; i < COUNT; i++) {
    let x = 0;
    let z = 0;
    for (let tries = 0; tries < 8; tries++) {
      const a = rand() * Math.PI * 2;
      const r = 3.9 + Math.sqrt(rand()) * 16.0;
      x = Math.sin(a) * r;
      z = Math.cos(a) * r;
      let blocked = false;
      for (const p of PILLARS) {
        if (Math.hypot(x - p.x, z - p.z) < p.r + 0.55) {
          blocked = true;
          break;
        }
      }
      if (!blocked) break;
    }
    const sc = 0.32 + Math.pow(rand(), 2) * 1.35;
    dummy.position.set(x, groundHeight(x, z) + sc * 0.12, z);
    dummy.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
    dummy.scale.set(sc * (0.75 + rand() * 0.5), sc * (0.55 + rand() * 0.45), sc * (0.8 + rand() * 0.4));
    dummy.updateMatrix();
    rubble.setMatrixAt(i, dummy.matrix);
    const v = 0.64 + rand() * 0.4;
    col.setRGB(v, v * 0.98, v * 0.95);
    rubble.setColorAt(i, col);
  }
  rubble.instanceMatrix.needsUpdate = true;
  if (rubble.instanceColor) rubble.instanceColor.needsUpdate = true;
  rubble.castShadow = !low;
  rubble.receiveShadow = true;
  rubble.frustumCulled = true;
  if (rubble.computeBoundingSphere) rubble.computeBoundingSphere();
  rubble.name = 'rubble-instances';
  group.add(rubble);
}

/** Sky dome, moon and drifting dust ------------------------------------------------- */
function addSkyAndDust(scene, low, moonDir) {
  const sky = buildSkydome(low);
  scene.add(sky);
  const moon = new THREE.Mesh(
    new THREE.CircleGeometry(5.2, 28),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.7, 3.5), fog: false, depthWrite: false }),
  );
  moon.position.copy(moonDir).multiplyScalar(112);
  moon.lookAt(0, 2, 0);
  moon.renderOrder = -19;
  scene.add(moon);
  const dust = buildDust(low ? 140 : 400);
  scene.add(dust);
  return { sky, moon, dust };
}

export function buildArena(scene, renderer, camera, lib, { tier = 'high' } = {}) {
  const low = tier === 'low';
  const group = new THREE.Group();
  group.name = 'arena';
  scene.add(group);

  const { csm, moonDir } = createAtmosphere(scene, renderer, camera, low);

  const lit = (params, opts) => createLitMaterial(params, csm, { lite: low, ...opts });
  const { groundMat, stoneMat, daisTopMat, daisSideMat, ironMat, rubbleMat } = createArenaMaterials(lib, lit);

  const ground = buildGroundMesh(low, groundMat);
  group.add(ground);

  // Dais and steps, plus the glowing rune circle on top.
  const dais = ARENA.dais;
  const daisParts = buildDais(group, daisTopMat, daisSideMat);
  const { runeMat, runeMesh, runeInner, runeInnerMat } = buildRuneCircle(group, lib, dais.topHeight);

  // Static stone collectors ------------------------------------------------
  const stoneParts = [];
  const ironParts = [];
  const pillarRuneParts = [];
  const walls = [];

  const pushStone = (geo, su, sv, worldMatrix = null, withColor = true, defaultColor = [1, 1, 1]) => {
    scaleUV(geo, su, sv);
    if (worldMatrix) geo.applyMatrix4(worldMatrix);
    stoneParts.push(prepGeo(geo, withColor, defaultColor));
  };

  buildWalls(pushStone, walls);

  // Pillars, torches, runes ------------------------------------------------
  const torches = [];
  const flameTex = makeFlameTexture();
  const beamMat = low ? null : makeBeamMaterial(new THREE.Color(0xffb066));
  const beamGeos = [];
  buildPillars({ low, pushStone, ironParts, pillarRuneParts, torches, beamGeos });

  // Merge and add static meshes.
  const stoneMesh = new THREE.Mesh(mergeParts(stoneParts), stoneMat);
  stoneMesh.name = 'arena-stone';
  stoneMesh.castShadow = true;
  stoneMesh.receiveShadow = true;
  group.add(stoneMesh);

  if (ironParts.length) {
    const ironMesh = new THREE.Mesh(mergeParts(ironParts), ironMat);
    ironMesh.name = 'arena-iron';
    ironMesh.castShadow = true;
    ironMesh.receiveShadow = true;
    group.add(ironMesh);
  }

  const runePlanes = [];
  if (pillarRuneParts.length) {
    const prm = new THREE.Mesh(mergeParts(pillarRuneParts), runeMat);
    prm.name = 'pillar-runes';
    prm.renderOrder = 3;
    group.add(prm);
    runePlanes.push(prm);
  }

  // Torch flames: one GPU point batch for all torches.
  const flames = buildFlamePoints(flameTex, torches);
  group.add(flames);

  // Volumetric beams (high tier only; share one material).
  const beams = [];
  if (beamGeos.length) {
    const beamMesh = new THREE.Mesh(mergeParts(beamGeos), beamMat);
    beamMesh.name = 'torch-beams';
    beamMesh.renderOrder = 5;
    group.add(beamMesh);
    beams.push(beamMesh);
  }

  // Pooled torch lights: only the torches nearest to the camera hold a real
  // PointLight. This keeps the per-pixel light count low for every material.
  const activeLightCount = Math.min(torches.length, low ? 2 : 3);
  const torchLights = [];
  for (let i = 0; i < activeLightCount; i++) {
    const light = new THREE.PointLight(0xff8b3d, 0, 11.5, 2.0);
    group.add(light);
    torchLights.push(light);
  }
  const torchOrder = torches.map((_, i) => i);
  const torchDist = new Float32Array(torches.length);
  const byTorchDist = (a, b) => torchDist[a] - torchDist[b];

  addInstancedGrass(group, low, lit);
  addInstancedRubble(group, low, rubbleMat);
  const { sky, moon, dust } = addSkyAndDust(scene, low, moonDir);

  // Update loop ------------------------------------------------------------
  const _bufSize = new THREE.Vector2();
  const flickerAt = (t, phase) =>
    0.84 + 0.1 * Math.sin(t * 8.7 + phase) + 0.05 * Math.sin(t * 21.3 + phase * 2.1) + 0.04 * Math.sin(t * 3.1 + phase * 0.7);

  function update(dt, t) {
    runeMat.uniforms.uTime.value = t;
    runeInnerMat.uniforms.uTime.value = t;
    runeInner.rotation.y = -t * 0.035;
    runeMesh.rotation.y = t * 0.012;
    sky.material.uniforms.uTime.value = t;
    dust.material.uniforms.uTime.value = t;

    // Point sprites need a pixel scale factor based on the current drawing buffer.
    renderer.getDrawingBufferSize(_bufSize);
    flames.material.uniforms.uTime.value = t;
    flames.material.uniforms.uScale.value = _bufSize.y * 0.5 * camera.projectionMatrix.elements[5];

    if (beamMat) beamMat.uniforms.uOpacity.value = 0.48 + 0.06 * Math.sin(t * 2.3);

    // Assign pooled point lights to the torches nearest to the camera.
    if (torchLights.length) {
      for (let i = 0; i < torches.length; i++) torchDist[i] = torches[i].basePos.distanceToSquared(camera.position);
      torchOrder.sort(byTorchDist);
      for (let i = 0; i < torchLights.length; i++) {
        const light = torchLights[i];
        const tc = torches[torchOrder[i]];
        if (!tc) {
          light.intensity = 0;
          continue;
        }
        const f = flickerAt(t, tc.phase);
        light.intensity = 34 * f;
        light.position.set(
          tc.basePos.x + tc.dirX * 0.1 + Math.sin(t * 11 + tc.phase) * 0.04,
          tc.basePos.y + 0.43,
          tc.basePos.z + tc.dirZ * 0.1 + Math.cos(t * 9 + tc.phase) * 0.04,
        );
      }
    }
  }

  return {
    group,
    tier,
    csm,
    textures: lib,
    materials: {
      groundMat,
      stoneMat,
      daisTopMat,
      daisSideMat,
      ironMat,
      rubbleMat,
      runeMat,
    },
    ground,
    runeMesh,
    daisParts,
    walls,
    torches,
    runePlanes,
    sky,
    moon,
    dust,
    update,
    resize() {
      csm.updateFrustums();
      dust.material.uniforms.uPixelRatio.value = Math.min(window.devicePixelRatio || 1, 1.5);
      renderer.getDrawingBufferSize(_bufSize);
      flames.material.uniforms.uScale.value = _bufSize.y * 0.5 * camera.projectionMatrix.elements[5];
    },
  };
}
