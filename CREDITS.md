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

## Music and sound effects

All music and sound effects are real recordings, released under Creative Commons Zero
(CC0 1.0), taken from OpenGameArt.org. Each file is used unedited apart from the
looping playback and small random pitch changes at runtime.

| In-game file | Sound | Original file | Author | Source | Licence |
| --- | --- | --- | --- | --- | --- |
| `music/battle-loop.ogg` | Background battle music loop (92 s) | `cynicbattleloop_0.ogg` | Ferk (loop edit); original "Battle Theme A" by Alex Smith (cynicmusic) | https://opengameart.org/content/cynic-battle-loop | CC0 1.0 |
| `sfx/swing-1..4.ogg` | Weapon swing (attack wind-up) | `sword.1..4.ogg` | StarNinjas | https://opengameart.org/content/20-sword-sound-effects-attacks-and-clashes | CC0 1.0 |
| `sfx/hit-1..4.ogg` | Blade hit, block, guard break and parry | `sword_clash.1..4.ogg` | StarNinjas | https://opengameart.org/content/20-sword-sound-effects-attacks-and-clashes | CC0 1.0 |
| `sfx/step-1..4.ogg` | Armoured footsteps | `step_metal.ogg`, `step_metal (2..4).ogg` | HaelDB | https://opengameart.org/content/footsteps-leather-cloth-armor | CC0 1.0 (also offered as OGA-BY 3.0) |
| `sfx/dodge-1..2.wav` | Dodge whoosh | `swish-3.wav`, `swish-7.wav` | artisticdude | https://opengameart.org/content/swishes-sound-pack | CC0 1.0 |
| `ui/click.ogg`, `ui/confirm.ogg` | Menu button click, round-start chime | `click_001.ogg`, `confirmation_001.ogg` | Kenney | https://opengameart.org/content/interface-sounds (also https://kenney.nl/assets/interface-sounds) | CC0 1.0 |

Download URLs and SHA-256 hashes are pinned in `scripts/fetch-audio.mjs`:

- Music: `https://opengameart.org/sites/default/files/cynicbattleloop_0.ogg`
- Sword swings: `https://opengameart.org/sites/default/files/sword_-_starninjas_1.zip`
- Sword clashes: `https://opengameart.org/sites/default/files/sword_clash_-_starninjas_0.zip`
- Footsteps: `https://opengameart.org/sites/default/files/footsteps.zip`
- Swishes: `https://opengameart.org/sites/default/files/swishes.zip`
- Interface sounds: `https://opengameart.org/sites/default/files/kenney_interfaceSounds.zip`

The Kenney licence text is saved at
`public/audio/licenses/kenney-interface-sounds-LICENSE.txt` by the fetch script.

### How the audio is shipped

Audio files are not committed to the repository. The build script
`scripts/fetch-audio.mjs` (run by `npm run build` through `prebuild`) downloads them
into `public/audio/` and verifies each archive and file hash. If a download fails, the
build still passes and the game runs without that sound. Browsers block autoplay, so
the music and effects start on the first click, tap or key press. A sound button in
the top-right corner (and the saved `ashfall.audio.muted` preference) controls mute.

## Weapons, arena, textures and effects

All weapon meshes, the arena, procedural textures, shaders, particles and the UI are
built in code in this repository and have no outside asset sources.

## Libraries

- three.js (MIT) - 3D renderer, GLTFLoader, post-processing
- cannon-es (MIT) - physics
- express (MIT), ws (MIT) - game server and WebSocket transport
- vite (MIT) - build tool
