# Credits and licences

## Fighter models

Each of the four fighter classes has its own rigged 3D knight model from the free
**Knights** pack by vinish.dev. All four share one 18-bone humanoid skeleton (root,
hips, spine, chest, neck, head, arms, hands, legs, feet) and each file carries its own
Idle, Walk and Run clips. No model is AI-made and no model is a rip. The pack is CC BY 4.0,
so the credit lines below are required and are also shown on the game's start screen.

| Class | Model file | Model | Author | Licence |
| --- | --- | --- | --- | --- |
| Duelist (sword) | `plate-armour-knight.glb` | Plate Armour Knight | vinish.dev | CC BY 4.0 |
| Raider (axe) | `chain-mail-knight.glb` | Chain Mail Knight | vinish.dev | CC BY 4.0 |
| Warden (spear) | `great-helm-knight.glb` | Great Helm Knight | vinish.dev | CC BY 4.0 |
| Juggernaut (hammer) | `black-knight.glb` | Black Knight | vinish.dev | CC BY 4.0 |

Credit line: "Plate Armour Knight", "Chain Mail Knight", "Great Helm Knight" and
"Black Knight" by vinish.dev (https://vinish.dev/free-3d-models/), CC BY 4.0.

### Source

- **Pack: Knights** — https://vinish.dev/free-3d-models/knights
  - Author: vinish.dev (https://vinish.dev)
  - Files: https://vinish-models.pages.dev/knights/plate-armour-knight.glb (2,633,904 bytes),
    `chain-mail-knight.glb` (2,362,112 bytes), `great-helm-knight.glb` (3,081,388 bytes),
    `black-knight.glb` (3,442,636 bytes). No login is needed to download.
  - Licence: Creative Commons Attribution 4.0 International (CC BY 4.0),
    https://creativecommons.org/licenses/by/4.0/. Free for personal and commercial use;
    credit is required and changes must be noted.
  - Changes made by this game: each knight is scaled to fit the game's hitboxes; a
    coloured armband mesh is added to the left upper arm; the game's own sword, axe,
    spear and hammer meshes are attached to the right hand bone; the arms, spine and
    legs are posed in code for attacks, blocks, parries, hit reactions, stun and the
    roll tuck. The Idle, Walk and Run clips are played as shipped.
  - Licence text: `public/models/VINISH-LICENSE.txt`.

### Clips and animations

- Per-model clips used: `Idle`, `Walk`, `Run`.
- Code poses (`src/character/animator.js`): light and heavy swings for sword, axe,
  hammer and spear, guard pose for blocking, parry push, hit reaction, stun and the
  roll tuck. The roll's forward tumble is turning the roll pivot in `playerView.js`.
- The old KayKit Adventurers 2.0 models and Character Animations 1.1 clips are no
  longer used or downloaded.

### How the models are shipped

The `.glb` files are binary and are not committed to the repository. The build script
`scripts/fetch-models.mjs` (run automatically by `npm run build` through `prebuild`)
downloads the four files into `public/models/`, checks each one by exact byte size and
SHA-256, writes `VINISH-LICENSE.txt`, and removes any old KayKit files. If a download
fails or a file is missing, the game uses a simple built-in stand-in fighter so it
still runs.

## Music and sound effects

