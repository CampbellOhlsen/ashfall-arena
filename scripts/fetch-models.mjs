// Downloads the vinish.dev knight fighter models (Knights pack, CC BY 4.0, vinish.dev)
// into public/models/ before the Vite build. The GLB files are binary and are kept
// out of the repository; see CREDITS.md for the source, author and licence.
// A missing model is not fatal: the game falls back to a simple stand-in fighter.
//
// Source: https://vinish.dev/free-3d-models/knights (files served from
// https://vinish-models.pages.dev/knights/). A file already on disk is accepted when
// its byte size matches; each download is checked by exact byte size and SHA-256. The
// old KayKit files are removed so the build only ships the knights.
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'public', 'models');
const BASE = 'https://vinish-models.pages.dev/knights';
const PACK_URL = 'https://vinish.dev/free-3d-models/knights';

// name -> { url, size, sha256 } (size and hash detect a cut-off or changed download)
const FILES = {
  'plate-armour-knight.glb': {
    url: `${BASE}/plate-armour-knight.glb`,
    size: 2633904,
    sha256: 'd16b0bcffe9eff4967425675bb9b685f18e494b7b668b3e276a32312edd34881',
  },
  'chain-mail-knight.glb': {
    url: `${BASE}/chain-mail-knight.glb`,
    size: 2362112,
    sha256: 'b2537438cbef3fb1a4578144f9bdf1c2341eab683ae0885e768cd78aed70a77b',
  },
  'great-helm-knight.glb': {
    url: `${BASE}/great-helm-knight.glb`,
    size: 3081388,
    sha256: 'c8ccd238eb4078232b74faef8abf63f87c0fb84e9f046134be7e5751f1c236f5',
  },
  'black-knight.glb': {
    url: `${BASE}/black-knight.glb`,
    size: 3442636,
    sha256: '13f48ff3acd08e7094d67d166dcce4bd156b764594d5cb62c739e537adc3c8fe',
  },
};

// Files from the earlier KayKit fighter set: removed if an old build left them behind.
const STALE = [
  'Rogue.glb', 'Barbarian.glb', 'Rogue_Hooded.glb', 'Knight.glb',
  'Rig_Medium_General.glb', 'Rig_Medium_MovementBasic.glb',
  'Rig_Medium_MovementAdvanced.glb', 'Rig_Medium_CombatMelee.glb',
];

const LICENSE_TEXT = `"Knights" fighter models by vinish.dev — CC BY 4.0

Models used in this game:
"Plate Armour Knight" by vinish.dev (https://vinish.dev/free-3d-models/), CC BY 4.0
"Chain Mail Knight" by vinish.dev (https://vinish.dev/free-3d-models/), CC BY 4.0
"Great Helm Knight" by vinish.dev (https://vinish.dev/free-3d-models/), CC BY 4.0
"Black Knight" by vinish.dev (https://vinish.dev/free-3d-models/), CC BY 4.0

Pack: ${PACK_URL}
Licence: Creative Commons Attribution 4.0 International (CC BY 4.0)
         https://creativecommons.org/licenses/by/4.0/
Changes: the game scales each knight to fit its hitboxes, adds a coloured armband, and
poses the arms and spine in code for attacks, blocks, hit reactions and the roll.
The Idle, Walk and Run clips come with each model and are played by the game.
`;

async function sha256Of(path) {
  const buf = await readFile(path);
  return createHash('sha256').update(buf).digest('hex');
}

async function existsWithSize(path, size) {
  try {
    const st = await stat(path);
    return st.size === size;
  } catch {
    return false;
  }
}

async function fetchOne(name, { url, size, sha256 }) {
  const dest = join(OUT_DIR, name);
  if (await existsWithSize(dest, size)) {
    console.log(`[models] ${name} already present`);
    return true;
  }
  console.log(`[models] downloading ${name}`);
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(90000) });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
    const st = await stat(dest);
    if (st.size !== size) throw new Error(`size mismatch: got ${st.size}, expected ${size}`);
    const hash = await sha256Of(dest);
    if (hash !== sha256) throw new Error(`hash mismatch: got ${hash}`);
    return true;
  } catch (err) {
    await unlink(dest).catch(() => {});
    console.warn(`[models] could not download ${name} (${err.message}); the game will use its fallback fighter for this model`);
    return false;
  }
}

await mkdir(OUT_DIR, { recursive: true });
for (const name of STALE) await unlink(join(OUT_DIR, name)).catch(() => {});
await unlink(join(OUT_DIR, 'KAYKIT-LICENSE.txt')).catch(() => {});
let ok = 0;
for (const [name, info] of Object.entries(FILES)) {
  if (await fetchOne(name, info)) ok++;
}
await writeFile(join(OUT_DIR, 'VINISH-LICENSE.txt'), LICENSE_TEXT);
console.log(`[models] ${ok}/${Object.keys(FILES).length} knight models ready`);
