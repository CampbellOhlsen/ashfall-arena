// Full-match and host-handover tests: a round played to the score limit, the rematch,
// and what happens to the room when the host's connection drops without a leave.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, connect, online, sleep, snap, playerIn, duel } from './helpers.mjs';
import { GAME } from '../src/shared/config.js';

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

test('chained host handover: three dropped hosts in a row pass the room down the slots', async () => {
  const srv = await startServer();
  try {
    const a = await connect(srv.port, 'Alpha', '', 'duelist');
    const aw = await a.next('welcome');
    const b = await connect(srv.port, 'Bravo', aw.room, 'raider');
    const bw = await b.next('welcome');
    const c = await connect(srv.port, 'Charlie', aw.room, 'warden');
    const cw = await c.next('welcome');
    const d = await connect(srv.port, 'Delta', aw.room, 'juggernaut');
    const dw = await d.next('welcome');
    const ids = { a: aw.you.id, b: bw.you.id, c: cw.you.id, d: dw.you.id };
    a.send({ type: 'start' });
    for (const cl of [a, b, c, d]) await cl.next('roundStart', () => true, 1500);
    await sleep(120);
    assert.equal(snap(d).hostId, ids.a);
    assert.deepEqual(snap(d).players.map((p) => p.slot), [0, 1, 2, 3]);

    // First drop: Alpha is gone, Bravo (slot 1) is host, the round is still playing.
    b.clear('snapshot'); c.clear('snapshot'); d.clear('snapshot');
    a.ws.terminate();
    const sb = await b.next('snapshot', (m) => m.snapshot.hostId === ids.b, 2000);
    const sc1 = await c.next('snapshot', (m) => m.snapshot.hostId === ids.b, 2000);
    const sd1 = await d.next('snapshot', (m) => m.snapshot.hostId === ids.b, 2000);
    for (const s of [sb, sc1, sd1]) {
      assert.equal(s.snapshot.phase, 'playing');
      assert.equal(s.snapshot.players.length, 3);
      assert.ok(!s.snapshot.players.some((p) => p.id === ids.a), 'Alpha is gone from the snapshot');
      assert.equal(s.snapshot.players.find((p) => p.id === ids.b).host, true);
      assert.equal(s.snapshot.players.find((p) => p.id === ids.c).host, false);
    }
    // The new host is really in charge: Bravo's swing goes out to the others.
    b.clear('attack'); c.clear('attack');
    const bp = sb.snapshot.players.find((p) => p.id === ids.b);
    b.send({ type: 'attack', seq: 1, heavy: false, x: bp.x, z: bp.z, rot: bp.rot, aim: 0 });
    await c.next('attack', (m) => m.id === ids.b, 1000);

    // Second drop: the new host drops too; Charlie (slot 2) becomes host.
    c.clear('snapshot'); d.clear('snapshot');
    b.ws.terminate();
    const sc2 = await c.next('snapshot', (m) => m.snapshot.hostId === ids.c, 2000);
    const sd2 = await d.next('snapshot', (m) => m.snapshot.hostId === ids.c, 2000);
    for (const s of [sc2, sd2]) {
      assert.equal(s.snapshot.phase, 'playing');
      assert.equal(s.snapshot.players.length, 2);
      assert.ok(!s.snapshot.players.some((p) => p.id === ids.b), 'Bravo is gone from the snapshot');
      assert.equal(s.snapshot.players.find((p) => p.id === ids.c).host, true);
      assert.equal(s.snapshot.players.find((p) => p.id === ids.d).host, false);
    }

    // Third drop: Charlie goes as well; Delta is alone and is the host.
    d.clear('snapshot');
    c.ws.terminate();
    const sd3 = await d.next('snapshot', (m) => m.snapshot.hostId === ids.d, 2000);
    assert.equal(sd3.snapshot.phase, 'playing', 'the round is still running for the last player');
    assert.equal(sd3.snapshot.players.length, 1);
    assert.equal(sd3.snapshot.players[0].id, ids.d);
    assert.equal(sd3.snapshot.players[0].host, true);
    assert.equal(await online(srv.port), 1);
    // The lone host can still play: a swing is accepted and shows in the snapshot.
    const dp = sd3.snapshot.players[0];
    d.clear('snapshot');
    d.send({ type: 'attack', seq: 1, heavy: false, x: dp.x, z: dp.z, rot: dp.rot, aim: 0 });
    await d.next('snapshot', (m) => {
      const p = m.snapshot.players[0];
      return !!(p && p.atk && p.atk.seq === 1);
    }, 1000);
    // A guest start request on an empty guest list is not possible now; the host's own
    // start works again (next round) and a leave by the last player closes the room.
    d.clear('left');
    d.send({ type: 'leave' });
    await d.next('left', () => true, 1000);
    await sleep(120);
    assert.equal(await online(srv.port), 0);
  } finally {
    srv.child.kill();
  }
});

