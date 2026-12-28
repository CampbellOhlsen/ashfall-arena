# Ashfall Arena (3D Melee Arena) — code review

> Historical note: this is the stage 1 review, kept for reference. Many items below were
> fixed since (see `CHANGELOG.md` 1.1.0, `docs/ARCHITECTURE.md` and `docs/API.md`).

Stage 1 audit. No game code was changed. All findings come from reading the code in this repo.

## 1. Structure and main modules

The repo is one Node package (`package.json`, version 1.0.0, ES modules). The browser client is plain ES modules served by Vite; there is no UI framework and no TypeScript.

| Area | Files | Role |
| --- | --- | --- |
| Server | `server.js` (864 lines) | Express + `ws` server. Serves Vite in dev (`server.js:52`) or `dist/` in production (`server.js:55`), `/api/health` (`server.js:40`), and the `/ws` WebSocket game server. Runs authoritative rooms at 60 Hz ticks (`server.js:561`) with 20 Hz snapshots (`server.js:557-558`). Owns hit tests (`sweepAttack`, `server.js:467`), damage (`applyHit`, `server.js:357`), stamina, dodge/parry windows, round start/end, scoring. |
| Shared rules | `src/shared/config.js` (383 lines) | Single source of truth for tuning (`GAME`), weapons, armors, colors, arena layout, pillar/spawn data, ground height, collision helpers and the hitbox sweep math. Imported by both server and client. |
| Client boot | `src/main.js` (1008 lines), `index.html` (261 lines), `src/style.css`, `src/pause.css` | DOM controller: landing, lobby, HUD, end screen, help, pause, nameplates, keyboard/pointer wiring. `boot()` at `main.js:899`. |
| Network client | `src/net.js` (95 lines) | `NetClient`: JSON WebSocket wrapper with a small event emitter. |
| Game core | `src/game/game.js` (1171 lines), `playerView.js`, `cameraView.js` | `Game` controller: input, pointer lock, local prediction, network event handlers, physics step, occlusion cull, the frame loop (`game.js:1070`). Camera and HUD helpers are mixed into `Game.prototype` from `cameraView.js`. |
| Characters | `src/character/models.js`, `rig.js`, `animator.js` (436 lines) | GLB template cache with a procedural fallback fighter; rig wrapper; animation state machine on `AnimationMixer`. |
| Physics | `src/physics/world.js` (450 lines) | cannon-es world: heightfield ground, dais and pillar cylinders, rim walls, 28 props, kinematic player push bodies, dropped weapons. Stepped at 30 Hz. |
| Graphics | `src/gfx/` — `arenaBuilder.js` (1064), `textures.js` (662), `weapons.js`, `materials.js`, `postfx.js`, `shaderGraph.js` | Procedural arena, canvas-generated PBR textures, procedural weapon meshes, post-processing chain. |
| Effects | `src/fx/decals.js`, `particles.js`, `trails.js` | Decals, pooled particles, weapon trails. |
| Audio | `src/audio/audio.js`, `install.js`, `audio.css`, `src/game/audioHooks.js` | Web Audio manager with music + SFX buses, mute button, hooks into `Game`. |
| Quality | `src/core/quality.js`, `occlusion.js` | `low`/`high` tier picker; analytic pillar occlusion cull. |
| Build scripts | `scripts/fetch-models.mjs`, `fetch-audio.mjs` | Download models/audio into `public/` before build. |
| Docs / ops | `AGENTS.md`, `CREDITS.md`, `render.yaml`, `.gitignore` | Project rules, asset credits, Render config. No README. |

Runtime entry: `npm run dev` = `node server.js` (Vite middleware); `npm run build` runs `prebuild` (fetch models + audio) then `vite build`; `npm start` serves `dist/` with `NODE_ENV=production`.

## 2. Dependencies, imports and patterns

Runtime dependencies (`package.json`): `three ^0.180.0`, `cannon-es ^0.20.0`, `express ^4.21.2`, `ws ^8.18.0`. Dev: `vite ^7.1.0`. Node engine `>=22.12.0`. No test runner, no linter, no formatter.

