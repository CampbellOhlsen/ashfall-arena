// Rigged humanoid character. One skeleton and one animation rig are shared by all
// three armor variants (retargeting by bone name).
//
// The body is sculpted procedurally from lofted cross-sections and ellipsoids in rest
// pose, with smooth two-bone skin weights. Pieces are merged into ONE SkinnedMesh per
// material (cloth, leather, armor, skin, face, ...) so a full fighter costs about ten
// skinned draws instead of one per bone × material.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ARMORS, PLAYER_COLORS, groundHeight, WEAPONS } from '../shared/config.js';
import { repeatSet } from '../gfx/textures.js';
import { createLitMaterial } from '../gfx/materials.js';
import { buildWeaponMesh, GRIP_RADIUS } from '../gfx/weapons.js';

export const BONE_NAMES = [
  'root',
  'pelvis',
  'spine',
  'chest',
  'neck',
  'head',
  'upperArmL',
  'lowerArmL',
  'handL',
  'upperArmR',
  'lowerArmR',
  'handR',
  'upperLegL',
  'lowerLegL',
  'footL',
  'upperLegR',
  'lowerLegR',
  'footR',
];

export const BONE_PARENT = {
  root: null,
  pelvis: 'root',
  spine: 'pelvis',
  chest: 'spine',
  neck: 'chest',
  head: 'neck',
  upperArmL: 'chest',
  lowerArmL: 'upperArmL',
  handL: 'lowerArmL',
  upperArmR: 'chest',
  lowerArmR: 'upperArmR',
  handR: 'lowerArmR',
  upperLegL: 'pelvis',
  lowerLegL: 'upperLegL',
  footL: 'lowerLegL',
  upperLegR: 'pelvis',
  lowerLegR: 'upperLegR',
  footR: 'lowerLegR',
};

// Rest positions in character space (Y up, +Z forward, origin between the feet).
export const REST = {
  root: [0, 0, 0],
  pelvis: [0, 0.92, 0],
  spine: [0, 1.08, 0],
  chest: [0, 1.3, 0],
  neck: [0, 1.54, 0],
  head: [0, 1.62, 0],
  upperArmL: [0.245, 1.46, 0],
  lowerArmL: [0.245, 1.17, 0],
  handL: [0.245, 0.9, 0],
  upperArmR: [-0.245, 1.46, 0],
  lowerArmR: [-0.245, 1.17, 0],
  handR: [-0.245, 0.9, 0],
  upperLegL: [0.115, 0.86, 0],
  lowerLegL: [0.115, 0.44, 0],
  footL: [0.115, 0.02, 0],
  upperLegR: [-0.115, 0.86, 0],
  lowerLegR: [-0.115, 0.44, 0],
  footR: [-0.115, 0.02, 0],
};

export const ARM_LENGTHS = { upper: 0.29, lower: 0.27 };
export const LEG_LENGTHS = { upper: 0.42, lower: 0.42 };
export const HIP_HEIGHT = 0.86;
export const HEAD_CENTER_Y = 1.73;

// ---------------------------------------------------------------------------
// Geometry helpers (rest-pose space: Y up, +Z forward, metres)
// ---------------------------------------------------------------------------

function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();
const _one = new THREE.Vector3(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);

/** Rotate around X, Y, Z (radians) then translate a geometry in place. */
function xform(geo, px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0) {
  _q.setFromEuler(_e.set(rx, ry, rz));
  _m.compose(_p.set(px, py, pz), _q, _one);
  geo.applyMatrix4(_m);
  return geo;
}

/**
 * Smooth tube / solid of revolution built from elliptical cross-sections.
 * Axis 'y': sections { y, rx, rz, cx?, cz? }. Axis 'z': sections { z, rx, ry, cx?, cy? }.
 * Rows must be ordered along the axis direction (ascending y or z).
 */
function loftGeometry(sections, radial = 14, { axis = 'y', capStart = true, capEnd = true, seamNormals = true } = {}) {
  const cols = radial + 1;
  const rows = sections.length;
  const pos = [];
  const uv = [];
  const idx = [];
  const put = (x, y, z, u, v) => {
    pos.push(x, y, z);
    uv.push(u, v);
    return pos.length / 3 - 1;
  };
  for (let i = 0; i < rows; i++) {
    const s = sections[i];
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const c = Math.cos(a);
      const sn = Math.sin(a);
      if (axis === 'y') put((s.cx || 0) + c * s.rx, s.y, (s.cz || 0) + sn * s.rz, j / radial, i / Math.max(1, rows - 1));
      else put((s.cx || 0) + c * s.rx, (s.cy || 0) + sn * s.ry, s.z, j / radial, i / Math.max(1, rows - 1));
    }
  }
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = (i + 1) * cols + j + 1;
      const d = (i + 1) * cols + j;
      if (axis === 'y') idx.push(a, c, b, a, d, c);
      else idx.push(a, b, c, a, c, d);
    }
  }
  if (axis === 'y') {
    if (capStart) {
      const s = sections[0];
      const ci = put(s.cx || 0, s.y, s.cz || 0, 0.5, 0.5);
      for (let j = 0; j < radial; j++) idx.push(ci, j + 1, j);
    }
    if (capEnd) {
      const s = sections[rows - 1];
      const ci = put(s.cx || 0, s.y, s.cz || 0, 0.5, 0.5);
      const base = (rows - 1) * cols;
      for (let j = 0; j < radial; j++) idx.push(ci, base + j, base + j + 1);
    }
  } else {
    if (capStart) {
      const s = sections[0];
      const ci = put(s.cx || 0, s.cy || 0, s.z, 0.5, 0.5);
      for (let j = 0; j < radial; j++) idx.push(ci, j + 1, j);
    }
    if (capEnd) {
      const s = sections[rows - 1];
      const ci = put(s.cx || 0, s.cy || 0, s.z, 0.5, 0.5);
      const base = (rows - 1) * cols;
      for (let j = 0; j < radial; j++) idx.push(ci, base + j, base + j + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  if (seamNormals) {
    // Average the normals of the duplicated UV seam so the tube shades smoothly.
    const nrm = geo.attributes.normal;
    for (let i = 0; i < rows; i++) {
      const i0 = i * cols;
      const i1 = i * cols + radial;
      const nx = nrm.getX(i0) + nrm.getX(i1);
      const ny = nrm.getY(i0) + nrm.getY(i1);
      const nz = nrm.getZ(i0) + nrm.getZ(i1);
      const l = Math.hypot(nx, ny, nz) || 1;
      nrm.setXYZ(i0, nx / l, ny / l, nz / l);
      nrm.setXYZ(i1, nx / l, ny / l, nz / l);
    }
    nrm.needsUpdate = true;
  }
  return geo;
}

/**
 * A solid curved panel wrapped around the body: outer and inner faces plus closed rims.
 * Sections are ordered by ascending y. `thetaCenter` is the middle angle around the Y
 * axis (PI/2 = front, -PI/2 = back, 0 = +X, PI = -X). Each section may override `arc`.
 */
function arcShellGeometry(sections, { thetaCenter = -Math.PI / 2, arc = Math.PI * 0.6, radial = 12, thickness = 0.012 } = {}) {
  const cols = radial + 1;
  const rows = sections.length;
  const base = rows * cols;
  const pos = [];
  const uv = [];
  const idx = [];
  const put = (x, y, z, u, v) => {
    pos.push(x, y, z);
    uv.push(u, v);
    return pos.length / 3 - 1;
  };
  for (let layer = 0; layer < 2; layer++) {
    const shrink = layer === 0 ? 0 : thickness;
    for (let i = 0; i < rows; i++) {
      const s = sections[i];
      const a = s.arc != null ? s.arc : arc;
      const rx = Math.max(0.002, s.rx - shrink);
      const rz = Math.max(0.002, s.rz - shrink);
      for (let j = 0; j < cols; j++) {
        const th = thetaCenter + (j / radial - 0.5) * a;
        put((s.cx || 0) + Math.cos(th) * rx, s.y, (s.cz || 0) + Math.sin(th) * rz, j / radial, i / Math.max(1, rows - 1));
      }
    }
  }
  // Outer and inner skins.
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = (i + 1) * cols + j + 1;
      const d = (i + 1) * cols + j;
      idx.push(a, c, b, a, d, c);
      idx.push(base + a, base + b, base + c, base + a, base + c, base + d);
    }
  }
  // Side rims.
  for (let i = 0; i < rows - 1; i++) {
    const a = i * cols;
    const d = (i + 1) * cols;
    idx.push(a, base + a, base + d, a, base + d, d);
    const b = i * cols + radial;
    const e = (i + 1) * cols + radial;
    idx.push(b, e, base + e, b, base + e, base + b);
  }
  // Bottom and top rims.
  for (let j = 0; j < radial; j++) {
    const a = j;
    const b = j + 1;
    idx.push(a, b, base + b, a, base + b, base + a);
    const ta = (rows - 1) * cols + a;
    const tb = (rows - 1) * cols + b;
    idx.push(ta, base + tb, tb, ta, base + ta, base + tb);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function ellipsoid(rx, ry, rz, cx = 0, cy = 0, cz = 0, ws = 14, hs = 10, thetaLength = Math.PI) {
  const g = new THREE.SphereGeometry(1, ws, hs, 0, Math.PI * 2, 0, thetaLength);
  g.scale(rx, ry, rz);
  g.translate(cx, cy, cz);
  return g;
}

function torusGeo(radius, tube, cx, cy, cz, { seg = 16, tubeSeg = 7, scale = [1, 1, 1], rx = Math.PI / 2 } = {}) {
  const g = new THREE.TorusGeometry(radius, tube, tubeSeg, seg);
  if (rx) g.rotateX(rx);
  g.scale(scale[0], scale[1], scale[2]);
  g.translate(cx, cy, cz);
  return g;
}

/** Tapered rounded segment between two points (fingers, brows, straps, ridges). */
function capsuleBetween(a, b, r1, r2, radial = 7) {
  const va = new THREE.Vector3(a[0], a[1], a[2]);
  const vb = new THREE.Vector3(b[0], b[1], b[2]);
  const d = vb.clone().sub(va);
  const len = d.length();
  const sections = [
    { y: 0, rx: r1 * 0.72, rz: r1 * 0.72 },
    { y: len * 0.24, rx: r1, rz: r1 },
    { y: len * 0.76, rx: r2, rz: r2 },
    { y: len, rx: r2 * 0.72, rz: r2 * 0.72 },
  ];
  const g = loftGeometry(sections, radial, { capStart: true, capEnd: true });
  _q.setFromUnitVectors(UP, d.normalize());
  _m.compose(va, _q, _one);
  g.applyMatrix4(_m);
  return g;
}

/**
 * Smooth skin weights along world Y. `stops` are ascending [y, boneName] pairs. The
 * weight blends from one stop's bone to the next between their heights, and stays on a
 * single bone across a plateau (two consecutive stops with the same bone).
 */
function blendY(stops) {
  return (x, y) => {
    if (y <= stops[0][0]) return [[stops[0][1], 1]];
    for (let i = 0; i < stops.length - 1; i++) {
      const y0 = stops[i][0];
      const b0 = stops[i][1];
      const y1 = stops[i + 1][0];
      const b1 = stops[i + 1][1];
      if (y <= y1) {
        if (b0 === b1) return [[b0, 1]];
        const t = smoothstep(y0, y1, y);
        if (t <= 0.001) return [[b0, 1]];
        if (t >= 0.999) return [[b1, 1]];
        return [
          [b0, 1 - t],
          [b1, t],
        ];
      }
    }
    return [[stops[stops.length - 1][1], 1]];
  };
}

/** Sculpted human head: cranium, tapered jaw, chin, brow ridge, eye sockets, cheekbones. */
function makeHeadGeometry() {
  const g = new THREE.SphereGeometry(1, 28, 20);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);
    let x = ux * 0.084;
    let y = 1.7 + uy * 0.111;
    let z = 0.003 + uz * 0.096;
    const sign = x >= 0 ? 1 : -1;
    let ax = Math.abs(x);
    if (ax < 1e-6) ax = 1e-6;
    const front = smoothstep(-0.01, 0.075, z);
    // Taper toward a defined jaw and chin.
    const jaw = smoothstep(1.7, 1.595, y);
    x *= 1 - 0.22 * jaw;
    z += 0.017 * smoothstep(1.676, 1.6, y) * front;
    y += 0.016 * (1 - front) * smoothstep(1.645, 1.595, y);
    // Brow ridge above the eyes.
    const brow = Math.exp(-Math.pow((y - 1.737) / 0.02, 2)) * front * (1 - smoothstep(0.04, 0.088, ax));
    z += 0.0055 * brow;
    // Eye sockets.
    const socket = Math.exp(-Math.pow((ax - 0.0315) / 0.021, 2) - Math.pow((y - 1.7115) / 0.013, 2)) * front;
    z -= 0.0115 * socket;
    // Cheekbones.
    const cheek = Math.exp(-Math.pow((ax - 0.052) / 0.024, 2) - Math.pow((y - 1.682) / 0.019, 2)) * front;
    z += 0.0065 * cheek;
    x += sign * 0.0035 * cheek;
    // Temples.
    const temple = Math.exp(-Math.pow((y - 1.742) / 0.022, 2) - Math.pow((ax - 0.076) / 0.016, 2));
    x -= sign * 0.0035 * temple * front;
    // Flatten the mouth plane slightly and push the chin forward.
    const mouth = Math.exp(-Math.pow(ax / 0.035, 2) - Math.pow((y - 1.645) / 0.022, 2)) * front;
    z -= 0.003 * mouth;
    const chin = Math.exp(-Math.pow(ax / 0.03, 2) - Math.pow((y - 1.617) / 0.022, 2)) * front;
    z += 0.004 * chin;
    y -= 0.003 * chin;
    pos.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  return g;
}

/** Hair cap with a carved hairline (front opening pulled safely inside the skull). */
function makeHairCapGeometry() {
  const g = new THREE.SphereGeometry(1, 24, 16);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);
    let x = ux * 0.092;
    let y = 1.727 + uy * 0.104;
    let z = -0.003 + uz * 0.106;
    const az = Math.abs(Math.atan2(ux, uz));
    let lineY;
    if (az < 0.9) lineY = 1.778 - 0.05 * smoothstep(0.15, 0.9, az);
    else lineY = 1.728 - 0.078 * smoothstep(0.9, 1.5, az);
    if (y < lineY && az < 1.55) {
      // Hide this vertex inside the head so the face and forehead stay open.
      x *= 0.84;
      z = -0.003 + (z + 0.003) * 0.8;
      y = 1.71 + (y - 1.71) * 0.9;
    }
    pos.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  return g;
}

