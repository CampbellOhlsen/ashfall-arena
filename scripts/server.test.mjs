// End-to-end tests for the game server: combat rules, protocol edge cases, connection
// guards and the presence/heartbeat socket handling. Every test starts the real
// server on a free port and talks to it with real WebSocket clients.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { startServer, connect, openPresence, online, health, sleep } from './helpers.mjs';
import { GAME } from '../src/shared/config.js';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** Latest snapshot a client received, or null. */
function snap(c) {
  for (let i = c.inbox.length - 1; i >= 0; i--) if (c.inbox[i].type === 'snapshot') return c.inbox[i].snapshot;
  return null;
}

/** Server-side view of one player from the client's latest snapshot. */
function playerIn(c, id) {
  const s = snap(c);
  return s ? s.players.find((p) => p.id === id) : null;
}

/** Start a two-player room and begin the round. Guest class is configurable. */
async function duel(port, hostCls = 'duelist', guestCls = 'raider') {
  const host = await connect(port, 'Alpha', '', hostCls);
  const hw = await host.next('welcome');
  const guest = await connect(port, 'Bravo', hw.room, guestCls);
  const gw = await guest.next('welcome');
  host.send({ type: 'start' });
  await host.next('roundStart');
  await guest.next('roundStart');
  await sleep(120); // one snapshot after the round start
  return { host, guest, hostId: hw.you.id, guestId: gw.you.id, code: hw.room };
}

/** Walk a client to (tx, tz) with state messages at a legal running pace (about 4.4 m/s). */
async function walk(c, id, tx, tz, rot = 0) {
  const p0 = playerIn(c, id);
  assert.ok(p0, 'position snapshot available');
  let cx = p0.x;
  let cz = p0.z;
  for (let i = 0; i < 400; i++) {
    const dx = tx - cx;
    const dz = tz - cz;
    const d = Math.hypot(dx, dz);
    if (d < 0.03) break;
    const step = Math.min(0.1, d); // 0.1 m per 25 ms = 4.0 m/s
    cx += (dx / d) * step;
    cz += (dz / d) * step;
    c.send({ type: 'state', x: cx, z: cz, rot, aim: 0 });
    await sleep(25);
  }
  await sleep(50);
  c.send({ type: 'state', x: tx, z: tz, rot, aim: 0 });
  await sleep(60);
}

/** Stand `dist` metres from the guest, facing it, and return the attacker's state. */
async function standNextTo(attacker, attackerId, victim, victimId, dist = 2.15) {
  const v = playerIn(victim, victimId);
  const spot = { x: v.x + dist, z: v.z };
  await walk(attacker, attackerId, spot.x, spot.z, 0);
  const rot = Math.atan2(v.x - spot.x, v.z - spot.z);
  attacker.send({ type: 'state', x: spot.x, z: spot.z, rot, aim: 0 });
  // Also turn the victim toward the attacker, so front-only rules (block, parry) apply.
  victim.send({ type: 'state', x: v.x, z: v.z, rot: Math.atan2(spot.x - v.x, spot.z - v.z), aim: 0 });
  await sleep(50);
  return { x: spot.x, z: spot.z, rot };
}

// ---------------------------------------------------------------------------
// combat rules
// ---------------------------------------------------------------------------

