// Ashfall Arena server: static/Vite host + authoritative WebSocket game rooms.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import {
  GAME,
  WEAPONS,
  CLASSES,
  SPAWNS,
  ARENA,
  makeRoomCode,
  clamp,
  pickClassId,
  canChangeClass,
  classAttackTiming,
  classAttackStamina,
  classAttackDamage,
  classDamageTaken,
  classHitStun,
  classImpactPower,
  classRunSpeed,
  classStaminaRegen,
  classMaxHealth,
  classMaxStamina,
  makeHitboxes,
  tipAt,
  hiltAt,
  sweepAgainstHitboxes,
  resolvePlayerCollisions,
} from './src/shared/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const DEV = process.env.NODE_ENV !== 'production';

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size, players: [...rooms.values()].reduce((n, r) => n + r.players.size, 0) });
});

// Live count of open game tabs: main-menu presence sockets plus game sockets.
app.get('/api/online', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ online: onlineCount() });
});

const server = http.createServer(app);

if (DEV) {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    server: { middlewareMode: true, hmr: false, allowedHosts: ['.agent37.app', '.freebuff.site', 'localhost', '127.0.0.1'] },
    appType: 'spa',
    // HMR is off in this dev server. Vite still injects its HMR client script into
    // the page; drop it so the console stays clean behind a proxy that cannot reach
    // the HMR port. Styles are linked from index.html, so no module imports it.
    plugins: [
      {
        name: 'ashfall-strip-vite-client',
        transformIndexHtml: {
          order: 'post',
          handler(html) {
            return html.replace(/<script type="module" src="\/@vite\/client"><\/script>\s*/g, '');
          },
        },
      },
    ],
  });
  app.use(vite.middlewares);
} else {
  const dist = path.join(__dirname, 'dist');
  app.use(express.static(dist));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    res.sendFile(path.join(dist, 'index.html'));
  });
}

// ---------------------------------------------------------------------------
// Rooms and player state
// ---------------------------------------------------------------------------

/** @type {Map<string, any>} */
const rooms = new Map();
const sockets = new Set();

/**
 * Players who have the game open right now: sockets on the main menu (the /presence
 * channel, held while the landing page is shown) plus game sockets (lobby and match).
 * The main menu polls /api/online to show this number.
 */
function onlineCount() {
  return presenceWss.clients.size + sockets.size;
}
const MAX_MSG_PER_SEC = 140;
// State-message speed caps (metres per second). A small margin over the real top speed
// lets a laggy client's prediction through without opening a speed cheat.
const STATE_CAP = {
  dodge: 12.5,
  stunned: 0.8,
  attackMargin: 3.4,
  runMargin: 0.45,
  // Movement allowance bucket in metres. It refills at the current speed cap for the
  // time that really passed and is spent by the distance the client moves, so a burst
  // of messages cannot turn the per-message headroom into teleport-sized steps.
  bucket: 0.3,
};
// Connection limits. Behind a reverse proxy every client shares the proxy's address,
// so the per-address cap is generous; it still stops one host from opening thousands.
const MAX_SOCKETS_PER_IP = Number(process.env.MAX_SOCKETS_PER_IP) || 64;
// Ping/pong sweep interval. Sockets that miss a pong are dropped as dead.
const HEARTBEAT_MS = Number(process.env.HEARTBEAT_MS) || 30000;
const TAU = Math.PI * 2;

function nowMs() {
  return Date.now();
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function broadcast(room, obj, exceptPlayerId = null) {
  const data = JSON.stringify(obj);
  for (const p of room.players.values()) {
    if (p.id === exceptPlayerId) continue;
    if (p.ws.readyState === 1) p.ws.send(data);
  }
}

/** Sliding one-second message window per socket. Returns false when the limit is passed. */
function withinRateLimit(ws, now, limit = MAX_MSG_PER_SEC) {
  if (now - ws.msgWindow.start > 1000) {
    ws.msgWindow.start = now;
    ws.msgWindow.count = 0;
  }
  ws.msgWindow.count += 1;
  if (ws.msgWindow.count <= limit) return true;
  send(ws, { type: 'error', code: 'RATE_LIMIT', message: 'Too many messages.' });
  ws.close();
  return false;
}

/** Give a freshly accepted socket its message window. */
function attachMessageWindow(ws) {
  ws.msgWindow = { start: nowMs(), count: 0 };
}

function sanitizeName(raw) {
  let name = typeof raw === 'string' ? raw : '';
  // Drop control characters, invisible spacing/format characters and angle brackets.
  name = name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060\ufeff<>]/g, '').trim().slice(0, 16);
  return name || 'Wanderer';
}

function freeSlot(room) {
  const used = new Set([...room.players.values()].map((p) => p.slot));
  for (let i = 0; i < GAME.maxPlayers; i++) if (!used.has(i)) return i;
  return -1;
}

