// Weapon meshes. Weapons are authored along +Y with the grip at the origin.
import * as THREE from 'three';
import { WEAPONS } from '../shared/config.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createLitMaterial } from './materials.js';

export const GRIP_RADIUS = 0.42;

// Tile counts for each weapon material. The same tiling is baked into the geometry
// UVs (see applyUVRepeat) so every weapon material can share the library textures
// without cloning them.
const WEAPON_UV = {
  steel: [1.5, 2.5],
  dark: [2, 2],
  wood: [0.8, 2.2],
  leather: [1.2, 1.8],
  cloth: [1, 1],
};

export function buildWeaponMaterials(lib, csm, lite = false) {
  const opts = { lite };
  const steel = createLitMaterial(
    { map: lib.metal.map, normalMap: lib.metal.normalMap, roughnessMap: lib.metal.roughnessMap, color: 0xd4d9e2, metalness: 0.95, roughness: 0.95, envMapIntensity: 1.2 },
    csm,
    opts,
  );
  steel.userData.uvRepeat = WEAPON_UV.steel;
  const darkSteel = createLitMaterial(
    { map: lib.metal.map, normalMap: lib.metal.normalMap, roughnessMap: lib.metal.roughnessMap, color: 0x59606c, metalness: 0.92, roughness: 1.0, envMapIntensity: 1.0 },
    csm,
    opts,
  );
  darkSteel.userData.uvRepeat = WEAPON_UV.dark;
  const gold = createLitMaterial(
    { map: lib.metal.map, normalMap: lib.metal.normalMap, roughnessMap: lib.metal.roughnessMap, color: 0xe0ac4a, metalness: 0.95, roughness: 0.8, envMapIntensity: 1.2 },
    csm,
    opts,
  );
  gold.userData.uvRepeat = WEAPON_UV.dark;
  const wood = createLitMaterial(
    { map: lib.wood.map, normalMap: lib.wood.normalMap, roughnessMap: lib.wood.roughnessMap, color: 0xd8b38d, metalness: 0.0, roughness: 1.0, envMapIntensity: 0.35 },
    csm,
    opts,
  );
  wood.userData.uvRepeat = WEAPON_UV.wood;
  const leather = createLitMaterial(
    { map: lib.leather.map, normalMap: lib.leather.normalMap, roughnessMap: lib.leather.roughnessMap, color: 0x4a2c1d, metalness: 0.0, roughness: 1.0, envMapIntensity: 0.3 },
    csm,
    opts,
  );
  leather.userData.uvRepeat = WEAPON_UV.leather;
  const cloth = createLitMaterial(
    { map: lib.cloth.map, normalMap: lib.cloth.normalMap, roughnessMap: lib.cloth.roughnessMap, color: 0x9c2b22, metalness: 0.0, roughness: 1.0, envMapIntensity: 0.3 },
    csm,
    opts,
  );
  cloth.userData.uvRepeat = WEAPON_UV.cloth;
  return { steel, darkSteel, gold, wood, leather, cloth };
}

/** Bake the material's texture tiling into a geometry's UVs (no texture clones). */
function applyUVRepeat(geo, mat) {
  const rep = mat && mat.userData && mat.userData.uvRepeat;
  if (!rep) return geo;
  const uv = geo && geo.attributes && geo.attributes.uv;
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * rep[0], uv.getY(i) * rep[1]);
  return geo;
}

/** Per-build glow material (freed with the weapon or drop that owns it). */
function makeGlowMaterial(r, g, b) {
  const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b) });
  mat.userData.owned = true;
  return mat;
}

