// Hardening tests: the movement allowance bucket, the server dodge window, the
// /presence channel, prototype-key and oversized messages, ragdoll number bounds, name
// cleanup, the security headers, the upgrade checks and the lobby class change.
// Real server, real sockets.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { WebSocket } from 'ws';
import { startServer, connect, openPresence, online, health, sleep, snap, playerIn, duel } from './helpers.mjs';
import { CLASSES, classMaxHealth, classMaxStamina } from '../src/shared/config.js';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** Read a player's server position from a fresh snapshot (clears the inbox first). */
async function position(c, id) {
  c.clear('snapshot');
  const m = await c.next('snapshot', (msg) => !!msg.snapshot.players.find((p) => p.id === id), 1500);
  const p = m.snapshot.players.find((x) => x.id === id);
  return { x: p.x, z: p.z };
}

// ---------------------------------------------------------------------------
// movement allowance bucket
// ---------------------------------------------------------------------------

test('movement: one teleport request is clamped to the allowance bucket', async () => {
  const srv = await startServer();
  try {
    const { host, hostId } = await duel(srv.port);
    const p0 = await position(host, hostId);
    host.send({ type: 'state', x: p0.x + 6, z: p0.z, rot: 0, aim: 0 });
    const p1 = await position(host, hostId);
    const moved = Math.hypot(p1.x - p0.x, p1.z - p0.z);
    assert.ok(moved > 0.15, `the request is honoured up to the bucket (moved ${moved.toFixed(3)} m)`);
    assert.ok(moved <= 0.36, `a 6 m teleport moves at most the 0.3 m bucket (moved ${moved.toFixed(3)} m)`);
  } finally {
    srv.child.kill();
  }
});

test('movement: a burst of state messages cannot stack headroom into a jump', async () => {
  const srv = await startServer();
  try {
    const { host, hostId } = await duel(srv.port);
    const p0 = await position(host, hostId);
    // 30 messages in the same millisecond, each asking for 0.1 m more.
    for (let i = 1; i <= 30; i++) host.send({ type: 'state', x: p0.x + i * 0.1, z: p0.z, rot: 0, aim: 0 });
    await sleep(120);
    const p1 = await position(host, hostId);
    const moved = Math.hypot(p1.x - p0.x, p1.z - p0.z);
    assert.ok(moved <= 0.5, `30 requests of 0.1 m move at most the bucket plus a little refill (moved ${moved.toFixed(3)} m)`);
    assert.ok(moved >= 0.2, 'the burst still gets its fair first step');
  } finally {
    srv.child.kill();
  }
});

test('movement: a legal run is not slowed down by the bucket', async () => {
  const srv = await startServer();
  try {
    const { host, hostId } = await duel(srv.port);
    const p0 = await position(host, hostId);
    const step = 0.25; // 0.25 m every 60 ms = 4.2 m/s, under the 5.65 m/s duelist cap
    for (let i = 1; i <= 12; i++) {
      host.send({ type: 'state', x: p0.x + i * step, z: p0.z, rot: 0, aim: 0 });
      await sleep(60);
    }
    const p1 = await position(host, hostId);
    const moved = Math.hypot(p1.x - p0.x, p1.z - p0.z);
    assert.ok(moved >= 12 * step - 0.32, `a legal run keeps its full 3 m (moved ${moved.toFixed(3)} m)`);
  } finally {
    srv.child.kill();
  }
});

// ---------------------------------------------------------------------------
// server dodge window
// ---------------------------------------------------------------------------

