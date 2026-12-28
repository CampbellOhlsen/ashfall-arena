# Credits and licences

## Fighter models and animations

Each of the four fighter classes has its own real rigged 3D warrior model. All four
models come from the free edition of KayKit Adventurers 2.0, and all animation clips
come from KayKit Character Animations 1.1. Both packs are by Kay Lousberg and use the
same Rig_Medium skeleton, so the four fighters share one style, scale and animation set.
No model is AI-made and no model is a rip.

| Class | Model file | Character | Author | Licence |
| --- | --- | --- | --- | --- |
| Duelist | `Rogue.glb` | Rogue | Kay Lousberg (KayKit) | CC0 1.0 |
| Raider | `Barbarian.glb` | Barbarian | Kay Lousberg (KayKit) | CC0 1.0 |
| Warden | `Rogue_Hooded.glb` | Rogue (hooded) | Kay Lousberg (KayKit) | CC0 1.0 |
| Juggernaut | `Knight.glb` | Knight | Kay Lousberg (KayKit) | CC0 1.0 |

### Source packs

- **Character models: KayKit - Character Pack : Adventurers 2.0 (free edition)**
  - Author: Kay Lousberg (https://www.kaylousberg.com)
  - Source: https://kaylousberg.itch.io/kaykit-adventurers
    (pack page: https://kaylousberg.com/game-assets/characters-adventurers)
  - Licence: Creative Commons Zero 1.0 Universal (CC0 1.0). Free for personal and
    commercial use. The author asks that unmodified copies are not resold or claimed
    as your own. Credit is given here.
  - Files used: `Rogue.glb`, `Barbarian.glb`, `Rogue_Hooded.glb`, `Knight.glb`
- **Animations: KayKit - Character Animations 1.1 (Rig_Medium, free edition)**
  - Author: Kay Lousberg (https://www.kaylousberg.com)
  - Source: https://kaylousberg.itch.io/kaykit-character-animations
  - Licence: Creative Commons Zero 1.0 Universal (CC0 1.0).
  - Files used: `Rig_Medium_General.glb`, `Rig_Medium_MovementBasic.glb`,
    `Rig_Medium_MovementAdvanced.glb`, `Rig_Medium_CombatMelee.glb`
- **Download mirror (both packs):** https://github.com/GeorgeQLe/assets-kaykit-3d-characters
  (The Complete KayKit Collection v6, licence CC0-1.0, sourced from Kay Lousberg.
  Downloaded from commit `af08a62d3669370ec4636ae6314b38cdcd5dd759`, paths
  `assets/kaykit/adventurers-2.0/Characters/gltf/` and
  `assets/kaykit/character-animations-1.1/Animations/gltf/Rig_Medium/`.)
- **Licence text:** `public/models/KAYKIT-LICENSE.txt` (CC0 deed and collection notice,
  https://creativecommons.org/publicdomain/zero/1.0/).

### Animations used (from KayKit Character Animations 1.1)

`Idle_A`, `Walking_A`, `Walking_Backwards`, `Running_A`, `Running_Strafe_Left`,
`Running_Strafe_Right`, `Melee_1H_Attack_Chop`, `Melee_1H_Attack_Slice_Diagonal`,
`Melee_1H_Attack_Slice_Horizontal`, `Melee_1H_Attack_Stab`, `Melee_2H_Attack_Chop`,
`Melee_2H_Attack_Slice`, `Melee_2H_Attack_Stab`, `Melee_Blocking`, `Melee_Block_Hit`,
`Hit_A`, `Hit_B`, `Dodge_Forward`, `Dodge_Backward`, `Dodge_Left`, `Dodge_Right`,
`Death_A`.

### How the models are shipped

The `.glb` files are binary and are not committed to the repository. The build script
`scripts/fetch-models.mjs` (run automatically by `npm run build` through `prebuild`)
downloads the eight files from the pinned mirror commit above into `public/models/`
and checks each file size. If a download fails or a file is missing, the game uses a
simple built-in stand-in fighter so it still runs.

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

All held weapon meshes, the arena, procedural textures, shaders, particles and the UI
are built in code in this repository and have no outside asset sources.

## Libraries

- three.js (MIT) - 3D renderer, GLTFLoader, post-processing
- cannon-es (MIT) - physics
- express (MIT), ws (MIT) - game server and WebSocket transport
- vite (MIT) - build tool