function addMesh(parent, geo, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

/** Merge all non-glowing child meshes by material so a held weapon costs 4-6 draws, not 12. */
function mergeChildrenByMaterial(group) {
  const buckets = new Map();
  for (const child of [...group.children]) {
    if (!child.isMesh) continue;
    const mat = child.material;
    if (!mat || mat.isMeshBasicMaterial || child === group.userData.glow) continue;
    child.updateMatrix();
    const g = child.geometry.index ? child.geometry.toNonIndexed() : child.geometry.clone();
    applyUVRepeat(g, mat);
    g.applyMatrix4(child.matrix);
    for (const name of Object.keys(g.attributes)) {
      if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    }
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    }
    if (!buckets.has(mat)) buckets.set(mat, []);
    buckets.get(mat).push(g);
    group.remove(child);
    child.geometry.dispose();
  }
  for (const [mat, list] of buckets) {
    const merged = list.length > 1 ? mergeGeometries(list, false) : list[0];
    if (!merged) continue;
    for (const g of list) if (g !== merged) g.dispose();
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
}

function makeBladeGeometry(length, width, thickness) {
  const tipStart = length * 0.82;
  const stations = [
    { y: 0, hw: width * 0.42, ht: thickness * 0.45 },
    { y: tipStart * 0.35, hw: width * 0.5, ht: thickness * 0.5 },
    { y: tipStart, hw: width * 0.5, ht: thickness * 0.5 },
    { y: tipStart + (length - tipStart) * 0.55, hw: width * 0.32, ht: thickness * 0.32 },
    { y: length, hw: 0.004, ht: 0.004 },
  ];
  const pts = [];
  for (const s of stations) {
    pts.push([-s.hw, s.y, 0], [0, s.y, s.ht], [s.hw, s.y, 0], [0, s.y, -s.ht]);
  }
  const positions = [];
  const quad = (a, b, c, d) => {
    positions.push(...pts[a], ...pts[b], ...pts[c], ...pts[a], ...pts[c], ...pts[d]);
  };
  for (let s = 0; s < stations.length - 1; s++) {
    const o = s * 4;
    const n = (s + 1) * 4;
    for (let k = 0; k < 4; k++) {
      const k2 = (k + 1) % 4;
      quad(o + k, o + k2, n + k2, n + k);
    }
  }
  // Base cap.
  positions.push(...pts[0], ...pts[2], ...pts[1], ...pts[0], ...pts[3], ...pts[2]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

function makeAxeBladeGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(0.0, -0.17);
  shape.lineTo(0.16, -0.25);
  shape.quadraticCurveTo(0.35, -0.28, 0.4, -0.06);
  shape.quadraticCurveTo(0.44, 0.1, 0.34, 0.3);
  shape.quadraticCurveTo(0.2, 0.32, 0.08, 0.2);
  shape.lineTo(0.0, 0.16);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.045,
    bevelEnabled: true,
    bevelSegments: 1,
    bevelSize: 0.018,
    bevelThickness: 0.012,
    curveSegments: 6,
  });
  geo.translate(0, 0, -0.0225);
  return geo;
}

/** Cheap low-detail silhouette for the LOD far level and lowest-quality drops. */
function buildLowWeapon(g, id, mats, length) {
  const shaft = new THREE.CylinderGeometry(0.032, 0.036, Math.max(0.5, length - 0.15), 5);
  shaft.translate(0, (length - 0.15) / 2 - 0.08, 0);
  addMesh(g, shaft, mats.leather);
  addLowWeaponHead(g, id, mats, length);
  for (const child of g.children) if (child.isMesh) applyUVRepeat(child.geometry, child.material);
  return g;
}

function addLowWeaponHead(g, id, mats, length) {
  if (id === 'spear') {
    const head = new THREE.ConeGeometry(0.075, 0.36, 4);
    head.translate(0, length - 0.17, 0);
    addMesh(g, head, mats.steel);
  } else if (id === 'hammer') {
    const head = new THREE.BoxGeometry(0.22, 0.25, 0.46);
    head.translate(0, length - 0.2, 0);
    addMesh(g, head, mats.darkSteel);
  } else if (id === 'axe') {
    const head = new THREE.BoxGeometry(0.035, 0.42, 0.42);
    head.translate(0, length - 0.25, 0.17);
    addMesh(g, head, mats.steel);
  } else {
    const blade = new THREE.BoxGeometry(0.085, length - 0.22, 0.022);
    blade.translate(0, 0.24 + (length - 0.22) / 2 - 0.02, 0);
    addMesh(g, blade, mats.steel);
  }
}

/** Grip, wrap, and pommel shared by all full-detail weapons. */
function addGrip(g, mats) {
  addMesh(g, new THREE.CylinderGeometry(0.03, 0.034, 0.24, 10), mats.leather, 0, 0.02, 0);
  addMesh(g, new THREE.CylinderGeometry(0.036, 0.036, 0.035, 10), mats.gold, 0, 0.13, 0);
  const pommel = new THREE.SphereGeometry(0.052, 10, 8);
  pommel.scale(1, 0.9, 1);
  addMesh(g, pommel, mats.gold, 0, -0.11, 0);
}

function addSwordHead(g, mats, length) {
  // Longsword: tapered diamond blade and a curved crossguard.
  const guard = new THREE.BoxGeometry(0.38, 0.055, 0.075);
  addMesh(g, guard, mats.gold, 0, 0.2, 0);
  for (const sx of [-1, 1]) {
    const tip = new THREE.SphereGeometry(0.042, 8, 6);
    addMesh(g, tip, mats.gold, sx * 0.2, 0.2, 0);
  }
  const bladeLen = length - 0.24;
  addMesh(g, makeBladeGeometry(bladeLen, 0.105, 0.028), mats.steel, 0, 0.235, 0);
  // Rune inlay strip along the fuller.
  const inlay = new THREE.Mesh(new THREE.BoxGeometry(0.012, bladeLen * 0.46, 0.032), makeGlowMaterial(0.25, 0.9, 1.9));
  inlay.position.set(0, 0.235 + bladeLen * 0.28, 0);
  g.add(inlay);
  g.userData.glow = inlay;
}

