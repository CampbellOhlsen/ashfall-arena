// Shared rules used by both the browser client and the Node game server.
// Keep this file free of browser-only or Node-only imports.

export const GAME = {
  maxPlayers: 6,
  roundSeconds: 100,
  scoreLimit: 8,
  respawnMs: 2600,
  tickRate: 60,
  snapshotRate: 20,
  stateRate: 20,
  parryWindowMs: 230,
  parryStunMs: 950,
  guardBreakStunMs: 800,
  dodgeMs: 280,
  dodgeStamina: 20,
  dodgeCooldownMs: 420,
  blockStaminaRegen: 2.5,
  baseStaminaRegen: 17,
  staminaRegenDelayMs: 750,
  maxStamina: 100,
  maxHealth: 100,
  heavyDamageMult: 1.5,
  heavyStaminaMult: 1.55,
  hitReactMs: 420,
  activeRagdollMs: 560,
  walkSpeed: 2.1,
  runSpeed: 5.2,
  blockMoveMult: 0.48,
  attackMoveMult: 0.6,
  heavyMoveMult: 0.35,
  turnLerpRemote: 14,
};

export const WEAPON_IDS = ['sword', 'axe', 'hammer', 'spear'];
export const ARMOR_IDS = ['vanguard', 'sentinel', 'ironclad'];

export const WEAPONS = {
  sword: {
    id: 'sword',
    name: 'Sword',
    tagline: 'Quick and balanced',
    damage: 24,
    windup: 0.21,
    active: 0.17,
    recover: 0.31,
    stamina: 12,
    range: 2.5,
    arc: 2.35,
    tipRadius: 0.13,
    lunge: 0.0,
    heavyLunge: 0.55,
    knockback: 4.4,
    trail: 0x9fe8ff,
  },
  axe: {
    id: 'axe',
    name: 'Axe',
    tagline: 'Wide cuts, heavy step',
    damage: 31,
    windup: 0.31,
    active: 0.19,
    recover: 0.42,
    stamina: 17,
    range: 2.35,
    arc: 2.05,
    tipRadius: 0.16,
    lunge: 0.28,
    heavyLunge: 0.82,
    knockback: 5.8,
    trail: 0xffc36b,
  },
  hammer: {
    id: 'hammer',
    name: 'Hammer',
    tagline: 'Slow, crushing, guard breaker',
    damage: 38,
    windup: 0.43,
    active: 0.19,
    recover: 0.52,
    stamina: 22,
    range: 2.4,
    arc: 1.9,
    tipRadius: 0.19,
    lunge: 0.38,
    heavyLunge: 1.0,
    knockback: 8.2,
    trail: 0xff9657,
  },
  spear: {
    id: 'spear',
    name: 'Spear',
    tagline: 'Long reach, narrow thrust',
    damage: 22,
    windup: 0.24,
    active: 0.14,
    recover: 0.34,
    stamina: 11,
    range: 3.2,
    arc: 0.62,
    tipRadius: 0.11,
    lunge: 0.22,
    heavyLunge: 0.68,
    knockback: 4.8,
    trail: 0xc6ffd0,
  },
};

export const ARMORS = {
  vanguard: {
    id: 'vanguard',
    name: 'Vanguard',
    tagline: 'Light leather and cloth',
    armorRating: 1,
    trim: 0x8a6a45,
    secondary: 0x3b3128,
    metal: 0.35,
    rough: 0.62,
  },
  sentinel: {
    id: 'sentinel',
    name: 'Sentinel',
    tagline: 'Balanced plate',
    armorRating: 2,
    trim: 0xa9b2bd,
    secondary: 0x3c4652,
    metal: 0.9,
    rough: 0.38,
  },
  ironclad: {
    id: 'ironclad',
    name: 'Ironclad',
    tagline: 'Heavy blackened steel',
    armorRating: 3,
    trim: 0x5c626d,
    secondary: 0x262a31,
    metal: 0.95,
    rough: 0.46,
  },
};

export const PLAYER_COLORS = [0x2f7fa8, 0xa8382f, 0x4f8f4a, 0xa67a25, 0x7b4aa8, 0x2f9188];

export function attackTiming(weaponId, heavy = false) {
  const w = WEAPONS[weaponId] || WEAPONS.sword;
  const windup = w.windup * (heavy ? 1.3 : 1);
  const active = w.active * (heavy ? 1.12 : 1);
  const recover = w.recover * (heavy ? 1.25 : 1);
  return { windup, active, recover, total: windup + active + recover };
}

export function attackStamina(weaponId, heavy = false) {
  const w = WEAPONS[weaponId] || WEAPONS.sword;
  return Math.round(w.stamina * (heavy ? GAME.heavyStaminaMult : 1));
}