function createRoom(code) {
  const room = {
    code,
    players: new Map(),
    hostId: null,
    phase: 'lobby',
    startedAt: 0,
    endsAt: 0,
    nextId: 1,
    winnerId: null,
    isDraw: false,
    lastSnapshotAt: 0,
  };
  rooms.set(code, room);
  return room;
}

function makePlayer(room, ws, { name, cls }) {
  const slot = freeSlot(room);
  const spawn = SPAWNS[slot];
  const id = `p${room.nextId++}`;
  const c = CLASSES[cls];
  return {
    id,
    ws,
    name,
    cls,
    weapon: c.weapon,
    slot,
    x: spawn.x,
    z: spawn.z,
    rot: spawn.rot,
    aim: 0,
    vx: 0,
    vz: 0,
    health: c.health,
    stamina: c.stamina,
    alive: true,
    blocking: false,
    blockStart: 0,
    dodgeUntil: 0,
    dodgeReadyAt: 0,
    stunnedUntil: 0,
    lastStaminaUse: 0,
    lastStateAt: 0,
    moveBudget: STATE_CAP.bucket,
    attack: null,
    score: 0,
    kills: 0,
    deaths: 0,
    respawnAt: 0,
    joinedAt: nowMs(),
    seq: -1,
  };
}

function chooseSpawn(room, me) {
  let best = SPAWNS[0];
  let bestScore = -1;
  for (const s of SPAWNS) {
    let minD = 999;
    for (const o of room.players.values()) {
      if (o.id === me.id || !o.alive) continue;
      const d = Math.hypot(o.x - s.x, o.z - s.z);
      if (d < minD) minD = d;
    }
    // Prefer open spawn points and break ties with a little randomness.
    const score = (minD === 999 ? 20 : minD) + Math.random() * 0.8;
    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return best;
}

function clearActions(p) {
  p.attack = null;
  p.blocking = false;
  p.dodgeUntil = 0;
}

function respawnPlayer(room, p, now, useSpawn = true) {
  if (useSpawn) {
    const s = chooseSpawn(room, p);
    p.x = s.x;
    p.z = s.z;
    p.rot = s.rot;
  }
  p.aim = 0;
  p.vx = 0;
  p.vz = 0;
  p.health = classMaxHealth(p.cls);
  p.stamina = classMaxStamina(p.cls);
  p.alive = true;
  p.blocking = false;
  p.blockStart = 0;
  p.dodgeUntil = 0;
  p.dodgeReadyAt = 0;
  p.stunnedUntil = 0;
  p.lastStaminaUse = now;
  p.respawnAt = 0;
  p.lastStateAt = now;
  p.moveBudget = STATE_CAP.bucket;
  clearActions(p);
}

function serializeRoom(room, now) {
  const players = [];
  for (const p of room.players.values()) {
    players.push({
      id: p.id,
      name: p.name,
      cls: p.cls,
      weapon: p.weapon,
      slot: p.slot,
      host: p.id === room.hostId,
      x: +p.x.toFixed(3),
      z: +p.z.toFixed(3),
      rot: +p.rot.toFixed(3),
      aim: +p.aim.toFixed(3),
      vx: +p.vx.toFixed(2),
      vz: +p.vz.toFixed(2),
      hp: Math.round(p.health),
      st: Math.round(p.stamina),
      alive: p.alive,
      blk: p.blocking,
      stun: p.stunnedUntil > now,
      dodge: p.dodgeUntil > now,
      atk: p.attack
        ? { t0: p.attack.t0, heavy: p.attack.heavy, seq: p.attack.seq, weapon: p.attack.weapon, cls: p.attack.cls }
        : null,
      score: p.score,
      kills: p.kills,
      deaths: p.deaths,
      respawnIn: p.alive ? 0 : Math.max(0, p.respawnAt - now),
    });
  }
  players.sort((a, b) => a.slot - b.slot);
  return {
    t: now,
    code: room.code,
    phase: room.phase,
    timeLeft: room.phase === 'playing' ? Math.max(0, Math.ceil((room.endsAt - now) / 1000)) : 0,
    timeLeftMs: room.phase === 'playing' ? Math.max(0, room.endsAt - now) : 0,
    hostId: room.hostId,
    winnerId: room.winnerId,
    isDraw: room.isDraw,
    scoreLimit: GAME.scoreLimit,
    roundSeconds: GAME.roundSeconds,
    players,
  };
}

function sendSnapshot(room, now = nowMs()) {
  const snap = serializeRoom(room, now);
  broadcast(room, { type: 'snapshot', snapshot: snap });
  room.lastSnapshotAt = now;
  return snap;
}

function endRound(room, now) {
  if (room.phase !== 'playing') return;
  room.phase = 'ended';
  room.endsAt = now;
  let top = null;
  for (const p of room.players.values()) {
    if (!top || p.score > top.score) top = p;
    clearActions(p);
    p.blocking = false;
    p.dodgeUntil = 0;
    p.stunnedUntil = 0;
  }
  const tied = top ? [...room.players.values()].filter((p) => p.score === top.score) : [];
  room.winnerId = tied.length === 1 ? top.id : null;
  room.isDraw = tied.length !== 1;
  sendSnapshot(room, now);
}

function startRound(room, now) {
  if (room.phase === 'playing') return;
  room.phase = 'playing';
  room.startedAt = now;
  room.endsAt = now + GAME.roundSeconds * 1000;
  room.winnerId = null;
  room.isDraw = false;
  const list = [...room.players.values()];
  for (const p of list) {
    p.score = 0;
    p.kills = 0;
    p.deaths = 0;
    respawnPlayer(room, p, now, false);
  }
  // Spread players over distinct spawn points, farthest from each other when possible.
  const spawnOrder = SPAWNS.map((s) => ({ s, used: false }));
  for (const p of list) {
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < spawnOrder.length; i++) {
      if (spawnOrder[i].used) continue;
      const s = spawnOrder[i].s;
      let minD = 999;
      for (const o of list) {
        if (o === p) continue;
        const d = Math.hypot(o.x - s.x, o.z - s.z);
        if (d < minD) minD = d;
      }
      const score = (minD === 999 ? 20 : minD) + Math.random() * 0.5;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    spawnOrder[bestIdx].used = true;
    const s = spawnOrder[bestIdx].s;
    p.x = s.x;
    p.z = s.z;
    p.rot = s.rot;
    p.lastStateAt = now;
  }
  broadcast(room, { type: 'roundStart', t0: now, endsAt: room.endsAt });
  sendSnapshot(room, now);
}

// ---------------------------------------------------------------------------
// Combat resolution
// ---------------------------------------------------------------------------

function inFront(defender, attacker, threshold = 0.08) {
  const dx = attacker.x - defender.x;
  const dz = attacker.z - defender.z;
  const len = Math.hypot(dx, dz) || 1;
  const fx = Math.sin(defender.rot);
  const fz = Math.cos(defender.rot);
  return (dx / len) * fx + (dz / len) * fz > threshold;
}

function applyHit(room, attacker, atk, target, hb, hitPoint, now) {
  const atkCls = atk.cls || attacker.cls;
  const base = classAttackDamage(atkCls, atk.heavy);
  // Zone multiplier first, then the target class guard.
  let damage = classDamageTaken(target.cls, Math.round(base * hb.mult));
  let parried = false;
  let blocked = false;
  let guardBroken = false;
  let killed = false;

  const front = inFront(target, attacker, 0.08);
  if (target.blocking && front && target.stamina > 0) {
    if (now - target.blockStart <= GAME.parryWindowMs) {
      parried = true;
      blocked = true;
      damage = 0;
      stunAttackerAfterParry(attacker, target, now);
      broadcastParry(room, attacker, target, hitPoint, now);
    } else {
      blocked = true;
      const guard = resolveBlock(target, atk, base, hb, damage, now);
      damage = guard.damage;
      guardBroken = guard.guardBroken;
    }
  }

  if (!blocked || guardBroken) {
    killed = applyDamage(target, attacker, damage, now);
    // A clean hit staggers the target; a guard break already set its own longer stun.
    if (!guardBroken && !killed) {
      target.stunnedUntil = Math.max(target.stunnedUntil, now + classHitStun(atkCls, atk.heavy));
    }
  }

  broadcastHit(room, attacker, target, atk, atkCls, hb, { damage, parried, blocked, guardBroken, killed }, hitPoint, now);

  if (killed) {
    broadcastKill(room, attacker, target, atk, hb, now);
    if (attacker.score >= GAME.scoreLimit) {
      endRound(room, now);
    }
  }
}

/** A parry costs the defender a little stamina and stuns the attacker. */
function stunAttackerAfterParry(attacker, target, now) {
  target.stamina = Math.max(0, target.stamina - 8);
  target.lastStaminaUse = now;
  attacker.stunnedUntil = now + GAME.parryStunMs;
  attacker.attack = null;
  attacker.blocking = false;
}

function broadcastParry(room, attacker, target, hitPoint, now) {
  broadcast(room, {
    type: 'parry',
    attacker: attacker.id,
    defender: target.id,
    t0: now,
    stunUntil: attacker.stunnedUntil,
    x: hitPoint.x,
    y: hitPoint.y,
    z: hitPoint.z,
    dirX: Math.sin(attacker.rot),
    dirZ: Math.cos(attacker.rot),
  });
}

/** Blocked hit: spend stamina, or break the guard when stamina runs out. */
function resolveBlock(target, atk, base, hb, damage, now) {
  const staminaCost = Math.ceil(base * (0.58 + hb.mult * 0.06) * (atk.weapon === 'hammer' ? 1.22 : 1));
  if (target.stamina >= staminaCost) {
    target.stamina -= staminaCost;
    target.lastStaminaUse = now;
    return { damage: 0, guardBroken: false };
  }
  target.stamina = 0;
  target.blocking = false;
  target.lastStaminaUse = now;
  target.stunnedUntil = now + GAME.guardBreakStunMs;
  return { damage: Math.max(1, Math.round(damage * 0.55)), guardBroken: true };
}

/** Apply damage; a solid hit interrupts a wind-up and drops a guard. Returns true on a kill. */
function applyDamage(target, attacker, damage, now) {
  target.health = Math.max(0, target.health - damage);
  target.attack = null;
  target.blocking = false;
  target.lastStaminaUse = now;
  if (target.health > 0) return false;
  target.alive = false;
  target.deaths += 1;
  target.respawnAt = now + GAME.respawnMs;
  clearActions(target);
  attacker.score += 1;
  attacker.kills += 1;
  return true;
}

function broadcastHit(room, attacker, target, atk, atkCls, hb, result, hitPoint, now) {
  const dx = target.x - attacker.x;
  const dz = target.z - attacker.z;
  const dl = Math.hypot(dx, dz) || 1;
  broadcast(room, {
    type: 'hit',
    attacker: attacker.id,
    target: target.id,
    cls: atkCls,
    weapon: atk.weapon,
    heavy: atk.heavy,
    damage: result.damage,
    zone: hb.zone,
    part: hb.part || null,
    mult: hb.mult,
    blocked: result.blocked,
    parried: result.parried,
    guardBroken: result.guardBroken,
    killed: result.killed,
    health: Math.round(target.health),
    stamina: Math.round(target.stamina),
    stunUntil: target.alive ? target.stunnedUntil : 0,
    stunMs: target.alive ? Math.max(0, Math.round(target.stunnedUntil - now)) : 0,
    dirX: dx / dl,
    dirZ: dz / dl,
    hx: hitPoint.x,
    hy: hitPoint.y,
    hz: hitPoint.z,
    tx: target.x,
    tz: target.z,
    t: now,
  });
}

function broadcastKill(room, attacker, target, atk, hb, now) {
  let dx = target.x - attacker.x;
  let dz = target.z - attacker.z;
  const dl = Math.hypot(dx, dz);
  if (dl < 1e-4) {
    dx = Math.sin(target.rot);
    dz = Math.cos(target.rot);
  } else {
    dx /= dl;
    dz /= dl;
  }
  // The room host client simulates this ragdoll from these values and sends its poses
  // back through the server, so every client shows the same fall.
  const atkCls = atk.cls || attacker.cls;
  broadcast(room, {
    type: 'kill',
    killerId: attacker.id,
    killerName: attacker.name,
    victimId: target.id,
    victimName: target.name,
    cls: atkCls,
    weapon: atk.weapon,
    heavy: atk.heavy,
    headshot: hb.zone === 'head',
    dirX: dx,
    dirZ: dz,
    power: classImpactPower(atkCls, atk.heavy),
    authority: room.hostId,
    t: now,
  });
}

const ZONE_PRIORITY = { head: 3, torso: 2, limb: 1 };

/** True when `hit` wins over `best`: higher zone priority first, then the earlier contact. */
function hitBeats(hit, best) {
  if (!hit) return false;
  if (!best) return true;
  const dz = (ZONE_PRIORITY[hit.zone] || 0) - (ZONE_PRIORITY[best.zone] || 0);
  return dz > 0 || (dz === 0 && hit.t < best.t);
}

function sweepAttack(room, attacker, atk, from, to, fromHilt, toHilt, now) {
  const w = WEAPONS[atk.weapon] || WEAPONS.sword;
  for (const target of room.players.values()) {
    if (target.id === attacker.id || !target.alive) continue;
    if (atk.hitSet.has(target.id)) continue;
    if (now < target.dodgeUntil) continue; // dodge i-frames
    const boxes = makeHitboxes(target.x, target.z, target.rot);

    // Three swept rays per frame: the tip between the previous and current sample,
    // and the full blade (hilt to tip) at the current and previous sample. The blade
    // rays catch close or short targets that the tip's outer arc never touches.
    // Pick the best of the three sweeps in scalar code (no array, filter or sort per tick).
    let hit = sweepAgainstHitboxes(from.x, from.y, from.z, to.x, to.y, to.z, boxes, w.tipRadius);
    let segA = from;
    let segB = to;
    const curHit = sweepAgainstHitboxes(toHilt.x, toHilt.y, toHilt.z, to.x, to.y, to.z, boxes, w.tipRadius * 0.9);
    if (hitBeats(curHit, hit)) {
      hit = curHit;
      segA = toHilt;
      segB = to;
    }
    const prevHit = sweepAgainstHitboxes(fromHilt.x, fromHilt.y, fromHilt.z, from.x, from.y, from.z, boxes, w.tipRadius * 0.9);
    if (hitBeats(prevHit, hit)) {
      hit = prevHit;
      segA = fromHilt;
      segB = from;
    }
    if (!hit) continue;
    atk.hitSet.add(target.id);
    const hx = segA.x + (segB.x - segA.x) * hit.t;
    const hy = segA.y + (segB.y - segA.y) * hit.t;
    const hz = segA.z + (segB.z - segA.z) * hit.t;
    applyHit(room, attacker, atk, target, hit, { x: hx, y: hy, z: hz }, now);
    if (attacker.attack !== atk) return; // parried: attacker's swing was interrupted
    if (room.phase !== 'playing') return; // the killing blow ended the round
  }
}

function tickRoom(room, now) {
  for (const p of room.players.values()) {
    if (!p.alive) {
      if (room.phase === 'playing' && p.respawnAt && now >= p.respawnAt) {
        respawnPlayer(room, p, now, true);
        broadcast(room, { type: 'respawn', id: p.id, x: p.x, z: p.z, rot: p.rot, t: now });
        sendSnapshot(room, now);
      }
      continue;
    }

    // Stamina regeneration.
    const atk = p.attack;
    const busy = !!atk;
    if (!busy && now - p.lastStaminaUse > GAME.staminaRegenDelayMs && p.stunnedUntil <= now) {
      const rate = p.blocking ? GAME.blockStaminaRegen : classStaminaRegen(p.cls);
      p.stamina = Math.min(classMaxStamina(p.cls), p.stamina + rate * (1 / GAME.tickRate));
    }

    if (atk) updateAttack(room, p, atk, now);
  }
}

/** Advance one swing: sweep the active arc once, then drop the attack at the end. */
function updateAttack(room, p, atk, now) {
  // Attack timings are in seconds; `now` and atk.t0 are in milliseconds.
  const t = (now - atk.t0) / 1000;
  if (atk.done) {
    if (t >= atk.timing.total) p.attack = null;
    return;
  }
  if (t >= atk.timing.windup) sweepActiveArc(room, p, atk, t, now);
  if (p.attack === atk && t >= atk.timing.total) p.attack = null;
}

function sweepActiveArc(room, p, atk, t, now) {
  const activeStart = atk.timing.windup;
  const activeEnd = activeStart + atk.timing.active;
  const progress = clamp((t - activeStart) / atk.timing.active, 0, 1);
  const cur = tipAt(p.x, p.z, p.rot, atk.aim, atk.weapon, progress, atk.heavy);
  const hiltCur = hiltAt(p.x, p.z, p.rot, atk.aim, atk.weapon, progress, atk.heavy);
  if (!atk.prevTip) {
    // Start the swept ray at the beginning of the active arc so the first tick cannot skip it.
    atk.prevTip = tipAt(p.x, p.z, p.rot, atk.aim, atk.weapon, 0, atk.heavy);
    atk.prevHilt = hiltAt(p.x, p.z, p.rot, atk.aim, atk.weapon, 0, atk.heavy);
  }
  sweepAttack(room, p, atk, atk.prevTip, cur, atk.prevHilt, hiltCur, now);
  if (p.attack !== atk) return; // interrupted by a parry
  atk.prevTip = cur;
  atk.prevHilt = hiltCur;
  if (progress >= 1 || t >= activeEnd) atk.done = true;
}

function tick() {
  const now = nowMs();
  for (const room of rooms.values()) {
    if (room.phase === 'playing') {
      tickRoom(room, now);
      if (room.phase === 'playing' && now >= room.endsAt) {
        endRound(room, now);
      }
    }
    if (now - room.lastSnapshotAt >= 1000 / GAME.snapshotRate) {
      sendSnapshot(room, now);
    }
  }
}
setInterval(tick, Math.round(1000 / GAME.tickRate));

// ---------------------------------------------------------------------------
// WebSocket protocol
// ---------------------------------------------------------------------------

const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });
// Presence sockets: the main menu holds one of these while the page is open, so the
// server can count players who are on the menu and not in a room yet.
const presenceWss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
/** Mark a socket alive; the heartbeat sweep terminates sockets that miss a pong. */
function trackLiveness(ws) {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });
}

