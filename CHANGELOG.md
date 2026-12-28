# Changelog

All notable changes to Ashfall Arena. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions use
[Semantic Versioning](https://semver.org/).

## [1.1.3] — 2026-12-28

Fourth quality pass. No balance, hitbox, damage, timing or class value changed; the
anti-cheat rules are kept, with one degenerate position case in shared rules fixed.

### Host handover, tested for the cases the third pass left
- **Second handover in a row**: when the host role has already moved once and the new
  host drops too, the next client takes the bodies over again. No client code change
  was needed; a server test chains three dropped hosts through four players, and a
  browser run (host A drops, silent host B drops, the browser becomes host) shows the
  browser taking over a body that was still falling (y 1.00 → 0.59 → floor) and
  relaying 12 poses to an observer.
- **Host leaves during a hit**: the kill message still names the old host as the
  ragdoll authority, so the victim starts the body as `remote`; the next snapshot
  shows the new `hostId` and the victim takes the body over. A server test drops the
  host right after the killing blow, and a browser run where the host dropped with
  no pose relayed shows the new host building the body from the captured pose
  (`gotPose` false, y 0.90) and relaying 14 poses to an observer.
- **Body still falling when the host changes**: covered by both browser runs above and
  by the third-pass test.

### Shared rules
- `hitBeats(zone, t, bestZone, bestT)` is exported from `src/shared/config.js`: the
  sweep and the server's three-sweep pick now share one zone-priority rule (head >
  torso > limb, then the earlier contact) instead of two copies.
- `resolvePlayerCollisions`: a position exactly on a pillar centre is now pushed out
  along +X. Before, the zero-length radial vector divided by a 0.0001 guard and left
  the position inside the pillar. Through normal play and state messages this case
  cannot be reached (the allowance bucket and the per-step push-out keep a player at
  least a full push away from the centre), but the shared helper is now safe for any
  caller.
- `seededRandom(seed)` in config.js replaces seven hand-written copies of the same
  generator in `textures.js` and `arenaBuilder.js` (same numbers, same art).

### The sweep in the browser
- `scripts/sweep-reference.mjs` holds the old collect-and-sort sweep and
  `compareSweeps(cfg, rounds)`, used by `scripts/sweep.test.mjs` and runnable in a
  page. In Chrome 158, against the production build's `config.js` loaded as a module:
  24000 swept segments, 1204 hits, **0 mismatches**, 23 ms. Live hits in the browser
  runs above also match the old rule (raider heavy head hit: zone `head`, 98 damage,
  second one kills the 100-health duelist).

### Dead code and cleanup
- Removed unused exports and fields: `GAME.maxStamina`, `GAME.maxHealth`,
  `GAME.activeRagdollMs`; `rig.armor`, `rig.fallback`, `setFace()`,
  `setSkeletonVisible()`, the `fallbackOnly` option; `ragdollPose()` in playerView and
  physics/world; `rec.byKey`; `this.arena` in PhysicsWorld; `OcclusionCuller.occludedCount`
  and `isPointOccluded()`; `DecalSystem.count`; `audio.musicNode`; `userData.graph`;
  the animator's `posing` getter; `cameraView.cinematicFocus`.
- Removed the per-frame `_updateCrosshair()` call (the reticle is already centred in
  CSS), the stale `*_Body`/`Mannequin_` clip filter in `models.js`, and the per-frame
  `parent:` fields in the ragdoll layout.
- Server: the spawn-scoring loop is one helper (`nearestPlayerDist`) used by
  `chooseSpawn` and `startRound`; `ROOM_FULL` uses `GAME.maxPlayers`; removed a
  write-only `p.seq`, a dead `blocking` speed-cap line, a redundant progress test, a
  duplicate spawn copy in `handleHello`, and duplicate `clearActions` fields in
  `respawnPlayer`/`endRound`.
- Client: one `_resetLocalMotion()` helper for the three local motion resets; one
  `makeDecalMaterial()` helper in `decals.js`; `main.js` imports the shared `clamp`
  and builds one `WS_BASE`; `reticle` fields removed with the call.
- Test helpers `snap`, `playerIn` and `duel` moved to `scripts/helpers.mjs`.
- The occlusion perf test now actually checks the cull result: its camera saw nothing
  hidden before (`hidden >= 0` passed on zero); the camera now sits outside the pillar
  ring and the test asserts hidden and visible samples.
- Docs and comments: `CREDITS.md` and `flow.test.mjs` state the real 18-bone skeleton;
  `fetch-models.mjs` says a file already on disk is checked by size; the texture
  comment matches the four gouges the loop draws; trailing blank lines removed.

