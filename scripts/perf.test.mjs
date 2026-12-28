// Performance tests for the shared hot paths. The budgets are loose on purpose (about
// five times the time seen on a laptop) so they only catch real slowdowns, not noise.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeHitboxes,
  sweepAgainstHitboxes,
  tipAt,
  hiltAt,
  resolvePlayerCollisions,
  groundHeight,
  lerpAngle,
  clamp,
} from '../src/shared/config.js';
import { OcclusionCuller } from '../src/core/occlusion.js';

const time = (fn) => {
  const t0 = performance.now();
  fn();
  return performance.now() - t0;
};

test('perf: hit sweep for one attacker tick against five targets stays well under budget', () => {
  const targets = Array.from({ length: 5 }, (_, i) => makeHitboxes(2 + i * 0.05, 0.2 * i, i));
  const budgetMs = 2500;
  let checksum = 0;
  const ms = time(() => {
    for (let i = 0; i < 20000; i++) {
      const progress = (i % 10) / 10;
      const a = tipAt(0, 0, 0.2, 0.1, 'sword', progress, false);
      const b = tipAt(0, 0, 0.2, 0.1, 'sword', progress + 0.1, false);
      const ha = hiltAt(0, 0, 0.2, 0.1, 'sword', progress, false);
      const hb = hiltAt(0, 0, 0.2, 0.1, 'sword', progress + 0.1, false);
      for (const boxes of targets) {
        const r = sweepAgainstHitboxes(a.x, a.y, a.z, b.x, b.y, b.z, boxes, 0.13);
        if (r) checksum += 1;
        sweepAgainstHitboxes(ha.x, ha.y, ha.z, hb.x, hb.y, hb.z, boxes, 0.12);
        sweepAgainstHitboxes(ha.x, ha.y, ha.z, a.x, a.y, a.z, boxes, 0.12);
      }
    }
  });
  assert.ok(checksum > 0, 'the benchmark actually resolves hits');
  assert.ok(ms < budgetMs, `20k attacker ticks took ${ms.toFixed(0)} ms (budget ${budgetMs} ms)`);
});

test('perf: movement helpers and ground height are allocation-light and fast', () => {
  const out = { x: 0, z: 0 };
  const budgetMs = 800;
  let acc = 0;
  const ms = time(() => {
    let x = 1.5;
    let z = 2.5;
    for (let i = 0; i < 200000; i++) {
      x += Math.sin(i) * 0.01;
      z += Math.cos(i) * 0.01;
      resolvePlayerCollisions(x, z, 0.42, out);
      acc += groundHeight(out.x, out.z) + clamp(i, 0, 1) + lerpAngle(0.1, 0.2, 0.5);
    }
  });
  assert.ok(Number.isFinite(acc));
  assert.ok(ms < budgetMs, `200k movement steps took ${ms.toFixed(0)} ms (budget ${budgetMs} ms)`);
});

test('perf: pillar occlusion cull per frame for six fighters and 28 props', () => {
  const culler = new OcclusionCuller();
  // The camera sits outside the pillar ring looking in, so some of the sampled fighters
  // are really behind a pillar; from the middle of the arena none would be.
  const cam = { x: 0, y: 2.2, z: 16 };
  const budgetMs = 1500;
  let hidden = 0;
  const ms = time(() => {
    for (let frame = 0; frame < 1000; frame++) {
      for (let i = 0; i < 34; i++) {
        const a = (i / 34) * Math.PI * 2;
        const r = 7 + (i % 5);
        if (culler.isOccluded(cam, Math.sin(a) * r, 0, Math.cos(a) * r, 0.34, 1.8)) hidden += 1;
      }
    }
  });
  assert.ok(hidden > 0, 'the samples include points hidden behind pillars');
  assert.ok(hidden < 34 * 1000, 'and points in plain view');
  const inside = new OcclusionCuller();
  assert.equal(inside.isOccluded({ x: 0, y: 2.2, z: 6 }, 7, 0, 7, 0.34, 1.8), false, 'a clear view from the middle of the arena hides nothing');
  assert.ok(ms < budgetMs, `1000 frames of culling took ${ms.toFixed(0)} ms (budget ${budgetMs} ms)`);
});