Import graph (top level):
- `server.js` imports Node built-ins (`http`, `path`, `url`), `express`, `ws`, and `./src/shared/config.js`. It has no client-side imports.
- `src/main.js` imports `three` (`Vector3`), `src/net.js`, `src/game/game.js`, `src/audio/*`, `src/shared/config.js`, `src/core/quality.js`, `src/gfx/textures.js`, and `style.css`.
- `src/net.js` imports `src/audio/install.js` for a side effect (`net.js:2`).
- `src/game/game.js` imports `three`, `PlayerView`, `cameraView` methods, `physics/world.js`, `occlusion.js`, `fx/*`, `character/rig.js`, `shared/config.js`, `audioHooks.js`.
- `src/gfx/arenaBuilder.js`, `weapons.js`, `character/models.js` import `three` and `three/addons/*` (GLTFLoader, post-processing passes).
- Client-only modules never import Node modules; `config.js` is the only file both sides import.

Patterns in use:
- **Server-authoritative simulation**: the server owns health, stamina, attack timing, hit detection, kills and scores; clients send intent (`state`, `attack`, `block`, `dodge`, `hello`, `start`, `rematch`, `switch`).
- **Snapshot + event replication**: full room snapshots at 20 Hz (`sendSnapshot`, `server.js:262`), plus one-shot events (`attack`, `hit`, `parry`, `kill`, `dodge`, `respawn`, `roundStart`, `notice`, `attackRejected`, `error`).
- **Client prediction for the local player only**: movement, dodge and attack root motion are simulated locally (`game.js:984-1024`, `1103-1114`); remote players use exponential snapshot interpolation (`playerView.js:229-242`).
- **Shared deterministic rules**: hitboxes, weapon timing, arena layout and the swept-segment hit test live in `config.js` so client and server agree.
- **Event emitter** in `NetClient`; DOM overlays toggled from snapshot phase; cached DOM lookups and text setters (`hudCache`, `main.js:584`).
- **Procedural content with cached external assets**: arena, textures and weapons are generated in code; fighter GLBs and audio are fetched at build time with fallbacks.
- **State machine** for character animation (`animator.js`), fixed-step physics accumulator, pooled particle buffers, quality tiers chosen at boot.
- **Side-effect patching**: `src/audio/install.js:61` wraps `Game.prototype.setNet`; `audioHooks.js` wraps instance methods by hand.

## 3. Technical debt, code smells and anti-patterns

### High
- **Client can fake dodge speed.** `server.js:739`: `if (msg.dodging || now < p.dodgeUntil) cap = 12.5;` — `msg.dodging` is a client-supplied boolean on every `state` message. A modified client moves at dodge speed with no stamina cost and no cooldown; only the `dodge` message checks stamina (`server.js:828-832`).
- **Speed cap can be exceeded by message rate.** `dt` is floored at `0.01` s (`server.js:718`) and clients may send up to 140 messages/s (`server.js:69`, check at `server.js:586-591`). Each message adds a fresh `dt` floor, so more than 60 messages/s multiplies the allowed distance.
- **No `Origin` check on the WebSocket upgrade.** `server.js:570-579` upgrades any request to `/ws` from any origin; there is no connection cap.
- **Rooms are unbounded.** `server.js:110` and the `hello` handler create a room per client with no cap and no idle timeout. `room.createdAt` is stored (`server.js:113`) but never read (`server.js:626-627` deletes a room only when its last player closes). A script can create unlimited rooms.
- **Fallback fighter leaks a weapon mesh.** `src/character/models.js:208` builds `weaponGroup` before the `!template` branch; `buildFallback` builds another weapon at `models.js:186-190`. The first geometry/material is never added to the scene or disposed.
- **Dropped weapons leak a material.** `src/gfx/weapons.js:198` and `:260` create a new `MeshBasicMaterial` (rune glow) per high-detail weapon. `_removeDrop` (`src/physics/world.js:409-418`) disposes geometries only. Up to 10 drops exist at once (`world.js:57`).
- **Per-fighter resources are not fully freed.** `rig.dispose()` (`src/character/models.js:339-345`) disposes materials only; it does not dispose the per-fighter armband `TorusGeometry` (`models.js:299`) or stop/uncache the mixer and its cloned clips (`models.js:277`, `:307`). Called on every player leave (`game.js:527-531`).
- **Physics loses leftover time.** `src/physics/world.js:426-429` sets `this.accum = 0` after each step, discarding the remainder. At 120/144 Hz display rates the 30 Hz physics step fires every 4th/5th frame and prop/drop motion runs slower than real time. The comment at `world.js:423-425` claims the opposite.