test('heavy swings land, kill, feed the kill event and respawn the victim', async () => {
  const srv = await startServer();
  try {
    const { host, guest, hostId, guestId } = await duel(srv.port);
    const at = await standNextTo(host, hostId, guest, guestId);

    let hits = 0;
    let killEvent = null;
    for (let i = 0; i < 8 && !killEvent; i++) {
      host.clear('hit');
      host.clear('kill');
      host.send({ type: 'attack', seq: i + 1, heavy: true, x: at.x, z: at.z, rot: at.rot, aim: 0 });
      const atk = await guest.next('attack', (m) => m.id === hostId);
      assert.equal(atk.heavy, true);
      assert.equal(atk.weapon, 'sword');
      assert.ok(atk.windup > 0 && atk.duration > atk.windup, 'attack event carries the timing');
      const hit = await host.next('hit', (m) => m.attacker === hostId, 2000).catch(() => null);
      const kill = await guest.next('kill', (m) => m.killerId === hostId, 1500).catch(() => null);
      if (hit) {
        hits += 1;
        assert.equal(hit.target, guestId);
        assert.ok(hit.damage > 0, 'a clean hit deals damage');
        assert.equal(hit.blocked, false);
        assert.ok(['head', 'torso', 'limb'].includes(hit.zone));
        assert.ok(Number.isFinite(hit.hx) && Number.isFinite(hit.hy) && Number.isFinite(hit.hz), 'hit point is reported');
      }
      if (kill) {
        killEvent = kill;
        assert.equal(hit.killed, true);
      }
      await sleep(900); // finish the swing and let stamina tick
      host.send({ type: 'state', x: at.x, z: at.z, rot: at.rot, aim: 0 });
    }
    assert.ok(hits >= 1, 'at least one hit landed');
    assert.ok(killEvent, 'the guest was killed');
    assert.equal(killEvent.victimId, guestId);
    assert.equal(killEvent.weapon, 'sword');
    assert.equal(killEvent.authority, hostId);
    assert.equal(typeof killEvent.power, 'number');
    assert.equal(typeof killEvent.dirX, 'number');

    const after = await host.next('snapshot', (m) => m.snapshot.players.find((p) => p.id === guestId)?.alive === false, 2000);
    const dead = after.snapshot.players.find((p) => p.id === guestId);
    assert.equal(dead.hp, 0);
    assert.equal(after.snapshot.players.find((p) => p.id === hostId).score, 1, 'the killer scores one point');

    // A dead fighter cannot swing.
    guest.send({ type: 'attack', seq: 99, heavy: false });
    const rej = await guest.next('attackRejected', (m) => m.reason === 'dead');
    assert.equal(rej.seq, 99);

    // The dead fighter comes back at a spawn point with full health.
    const resp = await guest.next('respawn', (m) => m.id === guestId, GAME.respawnMs + 2000);
    assert.ok(Number.isFinite(resp.x) && Number.isFinite(resp.z));
    const alive = await guest.next('snapshot', (m) => m.snapshot.players.find((p) => p.id === guestId)?.alive === true, 2000);
    assert.ok(alive.snapshot.players.find((p) => p.id === guestId).hp > 0);
  } finally {
    srv.child.kill();
  }
});

test('a held block stops damage and costs stamina; a late block is a parry that stuns the attacker', async () => {
  const srv = await startServer();
  try {
    const { host, guest, hostId, guestId } = await duel(srv.port);
    const at = await standNextTo(host, hostId, guest, guestId);

    // Block well before the swing: no damage, stamina spent.
    guest.send({ type: 'block', active: true });
    await sleep(320); // past the 230 ms parry window
    const staminaBefore = playerIn(guest, guestId).st;
    const hpBefore = playerIn(guest, guestId).hp;
    guest.clear('hit');
    host.send({ type: 'attack', seq: 1, heavy: false, x: at.x, z: at.z, rot: at.rot, aim: 0 });
    const blocked = await guest.next('hit', (m) => m.attacker === hostId, 2500);
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.parried, false);
    assert.equal(blocked.damage, 0);
    assert.ok(blocked.stamina < staminaBefore, 'the block spent stamina');
    assert.equal(playerIn(guest, guestId).hp, hpBefore, 'health is untouched by a block');

    // Lower the guard, then raise it just before the hit lands: parry.
    guest.send({ type: 'block', active: false });
    await sleep(1000);
    guest.clear('hit');
    host.clear('hit');
    host.send({ type: 'attack', seq: 2, heavy: false, x: at.x, z: at.z, rot: at.rot, aim: 0 });
    const atk = await guest.next('attack', (m) => m.id === hostId && m.seq === 2);
    await sleep(atk.windup * 1000 * 0.72);
    guest.send({ type: 'block', active: true });
    const parry = await guest.next('parry', (m) => m.attacker === hostId, 1500);
    assert.equal(parry.defender, guestId);
    assert.ok(parry.stunUntil > parry.t0, 'the attacker is stunned');
    const parriedHit = await guest.next('hit', (m) => m.attacker === hostId, 1000);
    assert.equal(parriedHit.parried, true);
    assert.equal(parriedHit.damage, 0);

    // A stunned attacker cannot start a new swing.
    host.send({ type: 'attack', seq: 3, heavy: false, x: at.x, z: at.z, rot: at.rot, aim: 0 });
    const rej = await host.next('attackRejected', (m) => m.reason === 'stunned' && m.seq === 3);
    assert.ok(rej);
  } finally {
    srv.child.kill();
  }
});

