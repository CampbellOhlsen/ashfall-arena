// Loads the rigged KayKit fighter models (CC0, see CREDITS.md) and fits them to the
// game's existing hitbox heights. The world-space hitboxes and weapon reach in
// shared/config.js are NOT changed; the model is only scaled/positioned to match.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { buildWeaponMesh } from '../gfx/weapons.js';

// Armor set -> model. vanguard = light leather (Rogue), sentinel = medium fur/iron
// (Barbarian), ironclad = heavy plate (Knight). All three share one skeleton and
// one animation set, so the fighters stay in one visual style.
export const ARMOR_MODEL = {
  vanguard: 'Rogue',
  sentinel: 'Barbarian',
  ironclad: 'Knight',
};

const MODEL_URL = (name) => `/models/${name}.glb`;

// Built-in prop meshes that ship in the GLB (weapons/shields/mugs). The game uses its
// own weapon meshes, so these are hidden.
const HIDDEN_PROPS = new Set([
  '1H_Sword',
  '1H_Sword_Offhand',
  '2H_Sword',
  '1H_Axe',
  '1H_Axe_Offhand',
  '2H_Axe',
  'Mug',
  'Knife',
  'Knife_Offhand',
  'Throwable',
  '1H_Crossbow',
  '2H_Crossbow',
  'Round_Shield',
  'Badge_Shield',
  'Rectangle_Shield',
  'Spike_Shield',
  'Barbarian_Round_Shield',
]);

// Used when the GLB files cannot be loaded: a plain stand-in so the game still runs.
const FALLBACK_COLORS = { vanguard: 0x7a5a3c, sentinel: 0x8c96a3, ironclad: 0x3a3f48 };

const templateCache = new Map();
let loadPromise = null;

export function preloadCharacterModels() {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    const loader = new GLTFLoader();
    const names = [...new Set(Object.values(ARMOR_MODEL))];
    await Promise.all(
      names.map(async (name) => {
        try {
          const gltf = await loader.loadAsync(MODEL_URL(name));
          templateCache.set(name, gltf);
          measureTemplate(name, gltf);
        } catch (err) {
          console.warn(`[models] could not load ${name}.glb, using the fallback fighter`, err);
        }
      }),
    );
    return templateCache;
  })();
  return loadPromise;
}

// Fit values, measured once per model: model units -> metres, with feet on y = 0.
const fitCache = new Map();

function measureTemplate(name, gltf) {
  // Put the model in its Idle pose at t = 0, measure its bounds, then restore.
  const root = gltf.scene;
  const mixer = new THREE.AnimationMixer(root);
  const idle = gltf.animations.find((a) => a.name === 'Idle');
  if (idle) {
    mixer.clipAction(idle).play();
    mixer.setTime(0.35);
  }
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  root.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    // Skinned bounds in world space via the posed skeleton.
    if (o.skeleton) o.skeleton.update();
    if (o.boundingBox === null) o.computeBoundingBox();
    const pos = o.geometry.attributes.position;
    const step = Math.max(1, Math.floor(pos.count / 2500));
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i);
      o.applyBoneTransform(i, v);
      v.applyMatrix4(o.matrixWorld);
      box.expandByPoint(v);
    }
  });
  mixer.stopAllAction();
  mixer.uncacheRoot(root);
  if (box.isEmpty()) box.set(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1.8, 0.5));
  fitCache.set(name, box.clone());
  return box;
}

/**
 * Fit transform for a model in the character group's local space (Y up, +Z forward,
 * origin between the feet). Target height matches the hitboxes: head centre 1.70 m.
 */
function fitFor(name) {
  const box = fitCache.get(name);
  if (!box) return { scale: 1, y: 0 };
  const height = Math.max(0.5, box.max.y - box.min.y);
  // Head top just above the 1.70 m head-sphere centre (radius 0.25 -> top about 1.95 m).
  const TARGET_HEIGHT = 1.92;
  const scale = TARGET_HEIGHT / height;
  return { scale, y: -box.min.y * scale };
}