### Medium
- **No reconnect path.** A disconnect deletes the player at once (`server.js:613-622`); score and slot are lost. No grace window, no `beforeunload` cleanup (`main.js:266-270`). Host migration picks the lowest slot (`server.js:624`), not a stable host.
- **Hits can land after round end.** `sweepAttack` (`server.js:469-483`) continues in a loop after `applyHit` calls `endRound` (`server.js:454`); only parry breaks the loop.
- **`attackRejected` echoes untrusted `seq`.** `server.js:763-764` accepts any `msg.seq` and sends it back; `p.seq` has no replay or dedupe check.
- **Stale-socket race in the client.** Event handlers for `attack`, `attackRejected`, `dodge`, `hit`, `parry`, `kill`, `notice`, `respawn` (`main.js:330-352`) lack the `net !== client` guard that other handlers use, so messages from an old socket can reach the new session.
- **Double HUD update per snapshot.** `main.js:322-328` calls `handleSnapshotUI` then `refreshUiNow()` → `ui.updateHud(game._buildHud())` (`main.js:443-452`), which reaches into a private method and swallows errors.
- **Gameplay constants hardcoded outside `config.js`.** Dodge speed `10.8` (`game.js:959-960`, `990-991`), hit impulse `2.2 + damage*0.055` (`game.js:764`), stun grace `160` ms (`game.js:604`, `playerView.js:133`), speed factors `0.5/0.45/1.6` (`game.js:996-1000`), aim formula duplicated (`game.js:969`, `cameraView.js:69,84`), max hp/stamina `100` (`playerView.js:40-41,191-192`), server caps `12.5`, `0.8`, `3.4`, `0.45`, `0.18` (`server.js:730-741`).
- **Dead API and dead code.** `playerView.js:178` `die()` takes no arguments, but `game.js:777` calls `target.die(msg.dirX, msg.dirZ, strength + 0.8, 2.2)`. Empty `playMenuMusic` with a stale comment saying no audio ships (`game.js:466-468`), unused `PILLARS` import (`game.js:7`), `_boundHandlers` filled but never read (`game.js:119,204`), unused `removeAllPlayersNotIn` (`world.js:445`), unused `lastSnapshotT/lastSnapshotAt` (`playerView.js:49-50,90-91`), unused `getHeadPoint` (`playerView.js:270-272`), `p.lastHitAt`, `p.lastInputAt`, `atk.lastProgress` (`server.js:114-157`, `:539`), unused `pending` counter and `void stat` (`scripts/fetch-audio.mjs:145-219`), dead `void opacity` (`fx/decals.js:76`), unused `NORMAL` (`decals.js:10,134`), unused `woodMaps` (`arenaBuilder.js:512-513`), `broken: i % 2 === 1 || i === 5` (`config.js:196` — `i === 5` is already odd).
- **Duplicated logic.** `smoothstep` defined three times (`config.js:151`, `arenaBuilder.js:15`, `textures.js:11`); overlay show/hide duplicated in `handleSnapshotUI` and `updateHud` (`main.js:598-601`, `620-622`, `431-434`); blocking set twice (`game.js:897-899`).
- **Two collision worlds disagree.** Players use `resolvePlayerCollisions` (`game.js:1019`, `1108`); props use cannon cylinders with radius `p.r + 0.06` (`world.js:101`) while players use `p.r - 0.08` (`config.js:206`), so props and players can disagree at pillar edges.
- **Local prediction is never reconciled.** `onSnapshot` (`game.js:593-612`) takes hp/stamina for the local player but not the server's x/z/rot, so server corrections are ignored until death/respawn.
- **Two clock domains.** Dodge timers use `performance.now()` (`game.js:940-956`, `690`, `987`); attack/stun/hit timers use `serverNow()`. A server clock shift (`game.js:474-484`) changes their relative timing.
- **Animation bugs.** Dodge one-shot key is `Math.round(now/120)` (`animator.js:378`), so the clip restarts every 120 ms during the 280 ms dodge. Hit clip is scaled by full `GAME.hitReactMs`, not remaining time (`animator.js:359`).
- **Audio unlock can latch off.** `audio.js:65-77` sets `unlocked = true` before the AudioContext check and before `new AC()`; if Web Audio is missing or throws, sound never retries. Failed clips are never retried (`audio.js:117-120`).
- **Model cache never retries.** `preloadCharacterModels()` (`models.js:46-66`) caches `loadPromise` forever; one failed fetch leaves that armor on the fallback fighter for the whole session.
- **No WebSocket heartbeat.** `server.js:568-599` has no ping/pong; dead sockets linger until TCP timeout. `ws.on('error', () => {})` (`server.js:614-616`) swallows socket errors.
- **Duplicate snapshots.** `tickRoom` sends a snapshot per respawn (`server.js:497-503`) and `tick` may send another in the same tick (`server.js:557-558`).
- **No connect timeout or backpressure check.** `net.js:61-64` `connect()` never times out, so the UI can stay on "Connecting..." (`main.js:226`); `send()` (`net.js:89-95`) ignores `bufferedAmount`.
- **Unused JSON middleware.** `app.use(express.json(...))` (`server.js:38`) — no route reads a JSON body.
- **`msg.create` is ignored.** Sent at `main.js:287`, never read in `handleMessage`; room creation is inferred from an empty `room` field.
- **Fragile monkey-patching.** `audio/install.js:61-69` wraps `Game.prototype.setNet`; `audioHooks.js:57` depends on private `game._updateLocalMovement`; load order matters.
- **Build integrity gap.** `scripts/fetch-models.mjs:20-22,38-42` checks file size only; `fetch-audio.mjs` checks SHA-256.
- **Dev-only globals in production.** `window.__ashfall` exposes `game`, `net`, `snapshot` to any page script (`main.js:980-993`).