export function attackDamage(weaponId, heavy = false) {
  const w = WEAPONS[weaponId] || WEAPONS.sword;
  return Math.round(w.damage * (heavy ? GAME.heavyDamageMult : 1));
}

// ---------------------------------------------------------------------------
// Arena layout and height function
// ---------------------------------------------------------------------------

export const ARENA = {
  name: 'The Ashen Court',
  radius: 19.4,
  groundSize: 48,
  playerRadius: 0.42,
  dais: { topRadius: 3.2, stepRadius: 3.62, topHeight: 0.3, stepHeight: 0.15 },
};

function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function baseGround(x, z) {
  return (
    0.055 * Math.sin(x * 0.33 + 1.1) * Math.cos(z * 0.29 - 0.4) +
    0.035 * Math.sin((x + z) * 0.52) +
    0.02 * Math.cos(x * 0.81 - z * 0.63)
  );
}

// walkable height at any arena point: uneven flagstones outside, two-step dais inside
export function groundHeight(x, z) {
  const base = baseGround(x, z);
  const r = Math.hypot(x, z);
  const d = ARENA.dais;
  if (r < d.stepRadius) {
    return Math.max(base, r < d.topRadius ? d.topHeight : d.stepHeight);
  }
  return base;
}

const PILLAR_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315];
const PILLAR_HEIGHTS = [5.9, 3.9, 3.1, 5.2, 4.5, 2.8, 5.6, 4.0];
const PILLAR_RADII = [10.8, 11.0, 10.5, 11.1, 10.7, 10.9, 10.6, 11.05];

export const PILLARS = PILLAR_ANGLES.map((deg, i) => {
  const a = (deg * Math.PI) / 180;
  return {
    id: i,
    x: Math.sin(a) * PILLAR_RADII[i],
    z: Math.cos(a) * PILLAR_RADII[i],
    r: 0.82,
    height: PILLAR_HEIGHTS[i],
    broken: i % 2 === 1 || i === 5,
    angle: a,
    torch: [0, 1, 2, 4, 6, 7].includes(i),
    torchHeight: 2.35 + (i % 3) * 0.08,
  };
});

export const SPAWNS = Array.from({ length: 6 }, (_, i) => {
  const a = ((22.5 + i * 60) * Math.PI) / 180;
  const x = Math.sin(a) * 6.4;
  const z = Math.cos(a) * 6.4;
  return { x, z, rot: Math.atan2(-x, -z) };
});

export function clampToArena(x, z, margin = 0) {
  const r = Math.hypot(x, z);
  const max = ARENA.radius - margin;
  if (r <= max) return { x, z };
  const s = max / r;
  return { x: x * s, z: z * s };
}

// Push a circle (player) out of the solid pillars. Returns adjusted x,z.
export function resolvePlayerCollisions(x, z, radius = ARENA.playerRadius) {
  let px = x;
  let pz = z;
  for (const p of PILLARS) {
    const dx = px - p.x;
    const dz = pz - p.z;
    const d2 = dx * dx + dz * dz;
    const minD = p.r + radius - 0.08;
    if (d2 < minD * minD) {
      const d = Math.sqrt(d2) || 0.0001;
      px = p.x + (dx / d) * minD;
      pz = p.z + (dz / d) * minD;
    }
  }
  const c = clampToArena(px, pz, 0.4);
  return { x: c.x, z: c.z };
}

// forward for a yaw rotation: local +Z rotated around +Y
export function forwardOf(rot) {
  return { x: Math.sin(rot), z: Math.cos(rot) };
}

export function rightOf(rot) {
  return { x: Math.cos(rot), z: -Math.sin(rot) };
}

// ---------------------------------------------------------------------------
// Hitboxes and tip sweep
// ---------------------------------------------------------------------------

export const ZONE_MULT = { head: 2.0, torso: 1.0, limb: 0.75 };

// Hitboxes are spheres in world space. A player has six of them.
export function makeHitboxes(x, z, rot) {
  const gy = groundHeight(x, z);
  const r = rightOf(rot);
  return [
    { zone: 'head', x, y: gy + 1.7, z, radius: 0.25, mult: ZONE_MULT.head },
    { zone: 'torso', x, y: gy + 1.14, z, radius: 0.36, mult: ZONE_MULT.torso },
    { zone: 'limb', part: 'armL', x: x + r.x * 0.43, y: gy + 1.18, z: z + r.z * 0.43, radius: 0.18, mult: ZONE_MULT.limb },
    { zone: 'limb', part: 'armR', x: x - r.x * 0.43, y: gy + 1.18, z: z - r.z * 0.43, radius: 0.18, mult: ZONE_MULT.limb },
    { zone: 'limb', part: 'legL', x: x + r.x * 0.16, y: gy + 0.48, z: z + r.z * 0.16, radius: 0.22, mult: ZONE_MULT.limb },
    { zone: 'limb', part: 'legR', x: x - r.x * 0.16, y: gy + 0.48, z: z - r.z * 0.16, radius: 0.22, mult: ZONE_MULT.limb },
  ];
}