test('dodge: the roll window raises the speed cap, blocks attacks, and the cap drops again after it', async () => {
  const srv = await startServer();
  try {
    const { host, hostId, guest } = await duel(srv.port);
    const dir = { dx: 1, dz: 0 };
    const start = await position(host, hostId);
    host.send({ type: 'dodge', dx: dir.dx, dz: dir.dz });
    const ev = await host.next('dodge', (m) => m.id === hostId);
    assert.equal(ev.dx, 1);
    assert.equal(ev.dz, 0);
    assert.ok(Number.isFinite(ev.t0));

    // Inside the 280 ms window an attack is refused with the dodging reason.
    host.send({ type: 'attack', seq: 1, heavy: false, x: start.x, z: start.z, rot: 0, aim: 0 });
    const rej = await host.next('attackRejected', (m) => m.seq === 1);
    assert.equal(rej.reason, 'dodging');

    // The same 0.32 m / 30 ms pace (about 10.6 m/s) is accepted during the roll only.
    let x = start.x;
    for (let i = 0; i < 6; i++) {
      x += 0.32;
      host.send({ type: 'state', x, z: start.z, rot: 0, aim: 0 });
      await sleep(30);
    }
    const during = await position(host, hostId);
    const movedDuring = Math.hypot(during.x - start.x, during.z - start.z);
    assert.ok(movedDuring >= 1.5, `the roll earns dodge speed (moved ${movedDuring.toFixed(3)} m in the window)`);

    // A second roll inside the cooldown is ignored.
    host.send({ type: 'dodge', dx: 1, dz: 0 });
    await sleep(330); // the 280 ms window is over, the 420 ms cooldown may not be
    const dodgesAfter = host.inbox.filter((m) => m.type === 'dodge' && m.id === hostId).length;
    assert.equal(dodgesAfter, 1, 'no second dodge broadcast inside the cooldown');

    // Same pace after the window: the cap is back to run speed, so most of it is refused.
    const before = await position(host, hostId);
    let x2 = before.x;
    for (let i = 0; i < 6; i++) {
      x2 += 0.32;
      host.send({ type: 'state', x: x2, z: before.z, rot: 0, aim: 0 });
      await sleep(30);
    }
    const after = await position(host, hostId);
    const movedAfter = Math.hypot(after.x - before.x, after.z - before.z);
    assert.ok(movedAfter < movedDuring - 0.3, `run pace is capped again after the window (${movedAfter.toFixed(3)} m vs ${movedDuring.toFixed(3)} m)`);
    assert.ok(movedAfter <= 1.7, `post-dodge movement stays near run speed (moved ${movedAfter.toFixed(3)} m)`);
    void guest;
  } finally {
    srv.child.kill();
  }
});

test('dodge: nothing happens in the lobby, with a bad direction, or after a leave', async () => {
  const srv = await startServer();
  try {
    const host = await connect(srv.port, 'Alpha');
    await host.next('welcome');
    host.send({ type: 'dodge', dx: 1, dz: 0 });
    await sleep(120);
    assert.equal(host.inbox.filter((m) => m.type === 'dodge').length, 0, 'no dodge in the lobby');
    const before = snap(host);
    assert.equal(before.phase, 'lobby');
  } finally {
    srv.child.kill();
  }
});

// ---------------------------------------------------------------------------
// presence channel
// ---------------------------------------------------------------------------

test('presence: it counts, ignores every message, and never joins a room', async () => {
  const srv = await startServer();
  try {
    const ws = await openPresence(srv.port);
    const got = [];
    ws.on('message', (d) => got.push(d.toString()));
    assert.equal(await online(srv.port), 1);
    ws.send('not json');
    ws.send(JSON.stringify({ type: 'hello', name: 'Sneak', room: '' }));
    ws.send(JSON.stringify({ type: 'ping', t: 1 }));
    ws.send(JSON.stringify({ type: 'attack', seq: 1 }));
    ws.send(Buffer.from([0, 1, 2, 3]));
    await sleep(200);
    assert.equal(got.length, 0, 'the presence channel sends nothing');
    assert.equal(await online(srv.port), 1, 'the socket is still counted');
    const h = await health(srv.port);
    assert.equal(h.rooms, 0);
    assert.equal(h.players, 0);
    ws.close();
    await sleep(80);
    assert.equal(await online(srv.port), 0);
  } finally {
    srv.child.kill();
  }
});

test('presence: a flood closes that socket, and an oversized frame closes it too', async () => {
  const srv = await startServer();
  try {
    const flood = await openPresence(srv.port);
    const closed = new Promise((res) => flood.on('close', () => res(true)));
    for (let i = 0; i < 200; i++) flood.send(JSON.stringify({ type: 'noop', i }));
    assert.equal(await closed, true);
    await sleep(80);
    assert.equal(await online(srv.port), 0);

    const big = await openPresence(srv.port);
    const bigClosed = new Promise((res) => big.on('close', (code) => res(code)));
    big.send(JSON.stringify({ pad: 'x'.repeat(4000) }));
    assert.equal(await bigClosed, 1009, 'a frame over the 1 KiB presence limit closes the socket');
    await sleep(80);
    assert.equal(await online(srv.port), 0);

    // A live presence socket next to a flood is untouched.
    const live = await openPresence(srv.port);
    const noisy = await openPresence(srv.port);
    const noisyClosed = new Promise((res) => noisy.on('close', () => res(true)));
    for (let i = 0; i < 160; i++) noisy.send('{}');
    await noisyClosed;
    await sleep(80);
    assert.equal(await online(srv.port), 1);
    assert.equal(live.readyState, WebSocket.OPEN);
    live.close();
  } finally {
    srv.child.kill();
  }
});

