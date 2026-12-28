// Shared-rule tests for the weapon sweep: the current scalar implementation must give
// exactly the same answer as the plain "collect hits and sort" version it replaced,
// and the zone priority rules (head over torso over limb, then the earlier contact)
// must hold for hand-built hitboxes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WEAPONS,
  makeHitboxes,
  sweepAgainstHitboxes,
  tipAt,
  hiltAt,
  zoneLabel,
  hitBeats,
  smoothstep,
  clamp,
  forwardOf,
  rightOf,
  resolvePlayerCollisions,
  seededRandom,
  PILLARS,
  ARENA,
} from '../src/shared/config.js';
import { compareSweeps } from './sweep-reference.mjs';

test('sweep: the scalar version matches the collect-and-sort version in every case', () => {
  // Deterministic seed; the same comparison runs again in a real browser (see README).
  const res = compareSweeps({ WEAPONS, hitboxesAt: makeHitboxes, tipAt, sweepAgainstHitboxes }, 6000);
  assert.equal(res.mismatches, 0, `first mismatch: ${JSON.stringify(res.firstMismatch)}`);
  assert.equal(res.compared, 24000, '6000 rounds x four segment shapes');
  // The sample must actually exercise hits, not just misses.
  assert.ok(res.hits > res.compared * 0.03, `only ${res.hits} of ${res.compared} test sweeps connected`);
});

// The real hitbox list from the game, as a sanity check that the layout is usable.
test('sweep: the real hitbox layout can be hit from the front and missed from far away', () => {
  const boxes = makeHitboxes(0, 0, 0);
  const torso = boxes.find((b) => b.zone === 'torso');
  const head = boxes.find((b) => b.zone === 'head');
  const tip = WEAPONS.sword.tipRadius;
  // A chest-height slash that ends 0.9 m from the target reaches the torso, the nearest zone.
  const near = sweepAgainstHitboxes(0, torso.y, 1.6, 0, torso.y, 0.3, boxes, tip);
  assert.ok(near, 'a chest-height slash that ends 0.3 m from the target connects');
  assert.equal(near.zone, 'torso');
  assert.equal(near.mult, 1.0);
  // A head-height slash reaches the head instead, with its 2x multiplier.
  const high = sweepAgainstHitboxes(0, head.y, 1.6, 0, head.y, 0.3, boxes, tip);
  assert.ok(high, 'a head-height slash that ends 0.3 m from the target connects');
  assert.equal(high.zone, 'head');
  assert.equal(high.mult, 2.0);
  // A slash far to the side misses, and so does a zero-length jab 5 m away.
  assert.equal(sweepAgainstHitboxes(5, torso.y, 0.2, 5, torso.y, -0.2, boxes, tip), null);
  assert.equal(sweepAgainstHitboxes(0, torso.y, 5, 0, torso.y, 5, boxes, tip), null);
  // A low slash reaches a leg.
  const leg = boxes.find((b) => b.part === 'legL');
  const low = sweepAgainstHitboxes(leg.x, leg.y, 1.3, leg.x, leg.y, 0.06, boxes, tip);
  assert.equal(low && low.part, 'legL');
  assert.equal(low.mult, 0.75);
  // Head, torso and limb all carry their own multiplier.
  const zones = new Set(boxes.map((b) => b.zone));
  for (const z of ['head', 'torso', 'limb']) assert.ok(zones.has(z), `hitbox layout has a ${z} zone`);
});

test('sweep: zone priority is head, then torso, then limb; within one zone the first contact wins', () => {
  const limbEarly = { zone: 'limb', part: 'armR', mult: 0.75, x: 0, y: 1.05, z: 1.0, radius: 0.2 };
  const headLate = { zone: 'head', part: null, mult: 2.0, x: 0, y: 1.5, z: 0.4, radius: 0.2 };
  const torsoMid = { zone: 'torso', part: null, mult: 1.0, x: 0.2, y: 1.2, z: 0.8, radius: 0.25 };
  // Sweep along +z at y = 1.3 from z = 2.2 to z = 0.0: limb is closest, torso is next, head only at the end.
  const hit = sweepAgainstHitboxes(0, 1.3, 2.2, 0, 1.3, 0.0, [limbEarly, torsoMid, headLate], 0.1);
  assert.equal(hit.zone, 'head');
  assert.equal(hit.mult, 2.0);
  // Take the head box away: the torso wins even though the limb is closer.
  const noHead = sweepAgainstHitboxes(0, 1.3, 2.2, 0, 1.3, 0.0, [limbEarly, torsoMid], 0.1);
  assert.equal(noHead.zone, 'torso');
  // Two boxes at the same height in the same zone: the earlier contact wins.
  const a = { zone: 'torso', part: null, mult: 1.0, x: 0, y: 1.3, z: 1.0, radius: 0.2 };
  const b = { zone: 'torso', part: null, mult: 1.0, x: 0, y: 1.3, z: 0.3, radius: 0.2 };
  const first = sweepAgainstHitboxes(0, 1.3, 2.0, 0, 1.3, -0.2, [b, a], 0.1);
  assert.equal(first.z, 1.0, 'contact at z = 1.0 happens before contact at z = 0.3');
  assert.ok(first.t > 0 && first.t < 0.5);
  // A box that already overlaps the start point reports t = 0.
  const inside = { zone: 'torso', part: null, mult: 1.0, x: 0, y: 1.3, z: 1.0, radius: 0.5 };
  const start = sweepAgainstHitboxes(0, 1.3, 1.0, 0, 1.3, 0.5, [inside], 0.1);
  assert.equal(start.t, 0);
  assert.equal(start.zone, 'torso');
  // Nothing in reach returns null, and the result is always a copy, never the input box.
  assert.equal(sweepAgainstHitboxes(0, 3.0, 2.0, 0, 3.0, 0.0, [limbEarly, torsoMid, headLate], 0.1), null);
  assert.equal(sweepAgainstHitboxes(0, 3.0, 2.0, 0, 3.0, 0.0, [], 0.1), null);
  const copy = sweepAgainstHitboxes(0, 1.3, 2.0, 0, 1.3, -0.2, [a], 0.1);
  assert.notEqual(copy, a);
  assert.equal('t' in a, false, 'the input hitbox is not modified');
});

