// Shared-rule tests for the weapon sweep: the current scalar implementation must give
// exactly the same answer as the plain "collect hits and sort" version it replaced,
// and the zone priority rules (head over torso over limb, then the earlier contact)
// must hold for hand-built hitboxes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WEAPONS, makeHitboxes, sweepAgainstHitboxes, tipAt } from '../src/shared/config.js';

/** Reference version: every hit is copied into a list, then sorted. */
function referenceSweep(ax, ay, az, bx, by, bz, boxes, tipRadius = 0.12) {
  const seg = (cx, cy, cz, r) => {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const fx = ax - cx;
    const fy = ay - cy;
    const fz = az - cz;
    const A = dx * dx + dy * dy + dz * dz;
    const C = fx * fx + fy * fy + fz * fz - r * r;
    if (A < 1e-10) return C <= 0 ? 0 : -1;
    const B = 2 * (fx * dx + fy * dy + fz * dz);
    const disc = B * B - 4 * A * C;
    if (disc < 0) return -1;
    const sq = Math.sqrt(disc);
    const t1 = (-B - sq) / (2 * A);
    const t2 = (-B + sq) / (2 * A);
    if (t1 >= 0 && t1 <= 1) return t1;
    if (t2 >= 0 && t2 <= 1) return 0;
    if (t1 < 0 && t2 > 1) return 0;
    return -1;
  };
  const found = [];
  for (const hb of boxes) {
    const t = seg(hb.x, hb.y, hb.z, hb.radius + tipRadius);
    if (t >= 0) found.push({ ...hb, t });
  }
  if (!found.length) return null;
  const priority = { head: 3, torso: 2, limb: 1 };
  found.sort((a, b) => (priority[b.zone] - priority[a.zone]) || (a.t - b.t));
  return found[0];
}

test('sweep: the scalar version matches the collect-and-sort version in every case', () => {
  // Deterministic pseudo-random generator so a failure can be repeated.
  let seed = 0x5eed1234;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const ids = Object.keys(WEAPONS);
  let compared = 0;
  let hits = 0;
  for (let i = 0; i < 6000; i++) {
    const w = WEAPONS[ids[i % ids.length]];
    const tx = (rnd() - 0.5) * 5;
    const tz = (rnd() - 0.5) * 5;
    const boxes = makeHitboxes(tx, tz, rnd() * Math.PI * 2);
    const px = tx + (rnd() - 0.5) * 4;
    const pz = tz + (rnd() - 0.5) * 4;
    const rot = Math.atan2(tx - px, tz - pz) + (rnd() - 0.5);
    const aim = rnd() * 2 - 1;
    const heavy = rnd() < 0.5;
    // Four segment shapes: a forward swing, a backward cut, and two sweeps across.
    const p0 = rnd() * 0.4;
    const p1 = p0 + 0.05 + rnd() * 0.08;
    const a = tipAt(px, pz, rot, aim, w.id, p0, heavy);
    const b = tipAt(px, pz, rot, aim, w.id, p1, heavy);
    const c = tipAt(px, pz, rot, aim + 0.4, w.id, p0, heavy);
    const d = tipAt(px, pz, rot, aim - 0.4, w.id, p1, heavy);
    for (const [s, e] of [[a, b], [b, a], [a, c], [d, b]]) {
      const want = referenceSweep(s.x, s.y, s.z, e.x, e.y, e.z, boxes, w.tipRadius);
      const got = sweepAgainstHitboxes(s.x, s.y, s.z, e.x, e.y, e.z, boxes, w.tipRadius);
      compared++;
      if (want === null) {
        assert.equal(got, null);
        continue;
      }
      hits++;
      assert.ok(got, 'a hit was found by the reference');
      assert.deepEqual(got, want);
      assert.deepEqual(Object.keys(got), Object.keys(want), 'same fields in the same order');
    }
  }
  // The sample must actually exercise hits, not just misses.
  assert.ok(hits > compared * 0.03, `only ${hits} of ${compared} test sweeps connected`);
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