function prepMaterials(model, csm, lite) {
  const mats = [];
  const seen = new Map();
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.frustumCulled = false;
    const src = o.material;
    let mat = seen.get(src);
    if (!mat) {
      const map = src.map || null;
      if (map) map.anisotropy = Math.min(4, map.anisotropy || 1);
      if (lite) {
        // Low tier: Lambert keeps the model texture; no PBR or environment lookup.
        mat = new THREE.MeshLambertMaterial({ map, color: src.color.clone() });
      } else {
        mat = src.clone();
        mat.side = THREE.FrontSide;
        if (map) mat.map.needsUpdate = true;
        mat.metalness = 0.15;
        mat.roughness = 0.72;
        mat.envMapIntensity = 0.55;
      }
      if (csm) csm.setupMaterial(mat);
      mat.userData.baseEmissive = mat.emissive.clone();
      seen.set(src, mat);
      mats.push(mat);
    }
    o.material = mat;
  });
  return mats;
}

function fallbackMaterial(params, lite) {
  return lite ? new THREE.MeshLambertMaterial(params) : new THREE.MeshStandardMaterial(params);
}

function buildFallback({ armor, weapon, weaponMats, color, lite }) {
  const group = new THREE.Group();
  group.name = 'character-fallback';
  const base = new THREE.Color(FALLBACK_COLORS[armor] || 0x777777);
  const mat = fallbackMaterial({ color: base, roughness: 0.8, metalness: armor === 'ironclad' ? 0.5 : 0.1 }, lite);
  const trim = fallbackMaterial({ color: new THREE.Color(color || 0x2f7fa8), roughness: 0.8 }, lite);
  const skin = fallbackMaterial({ color: 0xb98d70, roughness: 0.8 }, lite);
  const add = (geo, m, x, y, z) => {
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  const heavy = armor === 'ironclad' ? 1.12 : armor === 'sentinel' ? 1.04 : 1;
  add(new THREE.CapsuleGeometry(0.22 * heavy, 0.42, 4, 10), mat, 0, 1.18, 0);
  add(new THREE.SphereGeometry(0.16, 14, 10), skin, 0, 1.7, 0);
  add(new THREE.BoxGeometry(0.5 * heavy, 0.12, 0.3), trim, 0, 1.45, 0);
  const armL = add(new THREE.CapsuleGeometry(0.065, 0.46, 4, 8), mat, 0.32 * heavy, 1.2, 0.02);
  armL.rotation.z = 0.16;
  const armR = add(new THREE.CapsuleGeometry(0.065, 0.46, 4, 8), mat, -0.32 * heavy, 1.2, 0.06);
  armR.rotation.z = -0.16;
  armR.rotation.x = -0.35;
  add(new THREE.CapsuleGeometry(0.09, 0.62, 4, 8), mat, 0.14, 0.5, 0);
  add(new THREE.CapsuleGeometry(0.09, 0.62, 4, 8), mat, -0.14, 0.5, 0);
  if (heavy > 1.05) {
    add(new THREE.SphereGeometry(0.14, 10, 8), mat, 0.34, 1.44, 0);
    add(new THREE.SphereGeometry(0.14, 10, 8), mat, -0.34, 1.44, 0);
  }
  const weaponGroup = buildWeaponMesh(weapon, weaponMats);
  weaponGroup.position.set(-0.36, 1.02, 0.2);
  weaponGroup.rotation.set(0.55, 0, 0.22);
  group.add(weaponGroup);
  const mats = [mat, trim, skin];
  return {
    group,
    weaponGroup,
    mats,
    fallbackArms: { armR, armL },
    fallback: true,
  };
}

/**
 * Build one fighter rig. `armor`, `weapon` and `color` follow shared/config.js.
 * Returns an object consumed by CharacterAnimator and PlayerView.
 */
export function buildFighter({ armor, weapon, color, csm, weaponMats, lite = false, fallbackOnly = false }) {
  const modelName = ARMOR_MODEL[armor] || ARMOR_MODEL.vanguard;
  const template = fallbackOnly ? null : templateCache.get(modelName);
  const weaponGroup = buildWeaponMesh(weapon, weaponMats);

  if (!template) {
    const fb = buildFallback({ armor, weapon, weaponMats, color, lite });
    return makeRig({ ...fb, armor, weapon, clips: null, mixer: null });
  }

  const model = cloneSkinned(template.scene);
  const tint = new THREE.Color(color || 0x888888).lerp(new THREE.Color(0xffffff), 0.25);
  const mats = prepMaterials(model, csm, lite);

  // Hide the weapons/props that ship inside the GLB. Note: GLTFLoader strips dots from
  // node names (hand.r -> handr), so lookups accept both spellings.
  const nodes = {};
  model.traverse((o) => {
    nodes[o.name] = o;
    nodes[o.name.replace(/\./g, '')] = o;
    if (HIDDEN_PROPS.has(o.name)) o.visible = false;
  });
  const find = (name) => nodes[name] || nodes[name.replace(/\./g, '')] || null;

  // The KayKit fighters face +Z natively, which matches the game's character forward.
  const fit = fitFor(modelName);
  const holder = new THREE.Group();
  holder.name = 'character-model';
  holder.scale.setScalar(fit.scale);
  holder.position.y = fit.y;
  holder.add(model);

  const group = new THREE.Group();
  group.name = 'character';
  group.add(holder);

  // Attach our weapon to the right hand slot, using the same local placement as the
  // pack's own one-handed weapons so the blade sits in the hand.
  const handSlot = find('handslot.r') || find('hand.r');
  if (handSlot) {
    weaponGroup.position.set(0, 0.033, 0);
    weaponGroup.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
    handSlot.add(weaponGroup);
  } else {
    weaponGroup.position.set(-0.36, 1.02, 0.25);
    group.add(weaponGroup);
  }

  const boneMap = {
    root: find('root'),
    pelvis: find('hips'),
    spine: find('spine'),
    chest: find('chest'),
    neck: find('chest'),
    head: find('head'),
    upperArmL: find('upperarm.l'),
    lowerArmL: find('lowerarm.l'),
    handL: find('hand.l'),
    upperArmR: find('upperarm.r'),
    lowerArmR: find('lowerarm.r'),
    handR: find('hand.r'),
    upperLegL: find('upperleg.l'),
    lowerLegL: find('lowerleg.l'),
    footL: find('foot.l'),
    upperLegR: find('upperleg.r'),
    lowerLegR: find('lowerleg.r'),
    footR: find('foot.r'),
  };

  // Clean animation clips: remove root translation so locomotion stays in place
  // (the game moves the character group itself).
  const clips = template.animations.map((clip) => {
    const c = clip.clone();
    c.tracks = c.tracks.filter((t) => {
      const tn = t.name.split('.')[0];
      if (tn === 'root' && t.name.endsWith('.position')) return false;
      return true;
    });
    return c;
  });
  // Player colour armband on the left upper arm, so fighters in the same armor set
  // are still easy to tell apart (the model textures keep their own palette).
  if (boneMap.upperArmL) {
    const bandMat = new THREE.MeshLambertMaterial({
      color: tint,
      emissive: tint.clone().multiplyScalar(lite ? 0.3 : 0.22),
      emissiveIntensity: 1,
    });
    if (!lite) {
      bandMat.roughness = 0.65;
      bandMat.metalness = 0.05;
    }
    bandMat.userData.baseEmissive = bandMat.emissive.clone();
    if (csm) csm.setupMaterial(bandMat);
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.082, 0.022, 8, 18), bandMat);
    band.rotation.x = Math.PI / 2;
    band.position.set(0, 0.1, 0);
    band.castShadow = true;
    boneMap.upperArmL.add(band);
    mats.push(bandMat);
  }

  const mixer = new THREE.AnimationMixer(model);

  return makeRig({ group, weaponGroup, mats, bones: boneMap, clips, mixer, armor, weapon, fallback: false });
}

function makeRig(base) {
  const rig = {
    group: base.group,
    weaponGroup: base.weaponGroup,
    mats: base.mats,
    bones: base.bones || {},
    armor: base.armor,
    weaponId: base.weapon,
    clips: base.clips,
    mixer: base.mixer,
    fallback: !!base.fallback,
    fallbackArms: base.fallbackArms || null,
    setFlash(v) {
      const f = Math.max(0, Math.min(2, v || 0));
      for (const m of base.mats) {
        if (!m.emissive) continue;
        const b = m.userData.baseEmissive;
        if (b) m.emissive.setRGB(b.r + 1.15 * f, b.g + 0.36 * f, b.b + 0.14 * f);
        else m.emissive.setRGB(1.15 * f, 0.36 * f, 0.14 * f);
      }
    },
    setFace() {},
    setSkeletonVisible(visible) {
      // Used by older code paths; the model itself is toggled with group.visible.
      rig.group.visible = visible;
    },
    dispose() {
      rig.group.parent?.remove(rig.group);
      for (const m of base.mats) {
        // Geometry/texture belong to the shared template or per-build weapon; just drop materials.
        m.dispose?.();
      }
    },
  };
  return rig;
}
