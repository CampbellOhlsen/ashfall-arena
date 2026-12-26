// Post-processing chain: HDR bloom, cinematic DOF + motion blur, FXAA, ACES tone mapping.
// The low tier renders the scene directly (ACES tone mapping still runs in the material
// shaders) and skips the extra full-screen passes, which is much faster on weak GPUs.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { AfterimagePass } from 'three/addons/postprocessing/AfterimagePass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';

export function createPostFX(renderer, scene, camera, { tier = 'high' } = {}) {
  if (tier === 'low') {
    return {
      direct: true,
      composer: null,
      bloomPass: null,
      bokehPass: null,
      afterimagePass: null,
      renderPass: null,
      fxaaPass: null,
      cinematic: false,
      setCinematic() {},
      setFocus() {},
      setBloom() {},
      render() {
        renderer.render(scene, camera);
      },
      setSize() {},
    };
  }

  const size = renderer.getSize(new THREE.Vector2());
  const pixelRatio = renderer.getPixelRatio();

  const composer = new EffectComposer(renderer);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(size.x, size.y);

  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(size.x * pixelRatio, size.y * pixelRatio),
    0.62,
    0.55,
    0.84,
  );
  composer.addPass(bloomPass);

  // Depth of field, only enabled in cinematic mode.
  const bokehPass = new BokehPass(scene, camera, {
    focus: 10,
    aperture: 0.00016,
    maxblur: 0.008,
  });
  bokehPass.enabled = false;
  composer.addPass(bokehPass);

  // Feedback motion blur, only enabled in cinematic mode.
  const afterimagePass = new AfterimagePass(0.7);
  afterimagePass.enabled = false;
  composer.addPass(afterimagePass);

  // Tone mapping / colour space happen here; FXAA runs on the sRGB image afterwards.
  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  const fxaaPass = new FXAAPass();
  composer.addPass(fxaaPass);

  const state = {
    cinematic: false,
    width: size.x,
    height: size.y,
    pixelRatio,
  };

  function applyCinematic() {
    bokehPass.enabled = state.cinematic;
    afterimagePass.enabled = state.cinematic;
  }

  return {
    direct: false,
    composer,
    bloomPass,
    bokehPass,
    afterimagePass,
    renderPass,
    fxaaPass,
    get cinematic() {
      return state.cinematic;
    },
    setCinematic(on) {
      if (state.cinematic === on) return;
      state.cinematic = on;
      applyCinematic();
      if (on) {
        // Avoid ghosting old frames when motion blur wakes up.
        afterimagePass.uniforms.damp.value = 0.0;
        afterimagePass._needsReset = true;
      }
    },
    setFocus(distance) {
      bokehPass.uniforms.focus.value = distance;
    },
    setBloom(strength) {
      bloomPass.strength = strength;
    },
    render(dt) {
      if (state.cinematic) {
        // Ramp damp up from zero on the first frames after enabling.
        const u = afterimagePass.uniforms.damp;
        if (u.value < 0.68) u.value = Math.min(0.68, u.value + dt * 2.2);
      }
      composer.render(dt);
    },
    setSize(width, height, nextPixelRatio) {
      state.width = width;
      state.height = height;
      state.pixelRatio = nextPixelRatio;
      composer.setPixelRatio(nextPixelRatio);
      composer.setSize(width, height);
    },
  };
}