test('an empty guard breaks: the hit lands reduced, stuns the defender and drops the block', async () => {
  const srv = await startServer();
  try {
    // Juggernaut has the smallest stamina pool, so four dodges leave almost nothing.
    const { host, guest, hostId, guestId } = await duel(srv.port, 'duelist', 'juggernaut');
    const at = await standNextTo(host, hostId, guest, guestId);
    for (let i = 0; i < 4; i++) {
      guest.send({ type: 'dodge', dx: 1, dz: 0 });
      await sleep(440); // dodge cooldown 420 ms
    }
    const lowStamina = playerIn(guest, guestId).st;
    assert.ok(lowStamina > 2 && lowStamina < 15, `stamina should be low, got ${lowStamina}`);
    guest.send({ type: 'block', active: true });
    await sleep(280);
    guest.clear('hit');
    host.send({ type: 'attack', seq: 1, heavy: false, x: at.x, z: at.z, rot: at.rot, aim: 0 });
    const hit = await guest.next('hit', (m) => m.attacker === hostId, 2000).catch(() => null);
    assert.ok(hit, 'the swing still resolves');
    assert.equal(hit.blocked, true);
    assert.equal(hit.guardBroken, true, 'a guard with no stamina behind it breaks');
    assert.ok(hit.damage >= 1, 'a broken guard lets part of the hit through');
    assert.ok(hit.stunMs > 0, 'the broken guard stuns');
    const dropped = await guest.next('snapshot', (m) => m.snapshot.players.find((p) => p.id === guestId)?.blk === false, 1500).catch(() => null);
    assert.ok(dropped, 'the guard is dropped');
  } finally {
    srv.child.kill();
  }
});

test('dodge: i-frames skip the sweep, stamina is spent, cooldown blocks a fast second roll', async () => {
  const srv = await startServer();
  try {
    const { host, guest, hostId, guestId } = await duel(srv.port);
    const at = await standNextTo(host, hostId, guest, guestId);
    const stam0 = playerIn(guest, guestId).st;

    guest.clear('hit');
    host.send({ type: 'attack', seq: 1, heavy: false, x: at.x, z: at.z, rot: at.rot, aim: 0 });
    const atk = await guest.next('attack', (m) => m.id === hostId && m.seq === 1);
    await sleep(atk.windup * 1000 * 0.7);
    guest.send({ type: 'dodge', dx: 1, dz: 0 });
    const dodge = await guest.next('dodge', (m) => m.id === guestId);
    assert.ok(Number.isFinite(dodge.t0));

    // Second roll inside the cooldown is ignored.
    guest.clear('dodge');
    guest.send({ type: 'dodge', dx: 1, dz: 0 });
    await sleep(120);
    assert.equal(guest.inbox.filter((m) => m.type === 'dodge' && m.id === guestId).length, 0, 'roll cooldown holds');

    // Let the whole swing run out during the roll window: no hit lands.
    const rest = atk.duration * 1000 - atk.windup * 1000 * 0.7 - 120;
    await sleep(Math.max(rest, 0) + 200);
    const hits = guest.inbox.filter((m) => m.type === 'hit' && m.attacker === hostId);
    assert.equal(hits.length, 0, 'no hit lands during the roll');
    const stam1 = playerIn(guest, guestId).st;
    assert.ok(stam1 <= stam0 - GAME.dodgeStamina + 12, `roll spends ${GAME.dodgeStamina} stamina (was ${stam0}, now ${stam1})`);

    // After the cooldown a new roll is accepted.
    await sleep(460);
    guest.send({ type: 'dodge', dx: 1, dz: 0 });
    const second = await guest.next('dodge', (m) => m.id === guestId, 1000);
    assert.ok(second.t0 > dodge.t0);
  } finally {
    srv.child.kill();
  }
});

