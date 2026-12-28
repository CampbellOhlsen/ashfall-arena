// Tests for the pause-quit flow, the dodge roll values and room leave cleanup.
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { GAME } from '../src/shared/config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const html = read('index.html');
const mainJs = read('src/main.js');
const gameJs = read('src/game/game.js');
const serverJs = read('server.js');
const animatorJs = read('src/character/animator.js');

// ---------------------------------------------------------------------------
// 3. Roll values: identical balance to the old dash
// ---------------------------------------------------------------------------

test('roll keeps the dash balance values: distance, timing, cooldown and invulnerability', () => {
  assert.equal(GAME.dodgeMs, 280, 'roll lasts 280 ms');
  assert.equal(GAME.dodgeStamina, 20, 'roll costs 20 stamina');
  assert.equal(GAME.dodgeCooldownMs, 420, 'roll cooldown is 420 ms');
  assert.equal(GAME.dodgeMoveSpeed, 10.8, 'roll speed is 10.8 m/s');
  const distance = GAME.dodgeMoveSpeed * (GAME.dodgeMs / 1000);
  assert.ok(Math.abs(distance - 3.024) < 1e-9, `roll distance is 3.024 m, got ${distance}`);
  // Roll distance equals the old dash distance: speed x window, nothing else moves the fighter.
  assert.ok(GAME.dodgeMs > 0 && GAME.dodgeMs < GAME.dodgeCooldownMs);
  // The server's speed cap for a dodge still covers the roll speed, and its i-frame check
  // is the dodge window (now < dodgeUntil) with no extra invulnerability added.
  const cap = Number(/STATE_CAP = \{[\s\S]*?dodge:\s*([\d.]+)/.exec(serverJs)?.[1]);
  assert.ok(cap >= GAME.dodgeMoveSpeed, `server state cap ${cap} must cover roll speed ${GAME.dodgeMoveSpeed}`);
  assert.match(serverJs, /if \(now < target\.dodgeUntil\) continue; \/\/ dodge i-frames/);
  assert.match(serverJs, /p\.dodgeUntil = now \+ GAME\.dodgeMs;/);
  // The roll cancels attacks and the server still rejects swings while the window is on.
  assert.match(serverJs, /if \(now < p\.dodgeUntil\) return reject\('dodging'\);/);
  assert.match(gameJs, /if \(st\.dodging \|\| performance\.now\(\) < st\.dodgeActiveUntil\) return;/);
  // Solo and rooms use the same constants for the local dodge window and speed.
  assert.match(gameJs, /st\.dodgeActiveUntil = nowPerf \+ GAME\.dodgeMs;/);
  assert.match(gameJs, /st\.dodgeReadyAt = nowPerf \+ GAME\.dodgeCooldownMs;/);
  assert.match(gameJs, /st\.vx = st\.dodgeDirX \* GAME\.dodgeMoveSpeed;/);
});

test('roll goes in the move direction, or forward when standing still, and is seen by every client', () => {
  // Local: roll direction comes from the movement input, else the facing.
  assert.match(
    gameJs,
    /const dir = this\._inputWorldDir\(\);\s*let dx = dir\.dx;\s*let dz = dir\.dz;\s*if \(!dir\.hasInput\) \{\s*dx = Math\.sin\(st\.rot\);\s*dz = Math\.cos\(st\.rot\);\s*\}/,
  );
  // The dodge event carries the direction and the server time t0; every client starts
  // the same roll from it (local prediction and remote views alike).
  assert.match(serverJs, /broadcast\(room, \{ type: 'dodge', id: p\.id, dx: dx \/ l, dz: dz \/ l, t0: now \}\);/);
  assert.match(gameJs, /view\.startRoll\(msg\.dx, msg\.dz, msg\.t0\);/);
  assert.match(gameJs, /view\.startRoll\(dx, dz, this\.serverNow\(\)\);/);
  // Roll pose: low tuck, forward tumble about the body centre, then upright again.
  assert.match(read('src/game/playerView.js'), /pivot\.rotation\.x = ease \* Math\.PI \* 2;/);
  assert.match(read('src/game/playerView.js'), /pivot\.position\.y = this\.rig\.rollPivotBaseY \* crouch;/);
  // The knight pack has no roll clip: the tuck is a code pose over the same 280 ms window.
  assert.match(animatorJs, /const TUCK = \{/);
  assert.match(read('src/game/playerView.js'), /ac\.rollK = rollK;/);
});

test('the four fighters use the vinish.dev knights (CC BY 4.0) and keep the shared rig', () => {
  const modelsJs = read('src/character/models.js');
  const fetchJs = read('scripts/fetch-models.mjs');
  const credits = read('CREDITS.md');
  const config = read('src/shared/config.js');
  const models = ['plate-armour-knight', 'chain-mail-knight', 'great-helm-knight', 'black-knight'];
  for (const m of models) {
    assert.match(config, new RegExp(`model: '${m}'`), `${m} is a class model`);
    assert.ok(fetchJs.includes(`'${m}.glb'`), `${m}.glb is downloaded by the build`);
    assert.ok(credits.includes(m.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())), `${m} is credited`);
  }
  // The old KayKit fighters and their clip packs are gone from the download list.
  assert.ok(!/'(Rogue|Barbarian|Rogue_Hooded|Knight|Rig_Medium_[A-Za-z]+)\.glb':\s*\{/.test(fetchJs), 'no KayKit files are fetched');
  assert.ok(/vinish\.dev/.test(fetchJs) && /CC BY 4\.0/.test(fetchJs), 'the download script names the source and licence');
  assert.ok(/vinish\.dev/.test(credits), 'CREDITS.md credits vinish.dev');
  // Bone map + ragdoll bones come from the same 17-bone skeleton for every knight.
  for (const bone of ['Hips', 'Spine', 'Chest', 'Head', 'UpperArm_L', 'LowerArm_R', 'Hand_R', 'UpperLeg_L', 'Foot_L']) {
    assert.ok(modelsJs.includes(`'${bone}'`), `models.js maps ${bone}`);
  }
  // Locomotion uses the clips that ship with each knight; nothing looks for KayKit clips.
  assert.ok(!/Idle_A|Walking_A|Running_A|Melee_|Dodge_Forward|Hit_A|Death_A/.test(animatorJs), 'no KayKit clip names remain');
  assert.ok(/'Idle'/.test(animatorJs) && /'Walk'/.test(animatorJs) && /'Run'/.test(animatorJs), 'Idle, Walk and Run are used');
});

test('controls, help and HUD labels say Roll, not Dodge', () => {
  const visible = html.replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/dodge/i.test(visible), 'index.html must not call the move Dodge any more');
  assert.ok((visible.match(/<kbd>Space<\/kbd>\s*Roll/g) || []).length >= 3, 'controls lines say Space Roll');
  assert.match(visible, /<kbd>Space<\/kbd><\/div><div>Roll: the fighter drops low and rolls forward/);
  assert.ok(!/dodge/i.test(read('README.md')), 'README must say roll');
  assert.ok(!/while dodging/.test(gameJs), 'toast says rolling');
  assert.match(gameJs, /Cannot attack while rolling/);
  // Roll clip is the only clip used for the dodge window.
  assert.ok(!/Dodge_Backward|Dodge_Left|Dodge_Right/.test(animatorJs), 'one roll clip for every direction');
});

// ---------------------------------------------------------------------------
// 1. Pause quit UI
// ---------------------------------------------------------------------------

test('pause menu has a QUIT TO MAIN MENU button with a confirm step', () => {
  const pause = /<section id="pause"[\s\S]*?<\/section>/.exec(html)?.[0] || '';
  assert.ok(pause, '#pause section exists');
  assert.match(pause, /id="pause-resume"[^>]*>Resume</);
  assert.match(pause, /id="pause-quit"[^>]*>QUIT TO MAIN MENU</);
  assert.match(pause, /id="pause-confirm"[^>]*class="[^"]*hidden/);
  assert.match(pause, /id="pause-quit-yes"[^>]*>Yes, quit</);
  assert.match(pause, /id="pause-quit-no"[^>]*>Cancel</);
  // The confirm step is shown first; only the confirmed button quits.
  assert.match(mainJs, /\$\('pause-quit'\)\.addEventListener\('click', \(\) => \{[\s\S]*?classList\.add\('hidden'\);\s*\$\('pause-confirm'\)\.classList\.remove\('hidden'\);/);
  assert.match(mainJs, /\$\('pause-quit-no'\)\.addEventListener\('click', \(\) => \{/);
  assert.match(mainJs, /\$\('pause-quit-yes'\)\.addEventListener\('click', \(\) => quitToMenu\(\)\);/);
  // Clicking the backdrop resumes; buttons do not fall through to resume.
  assert.match(mainJs, /if \(e\.target === \$\('pause'\)\) game\.resume\(\);/);
});

test('quitting cleans up timers, input, pause and roll state and tells the server', () => {
  assert.match(gameJs, /quitSession\(\) \{[\s\S]*?clearTimeout\(this\._resumeTimer\);[\s\S]*?this\.paused = false;[\s\S]*?this\.keys\.clear\(\);[\s\S]*?st\.dodging = false;/);
  assert.match(gameJs, /clearSession\(\) \{[\s\S]*?this\.local\.dodging = false;[\s\S]*?this\.local\.dodgeReadyAt = 0;/);
  assert.match(mainJs, /function quitToMenu\(\)[\s\S]*?leaveToTitle\(/);
  assert.match(mainJs, /old\.send\(\{ type: 'leave' \}\);/);
  assert.match(mainJs, /setTimeout\(\(\) => old\.close\(\), 80\);/);
  assert.match(mainJs, /client\.on\('roomClosed', \(msg\) => \{[\s\S]*?leaveToTitle\(msg\.message/);
  // Leave returns to the landing screen with the class picker still there.
  assert.match(mainJs, /\$\('landing'\)\.classList\.remove\('hidden'\);/);
  assert.match(mainJs, /\$\('pause-confirm'\)\.classList\.add\('hidden'\);/);
});

// ---------------------------------------------------------------------------
// 1. Room leave cleanup on the server (real server, real WebSocket clients)
// ---------------------------------------------------------------------------

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function startServer() {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return { child, port, log: () => log };
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill();
  throw new Error(`server did not start: ${log}`);
}

function connect(port, name, room) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const inbox = [];
    const waiters = [];
    const push = (msg) => {
      inbox.push(msg);
      for (let i = 0; i < waiters.length; i++) {
        if (waiters[i].match(msg)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(msg);
          return;
        }
      }
    };
    let booted = false;
    const bootFail = (err) => {
      if (!booted) reject(err);
    };
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (!booted && msg.type === 'error') return bootFail(new Error(msg.message || msg.code));
      push(msg);
    });
    ws.on('error', bootFail);
    ws.on('close', () => bootFail(new Error('connection closed before welcome')));
    const client = {
      ws,
      inbox,
      send: (obj) => ws.send(JSON.stringify(obj)),
      next(type, pred = () => true, ms = 3000) {
        const match = (m) => m.type === type && pred(m);
        const hit = inbox.find(match);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { match, resolve: res };
          w.timer = setTimeout(() => rej(new Error(`timeout waiting for ${type}; got ${inbox.map((m) => m.type).join(',')}`)), ms);
          waiters.push(w);
        });
      },
      closed: new Promise((res) => ws.on('close', () => res(true))),
    };
    ws.on('open', () => {
      client.send({ type: 'hello', name, cls: 'duelist', room: room || undefined });
      client.next('welcome').then((msg) => {
        booted = true;
        resolve(client);
        return msg;
      }, bootFail);
    });
  });
}

test('room leave: guest slot is freed and the host is told; host leave closes the room', async () => {
  const srv = await startServer();
  try {
    const host = await connect(srv.port, 'Host');
    const hw = await host.next('welcome');
    const code = hw.room;
    assert.ok(code);

    const guest = await connect(srv.port, 'Guest', code);
    const gw = await guest.next('welcome');
    assert.equal(gw.room, code);
    assert.notEqual(gw.you.slot, hw.you.slot);
    const joinNote = await host.next('notice', (m) => m.event === 'join');
    assert.equal(joinNote.name, 'Guest');

    // Host starts a round; both are in the fight.
    host.send({ type: 'start' });
    await host.next('roundStart');
    const playing = await guest.next('snapshot', (m) => m.snapshot.phase === 'playing');
    assert.equal(playing.snapshot.players.length, 2);

    // Guest quits from pause: server frees the slot, tells the host, and closes the guest socket.
    guest.send({ type: 'leave' });
    const left = await guest.next('left');
    assert.equal(left.room, code);
    assert.equal(await guest.closed, true);
    const note = await host.next('notice', (m) => m.event === 'leave');
    assert.equal(note.name, 'Guest');
    const after = await host.next('snapshot', (m) => m.snapshot.phase === 'playing' && m.snapshot.players.length === 1);
    assert.deepEqual(after.snapshot.players.map((p) => p.name), ['Host']);
    assert.equal(after.snapshot.phase, 'playing', 'the host carries on in the round');
    assert.equal(after.snapshot.players[0].host, true);

    // The freed slot can be taken by a new joiner without a reload.
    const guest2 = await connect(srv.port, 'Guest2', code);
    const gw2 = await guest2.next('welcome');
    assert.equal(gw2.you.slot, gw.you.slot, 'the freed slot is reused');

    // Host quits: the room closes, the guest is told with a clear message, the room is gone.
    host.send({ type: 'leave' });
    const closed = await guest2.next('roomClosed');
    assert.equal(closed.reason, 'hostLeft');
    assert.match(closed.message, /host left/i);
    assert.match(closed.message, /main menu/i);
    await host.next('left');
    // Nobody can join the closed room any more.
    const late = await connect(srv.port, 'Late', code).catch((err) => err);
    assert.ok(late instanceof Error, 'joining a closed room must not succeed');
  } finally {
    srv.child.kill();
  }
});

test('online count: main-menu presence sockets plus game sockets are counted live', async () => {
  const srv = await startServer();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const online = async () => {
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/online`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return (await res.json()).online;
  };
  const presence = () =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/presence`);
      ws.on('open', () => resolve(ws));
      ws.on('error', reject);
    });
  try {
    assert.equal(await online(), 0, 'nobody connected yet');
    // Two players with the game open on the main menu (presence sockets only).
    const menu1 = await presence();
    const menu2 = await presence();
    await sleep(80);
    assert.equal(await online(), 2);
    // One of them joins a room: the menu socket closes and the game socket takes over.
    menu2.close();
    await sleep(120);
    assert.equal(await online(), 1);
    const host = await connect(srv.port, 'Host');
    await sleep(80);
    assert.equal(await online(), 2, 'menu player plus a player in a room');
    // A game socket alone (menu closed, in the lobby) still counts once.
    menu1.close();
    await sleep(120);
    assert.equal(await online(), 1);
    // Closing the game socket drops the count to zero.
    host.ws.close();
    await sleep(120);
    assert.equal(await online(), 0);
  } finally {
    srv.child.kill();
  }
});

test('the main menu shows the live player count from the server', () => {
  assert.match(html, /id="online-count"[^>]*>\s*<span id="online-text">Counting players/);
  assert.match(mainJs, /fetch\('\/api\/online', \{ cache: 'no-store' \}\)/);
  assert.match(mainJs, /\/presence`/);
  assert.match(mainJs, /'1 playing now'/);
  assert.match(mainJs, /`\$\{n\} playing now`/);
  assert.match(mainJs, /No one is playing right now/);
  assert.match(mainJs, /Can't count players right now/);
  assert.match(mainJs, /if \(!joined\) refreshOnline\(\);/);
  // The menu presence socket is handed over to the game socket on join.
  assert.match(mainJs, /function startHello\(room\) \{[\s\S]*?stopPresence\(\);/);
});

test('a late join to a closed room is rejected and never enters', async () => {
  const srv = await startServer();
  try {
    const host = await connect(srv.port, 'Host');
    const hw = await host.next('welcome');
    host.send({ type: 'leave' });
    await host.next('left');
    await host.closed;
    // Now the room is gone: a hello for that code gets a clear ROOM_NOT_FOUND error.
    await assert.rejects(connect(srv.port, 'Late', hw.room), /does not exist/);
  } finally {
    srv.child.kill();
  }
});
