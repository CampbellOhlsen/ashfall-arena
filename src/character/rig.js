// Character factory. Fighters are real rigged GLB models (vinish.dev Knights pack,
// CC BY 4.0, see CREDITS.md) loaded once in models.js and cloned per player. If a
// model cannot be loaded, the factory returns a simple stand-in fighter so the game
// still runs.
import { preloadCharacterModels, buildFighter } from './models.js';

export function createCharacterFactory({ csm = null, weaponMats = null, lite = false } = {}) {
  return {
    /** Load all fighter models and animation clips. Safe to call more than once. */
    preload() {
      return preloadCharacterModels();
    },
    /** Build one fighter rig: { group, weaponGroup, mats, bones, clips, mixer, ... } */
    build({ cls = 'duelist', weapon = null, color = 0, fallbackOnly = false } = {}) {
      return buildFighter({ cls, weapon, color, csm, weaponMats, lite, fallbackOnly });
    },
  };
}