presenceWss.on('connection', (ws) => {
  trackLiveness(ws);
  attachMessageWindow(ws);
  ws.on('error', () => {});
  // The menu sends nothing on this channel; messages are ignored, but a flood still closes it.
  ws.on('message', () => {
    if (ws.readyState !== 1) return;
    withinRateLimit(ws, nowMs());
  });
});

// Drop sockets whose connection died without a close (silent network loss) so the
// online count and the rooms do not keep ghosts.
setInterval(() => {
  for (const ws of [...presenceWss.clients, ...sockets]) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {
      /* ignore */
    }
  }
}, HEARTBEAT_MS).unref();

/** Open sockets per client address, so one host cannot open unlimited connections. */
const ipSockets = new Map();
function trackAddress(ws, ip) {
  ipSockets.set(ip, (ipSockets.get(ip) || 0) + 1);
  ws.on('close', () => {
    const left = (ipSockets.get(ip) || 1) - 1;
    if (left > 0) ipSockets.set(ip, left);
    else ipSockets.delete(ip);
  });
}

function clientAddress(req) {
  return String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

/** Browsers send Origin on WebSocket upgrades; refuse pages from other sites. */
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // tools and tests do not send Origin
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function rejectUpgrade(socket, status) {
  try {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    /* the socket may already be gone */
  }
  socket.destroy();
}

server.on('upgrade', (req, socket, head) => {
  let pathname = '';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    return;
  }
  const isGame = pathname === '/ws';
  if (!isGame && pathname !== '/presence') return; // leave other upgrade requests alone
  if (!originAllowed(req)) return rejectUpgrade(socket, '403 Forbidden');
  const ip = clientAddress(req);
  if ((ipSockets.get(ip) || 0) >= MAX_SOCKETS_PER_IP) return rejectUpgrade(socket, '429 Too Many Requests');
  const target = isGame ? wss : presenceWss;
  target.handleUpgrade(req, socket, head, (ws) => {
    trackAddress(ws, ip);
    target.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  sockets.add(ws);
  trackLiveness(ws);
  ws.meta = { room: null, playerId: null };
  attachMessageWindow(ws);

  ws.on('message', (raw) => {
    // A socket that is closing (rate limit, leave) must not act on more messages.
    if (ws.readyState !== 1) return;
    const now = nowMs();
    if (!withinRateLimit(ws, now)) return;

    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;
    try {
      handleMessage(ws, msg, now);
    } catch (err) {
      console.error('message handler error', err);
      send(ws, { type: 'error', code: 'SERVER_ERROR', message: 'Server error.' });
    }
  });

  ws.on('close', () => {
    sockets.delete(ws);
    const { room: code, playerId } = ws.meta || {};
    if (!code || !playerId) return;
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.get(playerId);
    if (!p) return;
    room.players.delete(playerId);
    if (room.hostId === playerId) {
      room.hostId = room.players.size ? [...room.players.values()].sort((a, b) => a.slot - b.slot)[0].id : null;
    }
    if (room.players.size === 0) {
      rooms.delete(code);
    } else {
      sendSnapshot(room, nowMs());
    }
  });

  ws.on('error', () => {});
});

// Null prototype: a message like {"type":"constructor"} or {"type":"toString"} must not
// find an Object.prototype member and get called as a handler.
const MESSAGE_HANDLERS = Object.assign(Object.create(null), {
  setLoadout: handleSetLoadout,
  start: handleStart,
  state: handleState,
  attack: handleAttack,
  block: handleBlock,
  dodge: handleDodge,
  ragdoll: handleRagdoll,
  leave: handleLeave,
});

function handleMessage(ws, msg, now) {
  if (msg.type === 'ping') {
    send(ws, { type: 'pong', t: msg.t });
    return;
  }
  if (msg.type === 'hello') {
    handleHello(ws, msg, now);
    return;
  }

  const { room: code, playerId } = ws.meta || {};
  const room = code ? rooms.get(code) : null;
  const p = room && playerId ? room.players.get(playerId) : null;
  if (!room || !p) return;

  const handler = MESSAGE_HANDLERS[msg.type];
  if (handler) handler(ws, room, p, msg, now);
}

function handleHello(ws, msg, now) {
  if (ws.meta.playerId) return;
  const name = sanitizeName(msg.name);
  const cls = pickClassId(msg.cls);
  let room = null;
  const requested = typeof msg.room === 'string' ? msg.room.trim().toUpperCase() : '';
  if (requested) {
    room = rooms.get(requested);
    if (!room) {
      send(ws, { type: 'error', code: 'ROOM_NOT_FOUND', message: `Room ${requested} does not exist. Check the code or create a new room.` });
      return;
    }
  } else {
    let code = makeRoomCode();
    while (rooms.has(code)) code = makeRoomCode();
    room = createRoom(code);
  }
  if (room.players.size >= GAME.maxPlayers) {
    send(ws, { type: 'error', code: 'ROOM_FULL', message: 'This room already has 6 players.' });
    return;
  }
  const p = makePlayer(room, ws, { name, cls });
  if (!room.hostId) room.hostId = p.id;
  room.players.set(p.id, p);
  ws.meta = { room: room.code, playerId: p.id };

  if (room.phase === 'playing') {
    // Late joiners enter the running round immediately.
    respawnPlayer(room, p, now, true);
  } else {
    const s = SPAWNS[p.slot];
    p.x = s.x;
    p.z = s.z;
    p.rot = s.rot;
  }

  send(ws, {
    type: 'welcome',
    you: { id: p.id, name: p.name, slot: p.slot, cls: p.cls, weapon: p.weapon },
    room: room.code,
    host: room.hostId === p.id,
    config: {
      maxPlayers: GAME.maxPlayers,
      roundSeconds: GAME.roundSeconds,
      scoreLimit: GAME.scoreLimit,
    },
    snapshot: serializeRoom(room, now),
  });
  broadcast(room, { type: 'notice', event: 'join', name: p.name }, p.id);
  sendSnapshot(room, now);
}

function handleSetLoadout(ws, room, p, msg, now) {
  // The picked class stays the same for the whole match: only the lobby and the
  // end screen (phase "ended") accept a class change.
  if (!canChangeClass(room.phase)) {
    send(ws, { type: 'error', code: 'CLASS_LOCKED', message: 'Your class is locked for the whole round. Pick a new class in the lobby before the next match.' });
    return;
  }
  const cls = pickClassId(msg.cls);
  if (cls === p.cls) return;
  p.cls = cls;
  p.weapon = CLASSES[cls].weapon;
  p.health = classMaxHealth(cls);
  p.stamina = classMaxStamina(cls);
  clearActions(p);
  sendSnapshot(room, now);
}

function handleStart(ws, room, p, msg, now) {
  if (p.id !== room.hostId) {
    send(ws, { type: 'error', code: 'NOT_HOST', message: 'Only the room host can start the round.' });
    return;
  }
  if (room.phase === 'playing') return;
  startRound(room, now);
}

function handleState(ws, room, p, msg, now) {
  updatePlayerState(room, p, msg, now);
}

/** Apply a client position/facing update, capped by the movement allowance bucket. */
function updatePlayerState(room, p, msg, now) {
  let nx = Number(msg.x);
  let nz = Number(msg.z);
  if (!Number.isFinite(nx) || !Number.isFinite(nz)) return;
  const elapsed = clamp((now - (p.lastStateAt || now)) / 1000, 0, 0.3);
  p.lastStateAt = now;
  nx = clamp(nx, -ARENA.groundSize, ARENA.groundSize);
  nz = clamp(nz, -ARENA.groundSize, ARENA.groundSize);
  const dx = nx - p.x;
  const dz = nz - p.z;
  const dist = Math.hypot(dx, dz);
  // Refill the allowance for the time that really passed since the last update, then
  // spend the distance walked. A teleport request or a flood of messages is clamped.
  const allowance = Math.min(STATE_CAP.bucket, p.moveBudget + stateSpeedCap(room, p, now) * elapsed);
  if (dist > allowance) {
    if (dist > 0) {
      nx = p.x + (dx / dist) * allowance;
      nz = p.z + (dz / dist) * allowance;
    }
    p.moveBudget = 0;
  } else {
    p.moveBudget = allowance - dist;
  }
  // Do not let a laggy client teleport inside a pillar.
  const safe = resolvePlayerCollisions(nx, nz, ARENA.playerRadius);
  const step = Math.max(elapsed, 0.001);
  p.vx = (safe.x - p.x) / step;
  p.vz = (safe.z - p.z) / step;
  p.x = safe.x;
  p.z = safe.z;
  if (Number.isFinite(msg.rot)) {
    p.rot = ((msg.rot % TAU) + TAU) % TAU;
  }
  if (Number.isFinite(msg.aim)) p.aim = clamp(msg.aim, -1, 1);
}

/** Largest speed (metres per second) the server allows in a state message right now. */
function stateSpeedCap(room, p, now) {
  const run = classRunSpeed(p.cls);
  let cap = run;
  if (p.attack) cap = run * (p.attack.heavy ? GAME.heavyMoveMult : GAME.attackMoveMult) + STATE_CAP.attackMargin;
  if (p.blocking) cap = Math.max(cap, run * GAME.blockMoveMult);
  // Dodge speed comes from the server's own dodge window, never from a client flag.
  if (now < p.dodgeUntil) cap = STATE_CAP.dodge;
  if (now < p.stunnedUntil) cap = STATE_CAP.stunned;
  if (room.phase !== 'playing') cap = STATE_CAP.stunned;
  return cap + STATE_CAP.runMargin;
}

function handleAttack(ws, room, p, msg, now) {
  if (room.phase !== 'playing') return;
  p.seq = Number.isFinite(msg.seq) ? msg.seq : p.seq + 1;
  const reject = (reason) => send(ws, { type: 'attackRejected', seq: msg.seq, reason });
  if (!p.alive) return reject('dead');
  if (now < p.stunnedUntil) return reject('stunned');
  if (now < p.dodgeUntil) return reject('dodging');
  if (p.blocking) return reject('blocking');
  if (p.attack) return reject('busy');
  const heavy = !!msg.heavy;
  const cost = classAttackStamina(p.cls, heavy);
  if (p.stamina < cost) return reject('stamina');
  // Accept the attacker's current position and facing with the swing, so a moving or
  // turning client hits from where it is at the moment of the click, not from its last
  // periodic state update.
  if (Number.isFinite(msg.x) && Number.isFinite(msg.z)) {
    updatePlayerState(room, p, msg, now);
  }
  const aim = clamp(Number.isFinite(msg.aim) ? msg.aim : p.aim, -1, 1);
  p.aim = aim;
  const timing = classAttackTiming(p.cls, heavy);
  p.attack = {
    seq: msg.seq,
    cls: p.cls,
    weapon: p.weapon,
    heavy,
    aim,
    t0: now,
    timing,
    prevTip: null,
    hitSet: new Set(),
    done: false,
  };
  p.stamina = Math.max(0, p.stamina - cost);
  p.lastStaminaUse = now;
  // Broadcast now so every client schedules the same visible swing.
  broadcast(room, {
    type: 'attack',
    id: p.id,
    seq: msg.seq,
    cls: p.cls,
    weapon: p.attack.weapon,
    heavy,
    aim,
    t0: now,
    duration: timing.total,
    windup: timing.windup,
    active: timing.active,
  });
}

function handleBlock(ws, room, p, msg, now) {
  if (room.phase !== 'playing') return;
  if (msg.active) {
    if (!p.alive || now < p.stunnedUntil) return;
    if (p.blocking) return;
    if (p.stamina <= 2) return;
    p.blocking = true;
    p.blockStart = now;
    p.attack = null; // raising a guard cancels the current swing
  } else {
    p.blocking = false;
  }
}

function handleDodge(ws, room, p, msg, now) {
  if (room.phase !== 'playing') return;
  if (!p.alive || now < p.stunnedUntil || now < p.dodgeReadyAt) return;
  if (p.stamina < GAME.dodgeStamina) return;
  p.stamina -= GAME.dodgeStamina;
  p.lastStaminaUse = now;
  p.dodgeUntil = now + GAME.dodgeMs;
  p.dodgeReadyAt = now + GAME.dodgeCooldownMs;
  p.attack = null;
  p.blocking = false;
  const dx = Number.isFinite(msg.dx) ? msg.dx : 0;
  const dz = Number.isFinite(msg.dz) ? msg.dz : 0;
  const l = Math.hypot(dx, dz) || 1;
  broadcast(room, { type: 'dodge', id: p.id, dx: dx / l, dz: dz / l, t0: now });
}

/** Ragdoll pose relay: only the room host may drive a dead body's fall. */
function handleRagdoll(ws, room, p, msg, now) {
  if (p.id !== room.hostId) return;
  const victim = room.players.get(msg.victimId);
  if (!victim || victim.alive) return;
  if (!Array.isArray(msg.parts) || msg.parts.length > 12) return;
  const parts = [];
  for (const part of msg.parts) {
    if (!Array.isArray(part) || part.length !== 7) return;
    const nums = [];
    for (const raw of part) {
      const v = Number(raw);
      // Rounding must keep a finite JSON number: 1e300 would overflow to Infinity -> null.
      if (!Number.isFinite(v) || Math.abs(v) > 1e5) return;
      nums.push(Math.round(v * 1000) / 1000);
    }
    parts.push(nums);
  }
  broadcast(room, { type: 'ragdoll', victimId: msg.victimId, parts, settled: !!msg.settled }, p.id);
}

/**
 * Clean room leave from the pause menu or the lobby Leave button.
 * Guest: the slot is freed, the others get a short "left the room" notice and carry on.
 * Host: the room closes; every other player gets `roomClosed` and goes back to the landing screen.
 */
function handleLeave(ws, room, p) {
  const now = nowMs();
  if (room.hostId === p.id) {
    broadcast(
      room,
      {
        type: 'roomClosed',
        reason: 'hostLeft',
        message: 'The host left, so the room was closed. You are back at the main menu.',
      },
      p.id,
    );
    for (const other of room.players.values()) other.ws.meta = { room: null, playerId: null };
    room.players.clear();
    room.hostId = null;
    rooms.delete(room.code);
  } else {
    room.players.delete(p.id);
    broadcast(room, { type: 'notice', event: 'leave', name: p.name });
    if (room.players.size) sendSnapshot(room, now);
    else {
      room.hostId = null;
      rooms.delete(room.code);
    }
  }
  ws.meta = { room: null, playerId: null };
  send(ws, { type: 'left', room: room.code });
  ws.close();
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[ashfall] ${DEV ? 'dev' : 'production'} server on http://localhost:${PORT}`);
});

function shutdown() {
  for (const ws of sockets) {
    try {
      ws.close();
    } catch {}
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