### Low
- `p.rot = (msg.rot + 2π) % 2π` (`server.js:748`) stays negative for very negative inputs (harmless for trig).
- `sanitizeName` (`server.js:82-86`) strips control chars and `<>` only; zero-width characters pass.
- `hudCache` (`main.js:584-594`) is never cleared on leave/round reset.
- `pulseCrosshair` creates untracked timers (`main.js:567-572`).
- `roomFromUrl` is captured once at load (`main.js:81,417,912-914`) and goes stale when the room changes.
- `#hud` keeps `aria-hidden="true"` when visible (`index.html:125`).
- CSS split across two entry points: `pause.css` linked in HTML (`index.html:8`), `style.css` imported from JS (`main.js:1`).
- `assign` of `view.slot` without rebuilding color (`game.js:618`; color fixed at `playerView.js:23-26`); `p.blocking` stored from possibly undefined `p.blk` (`playerView.js:105`).
- `audio.js:154` "random variation" actually picks the next index.
- `fx/particles.js:193-202` uploads four buffers every frame even when `active === 0`; first overwrite lands in slot 1 (`particles.js:13,84`).
- `fx/trails.js:64` allocates a sample object per frame via `unshift`; the second `while`/`shift` (`:73-75`) is redundant.
- `postfx.js:103` sets private `afterimagePass._needsReset`; no bounds checks in `setSize`.
- `shaderGraph.js:121-122` samples the rune texture twice; `uniformDeclarations` (`:73-83`) supports only float/vec2/vec3/sampler2D.
- `character/rig.js:6` ignores the `lib` argument passed from `game.js:166`.
- `arenaBuilder.js:1011` sorts torch indices every frame with a new comparator closure and repeated `distanceToSquared`.
- `game.js:901,905` silent early return when `WEAPON_IDS` is empty; default name uses `Math.random()`.
- `main.js:580` comment says "about 11 times a second"; `snapshotRate` is 20 (`config.js:10`).

## 4. Performance hot spots

