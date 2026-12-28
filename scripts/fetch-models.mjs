// Downloads the KayKit fighter models and animation clips (CC0 1.0, Kay Lousberg)
// into public/models/ before the Vite build. The GLB files are binary and are kept
// out of the repository; see CREDITS.md for the source, author and licence.
// A missing model is not fatal: the game falls back to a simple stand-in fighter.
//
// Source: KayKit Adventurers 2.0 + KayKit Character Animations 1.1, from the
// Complete KayKit Collection v6 (CC0), pinned to one commit of the public mirror
// below and checked by exact file size.
import { createWriteStream } from 'node:fs';
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'public', 'models');
const COMMIT = 'af08a62d3669370ec4636ae6314b38cdcd5dd759';
const REPO = 'GeorgeQLe/assets-kaykit-3d-characters';
const BASE = `https://raw.githubusercontent.com/${REPO}/${COMMIT}`;
const ADVENTURERS = `${BASE}/assets/kaykit/adventurers-2.0/Characters/gltf`;
const ANIMS = `${BASE}/assets/kaykit/character-animations-1.1/Animations/gltf/Rig_Medium`;
const LICENSE_URL = `${BASE}/LICENSES/KayKit-CC0-License.txt`;

// name -> { url, size } in bytes (size detects a cut-off download)
const FILES = {
  // Class models (KayKit Adventurers 2.0, free tier)
  'Rogue.glb': { url: `${ADVENTURERS}/Rogue.glb`, size: 409188 },
  'Barbarian.glb': { url: `${ADVENTURERS}/Barbarian.glb`, size: 386648 },
  'Rogue_Hooded.glb': { url: `${ADVENTURERS}/Rogue_Hooded.glb`, size: 381432 },
  'Knight.glb': { url: `${ADVENTURERS}/Knight.glb`, size: 341688 },
  // Shared animation clips (KayKit Character Animations 1.1, Rig_Medium)
  'Rig_Medium_General.glb': { url: `${ANIMS}/Rig_Medium_General.glb`, size: 828240 },
  'Rig_Medium_MovementBasic.glb': { url: `${ANIMS}/Rig_Medium_MovementBasic.glb`, size: 689624 },
  'Rig_Medium_MovementAdvanced.glb': { url: `${ANIMS}/Rig_Medium_MovementAdvanced.glb`, size: 719628 },
  'Rig_Medium_CombatMelee.glb': { url: `${ANIMS}/Rig_Medium_CombatMelee.glb`, size: 999416 },
};

async function existsWithSize(path, size) {
  try {
    const st = await stat(path);
    return st.size === size;
  } catch {
    return false;
  }
}

async function fetchOne(name, { url, size }) {
  const dest = join(OUT_DIR, name);
  if (await existsWithSize(dest, size)) {
    console.log(`[models] ${name} already present`);
    return true;
  }
  console.log(`[models] downloading ${name}`);
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
    const st = await stat(dest);
    if (st.size !== size) throw new Error(`size mismatch: got ${st.size}, expected ${size}`);
    return true;
  } catch (err) {
    await unlink(dest).catch(() => {});
    console.warn(`[models] could not download ${name} (${err.message}); the game will use its fallback fighter for this model`);
    return false;
  }
}

await mkdir(OUT_DIR, { recursive: true });
let ok = 0;
for (const [name, info] of Object.entries(FILES)) {
  if (await fetchOne(name, info)) ok++;
}
try {
  const res = await fetch(LICENSE_URL, { signal: AbortSignal.timeout(30000) });
  if (res.ok) await writeFile(join(OUT_DIR, 'KAYKIT-LICENSE.txt'), await res.text());
} catch {
  /* the licence text is already kept in the repository copy of public/models */
}
console.log(`[models] ${ok}/${Object.keys(FILES).length} model files ready`);