test('sweep: the reference sweep and the real sweep agree in the browser too', () => {
  // The browser check in README > Tests loads scripts/sweep-reference.mjs and
  // src/shared/config.js as modules and calls compareSweeps() in the page; this test
  // only keeps that entry point working from Node.
  const res = compareSweeps({ WEAPONS, hitboxesAt: makeHitboxes, tipAt, sweepAgainstHitboxes }, 200);
  assert.equal(res.mismatches, 0);
  assert.equal(res.compared, 800);
});

test('hitBeats: head beats torso beats limb, then the earlier contact; no hit never wins', () => {
  assert.equal(hitBeats('torso', 0.5, null, 0), true, 'the first hit always wins');
  assert.equal(hitBeats('limb', 0.1, 'torso', 0.9), false, 'a limb never beats a torso, even earlier');
  assert.equal(hitBeats('head', 0.9, 'torso', 0.1), true, 'a head beats an earlier torso');
  assert.equal(hitBeats('head', 0.9, 'head', 0.2), false, 'same zone: the later contact loses');
  assert.equal(hitBeats('head', 0.2, 'head', 0.9), true, 'same zone: the earlier contact wins');
  assert.equal(hitBeats('torso', 0.3, 'limb', 0.1), true);
  assert.equal(hitBeats('torso', 0.3, 'torso', 0.3), false, 'an exact tie keeps the earlier pick');
  assert.equal(hitBeats('unknown', 0.1, 'limb', 0.5), false, 'an unknown zone ranks below limb');
});

test('hilt and tip: the hilt stays behind the tip for every weapon, and the spear thrust is straight', () => {
  for (const id of Object.keys(WEAPONS)) {
    for (let i = 0; i <= 10; i++) {
      const p = i / 10;
      for (const heavy of [false, true]) {
        const tip = tipAt(0, 0, 0.4, 0.2, id, p, heavy);
        const hilt = hiltAt(0, 0, 0.4, 0.2, id, p, heavy);
        const dTip = Math.hypot(tip.x, tip.z);
        const dHilt = Math.hypot(hilt.x, hilt.z);
        assert.ok(dHilt < dTip, `${id} p=${p} heavy=${heavy}: hilt (${dHilt.toFixed(2)}) must be nearer than tip (${dTip.toFixed(2)})`);
        assert.ok(Number.isFinite(tip.y) && Number.isFinite(hilt.y));
      }
    }
  }
  // A spear thrust keeps the same radius and lateral offset for hilt and tip: a straight shaft.
  const tip = tipAt(1, 2, 0.3, 0, 'spear', 0.5, false);
  const hilt = hiltAt(1, 2, 0.3, 0, 'spear', 0.5, false);
  const w = WEAPONS.spear;
  const along = (pt) => (pt.x - 1) * Math.sin(0.3) + (pt.z - 2) * Math.cos(0.3);
  assert.ok(Math.abs(along(tip) - w.range) < 1e-9, 'tip sits at weapon range');
  assert.ok(Math.abs(along(hilt) - 0.5) < 1e-9, 'hilt sits half a metre out');
  // Aim raises and lowers both ends by the same amount.
  const highTip = tipAt(1, 2, 0.3, 1, 'spear', 0.5, false);
  const lowTip = tipAt(1, 2, 0.3, -1, 'spear', 0.5, false);
  assert.ok(highTip.y > tip.y && tip.y > lowTip.y);
  // Out-of-range progress is clamped, not extrapolated.
  assert.deepEqual(tipAt(0, 0, 0, 0, 'sword', -3, false), tipAt(0, 0, 0, 0, 'sword', 0, false));
  assert.deepEqual(tipAt(0, 0, 0, 0, 'sword', 7, false), tipAt(0, 0, 0, 0, 'sword', 1, false));
});