### Per-frame work and allocations
- **Occlusion cull runs every frame for all remote views and all 28 props, including in the lobby** (`game.js:1046-1067`). `OcclusionCuller.isOccluded` allocates a 6×3 sample array per call (`occlusion.js:55-68`) and `rayBlockedByPillar` allocates a `[t1, t2]` array per pillar per sample (`occlusion.js:23`). Worst case is 8 pillars × 6 samples × (views + 28 props) tests per frame, with thousands of small arrays.
- **Loop garbage**: `pushList` with one object per view (`game.js:1127-1131`), `ctx` object (`game.js:1088-1096`), `_inputWorldDir` result objects (`game.js:929-940`), `curve` closure (`game.js:414`), `new THREE.Vector3` for the camera target (`cameraView.js:177`), two result objects per frame (`cameraView.js:52`, `127/162/189`), trail `_base.clone()/_tip.clone()` per sample (`animator.js:299`).
- **Snapshot churn at 20 Hz**: new `Set` and view-key array per snapshot (`game.js:564,622`); `_buildHud` does `find` + full `map` every 90 ms (`cameraView.js:196-239`); `_updateStats` pushes and reduces 60 entries per frame (`cameraView.js:259-261`).
- **Nameplates run on `requestAnimationFrame` forever** (`main.js:853-897`), even on the landing and lobby screens; each active nameplate writes `style.width` every frame (`main.js:895`).
- **Torch light selection** re-sorts 6 torches per frame with a fresh closure (`arenaBuilder.js:1008-1012`).
- **Particles** upload four attribute buffers every frame even with zero live particles (`fx/particles.js:193-202`).
- **Hitmarker** forces a synchronous reflow with `void el.offsetWidth` on every hit (`main.js:561`).

### Draw calls, materials and textures
- **28 props are separate shadow-casting meshes** sharing geometry/material (`world.js:277-286`, `295-313`); each gets `visible` toggled per frame (`game.js:1060-1066`). Instancing would cut draw calls.
- **Up to 96 decals are 96 separate meshes**, not instanced (`fx/decals.js:49-62`), with 3 shared materials.
- **Skinned fighter parts use `frustumCulled = false`** (`models.js:126`), so off-screen fighters are still drawn and shadowed.
- **Texture duplication.** `repeatSet()` (`textures.js:652-660`) clones every map into a new `CanvasTexture` (fresh GPU upload). Callers: `arenaBuilder.js:465,490,501,512,514,524` (6 sets), `weapons.js:12-16` (5), `physics/world.js:127` (1) — about 36 extra textures, none disposed.
- **High tier frame cost**: RenderPass + UnrealBloom + Output + FXAA full-screen passes plus a 2-cascade 2048 CSM shadow pass (`arenaBuilder.js:434-448`, `postfx.js:44-70`). Bokeh and Afterimage are off outside cinematic mode (`postfx.js:56-66`).
- **Load-time CPU**: six procedural PBR sets generated on the main thread; flagstone runs Worley + fbm per pixel at 384² (`textures.js:626-648`). Yields only between sets (`textures.js:631`). Slow on phones.
- **Weapon glow bypasses `createLitMaterial`/CSM setup** (`weapons.js:197-201`, `259-263`).

### Memory
- **Audio**: first user gesture fetches and decodes all 17 clips at once (`audio.js:93-103`); the 92 s music loop decodes to tens of MB of Float32 PCM. Buffers are kept for the page lifetime.
- **Animation clips** are cloned for every fighter (`models.js:277`), duplicating tracks in memory per player.
- **Leaks on repeated join/leave**: fallback weapon mesh (`models.js:208-213`), drop glow material (`weapons.js:198,260`), armband geometry and mixer/clips (`models.js:299,339-345`).
- **No teardown** for the arena (`arenaBuilder.js:1040-1063`), post-processing render targets (`postfx.js`) or the texture library; harmless for one init per page, a leak if init can repeat. No `webglcontextlost`/`restored` handler.
- **Unbounded growth on the server**: rooms have no idle timeout or cap (`server.js:110`, `:626-629`); dead sockets have no heartbeat (`server.js:568-599`).

## 5. Test coverage gaps and risky edge cases