// ---------------------------------------------------------------------------
// speed limits (server-authoritative movement)
// ---------------------------------------------------------------------------

test('movement is capped: teleports, message floods and a forged dodge flag cannot move a fighter far', async () => {
  const srv = await startServer();
  try {
    const { host, guest, hostId, guestId } = await duel(srv.port);
    const start = playerIn(host, hostId);

    // 1. One teleport request straight after an update, with a forged dodging flag.
    host.send({ type: 'state', x: start.x, z: start.z, rot: 0, aim: 0 });
    await sleep(30);
    host.send({ type: 'state', x: start.x + 10, z: start.z, rot: 0, aim: 0, dodging: true });
    await sleep(160);
    const afterOne = playerIn(host, hostId);
    const movedOne = Math.hypot(afterOne.x - start.x, afterOne.z - start.z);
    assert.ok(movedOne > 0.1, `a state message still moves the fighter (${movedOne.toFixed(2)} m)`);
    assert.ok(movedOne < 1.2, `one message cannot teleport (moved ${movedOne.toFixed(2)} m)`);

    // 2. A flood of 80 "teleport" messages in one burst gains at most the allowance bucket.
    const beforeFlood = playerIn(host, hostId);
    for (let i = 0; i < 80; i++) host.send({ type: 'state', x: beforeFlood.x + 10, z: beforeFlood.z, rot: 0, aim: 0, dodging: true });
    await sleep(200);
    const afterFlood = playerIn(host, hostId);
    const movedFlood = Math.hypot(afterFlood.x - beforeFlood.x, afterFlood.z - beforeFlood.z);
    assert.ok(movedFlood < 1.2, `a message burst cannot multiply movement (moved ${movedFlood.toFixed(2)} m)`);

    // 3. The same for the guest, which never sent a dodge at all.
    const g0 = playerIn(guest, guestId);
    for (let i = 0; i < 40; i++) guest.send({ type: 'state', x: g0.x, z: g0.z + 10, rot: 0, aim: 0, dodging: true });
    await sleep(200);
    const g1 = playerIn(guest, guestId);
    const movedGuest = Math.hypot(g1.x - g0.x, g1.z - g0.z);
    assert.ok(movedGuest < 1.2, `a forged dodging flag gives no dodge speed (moved ${movedGuest.toFixed(2)} m)`);
  } finally {
    srv.child.kill();
  }
});

// ---------------------------------------------------------------------------
// protocol edge cases
// ---------------------------------------------------------------------------

test('bad input is ignored or rejected without breaking the room', async () => {
  const srv = await startServer();
  try {
    const host = await connect(srv.port, 'Alpha');
    const hw = await host.next('welcome');
    const code = hw.room;
    const hostId = hw.you.id;

    // Malformed JSON, wrong shapes and unknown types do not crash or reply.
    host.ws.send('{not json');
    host.ws.send('[]');
    host.ws.send(JSON.stringify({ type: 42 }));
    host.ws.send(JSON.stringify({ type: 'nope', x: 1 }));
    host.ws.send(JSON.stringify({ type: 'state', x: 'abc', z: null }));
    host.ws.send(JSON.stringify({ type: 'state', x: 1e9, z: -1e9, rot: -100, aim: 9 }));
    host.send({ type: 'ping', t: 1234 });
    const pong = await host.next('pong');
    assert.equal(pong.t, 1234);

    // A second hello on a joined socket is ignored.
    host.send({ type: 'hello', name: 'Again', cls: 'raider' });
    await sleep(80);
    const h = await health(srv.port);
    assert.equal(h.players, 1);
    assert.equal(h.rooms, 1);

    // A name is cleaned: control and zero-width characters and angle brackets are dropped.
    const odd = await connect(srv.port, '<b>\u200bAl\u0000pha</b>', code, 'knight-of-nowhere');
    const ow = await odd.next('welcome');
    assert.equal(ow.you.name, 'bAlpha/b');
    assert.equal(ow.you.cls, 'duelist', 'an unknown class falls back to the duelist');

    // Only the host starts the round.
    odd.send({ type: 'start' });
    const notHost = await odd.next('error', (m) => m.code === 'NOT_HOST');
    assert.match(notHost.message, /host/i);

    // Unknown room code.
    await assert.rejects(connect(srv.port, 'Late', 'ZZZZ'), /does not exist/);

    // Start; class changes are locked while playing; a late joiner enters the round alive.
    host.send({ type: 'start' });
    await host.next('roundStart');
    odd.send({ type: 'setLoadout', cls: 'raider' });
    const locked = await odd.next('error', (m) => m.code === 'CLASS_LOCKED');
    assert.match(locked.message, /locked/i);
    const late = await connect(srv.port, 'Late', code, 'warden');
    const lw = await late.next('welcome');
    assert.equal(lw.snapshot.phase, 'playing');
    assert.equal(lw.snapshot.players.length, 3);
    assert.equal(lw.you.cls, 'warden');
    assert.equal(lw.you.weapon, 'spear');

    // Host id and slot data are consistent in the snapshot.
    const s = snap(host);
    assert.equal(s.hostId, hostId);
    assert.deepEqual(s.players.map((p) => p.slot), [...s.players.map((p) => p.slot)].sort((a, b) => a - b));
  } finally {
    srv.child.kill();
  }
});

