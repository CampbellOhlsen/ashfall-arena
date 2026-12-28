// Loads the rigged vinish.dev knight models (Knights pack, CC BY 4.0, see CREDITS.md)
// and fits them to the game's existing hitbox heights. Each knight is one skinned mesh
// on the same 18-bone humanoid skeleton (root, hips, spine, chest, neck, head, arms,
// hands, legs, feet) and carries its own Idle, Walk and Run clips. The world-space hitboxes
// and weapon reach in shared/config.js are NOT changed; the model is only scaled and
// positioned to match.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { CLASSES, getClass } from '../shared/config.js';
import { buildWeaponMesh } from '../gfx/weapons.js';

// Class -> model. duelist = Plate Armour Knight, raider = Chain Mail Knight,
// warden = Great Helm Knight, juggernaut = Black Knight. All four share one skeleton
// layout and scale, so they look like one company of knights.
const CLASS_MODEL = Object.fromEntries(Object.values(CLASSES).map((c) => [c.id, c.model]));

const MODEL_URL = (name) => `/models/${name}.glb`;

// Height of the roll pivot above the fighter's feet (metres): roughly the body centre.
const ROLL_PIVOT_HEIGHT = 0.95;

// Head bone height after fitting (metres). The head hit sphere is centred at 1.70 m.
const TARGET_HEAD_Y = 1.62;

// Used when the GLB files cannot be loaded: a plain stand-in so the game still runs.
const FALLBACK_COLORS = { duelist: 0x3f6a4d, raider: 0x9a6a45, warden: 0x3d6252, juggernaut: 0x8c96a3 };

const templateCache = new Map();
let loadPromise = null;