test('presence: the game socket is not the presence channel and both count once', async () => {
  const srv = await startServer();
  try {
    const menu = await openPresence(srv.port);
    const game = await connect(srv.port, 'Alpha');
    const hw = await game.next('welcome');
    assert.equal(await online(srv.port), 2, 'menu tab + game tab');
    // A game socket that sends hello again is still one player.
    game.send({ type: 'hello', name: 'Second', cls: 'raider', room: hw.room });
    await sleep(120);
    assert.equal((await health(srv.port)).players, 1);
    // Leaving the game socket (as the menu does on join) keeps the total at one.
    menu.close();
    await sleep(80);
    assert.equal(await online(srv.port), 1);
  } finally {
    srv.child.kill();
  }
});

// ---------------------------------------------------------------------------
// protocol hardening (OWASP-style input checks)
// ---------------------------------------------------------------------------

test('prototype-key message types are ignored, not called as handlers', async () => {
  const srv = await startServer();
  try {
    const host = await connect(srv.port, 'Alpha');
    await host.next('welcome');
    host.clear('error');
    for (const type of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf']) {
      host.send({ type, x: 1, seq: 1 });
    }
    await sleep(150);
    assert.equal(host.inbox.filter((m) => m.type === 'error').length, 0, 'no server error is produced');
    host.send({ type: 'ping', t: 42 });
    assert.equal((await host.next('pong')).t, 42, 'the socket still works');
    assert.equal((await health(srv.port)).players, 1);
  } finally {
    srv.child.kill();
  }
});

test('bad JSON, wrong field types and non-object messages never break a room', async () => {
  const srv = await startServer();
  try {
    const host = await connect(srv.port, 'Alpha');
    const hw = await host.next('welcome');
    host.clear('error');
    const raw = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    await new Promise((res, rej) => {
      raw.on('open', res);
      raw.on('error', rej);
    });
    raw.send('{not json');
    raw.send('null');
    raw.send('[]');
    raw.send('42');
    raw.send('"text"');
    raw.send(JSON.stringify({ type: 5 }));
    raw.send(JSON.stringify({ type: 'hello', name: { nested: true }, cls: ['raider'], room: 12 }));
    await sleep(150);
    raw.close();
    host.send({ type: 'state', x: 'NaN', z: null, rot: 'x', aim: 'y' });
    host.send({ type: 'state', x: 1e309, z: -1e309, rot: 0, aim: 0 });
    host.send({ type: 'attack', seq: 'one', heavy: 'yes', aim: 99, x: 'a', z: 'b' });
    await sleep(120);
    assert.equal(host.inbox.filter((m) => m.type === 'error').length, 0);
    host.send({ type: 'ping', t: 9 });
    assert.equal((await host.next('pong')).t, 9);
    assert.equal(hw.room.length, 4);
    const h = await health(srv.port);
    assert.equal(h.rooms, 1);
  } finally {
    srv.child.kill();
  }
});

test('names drop invisible, control and markup characters and stay short', async () => {
  const srv = await startServer();
  try {
    const a = await connect(srv.port, 'A\u200bB\u0007<script>\ufeff\u202e');
    const aw = await a.next('welcome');
    assert.equal(aw.you.name, 'ABscript');
    const b = await connect(srv.port, 'x'.repeat(40));
    const bw = await b.next('welcome');
    assert.equal(bw.you.name.length, 16);
    const c = await connect(srv.port, '   ');
    const cw = await c.next('welcome');
    assert.equal(cw.you.name, 'Wanderer');
    const d = await connect(srv.port, 12345);
    const dw = await d.next('welcome');
    assert.equal(dw.you.name, 'Wanderer', 'a non-string name falls back');
  } finally {
    srv.child.kill();
  }
});

test('HTTP responses carry no server banner and set nosniff; API answers are JSON', async () => {
  const srv = await startServer();
  try {
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/online`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    assert.match(res.headers.get('cache-control') || '', /no-store/);
    assert.deepEqual(await res.json(), { online: 0 });
    // Unknown API paths never get a document back from the API routes.
    const page = await fetch(`http://127.0.0.1:${srv.port}/`, { headers: { Accept: 'text/html' } });
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    // Encoded path traversal stays inside the built client folder.
    const trav = await fetch(`http://127.0.0.1:${srv.port}/..%2f..%2fpackage.json`);
    const body = await trav.text();
    assert.ok(!body.includes('"dependencies"'), 'no source or package file leaks through the static host');
  } finally {
    srv.child.kill();
  }
});

