// Software occlusion culling for objects behind pillars.
// Three.js handles frustum culling; this adds an analytic line-of-sight test against
// the pillar cylinders so characters and props fully hidden behind them are skipped.
// The tests use scalar math only, so a per-frame cull creates no arrays or objects.
import { PILLARS, baseGround } from '../shared/config.js';

/** True if the segment camera->target is blocked by pillar cylinder `p`. */
function pillarBlocks(cx, cy, cz, tx, ty, tz, p, baseY) {
  const dx = tx - cx;
  const dz = tz - cz;
  const fx = cx - p.x;
  const fz = cz - p.z;
  const r = p.r + 0.05;
  const A = dx * dx + dz * dz;
  if (A < 1e-6) return false;
  const B = 2 * (fx * dx + fz * dz);
  const C = fx * fx + fz * fz - r * r;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return false;
  const sq = Math.sqrt(disc);
  const inv2A = 1 / (2 * A);
  const t1 = (-B - sq) * inv2A;
  const t2 = (-B + sq) * inv2A;
  const top = baseY + p.height + 0.4;
  if (t1 > 0.015 && t1 < 0.985) {
    const y = cy + (ty - cy) * t1;
    if (y > baseY - 0.2 && y < top) return true;
  }
  if (t2 > 0.015 && t2 < 0.985) {
    const y = cy + (ty - cy) * t2;
    if (y > baseY - 0.2 && y < top) return true;
  }
  // Segment entirely inside the pillar footprint also blocks.
  if (t1 < 0 && t2 > 1) {
    const ymid = (cy + ty) * 0.5;
    if (ymid > baseY - 0.2 && ymid < top) return true;
  }
  return false;
}

export class OcclusionCuller {
  constructor() {
    this.occludedCount = 0;
    this._pillars = PILLARS.map((p) => ({ ...p, baseY: baseGround(p.x, p.z) }));
  }

  _blocked(cx, cy, cz, px, py, pz) {
    const pillars = this._pillars;
    for (let i = 0; i < pillars.length; i++) {
      const p = pillars[i];
      if (pillarBlocks(cx, cy, cz, px, py, pz, p, p.baseY)) return true;
    }
    return false;
  }

  isPointOccluded(cam, px, py, pz) {
    return this._blocked(cam.x, cam.y, cam.z, px, py, pz);
  }

  /**
   * A character/prop is considered fully occluded only when the center and the
   * five surrounding sample points are all blocked by pillars.
   */
  isOccluded(cam, x, y, z, radius = 0.34, height = 1.8) {
    const cx = cam.x;
    const cy = cam.y;
    const cz = cam.z;
    const lowY = y + height * 0.4;
    if (!this._blocked(cx, cy, cz, x, y + height * 0.55, z)) return false;
    if (!this._blocked(cx, cy, cz, x - radius, lowY, z)) return false;
    if (!this._blocked(cx, cy, cz, x + radius, lowY, z)) return false;
    if (!this._blocked(cx, cy, cz, x, lowY, z - radius)) return false;
    if (!this._blocked(cx, cy, cz, x, lowY, z + radius)) return false;
    if (!this._blocked(cx, cy, cz, x, y + height * 0.9, z)) return false;
    return true;
  }

  /** Same test for a low prop centered at (x, y, z) with half-size radius. */
  isPropOccluded(cam, x, y, z, radius = 0.35) {
    return this.isOccluded(cam, x, y - 0.1, z, radius, radius * 2 + 0.35);
  }
}