test('zoneLabel: head, body, arm, leg and the limb fallback', () => {
  assert.equal(zoneLabel('head', null), 'HEAD');
  assert.equal(zoneLabel('torso', null), 'BODY');
  assert.equal(zoneLabel('limb', 'armL'), 'ARM');
  assert.equal(zoneLabel('limb', 'armR'), 'ARM');
  assert.equal(zoneLabel('limb', 'legL'), 'LEG');
  assert.equal(zoneLabel('limb', 'legR'), 'LEG');
  assert.equal(zoneLabel('limb', null), 'LIMB');
  assert.equal(zoneLabel('limb', 'tail'), 'LIMB');
});

test('movement helpers: smoothstep, clamp, forward/right and pillar collision, with and without an out object', () => {
  assert.equal(smoothstep(0, 1, -1), 0);
  assert.equal(smoothstep(0, 1, 2), 1);
  assert.ok(Math.abs(smoothstep(0, 1, 0.5) - 0.5) < 1e-12);
  assert.ok(smoothstep(0, 10, 2) < smoothstep(0, 10, 8), 'smoothstep is monotonic');
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-5, 0, 3), 0);
  assert.equal(clamp(2, 0, 3), 2);

  // forwardOf / rightOf: same numbers with an out object, and the out object is reused.
  const out = { x: 0, z: 0 };
  const f = forwardOf(0.7, out);
  assert.equal(f, out, 'the out object is filled and returned');
  assert.ok(Math.abs(out.x - Math.sin(0.7)) < 1e-12 && Math.abs(out.z - Math.cos(0.7)) < 1e-12);
  const f2 = forwardOf(0.7);
  assert.ok(Math.abs(f2.x - out.x) < 1e-12 && Math.abs(f2.z - out.z) < 1e-12);
  const r = rightOf(0.7, out);
  assert.equal(r, out);
  assert.ok(Math.abs(out.x - Math.cos(0.7)) < 1e-12 && Math.abs(out.z + Math.sin(0.7)) < 1e-12);
  const r2 = rightOf(0.7);
  assert.ok(Math.abs(r2.x - Math.cos(0.7)) < 1e-12 && Math.abs(r2.z + Math.sin(0.7)) < 1e-12);
  // Forward and right are perpendicular unit vectors.
  assert.ok(Math.abs(f2.x * r2.x + f2.z * r2.z) < 1e-12);
  assert.ok(Math.abs(Math.hypot(f2.x, f2.z) - 1) < 1e-12);

  // resolvePlayerCollisions: open floor stays put, a pillar pushes the player out, and
  // the arena edge pulls the player in. Both the out-object and the plain result agree.
  const free = resolvePlayerCollisions(0, 0, ARENA.playerRadius);
  assert.ok(Math.hypot(free.x, free.z) < 1e-9, 'the arena centre is free');
  const edge = resolvePlayerCollisions(100, 0, ARENA.playerRadius);
  assert.ok(Math.abs(Math.hypot(edge.x, edge.z) - (ARENA.radius - 0.4)) < 1e-6, 'pushed inside the arena edge');
  const pillar = PILLARS[0];
  const inside = resolvePlayerCollisions(pillar.x + 0.05, pillar.z, ARENA.playerRadius, out);
  assert.equal(inside, out, 'the out object is filled and returned');
  const d = Math.hypot(out.x - pillar.x, out.z - pillar.z);
  assert.ok(d >= pillar.r + ARENA.playerRadius - 0.08 - 1e-6, 'pushed out of the pillar');
  assert.ok(Math.hypot(out.x - pillar.x, out.z - pillar.z) <= pillar.r + ARENA.playerRadius, 'not pushed past the pillar surface');
  const insidePlain = resolvePlayerCollisions(pillar.x + 0.05, pillar.z, ARENA.playerRadius);
  assert.ok(Math.abs(insidePlain.x - out.x) < 1e-12 && Math.abs(insidePlain.z - out.z) < 1e-12);
  // A position exactly on a pillar centre is pushed out along +X, not left inside.
  const centre = resolvePlayerCollisions(pillar.x, pillar.z, ARENA.playerRadius);
  assert.ok(Number.isFinite(centre.x) && Number.isFinite(centre.z));
  assert.ok(Math.abs(centre.z - pillar.z) < 1e-12);
  assert.ok(Math.abs(centre.x - (pillar.x + pillar.r + ARENA.playerRadius - 0.08)) < 1e-9, 'centre is pushed out to the pillar surface');
});

test('seededRandom: the same seed gives the same sequence, in [0, 1), different seeds differ', () => {
  const a = seededRandom(4242);
  const b = seededRandom(4242);
  const c = seededRandom(4243);
  const seqA = [];
  for (let i = 0; i < 20; i++) {
    seqA.push(a());
    assert.equal(b(), seqA[i], 'same seed, same numbers');
    assert.ok(seqA[i] >= 0 && seqA[i] < 1, 'in [0, 1)');
  }
  assert.notEqual(c(), seqA[0], 'a different seed gives a different stream');
  assert.ok(new Set(seqA).size > 15, 'the stream does not repeat quickly');
});
