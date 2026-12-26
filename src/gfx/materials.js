// Material builder helpers. All lit materials go through here so CSM shadows
// and the damage-flash shader graph are wired the same way everywhere.
import * as THREE from 'three';
import { buildDamageFlashGraph } from './shaderGraph.js';

export function createLitMaterial(params, csm = null, { flash = false } = {}) {
  const mat = new THREE.MeshStandardMaterial(params);
  if (csm) {
    csm.setupMaterial(mat);
    if (flash) attachFlash(mat);
  } else if (flash) {
    attachFlash(mat);
  }
  return mat;
}

/**
 * Injects the damage-flash graph into a MeshStandardMaterial.
 * Must run AFTER csm.setupMaterial so the CSM onBeforeCompile hook is preserved.
 */
export function attachFlash(mat, color = 0xff5a24) {
  const graph = buildDamageFlashGraph({ color });
  const flashUniform = { value: 0 };
  const colorUniform = { value: new THREE.Color(color) };
  const base = mat.onBeforeCompile;
  mat.onBeforeCompile = function (shader, renderer) {
    if (typeof base === 'function') base.call(this, shader, renderer);
    shader.uniforms.uFlash = flashUniform;
    shader.uniforms.uFlashColor = colorUniform;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uFlash;\nuniform vec3 uFlashColor;`)
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>\n totalEmissiveRadiance += ${graph.expr};`,
      );
  };
  // Give the patched program its own cache key so it does not collide with the unpatched material.
  const baseKey = mat.customProgramCacheKey ? mat.customProgramCacheKey.bind(mat) : () => '';
  mat.customProgramCacheKey = () => baseKey() + '|flash-graph-v1';
  mat.userData.flashUniform = flashUniform;
  mat.userData.flashColorUniform = colorUniform;
  mat.userData.flashGraph = graph.node;
  return mat;
}

export function setFlash(mat, value) {
  const u = mat.userData && mat.userData.flashUniform;
  if (u) u.value = value;
}

/** Make sure the material compiles independently from other clones. */
export function cloneMat(mat) {
  const m = mat.clone();
  m.onBeforeCompile = mat.onBeforeCompile;
  m.customProgramCacheKey = mat.customProgramCacheKey;
  m.userData = { ...mat.userData };
  return m;
}
