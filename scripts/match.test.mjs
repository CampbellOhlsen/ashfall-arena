// Full-match and host-handover tests: a round played to the score limit, the rematch,
// and what happens to the room when the host's connection drops without a leave.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, connect, online, sleep } from './helpers.mjs';
import { GAME } from '../src/shared/config.js';

function snap(c) {
  for (let i = c.inbox.length - 1; i >= 0; i--) if (c.inbox[i].type === 'snapshot') return c.inbox[i].snapshot;
  return null;
}

test('a match runs to the score limit, names the winner, and the host can start a rematch', { timeout: 150000 }, async () => {
  const srv = await startServer();
  try {
    const host = await connect(srv.port, 'Alpha', '', 'duelist');
    const hw = await host.next('welcome');
    const hostId = hw.you.id;
    const guest = await connect(srv.port, 'Bravo', hw.room, 'warden');
    const gw = await guest.next('welcome');
    const guestId = gw.you.id;
    host.send({ type: 'start' });
    await host.next('roundStart');
    await guest.next('roundStart');
    await sleep(120);

    // Play the round: walk up to the victim, aim high, swing light as fast as stamina allows.
    // Positions are predicted locally and re-synced from the snapshot on a respawn, the
    // same way the game client moves its fighter.
    const startedAt = Date.now();
    let seq = 0;
    let readyAt = 0;
    let lastStepAt = 0;
    let pos = null;
    let ended = null;
    while (Date.now() - startedAt < 105000) {
      const s = snap(host);
      if (s && s.phase === 'ended') {
        ended = s;
        break;
      }
      if (!s) {
        await sleep(20);
        continue;
      }
      const me = s.players.find((p) => p.id === hostId);
      const victim = s.players.find((p) => p.id === guestId);
      if (!pos || Math.hypot(me.x - pos.x, me.z - pos.z) > 0.5) pos = { x: me.x, z: me.z };
      if (!victim || !victim.alive) {
        await sleep(40);
        continue;
      }
      const spot = { x: victim.x + 2.15, z: victim.z };
      const rot = Math.atan2(victim.x - spot.x, victim.z - spot.z);
      const d = Math.hypot(spot.x - pos.x, spot.z - pos.z);
      const now = Date.now();
      if (d > 0.04) {
        // 0.11 m per 24 ms = 4.6 m/s, under the duelist's 5.6 m/s state cap.
        if (now - lastStepAt >= 24) {
          lastStepAt = now;
          const step = Math.min(0.11, d);
          pos = { x: pos.x + ((spot.x - pos.x) / d) * step, z: pos.z + ((spot.z - pos.z) / d) * step };
          host.send({ type: 'state', x: pos.x, z: pos.z, rot, aim: 1 });
        }
        await sleep(6);
        continue;
      }
      // A light swing costs 12 stamina and lasts about 0.57 s; wait for both.
      if (now >= readyAt && me.st >= 13) {
        readyAt = now + 640;
        seq += 1;
        host.send({ type: 'attack', seq, heavy: false, x: spot.x, z: spot.z, rot, aim: 1 });
      }
      await sleep(20);
    }

    assert.ok(ended, 'the round ended');
    const played = (Date.now() - startedAt) / 1000;
    const finalHost = ended.players.find((p) => p.id === hostId);
    assert.equal(finalHost.score, GAME.scoreLimit, `the host reached the ${GAME.scoreLimit}-kill limit (took ${played.toFixed(1)} s)`);
    assert.equal(finalHost.kills, GAME.scoreLimit);
    assert.equal(finalHost.host, true);
    assert.equal(ended.winnerId, hostId, 'the winner is the player on the score limit');
    assert.equal(ended.isDraw, false);
    assert.equal(ended.players.find((p) => p.id === guestId).deaths, GAME.scoreLimit);
    const endSnap = await guest.next('snapshot', (m) => m.snapshot.phase === 'ended', 1500);
    assert.equal(endSnap.snapshot.winnerId, hostId);

    // Only the host can start the rematch.
    guest.clear('error');
    guest.send({ type: 'start' });
    const notHost = await guest.next('error', (m) => m.code === 'NOT_HOST', 1000);
    assert.match(notHost.message, /host/i);
    assert.equal(snap(host).phase, 'ended');

    // The rematch resets the scores and the phase for everyone.
    host.clear('roundStart');
    guest.clear('roundStart');
    host.send({ type: 'start' });
    await host.next('roundStart', () => true, 1500);
    await guest.next('roundStart', () => true, 1500);
    await sleep(120);
    const fresh = snap(host);
    assert.equal(fresh.phase, 'playing');
    assert.equal(fresh.winnerId, null);
    assert.equal(fresh.isDraw, false);
    for (const p of fresh.players) {
      assert.equal(p.score, 0);
      assert.equal(p.kills, 0);
      assert.equal(p.deaths, 0);
      assert.equal(p.alive, true);
    }
  } finally {
    srv.child.kill();
  }
});

test('host handover: a dropped host socket hands the room to the next player and the round goes on', async () => {
  const srv = await startServer();
  try {
    const host = await connect(srv.port, 'Alpha', '', 'duelist');
    const hw = await host.next('welcome');
    const b = await connect(srv.port, 'Bravo', hw.room, 'raider');
    const bw = await b.next('welcome');
    const c = await connect(srv.port, 'Charlie', hw.room, 'warden');
    const cw = await c.next('welcome');
    host.send({ type: 'start' });
    await host.next('roundStart');
    await b.next('roundStart');
    await c.next('roundStart');
    await sleep(120);
    assert.equal(snap(b).hostId, hw.you.id);

    // The host's connection drops without a leave message (crash, network loss).
    b.clear('snapshot');
    c.clear('snapshot');
    host.ws.terminate();
    const sb = await b.next('snapshot', (m) => m.snapshot.hostId === bw.you.id, 2000);
    assert.equal(sb.snapshot.phase, 'playing', 'the round keeps running');
    assert.equal(sb.snapshot.players.length, 2);
    assert.equal(sb.snapshot.players.find((p) => p.id === bw.you.id).host, true);
    assert.ok(!sb.snapshot.players.some((p) => p.id === hw.you.id), 'the dropped player is gone');
    const sc = await c.next('snapshot', (m) => m.snapshot.hostId === bw.you.id, 2000);
    assert.equal(sc.snapshot.players.find((p) => p.id === cw.you.id).host, false);
    assert.equal(await online(srv.port), 2);

    // The new host controls the room: only it may relay ragdolls, and its leave closes the room.
    const part = [1, 2, 3, 0, 0, 0, 1];
    c.clear('ragdoll');
    c.send({ type: 'ragdoll', victimId: bw.you.id, parts: [part], settled: false });
    await sleep(100);
    assert.equal(c.inbox.filter((m) => m.type === 'ragdoll').length, 0, 'a guest still cannot relay');
    // The round is still ours to play: the new host can swing and the guest receives it.
    b.clear('attack');
    c.clear('attack');
    const bp = sb.snapshot.players.find((p) => p.id === bw.you.id);
    b.send({ type: 'attack', seq: 1, heavy: false, x: bp.x, z: bp.z, rot: bp.rot, aim: 0 });
    const atk = await c.next('attack', (m) => m.id === bw.you.id, 1000);
    assert.equal(atk.seq, 1);
    // Host leave by the new host closes the room for the guest.
    b.send({ type: 'leave' });
    const closed = await c.next('roomClosed', () => true, 1000);
    assert.equal(closed.reason, 'hostLeft');
    await sleep(120);
    assert.equal(await online(srv.port), 1, 'only Charlie is left connected');
  } finally {
    srv.child.kill();
  }
});