### Tests
- `scripts/match.test.mjs`: chained handover (three hosts in a row) and host drop
  right after the killing blow.
- `scripts/sweep.test.mjs`: shared-rule checks for `hitBeats`, `hiltAt`/`tipAt`
  (hilt behind tip for every weapon, straight spear shaft, clamped progress),
  `zoneLabel`, `smoothstep`, `clamp`, `forwardOf`/`rightOf`, `resolvePlayerCollisions`
  (out object and pillar centre), `seededRandom`.
- `scripts/hardening.test.mjs`: an upgrade request target that cannot be parsed is
  ignored, not answered.
- Coverage: server.js 97.00 % lines / 86.18 % branches / 97.44 % funcs, config.js
  100.00 % lines, all files 97.71 / 88.35 / 97.06 (was 95.60 / 86.47 / 94.23).

## [1.1.2] — 2026-12-28

Third quality pass. No balance, hitbox, damage, timing or class value changed; the
1.1.0 anti-cheat rules and the 1.1.1 hardening are kept as they were.

### Client
- **Host handover keeps the ragdolls falling.** If the host's connection drops
  mid-round, the server already moved the host role to the next player; until now
  the bodies that were still following the old host's poses froze in the air. The
  new host now builds local physics bodies at the pose it is showing
  (`PlayerView.takeOverRagdoll()`, no extra push) and relays them, so every screen
  keeps seeing the body fall. No protocol change; bodies that had already settled
  keep their last pose. The body-building code is shared with `startRagdoll`
  (`_ragdollSpec`).

### Shared rules
- `sweepAgainstHitboxes` picks the best hit (head > torso > limb, then the smaller
  `t`) in scalar code: no result array, no copy per hit, no sort. Measured 0.21 µs
  → 0.14 µs per sweep; 24000 seeded sweeps give the same answer as before
  (`scripts/sweep.test.mjs`).
- Hitbox lists stay rebuilt per check: `makeHitboxes` measured at 0.29 µs, worst case
  under 0.1 % of one core, so caching them would not be worth the state bugs.
- The weapon-level helpers in `config.js` (`attackStamina`, `attackDamage`,
  `hitStunFor`, `hitStopFor`, `impactPower`, `ragdollKickFor`) are module-private
  now; every caller uses the class-level functions. The unused `WEAPON_IDS` export
  is gone. The duplicate ragdoll-kick formula is one function
  (`ragdollKickForPower`).

### Docs and deployment
- `docs/API.md` explains the per-address socket cap in full: it counts the TCP peer
  address (the only value a client cannot spoof), so behind a proxy or tunnel all
  players share one cap; `render.yaml` now sets `MAX_SOCKETS_PER_IP=512`, and a
  tunnel needs the same setting.
- Stale comments fixed: `src/character/rig.js` now names the vinish.dev knights
  (CC BY 4.0) instead of the old placeholder pack, and `models.js` states the real
  18-bone skeleton.

### Tests
- New `scripts/match.test.mjs`: a full round played to the score limit (runs in
  about 50 s), winner, not a draw, `NOT_HOST` for a guest start, rematch reset, and
  host handover on a dropped host socket.
- New `scripts/sweep.test.mjs`: equivalence with the old sweep, zone priority, ties,
  start-inside, misses and the real hitbox layout.
- `scripts/hardening.test.mjs`: lobby `setLoadout` (class, weapon, vitals, repeat,
  unknown class), refused `Origin` (bad URL and another site on both channels), and
  upgrades to other paths left alone.

## [1.1.1] — 2026-12-28

Second quality pass. No balance, hitbox, damage, timing or class value changed; the
1.1.0 anti-cheat rules are kept as they were.

### Server
- A socket that is closing (rate limit or `leave`) no longer acts on messages that
  are already in flight.
- The message-type table has a null prototype: `{"type":"constructor"}` and other
  `Object.prototype` names are ignored like any unknown type (before, one of them
  could reach the server error path).
- The `/presence` channel is rate limited like `/ws`: a message flood closes that
  socket. Normal traffic is ignored as before.
- Ragdoll relay rejects numbers that overflow after rounding (`1e300` became `null`
  in JSON and put `NaN` into bones) and any value above 100000 in absolute value.
- An invalid `state` message (non-finite `x`/`z`) no longer uses up the elapsed time
  of the next valid one.
- `sweepAttack` picks the best of its three swept rays in scalar code: no candidate
  array, filter and sort for every attacker tick and target.
- Responses carry `X-Content-Type-Options: nosniff`.

### Client
- The main menu starts its presence socket again when a join fails or the game
  socket closes before the welcome (the tab was no longer counted and the online
  badge stopped updating).