test('a seventh player is turned away and the room full message is clear', async () => {
  const srv = await startServer();
  try {
    const host = await connect(srv.port, 'P1');
    const hw = await host.next('welcome');
    const guests = [];
    for (let i = 2; i <= GAME.maxPlayers; i++) {
      guests.push(await connect(srv.port, `P${i}`, hw.room));
    }
    await assert.rejects(connect(srv.port, 'P7', hw.room), /already has 6 players/);
    assert.equal((await health(srv.port)).players, GAME.maxPlayers);
  } finally {
    srv.child.kill();
  }
});

test('a message flood hits the rate limit and closes that socket only', async () => {
  const srv = await startServer();
  try {
    const host = await connect(srv.port, 'Alpha');
    const hw = await host.next('welcome');
    const raw = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    await new Promise((res, rej) => {
      raw.on('open', res);
      raw.on('error', rej);
    });
    const errP = new Promise((res) => raw.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.type === 'error') res(m); }));
    const closed = new Promise((res) => raw.on('close', () => res(true)));
    for (let i = 0; i < 200; i++) raw.send(JSON.stringify({ type: 'ping', t: i }));
    const err = await errP;
    assert.equal(err.code, 'RATE_LIMIT');
    assert.equal(await closed, true);
    // The other player is unaffected.
    host.send({ type: 'ping', t: 7 });
    assert.equal((await host.next('pong')).t, 7);
    assert.ok(hw.room);
  } finally {
    srv.child.kill();
  }
});

test('ragdoll relay: only the host, only for a dead victim, only clean 7-number parts', async () => {
  const srv = await startServer();
  try {
    const { host, guest, hostId, guestId } = await duel(srv.port);
    const part = [1, 2, 3, 0.5, 0, 0, 1];
    // Guest (not the host) may not relay.
    guest.clear('ragdoll');
    guest.send({ type: 'ragdoll', victimId: hostId, parts: [part], settled: false });
    // Host may not drive a living body.
    host.send({ type: 'ragdoll', victimId: guestId, parts: [part], settled: false });
    // Bad parts are dropped.
    host.send({ type: 'ragdoll', victimId: guestId, parts: [[1, 2, 3]], settled: false });
    host.send({ type: 'ragdoll', victimId: guestId, parts: [[1, 2, 3, 4, 5, 6, 'x']], settled: false });
    host.send({ type: 'ragdoll', victimId: guestId, parts: new Array(13).fill(part), settled: false });
    await sleep(150);
    assert.equal(guest.inbox.filter((m) => m.type === 'ragdoll').length, 0, 'nothing valid was relayed');
    // A valid relay for a dead victim would be forwarded; the checks above never crashed the room.
    host.send({ type: 'ping', t: 5 });
    assert.equal((await host.next('pong')).t, 5);
  } finally {
    srv.child.kill();
  }
});

