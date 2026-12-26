// Material builder helpers. All lit materials go through here so shadow setup is
// wired the same way everywhere.
//
// High tier: MeshStandardMaterial (PBR, environment map, roughness/metalness).
// Low tier ("lite"): MeshLambertMaterial with the same colour and normal maps.
// It drops the environment lookup and the PBR maths, which is the largest
// per-pixel saving on weak GPUs and phones. The look stays close: textures,
// normal detail, vertex colours, fog and CSM shadows are all kept.
import * as THREE from 'three';

function makeLite(params) {
  const p = { ...params };
  delete p.roughnessMap;
  delete p.roughness;
  delete p.metalnessMap;
  delete p.metalness;
  delete p.envMapIntensity;
  delete p.aoMap;
  return new THREE.MeshLambertMaterial(p);
}

export function createLitMaterial(params, csm = null, { lite = false } = {}) {
  const mat = lite ? makeLite(params) : new THREE.MeshStandardMaterial(params);
  if (csm) csm.setupMaterial(mat);
  return mat;
}