/** One eye's lids, sunny-side-out; returns pieces appended by buildFaceFeatures. */
export function createCharacterFactory({ lib, csm, weaponMats }) {
  const tex = {
    cloth: repeatSet(lib.cloth, 2.6, 2.6),
    leather: repeatSet(lib.leather, 2.5, 2.5),
    metal: repeatSet(lib.metal, 2, 2),
    skin: repeatSet(lib.skin, 2.2, 2.2),
  };

  function build({ armor = 'vanguard', weapon = 'sword', color = PLAYER_COLORS[0] } = {}) {
    const armorSpec = ARMORS[armor] || ARMORS.vanguard;
    const primary = new THREE.Color(color);
    const primaryLit = primary.clone().offsetHSL(0, -0.035, 0.035);
    const trim = new THREE.Color(armorSpec.trim).offsetHSL(0, -0.04, armor === 'sentinel' ? 0.08 : 0.035);
    const secondary = new THREE.Color(armorSpec.secondary);
    const secondaryLit = secondary.clone().offsetHSL(0, -0.02, 0.08);

    const group = new THREE.Group();
    group.name = 'character';
    const bones = {};
    const boneList = [];
    const boneIndex = {};
    for (const name of BONE_NAMES) {
      const b = new THREE.Bone();
      b.name = name;
      const rest = REST[name];
      const parentName = BONE_PARENT[name];
      if (parentName) {
        b.position.set(rest[0] - REST[parentName][0], rest[1] - REST[parentName][1], rest[2] - REST[parentName][2]);
      } else {
        b.position.set(rest[0], rest[1], rest[2]);
      }
      bones[name] = b;
      boneIndex[name] = boneList.length;
      boneList.push(b);
    }
    for (const name of BONE_NAMES) {
      const parent = BONE_PARENT[name];
      if (parent) bones[parent].add(bones[name]);
    }
    group.add(bones.root);
    bones.root.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton(boneList);

    // ---- Materials (owned per character so damage flashes are independent) ----
    const flashMats = [];
    const makeFlash = (mat) => {
      flashMats.push(mat);
      return mat;
    };
    const mats = {
      cloth: makeFlash(
        createLitMaterial(
          {
            map: tex.cloth.map,
            normalMap: tex.cloth.normalMap,
            roughnessMap: tex.cloth.roughnessMap,
            normalScale: new THREE.Vector2(0.95, 0.95),
            color: primaryLit,
            roughness: 1.0,
            metalness: 0.0,
            envMapIntensity: 0.25,
          },
          csm,
          { flash: true },
        ),
      ),
      cloth2: makeFlash(
        createLitMaterial(
          {
            map: tex.cloth.map,
            normalMap: tex.cloth.normalMap,
            roughnessMap: tex.cloth.roughnessMap,
            normalScale: new THREE.Vector2(0.95, 0.95),
            color: secondaryLit,
            roughness: 1.0,
            metalness: 0.0,
            envMapIntensity: 0.28,
          },
          csm,
          { flash: true },
        ),
      ),
      suit: makeFlash(
        createLitMaterial(
          {
            map: tex.cloth.map,
            normalMap: tex.cloth.normalMap,
            roughnessMap: tex.cloth.roughnessMap,
            normalScale: new THREE.Vector2(0.7, 0.7),
            color: 0x34323a,
            roughness: 1.0,
            metalness: 0.0,
            envMapIntensity: 0.22,
          },
          csm,
          { flash: true },
        ),
      ),
      leather: makeFlash(
        createLitMaterial(
          {
            map: tex.leather.map,
            normalMap: tex.leather.normalMap,
            roughnessMap: tex.leather.roughnessMap,
            normalScale: new THREE.Vector2(1.05, 1.05),
            color: 0x815a3e,
            roughness: 1.0,
            metalness: 0.0,
            envMapIntensity: 0.35,
          },
          csm,
          { flash: true },
        ),
      ),
      armor: makeFlash(
        createLitMaterial(
          {
            map: tex.metal.map,
            normalMap: tex.metal.normalMap,
            roughnessMap: tex.metal.roughnessMap,
            normalScale: new THREE.Vector2(1.1, 1.1),
            color: trim,
            roughness: Math.max(0.48, armorSpec.rough + 0.06),
            metalness: Math.min(0.78, armorSpec.metal),
            envMapIntensity: 1.0,
          },
          csm,
          { flash: true },
        ),
      ),
      brass: makeFlash(
        createLitMaterial(
          {
            map: tex.metal.map,
            normalMap: tex.metal.normalMap,
            roughnessMap: tex.metal.roughnessMap,
            color: 0xc49a55,
            roughness: 0.78,
            metalness: 0.9,
            envMapIntensity: 0.9,
          },
          csm,
          { flash: true },
        ),
      ),
      skin: makeFlash(
        createLitMaterial(
          {
            map: tex.skin.map,
            normalMap: tex.skin.normalMap,
            roughnessMap: tex.skin.roughnessMap,
            normalScale: new THREE.Vector2(0.5, 0.5),
            color: 0xbe8a6c,
            roughness: 1.0,
            metalness: 0.0,
            envMapIntensity: 0.4,
          },
          csm,
          { flash: true },
        ),
      ),
      hair: makeFlash(
        createLitMaterial(
          {
            color: 0x35241a,
            roughness: 0.78,
            metalness: 0.0,
            envMapIntensity: 0.3,
          },
          csm,
          { flash: true },
        ),
      ),
      face: makeFlash(
        createLitMaterial(
          {
            color: 0xffffff,
            vertexColors: true,
            roughness: 0.46,
            metalness: 0.0,
            envMapIntensity: 0.55,
          },
          csm,
          { flash: true },
        ),
      ),
    };

    // ---- Geometry collection ---------------------------------------------------
    const MAT_ORDER = ['skin', 'hair', 'cloth', 'cloth2', 'suit', 'leather', 'armor', 'brass'];
    const pieceGroups = new Map();

    /** Add a rest-pose geometry with skin weights to a material bucket. */
    function addGeo(matName, geo, weights) {
      const g = geo.index ? geo : geo;
      for (const name of Object.keys(g.attributes)) {
        if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
      }
      if (!g.attributes.uv) {
        g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      }
      const pos = g.attributes.position;
      const n = pos.count;
      const si = new Uint16Array(n * 4);
      const sw = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        const pairs = weights(pos.getX(i), pos.getY(i), pos.getZ(i));
        let total = 0;
        for (let k = 0; k < Math.min(4, pairs.length); k++) total += pairs[k][1];
        if (total <= 0) total = 1;
        for (let k = 0; k < Math.min(4, pairs.length); k++) {
          si[i * 4 + k] = boneIndex[pairs[k][0]] || 0;
          sw[i * 4 + k] = pairs[k][1] / total;
        }
      }
      g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
      g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
      if (!pieceGroups.has(matName)) pieceGroups.set(matName, []);
      pieceGroups.get(matName).push(g);
    }

    // ---- Skin-weight profiles ---------------------------------------------------
    const torsoW = blendY([
      [0.5, 'pelvis'],
      [0.95, 'pelvis'],
      [1.07, 'spine'],
      [1.2, 'spine'],
      [1.37, 'chest'],
      [1.49, 'chest'],
      [1.56, 'neck'],
    ]);
    const tabardW = blendY([
      [0.4, 'pelvis'],
      [0.97, 'pelvis'],
      [1.07, 'spine'],
    ]);
    const neckW = blendY([
      [1.47, 'chest'],
      [1.54, 'neck'],
      [1.635, 'head'],
    ]);
    const armW = (side) =>
      blendY([
        [0.85, `hand${side}`],
        [0.905, `lowerArm${side}`],
        [1.1, `lowerArm${side}`],
        [1.24, `upperArm${side}`],
        [1.6, `upperArm${side}`],
      ]);
    const legW = (side) =>
      blendY([
        [0.0, `foot${side}`],
        [0.075, `foot${side}`],
        [0.16, `lowerLeg${side}`],
        [0.37, `lowerLeg${side}`],
        [0.51, `upperLeg${side}`],
        [0.98, `upperLeg${side}`],
      ]);
    const fixed = (bone) => () => [[bone, 1]];
    const shoulderW = (side) => () => [
      [`upperArm${side}`, 0.62],
      ['chest', 0.38],
    ];
    const lameW = (side, upper) => () => [
      [`upperArm${side}`, upper],
      ['chest', 1 - upper],
    ];
    const SIDES = [
      { s: 'L', sx: 1 },
      { s: 'R', sx: -1 },
    ];

    // ===========================================================================
    // BASE BODY
    // ===========================================================================

    // Tunic torso: shoulders, tapered waist, chest and hips shaped by lofted sections.
    const torsoProfile = [
      { y: 0.845, rx: 0.15, rz: 0.1, cz: -0.004 },
      { y: 0.9, rx: 0.162, rz: 0.108, cz: -0.002 },
      { y: 0.96, rx: 0.157, rz: 0.105, cz: 0.0 },
      { y: 1.02, rx: 0.144, rz: 0.099, cz: 0.004 },
      { y: 1.08, rx: 0.133, rz: 0.094, cz: 0.006 },
      { y: 1.15, rx: 0.144, rz: 0.102, cz: 0.008 },
      { y: 1.24, rx: 0.164, rz: 0.115, cz: 0.012 },
      { y: 1.33, rx: 0.182, rz: 0.126, cz: 0.016 },
      { y: 1.41, rx: 0.186, rz: 0.122, cz: 0.012 },
      { y: 1.47, rx: 0.172, rz: 0.108, cz: 0.004 },
      { y: 1.515, rx: 0.125, rz: 0.09, cz: -0.002 },
      { y: 1.55, rx: 0.07, rz: 0.068, cz: 0.0 },
    ];
    addGeo('cloth', loftGeometry(torsoProfile, 22), torsoW);

    // Neck (skin).
    addGeo(
      'skin',
      loftGeometry(
        [
          { y: 1.485, rx: 0.068, rz: 0.062, cz: -0.004 },
          { y: 1.53, rx: 0.052, rz: 0.052, cz: 0.0 },
          { y: 1.585, rx: 0.046, rz: 0.048, cz: 0.004 },
          { y: 1.635, rx: 0.05, rz: 0.054, cz: 0.006 },
        ],
        14,
        { capStart: false, capEnd: false },
      ),
      neckW,
    );

    // Head, nose, ears (skin).
    addGeo('skin', makeHeadGeometry(), fixed('head'));
    addGeo(
      'skin',
      loftGeometry(
        [
          { y: 1.683, rx: 0.0118, rz: 0.022, cz: 0.094 },
          { y: 1.705, rx: 0.0095, rz: 0.019, cz: 0.09 },
          { y: 1.724, rx: 0.008, rz: 0.014, cz: 0.088 },
          { y: 1.743, rx: 0.0065, rz: 0.01, cz: 0.085 },
        ],
        8,
      ),
      fixed('head'),
    );
    addGeo('skin', ellipsoid(0.0155, 0.0135, 0.0155, 0, 1.6805, 0.1135, 12, 8), fixed('head'));
    for (const { sx } of SIDES) {
      addGeo('skin', ellipsoid(0.0112, 0.0102, 0.0116, sx * 0.0125, 1.6755, 0.1055, 10, 7), fixed('head'));
      addGeo('skin', xform(ellipsoid(0.0105, 0.027, 0.0165, 0, 0, 0, 10, 8), sx * 0.0865, 1.695, 0.0, 0, sx * 0.25, sx * -0.08), fixed('head'));
    }

    // ===========================================================================
    // FACE (one vertex-coloured skinned mesh with pain / rage morph targets)
    // ===========================================================================
    const facePieces = [];
    const FACE_PALETTE = {
      sclera: 0xdcd5c8,
      iris: 0x5b3d22,
      pupil: 0x0b0806,
      glint: 0xf7f5ef,
      skin: 0xbd8c6e,
      skinShade: 0xac7c60,
      brow: 0x33231a,
      lipUpper: 0x93615a,
      lipLower: 0x9c6b61,
      mouthLine: 0x3c1c16,
      cavity: 0x1d0d0b,
      teeth: 0xd9d1bf,
      nostril: 0x4a2a20,
    };
    const FACE_COLORS = {};
    for (const k of Object.keys(FACE_PALETTE)) FACE_COLORS[k] = new THREE.Color(FACE_PALETTE[k]);
    const HEAD_BONE = fixed('head');

    function addFace(geo, colorKey, tag = 'other', colorKeyOverride = null) {
      const col = FACE_COLORS[colorKeyOverride || colorKey];
      const count = geo.attributes.position.count;
      const arr = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        arr[i * 3] = col.r;
        arr[i * 3 + 1] = col.g;
        arr[i * 3 + 2] = col.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      facePieces.push({ geo, tag });
    }

    const EX = 0.0315;
    const EY = 1.711;
    const EZ = 0.0805;
    for (const { sx } of SIDES) {
      // Eyeball: sclera, iris, pupil and a small catch-light.
      addFace(ellipsoid(0.0178, 0.0158, 0.014, sx * EX, EY, EZ, 14, 10), 'sclera', 'eye');
      const ix = sx * (EX - 0.0015);
      addFace(ellipsoid(0.0078, 0.0078, 0.0024, ix, EY, EZ + 0.0128, 14, 8), 'iris', 'eye');
      addFace(ellipsoid(0.0036, 0.0036, 0.0018, ix, EY, EZ + 0.0144, 10, 6), 'pupil', 'eye');
      addFace(ellipsoid(0.0014, 0.0014, 0.0009, ix - 0.0022, EY + 0.0022, EZ + 0.0157, 6, 5), 'glint', 'eye');
      // Eyelids frame the eye; the dark lash line defines the upper lid.
      addFace(ellipsoid(0.0192, 0.0084, 0.0172, sx * EX, EY + 0.014, EZ + 0.0012, 12, 8), 'skin', 'lidUpper');
      addFace(ellipsoid(0.0184, 0.0072, 0.0162, sx * EX, EY - 0.0126, EZ + 0.0004, 12, 8), 'skinShade', 'lidLower');
      addFace(ellipsoid(0.0178, 0.0021, 0.0038, sx * EX, EY + 0.007, EZ + 0.0118, 12, 6), 'brow', 'lash');
      // Eyebrows: three tapered arcs per brow.
      addFace(capsuleBetween([sx * 0.01, 1.734, 0.0995], [sx * 0.027, 1.74, 0.0975], 0.0044, 0.004, 6), 'brow', 'brow');
      addFace(capsuleBetween([sx * 0.027, 1.74, 0.0975], [sx * 0.04, 1.737, 0.0915], 0.004, 0.0034, 6), 'brow', 'brow');
      addFace(capsuleBetween([sx * 0.04, 1.737, 0.0915], [sx * 0.05, 1.731, 0.085], 0.0034, 0.0024, 6), 'brow', 'brow');
      // Nostrils tucked under the nose wings.
      addFace(ellipsoid(0.0038, 0.0022, 0.003, sx * 0.0088, 1.6685, 0.112, 8, 5), 'nostril', 'other');
    }
    // Lips: curved upper and lower lip with a dark mouth line, cavity and upper teeth.
    addFace(ellipsoid(0.0175, 0.0046, 0.0065, 0, 1.6505, 0.0945, 14, 7), 'lipUpper', 'lipUpper');
    addFace(ellipsoid(0.0105, 0.004, 0.0055, 0.014, 1.6495, 0.0915, 10, 6), 'lipUpper', 'lipUpper');
    addFace(ellipsoid(0.0105, 0.004, 0.0055, -0.014, 1.6495, 0.0915, 10, 6), 'lipUpper', 'lipUpper');
    addFace(ellipsoid(0.018, 0.006, 0.007, 0, 1.6412, 0.094, 14, 7), 'lipLower', 'lipLower');
    addFace(ellipsoid(0.01, 0.0042, 0.0055, 0.0135, 1.6435, 0.091, 10, 6), 'lipLower', 'lipLower');
    addFace(ellipsoid(0.01, 0.0042, 0.0055, -0.0135, 1.6435, 0.091, 10, 6), 'lipLower', 'lipLower');
    addFace(ellipsoid(0.0205, 0.0021, 0.0045, 0, 1.6462, 0.0974, 14, 6), 'mouthLine', 'mouthLine');
    addFace(ellipsoid(0.008, 0.0018, 0.004, 0.0145, 1.6466, 0.094, 8, 5), 'mouthLine', 'mouthLine');
    addFace(ellipsoid(0.008, 0.0018, 0.004, -0.0145, 1.6466, 0.094, 8, 5), 'mouthLine', 'mouthLine');
    addFace(ellipsoid(0.0175, 0.007, 0.004, 0, 1.6448, 0.0895, 12, 6), 'cavity', 'cavity');
    addFace(ellipsoid(0.0145, 0.0038, 0.0028, 0, 1.6468, 0.0912, 12, 6), 'teeth', 'teeth');

    // Merge face pieces, keeping vertex ranges for morph displacement.
    const faceMergedParts = [];
    const faceRanges = [];
    let faceVert = 0;
    for (const { geo, tag } of facePieces) {
      const g = geo.index ? geo.toNonIndexed() : geo;
      for (const name of Object.keys(g.attributes)) {
        if (!['position', 'normal', 'uv', 'color'].includes(name)) g.deleteAttribute(name);
      }
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      faceRanges.push({ tag, start: faceVert, end: faceVert + g.attributes.position.count });
      faceVert += g.attributes.position.count;
      faceMergedParts.push(g);
    }
    const faceGeo = mergeGeometries(faceMergedParts, false);
    for (const g of faceMergedParts) g.dispose();
    {
      const pos = faceGeo.attributes.position;
      const pain = new Float32Array(pos.count * 3);
      const rage = new Float32Array(pos.count * 3);
      for (const r of faceRanges) {
        for (let i = r.start; i < r.end; i++) {
          const x = pos.getX(i);
          const side = x >= 0 ? 1 : -1;
          const ax = Math.abs(x);
          if (r.tag === 'brow') {
            const t = Math.max(0, Math.min(1, (ax - 0.01) / 0.04));
            const inner = 1 - t;
            // Pain: inner brow lifts, outer brow drops (squint).
            pain[i * 3] -= side * 0.0025 * (0.4 + 0.6 * inner);
            pain[i * 3 + 1] += inner * 0.008 - t * 0.005;
            // Rage: brows slam down and pull inward.
            rage[i * 3] -= side * 0.005 * inner;
            rage[i * 3 + 1] -= inner * 0.0115 + t * 0.005;
          } else if (r.tag === 'lidUpper' || r.tag === 'lash') {
            pain[i * 3 + 1] -= r.tag === 'lash' ? 0.0026 : 0.0018;
            rage[i * 3 + 1] -= r.tag === 'lash' ? 0.0032 : 0.0022;
          } else if (r.tag === 'lidLower') {
            rage[i * 3 + 1] += 0.0016;
          } else if (r.tag === 'lipUpper') {
            const t = Math.max(0, Math.min(1, ax / 0.024));
            pain[i * 3 + 1] += 0.0015 * (1 - t) - 0.0055 * t;
            pain[i * 3] -= side * 0.0015 * t;
            rage[i * 3 + 1] += 0.0045 * (1 - t) + 0.004 * t;
            rage[i * 3] += side * 0.0025 * t;
          } else if (r.tag === 'lipLower') {
            const t = Math.max(0, Math.min(1, ax / 0.023));
            pain[i * 3 + 1] -= 0.006 * (1 - t) + 0.0045 * t;
            pain[i * 3] -= side * 0.0015 * t;
            rage[i * 3 + 1] -= 0.0075 * (1 - t) + 0.004 * t;
            rage[i * 3] += side * 0.002 * t;
          } else if (r.tag === 'mouthLine') {
            const t = Math.max(0, Math.min(1, ax / 0.02));
            pain[i * 3 + 1] -= 0.0012 + 0.003 * t;
            rage[i * 3 + 1] += 0.0022 * (1 - t) + 0.001 * t - 0.0008;
          }
        }
      }
      faceGeo.morphAttributes.position = [new THREE.Float32BufferAttribute(pain, 3), new THREE.Float32BufferAttribute(rage, 3)];
      faceGeo.morphTargetsRelative = true;
      // The face is rigidly weighted to the head bone.
      const n = pos.count;
      const si = new Uint16Array(n * 4);
      const sw = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        si[i * 4] = boneIndex.head;
        sw[i * 4] = 1;
      }
      faceGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
      faceGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
    }

    // ===========================================================================
    // HANDS (palm + four curled fingers + thumb, all skin)
    // ===========================================================================
    for (const { s, sx } of SIDES) {
      const handBone = fixed(`hand${s}`);
      const cx = sx * 0.245;
      // Wrist and palm.
      addGeo(
        'skin',
        loftGeometry(
          [
            { y: 0.9, rx: 0.03, rz: 0.034, cx, cz: 0.002 },
            { y: 0.86, rx: 0.029, rz: 0.04, cx, cz: 0.004 },
            { y: 0.81, rx: 0.027, rz: 0.045, cx, cz: 0.004 },
            { y: 0.772, rx: 0.023, rz: 0.043, cx, cz: 0.004 },
          ],
          12,
        ),
        handBone,
      );
      // Fingers: knuckle -> middle -> tip, curled toward the palm (-sx).
      const fingers = [
        { z: 0.033, len: 0.058, curl: 0.012 },
        { z: 0.012, len: 0.064, curl: 0.013 },
        { z: -0.009, len: 0.06, curl: 0.013 },
        { z: -0.029, len: 0.048, curl: 0.011 },
      ];
      for (const f of fingers) {
        const p0 = [cx - sx * 0.006, 0.778, f.z + 0.004];
        const p1 = [p0[0] - sx * f.curl, p0[1] - f.len * 0.5, p0[2] + 0.005];
        const p2 = [p1[0] - sx * (f.curl + 0.018), p1[1] - f.len * 0.46, p1[2] - 0.006];
        addGeo('skin', ellipsoid(0.01, 0.01, 0.01, p0[0], p0[1], p0[2], 8, 6), handBone);
        addGeo('skin', capsuleBetween(p0, p1, 0.0095, 0.0088, 6), handBone);
        addGeo('skin', capsuleBetween(p1, p2, 0.0088, 0.0072, 6), handBone);
      }
      // Thumb.
      const t0 = [cx - sx * 0.008, 0.856, 0.042];
      const t1 = [cx - sx * 0.026, 0.82, 0.056];
      const t2 = [cx - sx * 0.036, 0.795, 0.046];
      addGeo('skin', ellipsoid(0.012, 0.013, 0.012, t0[0], t0[1], t0[2], 8, 6), handBone);
      addGeo('skin', capsuleBetween(t0, t1, 0.0105, 0.0095, 6), handBone);
      addGeo('skin', capsuleBetween(t1, t2, 0.0095, 0.0075, 6), handBone);
    }

    // ===========================================================================
    // ARMS: sleeves, forearms, base shape shared by all sets
    // ===========================================================================
    const sleeveMat = armor === 'vanguard' ? 'cloth' : 'suit';
    let armArmor = null;
    for (const { s, sx } of SIDES) {
      const arm = armW(s);
      const cx = sx * 0.245;
      // Upper arm / sleeve with a rounded deltoid.
      addGeo(
        sleeveMat,
        loftGeometry(
          [
            { y: 1.115, rx: 0.048, rz: 0.052, cx },
            { y: 1.185, rx: 0.05, rz: 0.054, cx },
            { y: 1.26, rx: 0.054, rz: 0.059, cx },
            { y: 1.34, rx: 0.059, rz: 0.065, cx },
            { y: 1.42, rx: 0.064, rz: 0.07, cx },
            { y: 1.47, rx: 0.062, rz: 0.067, cx },
            { y: 1.505, rx: 0.052, rz: 0.057, cx },
          ],
          14,
        ),
        arm,
      );
      // Shoulder cap blends chest and upper arm so the sleeve follows arm raises.
      addGeo(sleeveMat, ellipsoid(0.074, 0.07, 0.08, sx * 0.226, 1.46, 0, 14, 10), shoulderW(s));
      // Forearm (dark under-layer, mostly hidden by bracers/vambraces).
      addGeo(
        'suit',
        loftGeometry(
          [
            { y: 0.885, rx: 0.036, rz: 0.039, cx },
            { y: 0.905, rx: 0.037, rz: 0.04, cx },
            { y: 0.955, rx: 0.04, rz: 0.044, cx },
            { y: 1.03, rx: 0.046, rz: 0.051, cx },
            { y: 1.11, rx: 0.053, rz: 0.058, cx },
            { y: 1.19, rx: 0.05, rz: 0.054, cx },
          ],
          14,
        ),
        arm,
      );
    }

    // ===========================================================================
    // LEGS: trousers, boots, soles (shared base)
    // ===========================================================================
    for (const { s, sx } of SIDES) {
      const leg = legW(s);
      const cx = sx * 0.115;
      addGeo(
        'suit',
        loftGeometry(
          [
            { y: 0.1, rx: 0.046, rz: 0.05, cx },
            { y: 0.17, rx: 0.048, rz: 0.053, cx },
            { y: 0.26, rx: 0.057, rz: 0.063, cx },
            { y: 0.33, rx: 0.059, rz: 0.066, cx },
            { y: 0.4, rx: 0.056, rz: 0.062, cx },
            { y: 0.46, rx: 0.06, rz: 0.067, cx },
            { y: 0.56, rx: 0.071, rz: 0.083, cx },
            { y: 0.7, rx: 0.083, rz: 0.097, cx },
            { y: 0.82, rx: 0.089, rz: 0.106, cx },
            { y: 0.9, rx: 0.085, rz: 0.102, cx },
            { y: 0.945, rx: 0.072, rz: 0.09, cx },
          ],
          14,
        ),
        leg,
      );
      // Boot shaft.
      const shaftTop = armor === 'vanguard' ? 0.4 : 0.16;
      const bootSections =
        shaftTop > 0.3
          ? [
              { y: 0.065, rx: 0.051, rz: 0.056, cx, cz: 0.004 },
              { y: 0.13, rx: 0.048, rz: 0.053, cx, cz: 0.003 },
              { y: 0.21, rx: 0.053, rz: 0.059, cx, cz: 0.004 },
              { y: 0.3, rx: 0.058, rz: 0.065, cx, cz: 0.004 },
              { y: 0.38, rx: 0.061, rz: 0.069, cx, cz: 0.004 },
              { y: 0.405, rx: 0.064, rz: 0.071, cx, cz: 0.004 },
            ]
          : [
              { y: 0.065, rx: 0.051, rz: 0.056, cx, cz: 0.004 },
              { y: 0.13, rx: 0.049, rz: 0.054, cx, cz: 0.004 },
              { y: 0.18, rx: 0.052, rz: 0.057, cx, cz: 0.004 },
            ];
      addGeo('leather', loftGeometry(bootSections, 12), leg);
      if (armor === 'vanguard') {
        addGeo('leather', torusGeo(0.062, 0.011, cx, 0.398, 0.004, { scale: [1, 1, 1.12], seg: 14, tubeSeg: 6 }), leg);
      }
      // Foot and sole, toe pointing +Z.
      addGeo(
        'leather',
        loftGeometry(
          [
            { z: -0.078, rx: 0.036, ry: 0.032, cx, cy: 0.05 },
            { z: -0.05, rx: 0.046, ry: 0.048, cx, cy: 0.052 },
            { z: 0.0, rx: 0.051, ry: 0.052, cx, cy: 0.052 },
            { z: 0.06, rx: 0.054, ry: 0.046, cx, cy: 0.046 },
            { z: 0.12, rx: 0.053, ry: 0.037, cx, cy: 0.037 },
            { z: 0.17, rx: 0.044, ry: 0.028, cx, cy: 0.028 },
            { z: 0.2, rx: 0.026, ry: 0.016, cx, cy: 0.024 },
          ],
          12,
          { axis: 'z' },
        ),
        fixed(`foot${s}`),
      );
      addGeo(
        'suit',
        loftGeometry(
          [
            { z: -0.082, rx: 0.038, ry: 0.012, cx, cy: 0.012 },
            { z: -0.045, rx: 0.048, ry: 0.013, cx, cy: 0.012 },
            { z: 0.05, rx: 0.056, ry: 0.013, cx, cy: 0.011 },
            { z: 0.13, rx: 0.055, ry: 0.012, cx, cy: 0.01 },
            { z: 0.19, rx: 0.04, ry: 0.01, cx, cy: 0.012 },
            { z: 0.206, rx: 0.022, ry: 0.008, cx, cy: 0.014 },
          ],
          10,
          { axis: 'z' },
        ),
        fixed(`foot${s}`),
      );
    }

    // Belt, buckle and pouch-like hip detail (base for every set).
    addGeo(
      'leather',
      loftGeometry(
        [
          { y: 1.006, rx: 0.171, rz: 0.126, cz: 0.006 },
          { y: 1.032, rx: 0.176, rz: 0.132, cz: 0.006 },
          { y: 1.058, rx: 0.172, rz: 0.128, cz: 0.006 },
        ],
        24,
        { capStart: false, capEnd: false },
      ),
      tabardW,
    );
    addGeo('brass', ellipsoid(0.036, 0.034, 0.012, 0, 1.032, 0.136, 12, 8), tabardW);
    addGeo('suit', ellipsoid(0.018, 0.018, 0.006, 0, 1.032, 0.145, 10, 6), tabardW);

    // ===========================================================================
    // ARMOR SETS
    // ===========================================================================

    if (armor === 'vanguard') {
      // Open-front leather jerkin over the coloured tunic.
      const jerkin = [
        { y: 0.87, rx: 0.167, rz: 0.112, cz: -0.006 },
        { y: 0.92, rx: 0.165, rz: 0.113, cz: -0.003 },
        { y: 0.97, rx: 0.159, rz: 0.112, cz: 0.001 },
        { y: 1.01, rx: 0.155, rz: 0.111, cz: 0.003 },
        { y: 1.025, rx: 0.154, rz: 0.11, cz: 0.004 },
        { y: 1.09, rx: 0.145, rz: 0.106, cz: 0.006 },
        { y: 1.16, rx: 0.155, rz: 0.114, cz: 0.008 },
        { y: 1.25, rx: 0.176, rz: 0.126, cz: 0.012 },
        { y: 1.33, rx: 0.194, rz: 0.137, cz: 0.016 },
        { y: 1.405, rx: 0.197, rz: 0.133, cz: 0.012 },
        { y: 1.455, rx: 0.178, rz: 0.116, cz: 0.004 },
      ];
      addGeo('leather', arcShellGeometry(jerkin, { thetaCenter: -Math.PI / 2, arc: 2 * Math.PI - 0.9, radial: 18, thickness: 0.013 }), torsoW);
      // Front lacing across the tunic.
      const laces = [
        { y: 1.11, w: 0.13, z: 0.112 },
        { y: 1.2, w: 0.15, z: 0.128 },
        { y: 1.29, w: 0.17, z: 0.142 },
        { y: 1.38, w: 0.18, z: 0.143 },
      ];
      for (const l of laces) addGeo('leather', ellipsoid(l.w * 0.5, 0.0085, 0.008, 0, l.y, l.z, 8, 6), torsoW);
      // Coloured cowl around the neck and a short shoulder cape down the back.
      addGeo('cloth', torusGeo(0.084, 0.02, 0, 1.523, -0.006, { seg: 20, tubeSeg: 8, scale: [1.24, 1, 1.1] }), fixed('chest'));
      const vCape = [
        { y: 1.07, rx: 0.2, rz: 0.137, cz: 0.0, arc: 1.9 },
        { y: 1.27, rx: 0.21, rz: 0.135, cz: 0.004, arc: 1.82 },
        { y: 1.46, rx: 0.19, rz: 0.122, cz: 0.006, arc: 1.55 },
      ];
      addGeo('cloth', arcShellGeometry(vCape, { thetaCenter: -Math.PI / 2, radial: 14, thickness: 0.011 }), torsoW);
      // Leather spaulders.
      for (const { s, sx } of SIDES) {
        // A single layered leather pauldron on the left shoulder; the right sleeve stays clean.
        if (s === 'L') {
          addGeo(
            'leather',
            xform(ellipsoid(0.09, 0.046, 0.094, 0, 0, 0, 16, 10, Math.PI * 0.58), sx * 0.23, 1.497, 0, 0, 0, -sx * 0.28),
            shoulderW(s),
          );
          addGeo(
            'leather',
            xform(ellipsoid(0.07, 0.034, 0.086, 0, 0, 0, 12, 8, Math.PI * 0.52), sx * 0.268, 1.454, 0, 0, 0, -sx * 0.62),
            lameW(s, 0.85),
          );
          addGeo('brass', ellipsoid(0.016, 0.016, 0.016, sx * 0.248, 1.522, 0.06, 8, 6), shoulderW(s));
        }
        // Leather bracers with brass bands.
        addGeo(
          'leather',
          loftGeometry(
            [
              { y: 0.93, rx: 0.042, rz: 0.045, cx: sx * 0.245 },
              { y: 1.0, rx: 0.052, rz: 0.057, cx: sx * 0.245 },
              { y: 1.08, rx: 0.06, rz: 0.065, cx: sx * 0.245 },
              { y: 1.135, rx: 0.059, rz: 0.064, cx: sx * 0.245 },
            ],
            12,
          ),
          armW(s),
        );
        addGeo('brass', torusGeo(0.051, 0.006, sx * 0.245, 1.0, 0, { scale: [1, 1, 1.12], seg: 14, tubeSeg: 6 }), armW(s));
        addGeo('brass', torusGeo(0.06, 0.006, sx * 0.245, 1.085, 0, { scale: [1, 1, 1.1], seg: 14, tubeSeg: 6 }), armW(s));
        // Knee patches.
        addGeo('leather', ellipsoid(0.06, 0.068, 0.04, sx * 0.115, 0.452, 0.046, 12, 8), legW(s));
      }
    } else {
      armArmor = true;
      const heavy = armor === 'ironclad';
      const sidesign = heavy ? 1 : 0.86;

      // ---- Cuirass (full steel shell, shoulders to waist) ----
      const cuirass = heavy
        ? [
            { y: 1.05, rx: 0.162, rz: 0.121, cz: 0.005 },
            { y: 1.1, rx: 0.17, rz: 0.124, cz: 0.007 },
            { y: 1.18, rx: 0.184, rz: 0.132, cz: 0.01 },
            { y: 1.27, rx: 0.205, rz: 0.145, cz: 0.014 },
            { y: 1.36, rx: 0.217, rz: 0.151, cz: 0.016 },
            { y: 1.43, rx: 0.211, rz: 0.142, cz: 0.01 },
            { y: 1.47, rx: 0.189, rz: 0.123, cz: 0.003 },
          ]
        : [
            { y: 1.055, rx: 0.149, rz: 0.112, cz: 0.005 },
            { y: 1.1, rx: 0.154, rz: 0.114, cz: 0.007 },
            { y: 1.18, rx: 0.169, rz: 0.122, cz: 0.01 },
            { y: 1.27, rx: 0.189, rz: 0.134, cz: 0.014 },
            { y: 1.36, rx: 0.201, rz: 0.142, cz: 0.016 },
            { y: 1.425, rx: 0.198, rz: 0.134, cz: 0.01 },
            { y: 1.465, rx: 0.178, rz: 0.116, cz: 0.003 },
          ];
      addGeo('armor', loftGeometry(cuirass, 24, { capStart: false, capEnd: false }), torsoW);
      // Raised brass centre ridge (follows the curved breastplate) and waist band.
      const ridgePts = heavy
        ? [[0, 1.06, 0.133], [0, 1.16, 0.142], [0, 1.27, 0.164], [0, 1.37, 0.172], [0, 1.43, 0.156]]
        : [[0, 1.06, 0.123], [0, 1.18, 0.137], [0, 1.27, 0.153], [0, 1.36, 0.163], [0, 1.42, 0.149]];
      for (let i = 0; i < ridgePts.length - 1; i++) {
        addGeo('brass', capsuleBetween(ridgePts[i], ridgePts[i + 1], i === 0 ? 0.011 : 0.01, 0.009, 7), torsoW);
      }
      addGeo(
        'brass',
        loftGeometry(
          heavy
            ? [
                { y: 1.098, rx: 0.176, rz: 0.128, cz: 0.007 },
                { y: 1.113, rx: 0.18, rz: 0.132, cz: 0.007 },
                { y: 1.128, rx: 0.177, rz: 0.129, cz: 0.007 },
              ]
            : [
                { y: 1.052, rx: 0.16, rz: 0.118, cz: 0.005 },
                { y: 1.068, rx: 0.164, rz: 0.121, cz: 0.005 },
                { y: 1.085, rx: 0.161, rz: 0.119, cz: 0.005 },
              ],
          24,
          { capStart: false, capEnd: false },
        ),
        torsoW,
      );
      // Gorget protecting the neck base.
      addGeo(
        'armor',
        torusGeo(0.083 * sidesign, 0.028 * sidesign, 0, 1.527, 0, { seg: 20, tubeSeg: 8, scale: [1.26, 1, 1.08] }),
        fixed('chest'),
      );
      addGeo('brass', torusGeo(0.102 * sidesign, 0.0065, 0, 1.503, 0, { seg: 20, tubeSeg: 6, scale: [1.26, 1, 1.06] }), fixed('chest'));

      // ---- Pauldrons ----
      for (const { s, sx } of SIDES) {
        if (heavy) {
          addGeo(
            'armor',
            xform(ellipsoid(0.117, 0.086, 0.118, 0, 0, 0, 16, 10, Math.PI * 0.64), sx * 0.228, 1.487, 0, 0, 0, -sx * 0.25),
            shoulderW(s),
          );
          addGeo('armor', xform(ellipsoid(0.09, 0.064, 0.1, 0, 0, 0, 14, 8), sx * 0.282, 1.418, 0, 0, 0, -sx * 0.48), lameW(s, 0.85));
          addGeo('armor', xform(ellipsoid(0.072, 0.054, 0.086, 0, 0, 0, 12, 8), sx * 0.3, 1.355, 0, 0, 0, -sx * 0.4), lameW(s, 0.9));
          addGeo('brass', ellipsoid(0.02, 0.02, 0.013, sx * 0.252, 1.538, 0.082, 8, 6), shoulderW(s));
          addGeo('brass', ellipsoid(0.013, 0.013, 0.01, sx * 0.315, 1.438, 0.078, 8, 6), lameW(s, 0.85));
        } else {
          addGeo(
            'armor',
            xform(ellipsoid(0.098, 0.08, 0.1, 0, 0, 0, 16, 10, Math.PI * 0.62), sx * 0.23, 1.48, 0, 0, 0, -sx * 0.26),
            shoulderW(s),
          );
          addGeo('armor', xform(ellipsoid(0.076, 0.056, 0.09, 0, 0, 0, 14, 8), sx * 0.277, 1.43, 0, 0, 0, -sx * 0.44), lameW(s, 0.82));
          addGeo('brass', ellipsoid(0.017, 0.017, 0.012, sx * 0.242, 1.528, 0.078, 8, 6), shoulderW(s));
        }

        // Arms: rerebrace, elbow cop, vambrace, gauntlet cuff.
        if (heavy) {
          addGeo(
            'armor',
            loftGeometry(
              [
                { y: 1.19, rx: 0.058, rz: 0.063, cx: sx * 0.245 },
                { y: 1.28, rx: 0.063, rz: 0.069, cx: sx * 0.245 },
                { y: 1.37, rx: 0.069, rz: 0.075, cx: sx * 0.245 },
                { y: 1.405, rx: 0.066, rz: 0.071, cx: sx * 0.245 },
              ],
              14,
            ),
            armW(s),
          );
          addGeo('armor', ellipsoid(0.057, 0.062, 0.058, sx * 0.245, 1.172, -0.01, 12, 8), armW(s));
          addGeo('brass', ellipsoid(0.02, 0.024, 0.013, sx * 0.245, 1.172, -0.064, 8, 6), armW(s));
          addGeo(
            'armor',
            loftGeometry(
              [
                { y: 0.94, rx: 0.045, rz: 0.048, cx: sx * 0.245 },
                { y: 1.02, rx: 0.054, rz: 0.058, cx: sx * 0.245 },
                { y: 1.1, rx: 0.065, rz: 0.07, cx: sx * 0.245 },
                { y: 1.15, rx: 0.064, rz: 0.068, cx: sx * 0.245 },
              ],
              14,
            ),
            armW(s),
          );
          addGeo('brass', torusGeo(0.065, 0.006, sx * 0.245, 1.11, 0, { scale: [1, 1, 1.08], seg: 14, tubeSeg: 6 }), armW(s));
          addGeo(
            'armor',
            loftGeometry(
              [
                { y: 0.895, rx: 0.047, rz: 0.05, cx: sx * 0.245 },
                { y: 0.965, rx: 0.053, rz: 0.057, cx: sx * 0.245 },
              ],
              12,
            ),
            armW(s),
          );
        } else {
          addGeo(
            'armor',
            arcShellGeometry(
              [
                { y: 1.24, rx: 0.058, rz: 0.063, cx: sx * 0.245 },
                { y: 1.38, rx: 0.066, rz: 0.072, cx: sx * 0.245 },
              ],
              { thetaCenter: sx > 0 ? 0 : Math.PI, arc: 4.2, radial: 8, thickness: 0.008 },
            ),
            armW(s),
          );
          addGeo('armor', ellipsoid(0.051, 0.057, 0.053, sx * 0.245, 1.17, -0.012, 12, 8), armW(s));
          addGeo(
            'armor',
            loftGeometry(
              [
                { y: 0.945, rx: 0.041, rz: 0.044, cx: sx * 0.245 },
                { y: 1.02, rx: 0.05, rz: 0.054, cx: sx * 0.245 },
                { y: 1.1, rx: 0.061, rz: 0.065, cx: sx * 0.245 },
                { y: 1.145, rx: 0.059, rz: 0.063, cx: sx * 0.245 },
              ],
              14,
            ),
            armW(s),
          );
          addGeo('brass', torusGeo(0.061, 0.006, sx * 0.245, 1.1, 0, { scale: [1, 1, 1.06], seg: 14, tubeSeg: 6 }), armW(s));
        }

        // ---- Legs ----
        if (heavy) {
          addGeo(
            'armor',
            loftGeometry(
              [
                { y: 0.5, rx: 0.069, rz: 0.079, cx: sx * 0.115 },
                { y: 0.56, rx: 0.077, rz: 0.089, cx: sx * 0.115 },
                { y: 0.7, rx: 0.089, rz: 0.103, cx: sx * 0.115 },
                { y: 0.82, rx: 0.095, rz: 0.111, cx: sx * 0.115 },
                { y: 0.875, rx: 0.093, rz: 0.109, cx: sx * 0.115 },
                { y: 0.9, rx: 0.083, rz: 0.098, cx: sx * 0.115 },
              ],
              16,
              { capStart: false, capEnd: false },
            ),
            legW(s),
          );
          addGeo('brass', torusGeo(0.076, 0.006, sx * 0.115, 0.535, 0.004, { scale: [1, 1, 1.14], seg: 14, tubeSeg: 6 }), legW(s));
          addGeo('armor', ellipsoid(0.068, 0.074, 0.066, sx * 0.115, 0.447, 0.038, 14, 8), legW(s));
          addGeo('armor', ellipsoid(0.023, 0.054, 0.054, sx * 0.174, 0.447, 0.01, 10, 6), legW(s));
          addGeo('brass', ellipsoid(0.015, 0.015, 0.012, sx * 0.115, 0.447, 0.103, 8, 6), legW(s));
          addGeo(
            'armor',
            loftGeometry(
              [
                { y: 0.095, rx: 0.057, rz: 0.063, cx: sx * 0.115, cz: 0.006 },
                { y: 0.16, rx: 0.055, rz: 0.061, cx: sx * 0.115, cz: 0.006 },
                { y: 0.27, rx: 0.065, rz: 0.073, cx: sx * 0.115, cz: 0.006 },
                { y: 0.35, rx: 0.067, rz: 0.076, cx: sx * 0.115, cz: 0.006 },
                { y: 0.415, rx: 0.065, rz: 0.073, cx: sx * 0.115, cz: 0.006 },
              ],
              14,
            ),
            legW(s),
          );
          addGeo('armor', ellipsoid(0.06, 0.042, 0.088, sx * 0.115, 0.047, 0.108, 12, 8), fixed(`foot${s}`));
          addGeo('armor', ellipsoid(0.049, 0.031, 0.046, sx * 0.115, 0.035, 0.178, 10, 6), fixed(`foot${s}`));
        } else {
          addGeo(
            'armor',
            arcShellGeometry(
              [
                { y: 0.5, rx: 0.071, rz: 0.078, cx: sx * 0.115 },
                { y: 0.62, rx: 0.083, rz: 0.092, cx: sx * 0.115 },
                { y: 0.76, rx: 0.091, rz: 0.102, cx: sx * 0.115 },
                { y: 0.87, rx: 0.09, rz: 0.102, cx: sx * 0.115 },
              ],
              { thetaCenter: Math.PI / 2, arc: 3.3, radial: 10, thickness: 0.012 },
            ),
            legW(s),
          );
          addGeo('armor', ellipsoid(0.064, 0.07, 0.06, sx * 0.115, 0.447, 0.04, 12, 8), legW(s));
          addGeo('brass', ellipsoid(0.015, 0.015, 0.012, sx * 0.115, 0.447, 0.1, 8, 6), legW(s));
          addGeo(
            'armor',
            arcShellGeometry(
              [
                { y: 0.1, rx: 0.056, rz: 0.062, cx: sx * 0.115, cz: 0.006 },
                { y: 0.17, rx: 0.054, rz: 0.06, cx: sx * 0.115, cz: 0.006 },
                { y: 0.28, rx: 0.063, rz: 0.071, cx: sx * 0.115, cz: 0.006 },
                { y: 0.36, rx: 0.065, rz: 0.073, cx: sx * 0.115, cz: 0.006 },
                { y: 0.42, rx: 0.063, rz: 0.071, cx: sx * 0.115, cz: 0.006 },
              ],
              { thetaCenter: Math.PI / 2, arc: 4.2, radial: 10, thickness: 0.011 },
            ),
            legW(s),
          );
        }
      }

      // ---- Faulds (layered skirt plates around sides and back) ----
      const fauldLayers = heavy
        ? [
            [
              { y: 0.985, rx: 0.176, rz: 0.126, cz: 0.006 },
              { y: 1.015, rx: 0.17, rz: 0.12, cz: 0.005 },
              { y: 1.045, rx: 0.163, rz: 0.113, cz: 0.004 },
            ],
            [
              { y: 0.9, rx: 0.191, rz: 0.137, cz: 0.008 },
              { y: 0.99, rx: 0.179, rz: 0.126, cz: 0.006 },
            ],
            [
              { y: 0.815, rx: 0.203, rz: 0.146, cz: 0.014 },
              { y: 0.905, rx: 0.193, rz: 0.137, cz: 0.008 },
            ],
          ]
        : [
            [
              { y: 0.955, rx: 0.178, rz: 0.126, cz: 0.006 },
              { y: 1.0, rx: 0.17, rz: 0.119, cz: 0.005 },
              { y: 1.045, rx: 0.158, rz: 0.111, cz: 0.004 },
            ],
            [
              { y: 0.875, rx: 0.19, rz: 0.135, cz: 0.01 },
              { y: 0.925, rx: 0.183, rz: 0.128, cz: 0.008 },
              { y: 0.975, rx: 0.173, rz: 0.12, cz: 0.006 },
            ],
          ];
      for (const secs of fauldLayers) {
        addGeo('armor', arcShellGeometry(secs, { thetaCenter: -Math.PI / 2, arc: 5.5, radial: 20, thickness: 0.013 }), tabardW);
      }

      // ---- Tabard front and back (primary player colour) with a brass hem ----
      const addTabard = (secs, thetaCenter, arc) => {
        addGeo('cloth', arcShellGeometry(secs, { thetaCenter, arc, radial: 10, thickness: 0.012 }), tabardW);
        const b = secs[0];
        const n = secs[1];
        const k = 0.24;
        const hem = [
          { y: b.y, rx: b.rx + 0.004, rz: b.rz + 0.004, cz: b.cz + 0.001 },
          {
            y: b.y + 0.042,
            rx: b.rx + (n.rx - b.rx) * k + 0.004,
            rz: b.rz + (n.rz - b.rz) * k + 0.004,
            cz: b.cz + (n.cz - b.cz) * k + 0.001,
          },
        ];
        addGeo('brass', arcShellGeometry(hem, { thetaCenter, arc: arc - 0.02, radial: 10, thickness: 0.008 }), tabardW);
      };
      if (heavy) {
        addTabard(
          [
            { y: 0.52, rx: 0.188, rz: 0.162, cz: 0.026 },
            { y: 0.66, rx: 0.202, rz: 0.164, cz: 0.018 },
            { y: 0.82, rx: 0.199, rz: 0.152, cz: 0.012 },
            { y: 0.97, rx: 0.185, rz: 0.136, cz: 0.008 },
            { y: 1.045, rx: 0.164, rz: 0.121, cz: 0.004 },
          ],
          Math.PI / 2,
          1.16,
        );
        addTabard(
          [
            { y: 0.46, rx: 0.2, rz: 0.168, cz: 0.018 },
            { y: 0.62, rx: 0.211, rz: 0.17, cz: 0.012 },
            { y: 0.8, rx: 0.207, rz: 0.158, cz: 0.008 },
            { y: 0.96, rx: 0.19, rz: 0.142, cz: 0.006 },
            { y: 1.045, rx: 0.164, rz: 0.122, cz: 0.004 },
          ],
          -Math.PI / 2,
          1.2,
        );
      } else {
        addTabard(
          [
            { y: 0.6, rx: 0.182, rz: 0.152, cz: 0.022 },
            { y: 0.72, rx: 0.19, rz: 0.152, cz: 0.018 },
            { y: 0.88, rx: 0.183, rz: 0.14, cz: 0.01 },
            { y: 1.04, rx: 0.163, rz: 0.121, cz: 0.005 },
          ],
          Math.PI / 2,
          1.16,
        );
        addTabard(
          [
            { y: 0.54, rx: 0.194, rz: 0.158, cz: 0.012 },
            { y: 0.66, rx: 0.2, rz: 0.162, cz: 0.01 },
            { y: 0.86, rx: 0.188, rz: 0.147, cz: 0.008 },
            { y: 1.04, rx: 0.163, rz: 0.122, cz: 0.005 },
          ],
          -Math.PI / 2,
          1.2,
        );
      }

      // ---- Short shoulder mantle (secondary colour) so the back stays layered ----
      const mantleSecs = heavy
        ? [
            { y: 1.04, rx: 0.228, rz: 0.155, cz: -0.004, arc: 1.86 },
            { y: 1.26, rx: 0.228, rz: 0.156, cz: 0.002, arc: 1.8 },
            { y: 1.47, rx: 0.198, rz: 0.134, cz: 0.004, arc: 1.52 },
          ]
        : [
            { y: 1.12, rx: 0.218, rz: 0.147, cz: 0.0, arc: 1.84 },
            { y: 1.3, rx: 0.21, rz: 0.147, cz: 0.004, arc: 1.72 },
            { y: 1.46, rx: 0.19, rz: 0.128, cz: 0.006, arc: 1.5 },
          ];
      addGeo('cloth2', arcShellGeometry(mantleSecs, { thetaCenter: -Math.PI / 2, radial: 14, thickness: heavy ? 0.013 : 0.011 }), torsoW);
    }

    // ===========================================================================
    // HEADGEAR
    // ===========================================================================
    const headBone = fixed('head');
    if (armor === 'vanguard') {
      // Hair: cap with carved hairline, swept fringe, sideburns and back volume.
      addGeo('hair', makeHairCapGeometry(), headBone);
      const hairParts = [
        xform(ellipsoid(0.06, 0.024, 0.036, 0, 0, 0, 14, 8), -0.028, 1.792, 0.06, 0.25, 0.15, 0.22),
        xform(ellipsoid(0.05, 0.026, 0.04, 0, 0, 0, 14, 8), 0.032, 1.798, 0.045, 0.15, -0.2, -0.25),
        // Tousled fringe breaking up the hairline.
        xform(ellipsoid(0.03, 0.019, 0.026, 0, 0, 0, 12, 8), -0.05, 1.784, 0.06, 0.15, 0.35, 0.42),
        xform(ellipsoid(0.03, 0.019, 0.026, 0, 0, 0, 12, 8), 0.0, 1.787, 0.076, 0.2, 0.0, -0.32),
        xform(ellipsoid(0.028, 0.018, 0.024, 0, 0, 0, 12, 8), 0.04, 1.786, 0.064, 0.15, -0.3, 0.28),
        xform(ellipsoid(0.024, 0.017, 0.022, 0, 0, 0, 12, 8), 0.062, 1.776, 0.046, 0.1, -0.5, 0.35),
        ellipsoid(0.078, 0.034, 0.075, 0, 1.808, -0.012, 16, 8),
        ellipsoid(0.075, 0.075, 0.05, 0, 1.7, -0.06, 14, 10),
        xform(ellipsoid(0.0085, 0.028, 0.016, 0, 0, 0, 8, 6), 0.084, 1.7, 0.02, 0, -0.1, -0.05),
        xform(ellipsoid(0.0085, 0.028, 0.016, 0, 0, 0, 8, 6), -0.084, 1.7, 0.02, 0, 0.1, 0.05),
      ];
      for (const h of hairParts) addGeo('hair', h, headBone);
      // Coloured headband with a brass clasp.
      addGeo(
        'cloth',
        loftGeometry(
          [
            { y: 1.752, rx: 0.0885, rz: 0.0985, cz: 0.002 },
            { y: 1.764, rx: 0.09, rz: 0.1, cz: 0.002 },
            { y: 1.776, rx: 0.0865, rz: 0.0965, cz: 0.002 },
          ],
          22,
          { capStart: false, capEnd: false },
        ),
        headBone,
      );
      addGeo('brass', ellipsoid(0.016, 0.014, 0.009, 0, 1.764, 0.1, 10, 6), headBone);
    } else if (armor === 'sentinel') {
      // Open-face barbute: dome with a face opening, brow band, nasal bar, cheek guards and crest.
      const dome = new THREE.SphereGeometry(1, 22, 14, Math.PI / 2 + 0.62, Math.PI * 2 - 1.24, 0, 2.02);
      dome.scale(0.103, 0.12, 0.113);
      dome.translate(0, 1.743, -0.004);
      addGeo('armor', dome, headBone);
      addGeo(
        'armor',
        arcShellGeometry(
          [
            { y: 1.77, rx: 0.108, rz: 0.117, cz: -0.004 },
            { y: 1.792, rx: 0.101, rz: 0.109, cz: -0.004 },
            { y: 1.812, rx: 0.093, rz: 0.101, cz: -0.004 },
          ],
          { thetaCenter: Math.PI / 2, arc: 1.7, radial: 10, thickness: 0.012 },
        ),
        headBone,
      );
      addGeo(
        'brass',
        arcShellGeometry(
          [
            { y: 1.762, rx: 0.1095, rz: 0.1185, cz: -0.004 },
            { y: 1.771, rx: 0.11, rz: 0.119, cz: -0.004 },
          ],
          { thetaCenter: Math.PI / 2, arc: 1.74, radial: 10, thickness: 0.011 },
        ),
        headBone,
      );
      addGeo('armor', xform(new THREE.BoxGeometry(0.018, 0.062, 0.02), 0, 1.768, 0.109, -0.12, 0, 0), headBone);
      addGeo('brass', ellipsoid(0.009, 0.009, 0.008, 0, 1.79, 0.12, 8, 6), headBone);
      for (const { sx } of SIDES) {
        addGeo(
          'armor',
          xform(ellipsoid(0.015, 0.058, 0.04, 0, 0, 0, 12, 8), sx * 0.089, 1.686, 0.034, 0, sx * 0.42, -sx * 0.07),
          headBone,
        );
        addGeo('brass', ellipsoid(0.0075, 0.0075, 0.0075, sx * 0.092, 1.7, 0.066, 6, 5), headBone);
      }
      addGeo('armor', ellipsoid(0.011, 0.03, 0.145, 0, 1.868, -0.01, 10, 8), headBone);
      // Cloth plume in the player's colour.
      const plume = [
        { x: 0, y: 1.9, z: -0.03, rx: 0.03, ry: 0.045, rz: 0.055, ax: 0.3 },
        { x: 0, y: 1.885, z: -0.085, rx: 0.03, ry: 0.042, rz: 0.06, ax: 0.6 },
        { x: 0, y: 1.85, z: -0.135, rx: 0.028, ry: 0.04, rz: 0.055, ax: 0.85 },
        { x: 0, y: 1.8, z: -0.17, rx: 0.022, ry: 0.036, rz: 0.045, ax: 1.0 },
      ];
      for (const p of plume) addGeo('cloth', xform(ellipsoid(p.rx, p.ry, p.rz, 0, 0, 0, 12, 8), p.x, p.y, p.z, p.ax, 0, 0), headBone);
    } else {
      // Ironclad: heavy open-face helm with brass trim, neck guard, crest and beard.
      const dome = new THREE.SphereGeometry(1, 22, 14, Math.PI / 2 + 0.6, Math.PI * 2 - 1.2, 0, 2.1);
      dome.scale(0.114, 0.128, 0.124);
      dome.translate(0, 1.745, -0.008);
      addGeo('armor', dome, headBone);
      addGeo(
        'armor',
        arcShellGeometry(
          [
            { y: 1.772, rx: 0.121, rz: 0.131, cz: -0.008 },
            { y: 1.8, rx: 0.113, rz: 0.122, cz: -0.008 },
            { y: 1.825, rx: 0.1, rz: 0.108, cz: -0.008 },
          ],
          { thetaCenter: Math.PI / 2, arc: 1.72, radial: 12, thickness: 0.014 },
        ),
        headBone,
      );
      addGeo(
        'brass',
        arcShellGeometry(
          [
            { y: 1.76, rx: 0.123, rz: 0.133, cz: -0.008 },
            { y: 1.776, rx: 0.124, rz: 0.134, cz: -0.008 },
          ],
          { thetaCenter: Math.PI / 2, arc: 1.76, radial: 12, thickness: 0.012 },
        ),
        headBone,
      );
      addGeo('armor', xform(new THREE.BoxGeometry(0.022, 0.06, 0.022), 0, 1.772, 0.122, -0.12, 0, 0), headBone);
      addGeo('brass', ellipsoid(0.011, 0.011, 0.009, 0, 1.79, 0.134, 8, 6), headBone);
      for (const { sx } of SIDES) {
        addGeo(
          'armor',
          xform(ellipsoid(0.019, 0.064, 0.046, 0, 0, 0, 12, 8), sx * 0.092, 1.686, 0.032, 0, sx * 0.44, -sx * 0.06),
          headBone,
        );
        addGeo('brass', ellipsoid(0.008, 0.008, 0.007, sx * 0.095, 1.7, 0.071, 6, 5), headBone);
      }
      addGeo(
        'armor',
        arcShellGeometry(
          [
            { y: 1.61, rx: 0.13, rz: 0.125, cz: -0.012, arc: 2.5 },
            { y: 1.65, rx: 0.12, rz: 0.118, cz: -0.008, arc: 2.5 },
            { y: 1.7, rx: 0.112, rz: 0.112, cz: -0.006, arc: 2.5 },
          ],
          { thetaCenter: -Math.PI / 2, radial: 12, thickness: 0.014 },
        ),
        headBone,
      );
      addGeo('brass', ellipsoid(0.013, 0.036, 0.15, 0, 1.886, -0.012, 10, 8), headBone);
      const plume = [
        { x: 0, y: 1.915, z: -0.02, rx: 0.03, ry: 0.05, rz: 0.065, ax: 0.3 },
        { x: 0, y: 1.905, z: -0.08, rx: 0.036, ry: 0.05, rz: 0.07, ax: 0.6 },
        { x: 0, y: 1.87, z: -0.14, rx: 0.036, ry: 0.048, rz: 0.065, ax: 0.85 },
        { x: 0, y: 1.82, z: -0.19, rx: 0.03, ry: 0.044, rz: 0.055, ax: 1.0 },
        { x: 0, y: 1.76, z: -0.22, rx: 0.024, ry: 0.04, rz: 0.045, ax: 1.1 },
      ];
      for (const p of plume) addGeo('cloth', xform(ellipsoid(p.rx, p.ry, p.rz, 0, 0, 0, 12, 8), p.x, p.y, p.z, p.ax, 0, 0), headBone);
      // Short dark beard framing the jaw: chin, jawline strips and moustache.
      addGeo('hair', ellipsoid(0.046, 0.03, 0.027, 0, 1.601, 0.074, 14, 8), headBone);
      for (const { sx } of SIDES) {
        addGeo('hair', capsuleBetween([sx * 0.072, 1.66, 0.016], [sx * 0.05, 1.622, 0.058], 0.017, 0.015, 8), headBone);
        addGeo('hair', capsuleBetween([sx * 0.05, 1.622, 0.058], [sx * 0.014, 1.602, 0.084], 0.015, 0.013, 8), headBone);
        addGeo('hair', capsuleBetween([sx * 0.004, 1.657, 0.1], [sx * 0.025, 1.653, 0.094], 0.0055, 0.004, 6), headBone);
      }
    }

    // ===========================================================================
    // MERGE INTO ONE SKINNED MESH PER MATERIAL
    // ===========================================================================
    const skinnedMeshes = [];
    const addSkinnedMesh = (geo, material, name, { morph = null } = {}) => {
      const mesh = new THREE.SkinnedMesh(geo, material);
      mesh.name = name;
      mesh.castShadow = !morph;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 2.3);
      group.add(mesh);
      mesh.bind(skeleton);
      skinnedMeshes.push(mesh);
      return mesh;
    };

    for (const matName of MAT_ORDER) {
      const list = pieceGroups.get(matName);
      if (!list || !list.length) continue;
      const merged = list.length > 1 ? mergeGeometries(list, false) : list[0];
      if (!merged) {
        console.warn(`[rig] geometry merge failed for ${matName}`);
        continue;
      }
      for (const g of list) if (g !== merged) g.dispose();
      merged.computeBoundingSphere();
      addSkinnedMesh(merged, mats[matName], `skin-${matName}`);
    }

    // Face mesh with pain/rage morph targets.
    const faceMesh = addSkinnedMesh(faceGeo, mats.face, 'face', { morph: true });
    faceMesh.morphTargetInfluences = [0, 0];
    faceMesh.morphTargetDictionary = { pain: 0, rage: 1 };
    faceMesh.castShadow = false;

    // ---- Weapon held in its own group (animated procedurally) ----
    const weaponGroup = buildWeaponMesh(weapon, weaponMats, 'high');
    group.add(weaponGroup);

    function setFlash(value) {
      for (const m of flashMats) {
        const u = m.userData && m.userData.flashUniform;
        if (u) u.value = value;
      }
    }
    function setSkeletonVisible(visible) {
      for (const m of skinnedMeshes) m.visible = visible;
    }
    function setFace(painValue, rageValue) {
      if (faceMesh.morphTargetInfluences) {
        faceMesh.morphTargetInfluences[0] = painValue;
        faceMesh.morphTargetInfluences[1] = rageValue;
      }
    }
    function dispose() {
      for (const m of skinnedMeshes) m.geometry.dispose();
      for (const k of Object.keys(mats)) mats[k].dispose();
    }

    return {
      group,
      bones,
      boneList,
      skeleton,
      skinnedMeshes,
      faceMesh,
      weaponGroup,
      weaponId: weapon,
      armor,
      mats,
      flashMats,
      setFlash,
      setSkeletonVisible,
      setFace,
      dispose,
    };
  }

  return { build, textures: tex };
}

export { groundHeight, WEAPONS, GRIP_RADIUS };
