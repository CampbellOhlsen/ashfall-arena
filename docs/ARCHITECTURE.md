# Ashfall Arena — architecture notes

Ashfall Arena is a browser game. The server is the referee; the browser draws the
fight and predicts only the local player.

```
browser (src/main.js)                          server (server.js)
  ├─ DOM: landing, lobby, HUD, pause, end        ├─ HTTP: static client, /api/health, /api/online
  ├─ NetClient (src/net.js)  ── ws /ws ────────► ├─ /ws: rooms, rules, hits, scores
  │                             ◄─ snapshots ─── │
  ├─ Game (src/game/game.js)                     └─ /presence: main-menu count sockets
  │   ├─ PlayerView (models, animator, roll)
  │   └─ physics (cannon-es) for ragdolls and drops
  ├─ gfx: arena, weapons, texture, post fx
  └─ fx: particles, decals, trails    audio (Web Audio)
```

## Server (`server.js`)

- **Rooms** live in a `Map<code, room>`. A room holds its players, phase (`lobby`,
  `playing`, `ended`), host and timers. A room is deleted when its last player leaves
  or its host leaves (host leave closes the room for everyone).
- **Host handover**: when the host's socket drops without a `leave` (crash, network
  loss), the room stays open, the host role moves to the remaining player with the
  lowest slot, and the round keeps running. The server only reports the new `hostId`
  in the snapshot. On the client, `Game.onSnapshot` sees `hostId` change to its own
  id and calls `_takeOverRagdolls()`: every dead body that is still marked `remote`
  and not yet settled gets local physics bodies at the pose it is showing
  (`PlayerView.takeOverRagdoll()`, no extra push), so it keeps falling and the new
  host relays its poses. Bodies that had already settled keep their last pose.
  The same code handles a second handover in a row (the client only acts when
  `hostId` becomes its own id) and a host that drops during a hit: the kill message
  still names the old host as authority, so the victim starts the body as `remote`,
  and the next snapshot hands it over. A raw client that becomes host and never
  relays leaves the body at its last relayed pose until it respawns; the server does
  not simulate ragdolls by design.
- **Tick loop**: one 60 Hz `setInterval`. Each tick, playing rooms regenerate stamina,
  advance swings, resolve hits through `sweepAttack` and respawn dead players;
  snapshots go out at `GAME.snapshotRate` (20 Hz).
- **Combat is deterministic** in `src/shared/config.js`: hitboxes (`makeHitboxes`),
  the weapon tip and hilt path (`tipAt`, `hiltAt`) and the swept ray/sphere test
  (`sweepAgainstHitboxes`). The server sweeps the active arc every tick from the
  previous sample to the new one, so a fast swing cannot skip a target.
- **Damage order**: zone multiplier → class damage taken → block or parry → stun →
  kill. A parry (block raised within `GAME.parryWindowMs`) stuns the attacker. A block
  spends stamina; without enough stamina the guard breaks.
- **Movement**: `updatePlayerState` clamps every position update with
  `stateSpeedCap` and an allowance bucket (`STATE_CAP.bucket`). The server never
  trusts client flags for speed. Every accepted position goes through
  `resolvePlayerCollisions`, which pushes the player out of pillars (even for a
  position exactly on a pillar centre) and clamps to the arena edge.
- **Sockets**: `/ws` (game) and `/presence` (menu count). Both are checked for a
  same-site `Origin`, capped per client address, rate limited per socket
  (`withinRateLimit`) and swept by a ping/pong heartbeat (`HEARTBEAT_MS`).
  `/api/online` = presence sockets + game sockets. The message-type table has a null
  prototype, so a type such as `constructor` is simply an unknown type.
- **Hot paths**: `sweepAttack` picks the best of its three swept rays in scalar code
  (no candidate array, filter or sort per tick); snapshots are serialised once per
  event and sent as one string to every socket.

## Shared rules (`src/shared/config.js`)

One module is imported by both sides. It holds `GAME` (tuning), `WEAPONS`,
`CLASSES`, `ARENA`, `PILLARS`, `SPAWNS`, the hitbox and sweep math, ground height and
the collision helpers. Change balance here, never in two places.

## Client

| File | Role |
| --- | --- |
| `src/main.js` | DOM controller: landing and class picker, lobby, HUD, kill feed, pause and quit, nameplates, the live online count (presence socket + `/api/online` poll). |
| `src/net.js` | `NetClient`: JSON over WebSocket, `on(type, fn)` events, 8 s connect timeout, drops sends when the buffer is backed up. |
| `src/game/game.js` | `Game` controller: input, pointer lock, local prediction, network event handlers, the frame loop, physics step, occlusion cull. `cameraView.js` is mixed into it for the camera and HUD data. |
| `src/game/playerView.js` | One fighter: rig, code poses, roll tumble, ragdoll display, nameplate colour. |
| `src/character/models.js` | Loads the four vinish.dev knight GLBs, fits them to the hitbox height, attaches the game weapon to `Hand_R`, adds the armband, tunes materials. Keeps a procedural fallback fighter. |
| `src/character/animator.js` | Plays the shipped Idle/Walk/Run clips and lays **code poses** over the limbs for swings, guard, parry, hit, stun and roll tuck. Pose blending writes into a shared scratch buffer (no per-frame garbage). |
| `src/physics/world.js` | cannon-es world: ground, pillars, props, dropped weapons, ragdoll bodies. |
| `src/gfx/`, `src/fx/`, `src/audio/`, `src/core/` | Arena and texture builders, weapon meshes, post-processing, particles/decals/trails, Web Audio, quality tiers and the pillar occlusion cull. |