// Position of the weapon tip during the active part of a swing.
// p: 0..1 through the active window.
export function tipAt(x, z, rot, aim, weaponId, p, heavy = false) {
  const w = WEAPONS[weaponId] || WEAPONS.sword;
  const r = Math.max(0, Math.min(1, p));
  const y = groundHeight(x, z) + 1.2 + aim * 0.62 + Math.sin(r * Math.PI) * 0.05;
  if (w.arc < 1) {
    // Spear: a straight thrust with a small lateral sweep.
    const fx = Math.sin(rot) * w.range;
    const fz = Math.cos(rot) * w.range;
    const rx = Math.cos(rot);
    const rz = -Math.sin(rot);
    const lateral = (r - 0.5) * 0.34;
    return { x: x + fx + rx * lateral, y, z: z + fz + rz * lateral };
  }
  // Slash: tip sweeps an arc around the player, from one side to the other.
  const a = rot + (r - 0.5) * w.arc * (heavy ? 1.08 : 1);
  const reach = 0.98 * w.range;
  return { x: x + Math.sin(a) * reach, y, z: z + Math.cos(a) * reach };
}

// Shaft/hilt end of the weapon for the same swing sample as tipAt.
// The blade is the segment from hiltAt(...) to tipAt(...), so close targets that the
// tip arc passes over (or a thrust that stops short of the tip) still get clipped.
export function hiltAt(x, z, rot, aim, weaponId, p, heavy = false) {
  const w = WEAPONS[weaponId] || WEAPONS.sword;
  const r = Math.max(0, Math.min(1, p));
  const y = groundHeight(x, z) + 1.08 + aim * 0.42 + Math.sin(r * Math.PI) * 0.03;
  if (w.arc < 1) {
    // Spear: the shaft runs from the hands to the thrusting tip.
    const fx = Math.sin(rot);
    const fz = Math.cos(rot);
    const rx = Math.cos(rot);
    const rz = -Math.sin(rot);
    const lateral = (r - 0.5) * 0.2;
    return { x: x + fx * 0.5 + rx * lateral, y, z: z + fz * 0.5 + rz * lateral };
  }
  // Slash: the hands travel on a smaller circle, the blade spans out to the tip.
  const a = rot + (r - 0.5) * w.arc * (heavy ? 1.08 : 1);
  const hand = 0.5;
  return { x: x + Math.sin(a) * hand, y, z: z + Math.cos(a) * hand };
}

// Slab-style test of segment a->b against a sphere. Returns the first t in [0,1], or -1.
export function sweepSegmentSphere(ax, ay, az, bx, by, bz, cx, cy, cz, radius) {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const fx = ax - cx;
  const fy = ay - cy;
  const fz = az - cz;
  const A = dx * dx + dy * dy + dz * dz;
  const C = fx * fx + fy * fy + fz * fz - radius * radius;
  if (A < 1e-10) return C <= 0 ? 0 : -1;
  const B = 2 * (fx * dx + fy * dy + fz * dz);
  const disc = B * B - 4 * A * C;
  if (disc < 0) return -1;
  const sq = Math.sqrt(disc);
  const t1 = (-B - sq) / (2 * A);
  const t2 = (-B + sq) / (2 * A);
  if (t1 >= 0 && t1 <= 1) return t1;
  if (t2 >= 0 && t2 <= 1) return 0; // started inside
  if (t1 < 0 && t2 > 1) return 0; // segment fully inside
  return -1;
}

// Swept ray (previous tip to current tip) against all hitboxes.
// Returns the best zone hit, preferring head over torso over limb, or null.
export function sweepAgainstHitboxes(ax, ay, az, bx, by, bz, hitboxes, tipRadius = 0.12) {
  const hits = [];
  for (const hb of hitboxes) {
    const t = sweepSegmentSphere(ax, ay, az, bx, by, bz, hb.x, hb.y, hb.z, hb.radius + tipRadius);
    if (t >= 0) hits.push({ ...hb, t });
  }
  if (!hits.length) return null;
  const priority = { head: 3, torso: 2, limb: 1 };
  hits.sort((a, b) => (priority[b.zone] - priority[a.zone]) || (a.t - b.t));
  return hits[0];
}

export function zoneLabel(zone, part) {
  if (zone === 'head') return 'HEAD';
  if (zone === 'torso') return 'BODY';
  if (part === 'armL' || part === 'armR') return 'ARM';
  if (part === 'legL' || part === 'legR') return 'LEG';
  return 'LIMB';
}

export function makeRoomCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let out = '';
  for (let i = 0; i < 4; i++) out += letters[Math.floor(Math.random() * letters.length)];
  return out;
}

export function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v));
}

export function lerpAngle(a, b, t) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
