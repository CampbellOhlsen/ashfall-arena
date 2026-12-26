// Character factory. Fighters are real rigged GLB models (KayKit Adventurers, CC0)
// loaded once in models.js and cloned per player. If a model cannot be loaded, the
// factory returns a simple stand-in fighter so the game still runs.
import { preloadCharacterModels, buildFighter } from './models.js';

export function createCharacterFactory({ csm = null, weaponMats = null, lite = false } = {}) {
  return {
    /** Load all fighter models. Safe to call more than once. */
    preload() {
      return preloadCharacterModels();
    },
    /** Build one fighter rig: { group, weaponGroup, mats, bones, clips, mixer, ... } */
    build({ armor = 'vanguard', weapon = 'sword', color = 0, fallbackOnly = false } = {}) {
      return buildFighter({ armor, weapon, color, csm, weaponMats, lite, fallbackOnly });
    },
  };
}