### Network flow on the client

1. `hello` → `welcome` (own id, room, first snapshot).
2. Snapshots at 20 Hz drive remote views (interpolated) and the HUD; hits, kills,
   parries and dodges arrive as one-shot events.
3. The local player predicts movement, roll and attack root motion. The server owns
   health, stamina, hit results and scores; each `hit` event corrects them.

### Rendering and performance notes

- Quality tier (`src/core/quality.js`) picks post-processing and shadow detail.
- Occlusion culling (`src/core/occlusion.js`) uses scalar math only: no per-frame
  allocations.
- Particles upload buffers only when something is alive (`src/fx/particles.js`).
- The pose blender reuses one scratch dict per blend kind (`mixPose`, `scalePose`),
  the bone helpers are module functions (no closures per frame), and the model's world
  rotation is inverted once per pose instead of once per bone.
- Locomotion clip switches take plain arguments (no options object per frame).
- `Game.onSnapshot` reuses one `Set` and one array for the 20 Hz snapshot; the HUD
  reuses its player list array; the camera sets its field of view only when it
  changes; nameplates rebuild their CSS transform only when the rounded position moves.
- Audio keeps a cached list of loaded variations per group, so a hit or a step does
  not build one.
- Hitboxes are built fresh for every attacker-target check (`makeHitboxes`) and the
  swing is swept with `sweepAgainstHitboxes`. Measured on the dev machine:
  `makeHitboxes` costs about 0.29 µs per call and one sweep about 0.14 µs (0.21 µs
  before the scalar rewrite). Worst case, six attackers against five targets at
  60 Hz is 1800 calls per second, about 0.25 ms of CPU per second for all sweeps and
  0.5 ms for all hitbox lists (under 0.1 % of one core). Caching the hitbox list
  would save almost nothing and add invalidation bugs when a player moves, so the
  lists stay allocation-free of state and are simply rebuilt.
- `sweepAgainstHitboxes` picks the best hit in scalar code (rank head > torso > limb,
  then the smaller `t`, through the shared `hitBeats` rule): no result array, no
  copies of every hitbox, no sort. `scripts/sweep.test.mjs` checks it against the
  collect-and-sort version in `scripts/sweep-reference.mjs` on 24000 seeded sweeps
  across all four weapons. The same comparison also ran in a real browser (Chrome
  158, the production `config.js` and `sweep-reference.mjs` loaded as modules in a
  page on the live origin): 24000 segments, 1204 hits, 0 mismatches, 23 ms.

## Tests

`npm test` runs `node --test scripts/*.test.mjs`:

| File | Covers |
| --- | --- |
| `scripts/classes.test.mjs` | class table, selection rules, balance spread, shared rule math |
| `scripts/flow.test.mjs` | controls and help text, roll values, knights and credits, pause/quit, room leave, online count, menu wiring |
| `scripts/server.test.mjs` | real server + real WebSocket clients: hits, kill, respawn, block, parry, guard break, dodge, speed limits, protocol edge cases, room full, rate limit, ragdoll relay, Origin check, per-address cap, heartbeat, presence and room leak cycles |
| `scripts/hardening.test.mjs` | the movement allowance bucket (teleport, burst, legal run), the server dodge window and cooldown, the `/presence` channel (ignored messages, flood, oversized frame, counting), prototype-key and malformed messages, name cleanup, the ragdoll number bounds, HTTP headers and path traversal, the lobby class change, refused `Origin` values (bad URL, other site), ignored upgrades on other paths and an unparseable request target |
| `scripts/match.test.mjs` | a full round played to the score limit (kills, score, winner, not a draw), `NOT_HOST` for a guest rematch request, the rematch reset, host handover when the host socket drops (new `hostId`, round continues, guest still cannot relay ragdolls, new host's leave closes the room), chained handover through three dropped hosts, and a host that drops right after the killing blow |
| `scripts/sweep.test.mjs` | the scalar weapon sweep equals the old collect-and-sort sweep (`scripts/sweep-reference.mjs`) on seeded random sweeps with the real hitboxes and all four weapons, plus zone priority, ties, start-inside, misses, the real hitbox layout, and shared-rule checks for `hitBeats`, hilt/tip, `zoneLabel`, `smoothstep`, `clamp`, forward/right vectors, pillar collision and `seededRandom` |
| `scripts/sweep-reference.mjs` | the old collect-and-sort sweep and `compareSweeps(cfg, rounds)`, the pure comparison used by the tests and by the browser run |
| `scripts/helpers.mjs` | shared test utilities (start the server, connect clients, read `/api/online`) |

`node --test --experimental-test-coverage scripts/*.test.mjs` prints line coverage for
the server and shared rules. Client-only modules (Three.js scenes) are checked in a
real browser instead.
