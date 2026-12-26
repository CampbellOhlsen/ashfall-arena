// Downloads the KayKit Adventurers fighter models (CC0 1.0, Kay Lousberg) into
// public/models/ before the Vite build. The GLB files are binary and are kept out of
// the repository; see CREDITS.md for the source, author and licence.
// A missing model is not fatal: the game falls back to a simple stand-in fighter.
import { createWriteStream } from 'node:fs';
import { mkdir, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'public', 'models');
// Pinned to the pack's v1.0 snapshot on GitHub.
const COMMIT = '672074b73ba276876a19e8816ecdc5241817ab47';
const BASE = `https://raw.githubusercontent.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0/${COMMIT}/addons/kaykit_character_pack_adventures/Characters/gltf`;

// name -> expected size in bytes (used to detect a cut-off download)
const FILES = {
  'Knight.glb': 3659532,
  'Barbarian.glb': 3613268,
  'Rogue.glb': 3616284,
};

async function existsWithSize(path, size) {
  try {
    const st = await stat(path);
    return st.size === size;
  } catch {
    return false;
  }
}

async function fetchOne(name, size) {
  const dest = join(OUT_DIR, name);
  if (await existsWithSize(dest, size)) {
    console.log(`[models] ${name} already present`);
    return true;
  }
  const url = `${BASE}/${name}`;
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
for (const [name, size] of Object.entries(FILES)) {
  if (await fetchOne(name, size)) ok++;
}
console.log(`[models] ${ok}/${Object.keys(FILES).length} fighter models ready`);