function addAxeHead(g, mats, length) {
  const shaftLen = length - 0.14;
  addMesh(g, new THREE.CylinderGeometry(0.036, 0.042, shaftLen, 10), mats.wood, 0, shaftLen / 2 - 0.08, 0);
  const headY = length - 0.28;
  const collar = new THREE.CylinderGeometry(0.055, 0.058, 0.24, 10);
  addMesh(g, collar, mats.darkSteel, 0, headY, 0);
  const blade = new THREE.Mesh(makeAxeBladeGeometry(), mats.steel);
  blade.rotation.y = -Math.PI / 2; // blade extends along local +Z (the swing direction)
  blade.position.set(0, headY, 0.02);
  blade.castShadow = true;
  blade.receiveShadow = true;
  g.add(blade);
  const poll = new THREE.BoxGeometry(0.02, 0.12, 0.12);
  poll.translate(0, headY, -0.14);
  addMesh(g, poll, mats.darkSteel);
  // Leather wrapping strips near the head.
  for (const sy of [headY - 0.2, headY + 0.22]) {
    addMesh(g, new THREE.CylinderGeometry(0.046, 0.046, 0.035, 10), mats.gold, 0, sy, 0);
  }
}

function addHammerHead(g, mats, length) {
  const shaftLen = length - 0.2;
  addMesh(g, new THREE.CylinderGeometry(0.04, 0.045, shaftLen, 10), mats.wood, 0, shaftLen / 2 - 0.08, 0);
  const headY = length - 0.22;
  const head = new THREE.BoxGeometry(0.26, 0.27, 0.48);
  addMesh(g, head, mats.darkSteel, 0, headY, 0);
  // Bright striking faces on both ends.
  for (const sz of [-0.25, 0.25]) {
    const face = new THREE.BoxGeometry(0.29, 0.3, 0.05);
    addMesh(g, face, mats.steel, 0, headY, sz);
  }
  for (const sy of [-0.1, 0.1]) {
    const band = new THREE.BoxGeometry(0.285, 0.04, 0.5);
    addMesh(g, band, mats.gold, 0, headY + sy, 0);
  }
  const spike = new THREE.ConeGeometry(0.055, 0.2, 6);
  addMesh(g, spike, mats.steel, 0, headY + 0.235, 0);
  const collarTop = new THREE.CylinderGeometry(0.06, 0.06, 0.07, 10);
  addMesh(g, collarTop, mats.gold, 0, headY - 0.19, 0);
}

function addSpearHead(g, mats, length) {
  const shaftLen = length - 0.3;
  addMesh(g, new THREE.CylinderGeometry(0.03, 0.036, shaftLen, 10), mats.wood, 0, shaftLen / 2 - 0.08, 0);
  const socketY = length - 0.38;
  addMesh(g, new THREE.CylinderGeometry(0.05, 0.04, 0.14, 10), mats.gold, 0, socketY, 0);
  const headLen = 0.4;
  const head = addMesh(g, new THREE.ConeGeometry(0.085, headLen, 4), mats.steel, 0, length - headLen / 2, 0);
  head.rotation.y = Math.PI / 4;
  head.scale.set(1, 1, 0.55);
  // Red cloth tassel just below the socket.
  const tassel = new THREE.BoxGeometry(0.15, 0.24, 0.035);
  const tm = addMesh(g, tassel, mats.cloth, 0.07, socketY - 0.2, 0);
  tm.rotation.z = 0.22;
  const tassel2 = addMesh(g, tassel, mats.cloth, -0.07, socketY - 0.21, 0.02);
  tassel2.rotation.z = -0.25;
  // Rune glint near the spearhead.
  const inlay = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.16, 0.06), makeGlowMaterial(0.55, 1.7, 0.85));
  inlay.position.set(0, socketY - 0.02, 0);
  g.add(inlay);
  g.userData.glow = inlay;
}

const WEAPON_HEADS = { sword: addSwordHead, axe: addAxeHead, hammer: addHammerHead, spear: addSpearHead };

/** Full-detail held weapon. Origin = grip, +Y = tip direction. */
export function buildWeaponMesh(id, mats, detail = 'high') {
  const w = WEAPONS[id] || WEAPONS.sword;
  const length = w.range - GRIP_RADIUS;
  const g = new THREE.Group();
  g.name = `weapon-${id}`;
  if (detail === 'low') return buildLowWeapon(g, id, mats, length);
  addGrip(g, mats);
  const addHead = WEAPON_HEADS[id];
  if (addHead) addHead(g, mats, length);
  mergeChildrenByMaterial(g);
  return g;
}

/** LOD object for physics-dropped weapons. Origin = grip. */
export function buildWeaponLOD(id, mats) {
  const lod = new THREE.LOD();
  const high = buildWeaponMesh(id, mats, 'high');
  const low = buildWeaponMesh(id, mats, 'low');
  lod.addLevel(high, 0);
  lod.addLevel(low, 7.5);
  lod.userData.weaponId = id;
  return lod;
}