// ---------------------------------------------------------------------------
// connection guards, presence sockets and the heartbeat
// ---------------------------------------------------------------------------

test('a page from another site is refused (Origin check) and its own site is allowed', async () => {
  const srv = await startServer();
  try {
    await assert.rejects(
      connect(srv.port, 'Evil', '', 'duelist', { headers: { Origin: 'http://evil.example' } }),
      /403/,
    );
    await assert.rejects(openPresence(srv.port, { headers: { Origin: 'http://evil.example' } }), /403/);
    assert.equal(await online(srv.port), 0);
    // Same-origin (the page's own host) is fine.
    const ok = await connect(srv.port, 'Good', '', 'duelist', { headers: { Origin: `http://127.0.0.1:${srv.port}` } });
    assert.ok(ok);
    assert.equal(await online(srv.port), 1);
  } finally {
    srv.child.kill();
  }
});

test('one address cannot open unlimited sockets; closing one frees a place', async () => {
  const srv = await startServer({ MAX_SOCKETS_PER_IP: '4' });
  try {
    const a = await openPresence(srv.port);
    const b = await connect(srv.port, 'Alpha');
    const bw = await b.next('welcome');
    const c = await openPresence(srv.port);
    const d = await connect(srv.port, 'Bravo', bw.room);
    assert.equal(await online(srv.port), 4);
    await assert.rejects(openPresence(srv.port), /429/);
    await assert.rejects(connect(srv.port, 'Charlie'), /429/);
    a.close();
    c.close();
    d.ws.close();
    await sleep(200);
    assert.equal(await online(srv.port), 1, 'closed sockets free their places');
    const e = await openPresence(srv.port);
    assert.ok(e);
    assert.equal(await online(srv.port), 2);
    void bw;
  } finally {
    srv.child.kill();
  }
});

test('heartbeat: a menu socket that stops answering pings is dropped; live ones stay', async () => {
  const srv = await startServer({ HEARTBEAT_MS: '120' });
  try {
    const alive = await openPresence(srv.port);
    const game = await connect(srv.port, 'Alpha');
    const dead = await openPresence(srv.port);
    assert.equal(await online(srv.port), 3);
    // Stop reading on the raw socket: pings are never answered, like a silent network drop.
    dead._socket.pause();
    await sleep(700); // about five heartbeat sweeps
    assert.equal(await online(srv.port), 2, 'the dead socket was terminated');
    // Game sockets answer pings through the ws library, so they survive.
    game.send({ type: 'ping', t: 11 });
    assert.equal((await game.next('pong')).t, 11);
    assert.equal(alive.readyState, WebSocket.OPEN);
    dead.terminate();
    alive.close();
    game.ws.close();
    await sleep(200);
    assert.equal(await online(srv.port), 0);
  } finally {
    srv.child.kill();
  }
});

test('presence sockets and rooms do not leak across many open/close cycles', async () => {
  const srv = await startServer();
  try {
    // 30 menu sockets opened and closed in a row: the count always returns to zero.
    for (let i = 0; i < 30; i++) {
      const ws = await openPresence(srv.port);
      assert.equal(await online(srv.port), 1);
      ws.close();
      await sleep(15);
      assert.equal(await online(srv.port), 0);
    }
    // 20 at once, then all closed.
    const many = await Promise.all(Array.from({ length: 20 }, () => openPresence(srv.port)));
    await sleep(80);
    assert.equal(await online(srv.port), 20);
    for (const ws of many) ws.close();
    await sleep(200);
    assert.equal(await online(srv.port), 0);

    // 15 rooms created and left again: no room or player is left behind.
    for (let i = 0; i < 15; i++) {
      const c = await connect(srv.port, `Guest${i}`);
      c.send({ type: 'leave' });
      await c.next('left');
      await c.closed;
    }
    await sleep(150);
    const h = await health(srv.port);
    assert.equal(h.rooms, 0);
    assert.equal(h.players, 0);
    assert.equal(await online(srv.port), 0);
    // Still serving after the churn.
    assert.equal((await fetch(`http://127.0.0.1:${srv.port}/api/online`)).status, 200);
  } finally {
    srv.child.kill();
  }
});
