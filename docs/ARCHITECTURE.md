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
  trusts client flags for speed.
- **Sockets**: `/ws` (game) and `/presence` (menu count). Both are checked for a
  same-site `Origin`, capped per client address, and swept by a ping/pong heartbeat
  (`HEARTBEAT_MS`). `/api/online` = presence sockets + game sockets.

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
- The pose blender reuses one scratch dict per blend kind (`mixPose`, `scalePose`).

## Tests

`npm test` runs `node --test scripts/*.test.mjs`:

| File | Covers |
| --- | --- |
| `scripts/classes.test.mjs` | class table, selection rules, balance spread, shared rule math |
| `scripts/flow.test.mjs` | controls and help text, roll values, knights and credits, pause/quit, room leave, online count, menu wiring |
| `scripts/server.test.mjs` | real server + real WebSocket clients: hits, kill, respawn, block, parry, guard break, dodge, speed limits, protocol edge cases, room full, rate limit, ragdoll relay, Origin check, per-address cap, heartbeat, presence and room leak cycles |
| `scripts/helpers.mjs` | shared test utilities (start the server, connect clients, read `/api/online`) |

`node --test --experimental-test-coverage scripts/*.test.mjs` prints line coverage for
the server and shared rules. Client-only modules (Three.js scenes) are checked in a
real browser instead.
