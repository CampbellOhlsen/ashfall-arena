# Changelog

All notable changes to Ashfall Arena. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions use
[Semantic Versioning](https://semver.org/).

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