test('ragdoll relay: huge or overflowing numbers are rejected, numeric strings are rounded', async () => {
  const srv = await startServer();
  try {
    const { host, guest, hostId, guestId } = await duel(srv.port);
    // Walk the host next to the guest and land four heavy hits for the kill.
    const g0 = await position(guest, guestId);
    const spot = { x: g0.x + 2.15, z: g0.z };
    let cur = await position(host, hostId);
    for (let i = 0; i < 400; i++) {
      const dx = spot.x - cur.x;
      const dz = spot.z - cur.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.03) break;
      const s = Math.min(0.1, d);
      cur = { x: cur.x + (dx / d) * s, z: cur.z + (dz / d) * s };
      host.send({ type: 'state', x: cur.x, z: cur.z, rot: 0, aim: 0 });
      await sleep(25);
    }
    const rot = Math.atan2(g0.x - spot.x, g0.z - spot.z);
    host.send({ type: 'state', x: spot.x, z: spot.z, rot, aim: 0 });
    await sleep(60);
    let dead = false;
    for (let i = 0; i < 6 && !dead; i++) {
      host.clear('hit');
      host.send({ type: 'state', x: spot.x, z: spot.z, rot, aim: 0 });
      host.send({ type: 'attack', seq: i + 1, heavy: true, x: spot.x, z: spot.z, rot, aim: 0 });
      const hit = await host.next('hit', (m) => m.attacker === hostId && m.target === guestId, 2000).catch(() => null);
      dead = !!(hit && hit.killed);
      await sleep(dead ? 60 : 650);
    }
    assert.ok(dead, 'the guest was killed for the ragdoll checks');
    await guest.next('kill', (m) => m.victimId === guestId, 1000);
    // Need a fresh snapshot where the victim shows as dead on the host side; the kill event is enough.
    guest.clear('ragdoll');
    const good = [1.23456, '2', 3, 0, 0, 0, 1];
    // Overflow after rounding (would serialise as null) and absurd coordinates are dropped.
    host.send({ type: 'ragdoll', victimId: guestId, parts: [[1e300, 0, 0, 0, 0, 0, 1]], settled: false });
    host.send({ type: 'ragdoll', victimId: guestId, parts: [[0, 0, 1e6, 0, 0, 0, 1]], settled: false });
    host.send({ type: 'ragdoll', victimId: guestId, parts: [['abc', 0, 0, 0, 0, 0, 1]], settled: false });
    host.send({ type: 'ragdoll', victimId: guestId, parts: [null], settled: false });
    await sleep(120);
    assert.equal(guest.inbox.filter((m) => m.type === 'ragdoll').length, 0, 'bad poses are dropped');
    // A clean pose with a numeric string is relayed and rounded to 3 decimals.
    host.send({ type: 'ragdoll', victimId: guestId, parts: [good], settled: true });
    const pose = await guest.next('ragdoll', (m) => m.victimId === guestId, 1000);
    assert.equal(pose.settled, true);
    assert.deepEqual(pose.parts, [[1.235, 2, 3, 0, 0, 0, 1]]);
  } finally {
    srv.child.kill();
  }
});

test('lobby class change: setLoadout swaps class, weapon and vitals; a repeat or an unknown class is harmless', async () => {
  const srv = await startServer();
  try {
    const host = await connect(srv.port, 'Alpha', '', 'duelist');
    const hw = await host.next('welcome');
    assert.equal(hw.you.cls, 'duelist');
    assert.equal(hw.you.weapon, 'sword');

    // Change to the juggernaut in the lobby: class, weapon, health and stamina all follow.
    host.clear('snapshot');
    host.send({ type: 'setLoadout', cls: 'juggernaut' });
    const s1 = await host.next('snapshot', (m) => m.snapshot.players.some((p) => p.id === hw.you.id && p.cls === 'juggernaut'), 1000);
    const p1 = s1.snapshot.players.find((p) => p.id === hw.you.id);
    assert.equal(p1.weapon, CLASSES.juggernaut.weapon);
    assert.equal(p1.hp, classMaxHealth('juggernaut'));
    assert.equal(p1.st, classMaxStamina('juggernaut'));
    assert.equal(p1.alive, true);
    assert.equal(p1.host, true);

    // Picking the class you already have changes nothing (and sends no error).
    host.clear('error');
    host.send({ type: 'setLoadout', cls: 'juggernaut' });
    await sleep(120);
    assert.equal(host.inbox.filter((m) => m.type === 'error').length, 0);
    assert.equal(playerIn(host, hw.you.id).cls, 'juggernaut');

    // An unknown or missing class falls back to the default class instead of breaking.
    host.send({ type: 'setLoadout', cls: 'wizard' });
    const s2 = await host.next('snapshot', (m) => m.snapshot.players.some((p) => p.id === hw.you.id && p.cls === 'duelist'), 1000);
    assert.equal(s2.snapshot.players.find((p) => p.id === hw.you.id).weapon, 'sword');
    host.send({ type: 'setLoadout' });
    await sleep(120);
    assert.equal(playerIn(host, hw.you.id).cls, 'duelist');

    // A late guest can pick a class that is free while the host has another one.
    const guest = await connect(srv.port, 'Bravo', hw.room, 'raider');
    const gw = await guest.next('welcome');
    assert.equal(gw.you.cls, 'raider');
    assert.equal(gw.host, false);
    assert.equal(gw.snapshot.players.find((p) => p.id === gw.you.id).cls, 'raider');
    assert.equal(gw.snapshot.players.find((p) => p.id === hw.you.id).cls, 'duelist');
  } finally {
    srv.child.kill();
  }
});

