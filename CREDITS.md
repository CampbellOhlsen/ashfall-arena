# Credits and licences

## Fighter models and animations

The three fighter characters are real rigged 3D models with built-in animation clips.
All three come from one pack, so they share the same low-poly style, skeleton and
animation set.

| Game armor set | Model file | Character |
| --- | --- | --- |
| Vanguard (light) | `Rogue.glb` | Rogue |
| Sentinel (medium) | `Barbarian.glb` | Barbarian |
| Ironclad (heavy) | `Knight.glb` | Knight |

- **Pack:** KayKit - Character Pack : Adventurers (v1.0)
- **Author:** Kay Lousberg (https://www.kaylousberg.com)
- **Source:** https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0
  (also published at https://kaylousberg.itch.io/kaykit-adventurers)
- **Licence:** Creative Commons Zero 1.0 Universal (CC0 1.0), public domain.
  Free for personal and commercial use. No attribution required (credit is given here
  as a courtesy). Licence text kept at `public/models/KAYKIT-LICENSE.txt`.
- **Files used:** `Knight.glb`, `Barbarian.glb`, `Rogue.glb`, taken from
  `addons/kaykit_character_pack_adventures/Characters/gltf/` at commit
  `672074b73ba276876a19e8816ecdc5241817ab47`.

### Animations used (from the same pack)

`Idle`, `Walking_A`, `Walking_Backwards`, `Running_A`, `Running_Strafe_Left`,
`Running_Strafe_Right`, `1H_Melee_Attack_Chop`, `1H_Melee_Attack_Slice_Diagonal`,
`1H_Melee_Attack_Slice_Horizontal`, `1H_Melee_Attack_Stab`, `2H_Melee_Attack_Chop`,
`2H_Melee_Attack_Slice`, `2H_Melee_Attack_Stab`, `Blocking`, `Block_Hit`, `Hit_A`,
`Hit_B`, `Dodge_Forward`, `Dodge_Backward`, `Dodge_Left`, `Dodge_Right`, `Death_A`.

### How the models are shipped

The `.glb` files are binary and are not committed to the repository. The build script
`scripts/fetch-models.mjs` (run automatically by `npm run build` through `prebuild`)
downloads the three files from the pinned source above into `public/models/`. If a
download fails or a file is missing, the game uses a simple built-in stand-in fighter
so it still runs.

## Weapons, arena, textures and effects

All weapon meshes, the arena, procedural textures, shaders, particles and the UI are
built in code in this repository and have no outside asset sources.

## Libraries

- three.js (MIT) - 3D renderer, GLTFLoader, post-processing
- cannon-es (MIT) - physics
- express (MIT), ws (MIT) - game server and WebSocket transport
- vite (MIT) - build tool
