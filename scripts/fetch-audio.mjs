// Downloads the CC0 music and sound effects (see CREDITS.md) into public/audio/
// before the Vite build. The audio files are kept out of the repository; the
// sources and SHA-256 hashes below pin the exact bytes. A failed download is not
// fatal: the game runs without that sound and logs one warning.
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'public', 'audio');

const OGA = 'https://opengameart.org/sites/default/files/';

// Single files: url -> output path + sha256 of the file itself.
const DIRECT = [
  {
    url: `${OGA}cynicbattleloop_0.ogg`,
    out: 'music/battle-loop.ogg',
    sha256: '39195451e23c929dce5bed687b0d78454c32eb574b06713ea3d079b6b37b6a86',
  },
];

// Zip archives: archive sha256 + the entries we take out of each one.
const ARCHIVES = [
  {
    url: `${OGA}sword_-_starninjas_1.zip`,
    sha256: '87a1fe1cfeee5f282fe06a7a9c25ab9ebf24b7674fe19171b7f2762dffb628c1',
    entries: {
      'sword - StarNinjas/sword.1.ogg': { out: 'sfx/swing-1.ogg', sha256: '4a3e80705619cbd7500682ab51004011ddf67e14ccf1818ceb9e5b539fe42b75' },
      'sword - StarNinjas/sword.2.ogg': { out: 'sfx/swing-2.ogg', sha256: 'e74221f6cec0acaa7c19095618c683c3cdc1741f02193b61cb28a2ec56cbfce2' },
      'sword - StarNinjas/sword.3.ogg': { out: 'sfx/swing-3.ogg', sha256: 'ce09eb2987531d1323415065d7811a9cf0ea8639766d9fa77655d602e7e14989' },
      'sword - StarNinjas/sword.4.ogg': { out: 'sfx/swing-4.ogg', sha256: '320aa8a77d35f9354c3d7e03a53e987ae67b0c5721f0dd2680100c5e6b5e4cc4' },
    },
  },
  {
    url: `${OGA}sword_clash_-_starninjas_0.zip`,
    sha256: 'f363c80ea1627548d336370750651b0d2d092978148ecfb3642717c2efb54b6b',
    entries: {
      'sword_clash.1.ogg': { out: 'sfx/hit-1.ogg', sha256: '5c5e78e466ba78fe2414f2b7a2a6eb674822ccfc8a8bc9fda32be22f5dde5e69' },
      'sword_clash.2.ogg': { out: 'sfx/hit-2.ogg', sha256: 'e09f222b70d53f2967514d076e2ae50c21526ac640fe4919965f964af043da1a' },
      'sword_clash.3.ogg': { out: 'sfx/hit-3.ogg', sha256: '6c588bc79b7e4fe202e3b65fa849954d684d2d2342f6ad04813540854c421663' },
      'sword_clash.4.ogg': { out: 'sfx/hit-4.ogg', sha256: '4c2c962f8703882b8a6f863c1f5a35c6ae518d0281755fac9a13e63a73b86fa5' },
    },
  },
  {
    url: `${OGA}footsteps.zip`,
    sha256: '94b5155d119d9378315c2b4457c00098d78a36f2a2c436d5145687d1d3bad257',
    entries: {
      'footsteps/step_metal.ogg': { out: 'sfx/step-1.ogg', sha256: '74fb327096d53e30caf5954df38bc6666bb20679a62438ed014b1beeb67dd251' },
      'footsteps/step_metal (2).ogg': { out: 'sfx/step-2.ogg', sha256: '68afff8c71620628b0ebf894599de06bc3b80d87222d6cc85abec91fc3337b55' },
      'footsteps/step_metal (3).ogg': { out: 'sfx/step-3.ogg', sha256: 'f4b5d7d4a129d83a1efa1963510c40262e577ad797a0007e53000d9cdfb35ffc' },
      'footsteps/step_metal (4).ogg': { out: 'sfx/step-4.ogg', sha256: '25db2a8e024ab51cd23dc66ef881b7f0c2d898c081e6feb105693e1dd5e2817f' },
    },
  },
  {
    url: `${OGA}swishes.zip`,
    sha256: '7980215241b739a787dcf26f660ce510bb237900968789395a86911619795693',
    entries: {
      'swishes/swish-3.wav': { out: 'sfx/dodge-1.wav', sha256: '55b100e2c67fa43dad8510e31e85bbd51a68d5ce84a6e0259e21e19030083e24' },
      'swishes/swish-7.wav': { out: 'sfx/dodge-2.wav', sha256: 'e6de737a34de16afed094d6170d7679149022f149e0a8356d2f029b0e8f4a4d7' },
    },
  },
  {
    url: `${OGA}kenney_interfaceSounds.zip`,
    sha256: 'f2193d072726d6758a5f7871b2dcc54dcce0d5c35c6f0a62f92549b327c81232',
    entries: {
      'Audio/click_001.ogg': { out: 'ui/click.ogg', sha256: 'ccfb7fa0cccdd9faec0eb16033c732b1e308d139d80f799161495d58f7adcdb9' },
      'Audio/confirmation_001.ogg': { out: 'ui/confirm.ogg', sha256: '063564703b6094d70718a3e787a55cc9141611e4ecd6b6637f8828f79b4a8c3a' },
      'License.txt': { out: 'licenses/kenney-interface-sounds-LICENSE.txt', sha256: 'f7966c773bbed0eca6a9c75081c44a178b38eae112724dbb5fdfbd4192d118a9' },
    },
  },
];

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function existsWithHash(path, hash) {
  try {
    const buf = await readFile(path);
    return sha256(buf) === hash;
  } catch {
    return false;
  }
}