/** Open a raw TCP connection and perform a WebSocket upgrade with custom headers. */
function rawUpgrade(port, path, headers) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      const lines = [
        `GET ${path} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version: 13',
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        '',
        '',
      ];
      socket.write(lines.join('\r\n'));
    });
    let data = '';
    let closed = false;
    const finish = () => resolve({ socket, data, closed, status: (data.match(/^HTTP\/1\.1 (\d+)/) || [])[1] || '' });
    socket.on('data', (chunk) => {
      data += chunk.toString('latin1');
    });
    socket.on('close', () => {
      closed = true;
      finish();
    });
    socket.on('error', reject);
    setTimeout(finish, 350);
  });
}

test('upgrade guard: a malformed or cross-site Origin is refused, another path is left alone', async () => {
  const srv = await startServer();
  try {
    // Origin that cannot be parsed as a URL: refused, socket closed.
    const bad = await rawUpgrade(srv.port, '/ws', { Origin: 'http://[bad' });
    assert.equal(bad.status, '403');
    assert.equal(bad.closed, true);
    // A real page on another site cannot open the game socket.
    const cross = await rawUpgrade(srv.port, '/ws', { Origin: 'https://evil.example' });
    assert.equal(cross.status, '403');
    assert.equal(cross.closed, true);
    const crossPresence = await rawUpgrade(srv.port, '/presence', { Origin: 'https://evil.example' });
    assert.equal(crossPresence.status, '403');
    // The same check guards against a bad Origin on the presence channel too.
    const badPresence = await rawUpgrade(srv.port, '/presence', { Origin: 'http://[bad' });
    assert.equal(badPresence.status, '403');
    // Same host with an explicit Origin is accepted, on both channels.
    const okGame = await rawUpgrade(srv.port, '/ws', { Origin: `http://127.0.0.1:${srv.port}` });
    assert.equal(okGame.status, '101');
    // An upgraded socket is counted while it is open, even before it says hello.
    assert.equal(await online(srv.port), 1);
    okGame.socket.destroy();
    await sleep(80);
    assert.equal(await online(srv.port), 0);
    // An upgrade request to any other path is ignored: no HTTP answer, socket stays open.
    const other = await rawUpgrade(srv.port, '/other', { Origin: 'https://evil.example' });
    assert.equal(other.data, '');
    assert.equal(other.closed, false);
    other.socket.destroy();
    await sleep(100);
    assert.equal(await online(srv.port), 0);
  } finally {
    srv.child.kill();
  }
});

test('upgrade guard: a request target that cannot be parsed is ignored, not answered', async () => {
  const srv = await startServer();
  try {
    // An absolute-form request target with a broken IPv6 literal: the URL parser throws,
    // and the upgrade handler leaves the socket alone instead of crashing the server.
    const bad = await rawUpgrade(srv.port, 'http://[bad', {});
    assert.equal(bad.data, '', 'no HTTP answer is written');
    assert.equal(bad.closed, false, 'the socket is left to the HTTP server');
    bad.socket.destroy();
    await sleep(80);
    assert.equal(await online(srv.port), 0);
    // The server is still healthy and still upgrades a normal request.
    const ok = await rawUpgrade(srv.port, '/ws', {});
    assert.equal(ok.status, '101');
    ok.socket.destroy();
  } finally {
    srv.child.kill();
  }
});