**Test coverage: none.** There is no test script in `package.json`, no test files, no linter and no CI config. Nothing tests `config.js` (hitbox sweep, `sweepSegmentSphere`, `groundHeight`, `resolvePlayerCollisions`), the room state machine, the WebSocket protocol, the physics accumulator, render quality tiers, the asset fetch scripts or the audio fallbacks.

Highest-value gaps:
- **Server rules** — heat/tick loop, stamina, parry window, guard break, dodge i-frames, round end and score limit (`server.js:289-560`). Directly testable because it is pure math over `config.js`.
- **Protocol edge cases** — malformed JSON, non-finite values, rate limit, double `hello`, `start` from non-host, join during `playing`/`ended`, full room, host leaving, last player leaving.
- **Client clock and physics** — dt spikes, tab hidden (rAF stops, `dt` clamps at 0.05 at `game.js:1072`, but `performance.now()` and server time keep moving so dodges expire and attacks finish instantly on return), server clock shifts.
- **Network timing** — snapshot interpolation, `jump > 5.5` snap threshold (`playerView.js:88`), out-of-order or duplicate events, close/reconnect races.
- **Asset failures** — missing model or audio files, offline first load (cached failure, `models.js:46-66`), Web Audio unavailable (`audio.js:65-77`), autoplay blocked.
- **Build scripts** — download failure, truncated file, hash mismatch.

Other risky edge cases seen:
- Tab hidden / long frame: `dt` clamp hides the gap but absolute timers still advance (`game.js:1072`, `690`, `940-956`).
- `onRespawn` fakes a snapshot to restore hp/stamina (`game.js:671-675`); the next snapshot overwrites it.
- Occlusion hides the whole rig group (`playerView.js:210-216`), so shadows vanish behind pillars; the local player is never culled (`game.js:1052-1056`).
- Drop lifetime uses `performance.now()` while attacks use server time (`world.js:436-441`).
- `onSnapshot` on a dead local view can apply stale `stun` (`game.js:603-610`).
- The server has no pause state: client "pause" is only pointer-lock release (`index.html:211-216`); the round keeps running while a player is paused or reading help.
- The help text says Esc "pauses the round for you" (`index.html:233`), but the server does not pause.

## 6. Documentation gaps

What exists: `AGENTS.md` (project rules incl. "How this game works"), `CREDITS.md` (thorough asset/licence record), `render.yaml`.

What is missing:
- **No `README.md`.** No quick start, controls overview for new players, room/link format, dev vs prod commands, environment variables, or link to credits. The live link field in `AGENTS.md` says "none yet".
- **No API or protocol notes.** The WebSocket message set (`hello`, `state`, `attack`, `block`, `dodge`, `switch`, `start`, `rematch`, `leave`, `ping`) and snapshot shape are documented only by reading `server.js` and `main.js`. No single message reference or version note.
- **No changelog** (`CHANGELOG.md`) and no record of the `1.0.0` version.
- **No architecture or tuning doc.** `config.js` is the de facto design doc for weapons/timings; there is no prose on damage zones, stamina economy, round flow or the cooldown constants that live outside `config.js`.
- **No troubleshooting or hosting notes** beyond `render.yaml`: health check, build-time asset fetch, why the models/audio are not committed, that `public/audio/` (including the Kenney licence text) is gitignored by `.gitignore:13`.
- **No test, lint or CI instructions** (none exist).
- **Comments**: inline comments are generally good on combat sweep intent (`server.js:475-477`, `:517`), stamina/parry maths and shader math. Unclear or stale comments: `game.js:467` says no audio ships; `world.js:423-425` claims remainder time is kept; `main.js:580` says "about 11 times a second" while snapshots are 20/s; magic numbers without explanation — `0.45`/`0.18` and `12.5`/`0.8`/`3.4` speed-cap margins (`server.js:730-741`), `0.62`/`1.2` aim constants (`cameraView.js:84`), ground AO weights (`arenaBuilder.js:548-572`), torch intensity `34 * f` (`arenaBuilder.js:1026`), `seq`/`attackId` purpose (`server.js:763`, `:788-789`).
- **No `docs/` folder existed before this file.**