export function preloadCharacterModels() {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    const loader = new GLTFLoader();
    // Each knight file carries its own Idle, Walk and Run clips on the shared rig.
    const names = [...new Set(Object.values(CLASS_MODEL))];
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

// Fit values, measured once per model: { box, headY } in model units, in the idle pose.
const fitCache = new Map();

function measureTemplate(name, gltf) {
  // Put the model in its idle pose, measure its bounds and head bone height, then restore.
  const root = gltf.scene;
  const mixer = new THREE.AnimationMixer(root);
  const idle = gltf.animations.find((a) => a.name === 'Idle');
  if (idle) {
    mixer.clipAction(idle).play();
    mixer.setTime(0.1);
  }
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  let headY = 0;
  root.traverse((o) => {
    if (o.isBone && o.name === 'Head') {
      o.getWorldPosition(v);
      headY = v.y;
    }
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
  fitCache.set(name, { box: box.clone(), headY });
  return box;
}

/**
 * Fit transform for a model in the character group's local space (Y up, +Z forward,
 * origin between the feet). The Head bone lands at TARGET_HEAD_Y so the head sits in
 * the 1.70 m hit sphere, and the feet rest on y = 0. Scaling by the head bone (not the
 * bounding box) keeps a knight with a tall plume the same body size as the others.
 */
function fitFor(name) {
  const m = fitCache.get(name);
  if (!m) return { scale: 1, y: 0 };
  const height = Math.max(0.5, m.box.max.y - m.box.min.y);
  const base = m.headY > 0.3 ? m.headY : height * 0.9;
  const scale = TARGET_HEAD_Y / base;
  return { scale, y: -m.box.min.y * scale };
}

/**
 * Skinned parts are culled as one figure: every skinned mesh gets the same generous
 * bounding sphere around the whole model (in its own local space), so a fighter that
 * is off screen costs no draw calls, and an on-screen one never loses a limb.
 */
function figureBounds(modelName) {
  const m = fitCache.get(modelName);
  const center = new THREE.Vector3(0, 0.95, 0);
  let radius = 1.5;
  if (m) {
    const box = m.box;
    box.getCenter(center);
    radius = box.getSize(new THREE.Vector3()).length() * 0.5 * 1.2 + 0.15;
  }
  return { center, radius };
}

function prepMaterials(model, csm, lite, bounds = null) {
  const mats = [];
  const seen = new Map();
  model.updateMatrixWorld(true);
  const inv = new THREE.Matrix4();
  model.traverse((o) => {
    if (!o.isMesh || !o.isSkinnedMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.frustumCulled = true;
    if (bounds) {
      inv.copy(o.matrixWorld).invert();
      const localCenter = bounds.center.clone().applyMatrix4(inv);
      const s = o.matrixWorld.getMaxScaleOnAxis() || 1;
      o.boundingSphere = new THREE.Sphere(localCenter, bounds.radius / s);
    }
    const src = o.material;
    let mat = seen.get(src);
    if (!mat) {
      const map = src.map || null;
      if (map) map.anisotropy = Math.min(4, map.anisotropy || 1);
      if (lite) {
        // Low tier: Lambert keeps the model texture; no PBR or environment lookup.
        // The tint is darkened so the pale steel does not glare under the warm lights.
        mat = new THREE.MeshLambertMaterial({ map, color: src.color.clone().multiplyScalar(0.62) });
      } else {
        // The knights ship as shiny PBR steel, which blew out to near white under the
        // arena's warm lights and environment map. Keep the textures and normal maps
        // but pull the metalness down and darken the tint so plate reads as steel.
        mat = src.clone();
        mat.side = src.side;
        if (map) mat.map.needsUpdate = true;
        if (mat.map) mat.map.anisotropy = Math.min(4, mat.map.anisotropy || 1);
        mat.color.multiplyScalar(0.5);
        mat.metalness = Math.min(mat.metalness ?? 0.6, 0.45);
        mat.roughness = Math.min(Math.max(mat.roughness ?? 0.6, 0.5), 0.85);
        mat.envMapIntensity = 0.7;
      }
      if (csm) csm.setupMaterial(mat);
      mat.userData.baseEmissive = mat.emissive ? mat.emissive.clone() : null;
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

function buildFallback({ cls, weapon, weaponMats, color, lite }) {
  const group = new THREE.Group();
  group.name = 'character-fallback';
  const base = new THREE.Color(FALLBACK_COLORS[cls] || 0x777777);
  const mat = fallbackMaterial({ color: base, roughness: 0.8, metalness: cls === 'juggernaut' ? 0.4 : 0.1 }, lite);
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
  const heavy = cls === 'juggernaut' ? 1.12 : cls === 'raider' ? 1.04 : 1;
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
 * Build one fighter rig. `cls` and `weapon` follow shared/config.js.
 * Returns an object consumed by CharacterAnimator and PlayerView.
 */
export function buildFighter({ cls, weapon, color, csm, weaponMats, lite = false, fallbackOnly = false }) {
  const classId = CLASSES[cls] ? cls : 'duelist';
  const modelName = CLASS_MODEL[classId] || CLASS_MODEL.duelist;
  const weaponId = weapon || getClass(classId).weapon;
  const template = fallbackOnly ? null : templateCache.get(modelName);

  if (!template) {
    // buildFallback creates its own weapon mesh; do not build a second one here.
    const fb = buildFallback({ cls: classId, weapon: weaponId, weaponMats, color, lite });
    return makeRig({ ...fb, cls: classId, weapon: weaponId, clips: null, mixer: null });
  }

  const weaponGroup = buildWeaponMesh(weaponId, weaponMats);
  const model = cloneSkinned(template.scene);
  const tint = new THREE.Color(color || 0x888888).lerp(new THREE.Color(0xffffff), 0.25);
  const mats = prepMaterials(model, csm, lite, figureBounds(modelName));

  // Find bones by name. GLTFLoader strips dots from node names, so lookups accept both spellings.
  const nodes = {};
  model.traverse((o) => {
    nodes[o.name] = o;
    nodes[o.name.replace(/\./g, '')] = o;
  });
  const find = (name) => nodes[name] || nodes[name.replace(/\./g, '')] || null;

  // The vinish.dev knights face +Z natively, which matches the game's character forward.
  // holder (scaled, feet on y = 0) sits inside a roll pivot at the fighter's body centre,
  // so the dodge roll can tumble the whole fighter about its middle and keep it low.
  const fit = fitFor(modelName);
  const rollPivot = new THREE.Group();
  rollPivot.name = 'character-roll-pivot';
  rollPivot.position.y = ROLL_PIVOT_HEIGHT;
  const holder = new THREE.Group();
  holder.name = 'character-model';
  holder.scale.setScalar(fit.scale);
  holder.position.y = fit.y - ROLL_PIVOT_HEIGHT;
  holder.add(model);
  rollPivot.add(holder);

  const group = new THREE.Group();
  group.name = 'character';
  group.add(rollPivot);

  // Attach our weapon to the right hand bone. Weapons are authored along +Y with the
  // grip at the origin; the hand bone's rest +Y is up, so a small forward tilt makes the
  // blade sit at the ready instead of straight up.
  const handSlot = find('Hand_R') || find('handslot.r') || find('hand.r');
  if (handSlot) {
    weaponGroup.position.set(0, 0.01, 0);
    weaponGroup.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.35);
    handSlot.add(weaponGroup);
  } else {
    weaponGroup.position.set(-0.36, 1.02, 0.25);
    group.add(weaponGroup);
  }

  // Bone map used by the animator poses and the ragdoll. Names are the vinish rig's
  // (Hips, Spine, Chest, ...); the older names are kept as a fallback.
  const boneMap = {
    root: find('root') || find('Armature') || find('Hips'),
    pelvis: find('hips') || find('Hips'),
    spine: find('spine') || find('Spine'),
    chest: find('chest') || find('Chest'),
    neck: find('neck') || find('Neck') || find('chest') || find('Chest'),
    head: find('head') || find('Head'),
    upperArmL: find('upperarm.l') || find('UpperArm_L'),
    lowerArmL: find('lowerarm.l') || find('LowerArm_L'),
    handL: find('hand.l') || find('Hand_L'),
    upperArmR: find('upperarm.r') || find('UpperArm_R'),
    lowerArmR: find('lowerarm.r') || find('LowerArm_R'),
    handR: find('hand.r') || find('Hand_R'),
    upperLegL: find('upperleg.l') || find('UpperLeg_L'),
    lowerLegL: find('lowerleg.l') || find('LowerLeg_L'),
    footL: find('foot.l') || find('Foot_L'),
    upperLegR: find('upperleg.r') || find('UpperLeg_R'),
    lowerLegR: find('lowerleg.r') || find('LowerLeg_R'),
    footR: find('foot.r') || find('Foot_R'),
  };
  // Rest orientation of every mapped bone, so code poses can be cleared again.
  const restQuat = {};
  for (const [key, bone] of Object.entries(boneMap)) {
    if (bone) restQuat[key] = bone.quaternion.clone();
  }
  // Rest direction of each limb in the model's frame (from the bone to its child), so
  // the animator can aim a limb by naming the direction it should point in. The child
  // offset is in the parent bone's frame, so turn it by the parent's rest orientation.
  const dirTo = (aKey, bKey) => {
    const a = boneMap[aKey];
    const b = boneMap[bKey];
    if (!a || !b) return null;
    const d = b.position.clone().normalize();
    return restQuat[aKey] ? d.applyQuaternion(restQuat[aKey]) : d;
  };
  const restDir = {
    armR: dirTo('upperArmR', 'lowerArmR') || new THREE.Vector3(-0.64, -0.77, 0),
    elbowR: dirTo('lowerArmR', 'handR') || new THREE.Vector3(-0.64, -0.77, 0),
    armL: dirTo('upperArmL', 'lowerArmL') || new THREE.Vector3(0.64, -0.77, 0),
    elbowL: dirTo('lowerArmL', 'handL') || new THREE.Vector3(0.64, -0.77, 0),
    legR: dirTo('upperLegR', 'lowerLegR') || new THREE.Vector3(0, -1, 0),
    kneeR: dirTo('lowerLegR', 'footR') || new THREE.Vector3(0, -1, 0),
    legL: dirTo('upperLegL', 'lowerLegL') || new THREE.Vector3(0, -1, 0),
    kneeL: dirTo('lowerLegL', 'footL') || new THREE.Vector3(0, -1, 0),
  };
  restDir.handR = restDir.elbowR.clone();
  restDir.handL = restDir.elbowL.clone();
  // Rest direction of the weapon tip in the model's frame: the weapon is a child of
  // Hand_R (blade up, tipped 0.35 rad forward), turned by the hand's rest orientation.
  restDir.blade = new THREE.Vector3(0, Math.cos(0.35), Math.sin(0.35));
  if (restQuat.handR) restDir.blade.applyQuaternion(restQuat.handR);

  const clips = cleanClips(template);
  // Player colour armband on the left upper arm, so two fighters with the same class
  // are still easy to tell apart (the model textures keep their own palette).
  const ownedGeos = [];
  if (boneMap.upperArmL) addArmband(boneMap.upperArmL, { tint, lite, csm, mats, ownedGeos });

  const mixer = new THREE.AnimationMixer(model);

  return makeRig({
    group,
    weaponGroup,
    mats,
    bones: boneMap,
    restQuat,
    restDir,
    clips,
    mixer,
    mixerRoot: model,
    ownedGeos,
    rollPivot,
    rollHolder: holder,
    modelScale: fit.scale,
    cls: classId,
    weapon: weaponId,
    fallback: false,
  });
}

/** Clean animation clips: remove any root translation so locomotion stays in place
 *  (the game moves the character group itself). */
function cleanClips(template) {
  return template.animations.map((clip) => {
    const c = clip.clone();
    c.tracks = c.tracks.filter((t) => {
      const tn = t.name.split('.')[0];
      if (tn === 'root' && t.name.endsWith('.position')) return false;
      if (tn.endsWith('_Body') || tn.includes('Mannequin_')) return false;
      return true;
    });
    return c;
  });
}

/** Player colour armband on the left upper arm, wrapped around the arm bone. */
function addArmband(bone, { tint, lite, csm, mats, ownedGeos }) {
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
  // Point the ring along the upper arm (towards its child bone) and sit it mid-arm.
  const child = bone.children.find((c) => c.isBone);
  const dir = child ? child.position.clone().normalize() : new THREE.Vector3(0, -1, 0);
  const dist = child ? Math.min(0.13, child.position.length() * 0.55) : 0.1;
  const bandGeo = new THREE.TorusGeometry(0.064, 0.019, 8, 18);
  ownedGeos.push(bandGeo);
  const band = new THREE.Mesh(bandGeo, bandMat);
  band.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
  band.position.copy(dir).multiplyScalar(dist);
  band.castShadow = true;
  bone.add(band);
  mats.push(bandMat);
}

function flashRig(mats, v) {
  const f = Math.max(0, Math.min(2, v || 0));
  for (const m of mats) {
    if (!m.emissive) continue;
    const b = m.userData.baseEmissive;
    if (b) m.emissive.setRGB(b.r + 1.15 * f, b.g + 0.36 * f, b.b + 0.14 * f);
    else m.emissive.setRGB(1.15 * f, 0.36 * f, 0.14 * f);
  }
}

function disposeRig(rig, base) {
  rig.group.parent?.remove(rig.group);
  // Free the animation rig: stop every action and drop the cached clips and root.
  if (base.mixer) {
    base.mixer.stopAllAction();
    if (base.mixerRoot) base.mixer.uncacheRoot(base.mixerRoot);
    rig.mixer = null;
    rig.clips = null;
  }
  // Per-fighter geometries (armband) and the held weapon built for this fighter.
  for (const g of base.ownedGeos || []) g.dispose?.();
  if (base.weaponGroup) {
    base.weaponGroup.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry?.dispose?.();
      const m = o.material;
      if (m && m.userData && m.userData.owned) m.dispose?.();
    });
  }
  // Materials: cloned model materials + band material. Shared textures stay.
  for (const m of base.mats) m.dispose?.();
}

function makeRig(base) {
  const rig = {
    group: base.group,
    weaponGroup: base.weaponGroup,
    mats: base.mats,
    bones: base.bones || {},
    restQuat: base.restQuat || {},
    restDir: base.restDir || {},
    cls: base.cls,
    armor: base.cls, // kept as an alias for older call sites
    weaponId: base.weapon,
    clips: base.clips,
    mixer: base.mixer,
    fallback: !!base.fallback,
    fallbackArms: base.fallbackArms || null,
    // Roll rig: pivot at body centre, holder scaled to fit, plus the fit scale.
    rollPivot: base.rollPivot || null,
    rollHolder: base.rollHolder || null,
    rollPivotBaseY: base.rollPivot ? base.rollPivot.position.y : 0,
    modelScale: base.modelScale || 1,
    setFlash(v) {
      flashRig(base.mats, v);
    },
    setFace() {},
    setSkeletonVisible(visible) {
      // Used by older code paths; the model itself is toggled with group.visible.
      rig.group.visible = visible;
    },
    dispose() {
      disposeRig(rig, base);
    },
  };
  return rig;
}
