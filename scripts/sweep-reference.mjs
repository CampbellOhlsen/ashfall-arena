// Reference version of the weapon sweep: every hit is copied into a list, then sorted.
// Kept beside the tests so the scalar sweepAgainstHitboxes in src/shared/config.js can
// be checked against the older, plainly written rule, in Node and in a real browser.

/** Solve the swept segment against one sphere; first contact t in [0, 1], or -1 on a miss. */
function sweepSegment(ax, ay, az, bx, by, bz, cx, cy, cz, r) {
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
}

/**
 * Old collect-and-sort sweep: return the best hitbox (as a copy with `t`) or null.
 * Head beats torso beats limb; within one zone the earlier contact wins.
 */
export function referenceSweep(ax, ay, az, bx, by, bz, boxes, tipRadius = 0.12) {
  const found = [];
  for (const hb of boxes) {
    const t = sweepSegment(ax, ay, az, bx, by, bz, hb.x, hb.y, hb.z, hb.radius + tipRadius);
    if (t >= 0) found.push({ ...hb, t });
  }
  if (!found.length) return null;
  const priority = { head: 3, torso: 2, limb: 1 };
  found.sort((a, b) => (priority[b.zone] - priority[a.zone]) || (a.t - b.t));
  return found[0];
}

/**
 * Run the seeded comparison of the scalar sweep against the reference sweep.
 * Pure JavaScript with no imports, so the same function runs in Node and in the browser.
 * Returns { compared, hits, mismatches, firstMismatch }.
 */
export function compareSweeps(cfg, rounds = 6000) {
  const { WEAPONS, hitboxesAt, tipAt, sweepAgainstHitboxes } = cfg;
  let seed = 0x5eed1234;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const ids = Object.keys(WEAPONS);
  let compared = 0;
  let hits = 0;
  let mismatches = 0;
  let firstMismatch = null;
  for (let i = 0; i < rounds; i++) {
    const w = WEAPONS[ids[i % ids.length]];
    const tx = (rnd() - 0.5) * 5;
    const tz = (rnd() - 0.5) * 5;
    const boxes = hitboxesAt(tx, tz, rnd() * Math.PI * 2);
    const px = tx + (rnd() - 0.5) * 4;
    const pz = tz + (rnd() - 0.5) * 4;
    const rot = Math.atan2(tx - px, tz - pz) + (rnd() - 0.5);
    const aim = rnd() * 2 - 1;
    const heavy = rnd() < 0.5;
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
      let same;
      if (want === null) {
        same = got === null;
      } else {
        same = !!got && Object.keys(got).join(',') === Object.keys(want).join(',') &&
          Object.keys(want).every((k) => got[k] === want[k]);
      }
      if (!same) {
        mismatches++;
        if (!firstMismatch) firstMismatch = { want, got };
      }
      if (got) hits++;
    }
  }
  return { compared, hits, mismatches, firstMismatch };
}