async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(90000) });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** List the entries of a zip buffer from its central directory. */
function zipEntries(buf) {
  let eocd = -1;
  const stop = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= stop; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip: end of central directory not found');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const map = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('zip: bad central header');
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    map.set(name, { method, compSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return map;
}

/** Read one entry out of a zip buffer (stored or deflated entries only). */
function zipRead(buf, entry) {
  const { method, compSize, localOff } = entry;
  if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error('zip: bad local header');
  const nameLen = buf.readUInt16LE(localOff + 26);
  const extraLen = buf.readUInt16LE(localOff + 28);
  const start = localOff + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + compSize);
  if (method === 0) return Buffer.from(data);
  if (method === 8) return inflateRawSync(data);
  throw new Error(`zip: unsupported compression method ${method}`);
}

async function writeOut(out, data) {
  const dest = join(OUT_DIR, out);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, data);
}

const total = DIRECT.length + ARCHIVES.reduce((n, a) => n + Object.keys(a.entries).length, 0);
let ok = 0;
let pending = 0;

async function handleDirect(item) {
  pending++;
  const dest = join(OUT_DIR, item.out);
  if (await existsWithHash(dest, item.sha256)) {
    ok++;
    pending--;
    return;
  }
  try {
    console.log(`[audio] downloading ${item.out}`);
    const data = await download(item.url);
    const got = sha256(data);
    if (got !== item.sha256) throw new Error(`sha256 mismatch: got ${got}`);
    await writeOut(item.out, data);
    ok++;
  } catch (err) {
    console.warn(`[audio] could not fetch ${item.out} (${err.message}); the game will run without it`);
  } finally {
    pending--;
  }
}

async function handleArchive(archive) {
  const entries = Object.entries(archive.entries);
  const missing = [];
  for (const [name, item] of entries) {
    pending++;
    if (await existsWithHash(join(OUT_DIR, item.out), item.sha256)) {
      ok++;
      pending--;
    } else {
      missing.push([name, item]);
    }
  }
  if (!missing.length) return;
  let buf;
  try {
    console.log(`[audio] downloading ${archive.url.split('/').pop()}`);
    buf = await download(archive.url);
    const got = sha256(buf);
    if (got !== archive.sha256) throw new Error(`sha256 mismatch: got ${got}`);
  } catch (err) {
    for (const [, item] of missing) {
      console.warn(`[audio] could not fetch ${item.out} (${err.message}); the game will run without it`);
      pending--;
    }
    return;
  }
  let map = null;
  for (const [name, item] of missing) {
    try {
      if (!map) map = zipEntries(buf);
      const entry = map.get(name);
      if (!entry) throw new Error('entry not in archive');
      const data = zipRead(buf, entry);
      const got = sha256(data);
      if (got !== item.sha256) throw new Error(`sha256 mismatch: got ${got}`);
      await writeOut(item.out, data);
      ok++;
    } catch (err) {
      console.warn(`[audio] could not extract ${item.out} (${err.message}); the game will run without it`);
    } finally {
      pending--;
    }
  }
}

for (const item of DIRECT) await handleDirect(item);
for (const archive of ARCHIVES) await handleArchive(archive);

// Remove stale temp files from cut-off downloads.
for (const path of [join(OUT_DIR, '.tmp')]) await unlink(path).catch(() => {});
void stat;
console.log(`[audio] ${ok}/${total} sound files ready`);