test('host handover mid-fight: the host drops right after the killing blow is sent; the victim inherits the room', async () => {
  const srv = await startServer();
  try {
    const { host, guest, hostId, guestId } = await duel(srv.port, 'duelist', 'raider');
    // Walk the host next to the guest at chest distance, the same way the game client moves.
    const g0 = snap(guest).players.find((p) => p.id === guestId);
    const spot = { x: g0.x + 2.15, z: g0.z };
    let cur = { x: snap(host).players.find((p) => p.id === hostId).x, z: snap(host).players.find((p) => p.id === hostId).z };
    for (let i = 0; i < 400; i++) {
      const dx = spot.x - cur.x;
      const dz = spot.z - cur.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.03) break;
      const st = Math.min(0.1, d);
      cur = { x: cur.x + (dx / d) * st, z: cur.z + (dz / d) * st };
      host.send({ type: 'state', x: cur.x, z: cur.z, rot: 0, aim: 1 });
      await sleep(25);
    }
    const rot = Math.atan2(g0.x - spot.x, g0.z - spot.z);
    host.send({ type: 'state', x: spot.x, z: spot.z, rot, aim: 1 });
    await sleep(80);

    // First heavy head hit: 72 damage, not a kill (the raider has 106 health).
    host.clear('hit');
    host.send({ type: 'attack', seq: 1, heavy: true, x: spot.x, z: spot.z, rot, aim: 1 });
    const first = await host.next('hit', (m) => m.attacker === hostId && m.target === guestId, 2000);
    assert.equal(first.killed, false);
    assert.equal(first.zone, 'head');
    await sleep(1300);

    // Second heavy head hit kills. As soon as the victim has the kill message, drop the
    // host socket: no ragdoll pose is relayed, the room changes hands during the fight.
    guest.clear('kill');
    host.send({ type: 'attack', seq: 2, heavy: true, x: spot.x, z: spot.z, rot, aim: 1 });
    const kill = await guest.next('kill', (m) => m.victimId === guestId, 2500);
    host.ws.terminate();
    assert.equal(kill.killerId, hostId);
    assert.equal(kill.headshot, true);
    assert.equal(kill.authority, hostId, 'the kill names the old host as the ragdoll authority');

    const s1 = await guest.next('snapshot', (m) => m.snapshot.hostId === guestId && m.snapshot.players.some((p) => p.id === guestId && !p.alive), 2500);
    assert.equal(s1.snapshot.phase, 'playing', 'the round keeps running after the host drops');
    assert.equal(s1.snapshot.players.length, 1);
    assert.ok(!s1.snapshot.players.some((p) => p.id === hostId), 'the dropped host is gone');
    const me = s1.snapshot.players[0];
    assert.equal(me.id, guestId);
    assert.equal(me.host, true);
    assert.equal(me.alive, false);
    assert.equal(me.deaths, 1);
    assert.equal(me.respawnIn > 0, true, 'the victim still has a respawn timer to serve');
    assert.equal(me.score, 0);

    // The new host is eligible for the respawn: the round carries on with it in play.
    const s2 = await guest.next('snapshot', (m) => {
      const p = m.snapshot.players.find((x) => x.id === guestId);
      return !!(p && p.alive && p.host);
    }, 4500);
    assert.equal(s2.snapshot.phase, 'playing');
    assert.equal(s2.snapshot.hostId, guestId);
    // A start request during a running round changes nothing (the new host must wait
    // for the round to end), and the guest is no longer told it is not the host.
    guest.clear('error');
    guest.clear('roundStart');
    guest.send({ type: 'start' });
    await sleep(120);
    assert.equal(guest.inbox.filter((m) => m.type === 'roundStart' || m.type === 'error').length, 0);
    assert.equal(snap(guest).phase, 'playing');
    assert.equal(playerIn(guest, guestId).alive, true);
  } finally {
    srv.child.kill();
  }
});