- Nameplates no longer create an object and a CSS transform string every frame.
- `Game.onSnapshot` reuses one set and one array; the HUD reuses its player list.
- Locomotion clip changes take plain arguments (no options object per frame).
- Pose helper functions are module-level (no closures per frame) and the model's
  world rotation is inverted once per pose instead of once per bone (12 times).
- Sound variations are cached per group after loading (no array per hit or step).
- The camera rebuilds its projection only when the field of view changes.
- Ragdoll capture reads the skeleton once, after one world-matrix update, instead
  of twice.
- `renderEndScreen`/lobby code unchanged; the ragdoll settle block in
  `src/physics/world.js` was re-indented to match its block.

### Tests
- New `scripts/hardening.test.mjs`, 13 tests: movement allowance bucket (teleport,
  burst, legal run), server dodge window (speed cap inside, attack rejected with
  `dodging`, cooldown, cap drops after), `/presence` (counts, ignores messages,
  flood closes, oversized frame closes with 1009, no room is created), prototype-key
  types, malformed messages, name cleanup, ragdoll number bounds, HTTP headers and
  path traversal.

### Docs
- `docs/API.md`: rate limit and limits on both channels, ragdoll number bounds,
  prototype-key note, proxy note for the per-address cap, bucket and dodge rules.
- `docs/ARCHITECTURE.md`, `README.md`: new test file and the hot-path notes.

## [1.1.0] — 2026-12-28

Quality pass. No gameplay balance, hitbox, damage or timing values changed.

### Security and correctness
- **Movement cap rework.** The client flag `dodging` no longer raises the server's
  speed cap; only the server's own dodge window does. The per-message distance slack
  is replaced by an allowance bucket (`STATE_CAP.bucket`), so a burst of state
  messages or a teleport request can no longer multiply movement.
- **WebSocket Origin check.** Upgrades to `/ws` and `/presence` from a page on another
  site are refused (`403`). Tools and tests without an `Origin` header still work.
- **Per-address socket cap** (`MAX_SOCKETS_PER_IP`, default 64) on both channels.
- A swing no longer keeps hitting other players after the killing blow ends the round.
- Negative `rot` values are normalised into `[0, 2π)`.
- Names also drop zero-width, format and C1 control characters.
- The heartbeat interval is configurable (`HEARTBEAT_MS`) and its timer no longer
  keeps the process alive.

### Performance
- Code-pose blending (`mixPose`, `scalePose`) writes into a shared scratch buffer
  instead of allocating an object and 13 arrays per frame of a swing.
- `NetClient.send` drops messages when the socket buffer is over 512 KiB.
- Room message broadcast serialises once per event (unchanged) and the heartbeat
  sweep only touches open sockets.

### Client robustness
- `NetClient.connect` gives up after 8 s instead of leaving the UI on "Connecting...".

### Tests
- New `scripts/server.test.mjs`: 13 end-to-end tests against the real server with real
  WebSocket clients (hits, kill, respawn, block, parry, guard break, dodge, speed
  limits, protocol edge cases, room full, rate limit, ragdoll relay, Origin check,
  per-address cap, heartbeat, presence and room leak cycles).
- Shared test helpers moved to `scripts/helpers.mjs`.
- A timed-out waiter in the test client no longer swallows a late message.

### Documentation
- `docs/API.md` (HTTP and WebSocket reference), `docs/ARCHITECTURE.md` (module map,
  data flow, tests), `CONTRIBUTING.md`, this changelog, and a fuller `README.md`.

## [1.0.2] — 2026-12-28
### Added
- Live player count on the main menu ("3 playing now"). `GET /api/online` counts
  main-menu presence sockets on `/presence` plus game sockets; the menu polls it every
  3 s, says "No one is playing right now" for zero and "Can't count players right now"
  when the server cannot be reached. Ping/pong heartbeat drops dead sockets.

## [1.0.1] — 2026-12-28
### Changed
- **Breaking for old assets:** all four classes now use the vinish.dev Knights models
  (plate armour, chain mail, great helm, black knight; CC BY 4.0). The KayKit
  Adventurers models and clip packs are removed. Fight poses are code poses
  (`src/character/animator.js`) over the shipped Idle/Walk/Run clips; the roll keeps
  the tumble with a code tuck. Hitboxes, reach, damage, timing and roll are unchanged.
- Added the pause menu QUIT TO MAIN MENU with a confirm step; leaving closes or frees
  the room cleanly.

## [1.0.0]
### Added
- First release: four classes (Duelist, Raider, Warden, Juggernaut), rooms for up to
  six players, server-authoritative combat, ragdolls, kill feed, roll, code-driven
  arena and weapons, procedural textures and post-processing, Web Audio.
