# Ashfall Arena

A 3D melee PvP browser game for up to six players. Pick a class, share a room link, and fight in the ruined Ashen Court.

## Run locally

```bash
npm install
npm run build     # fetches the fighter models and audio, then builds the client into dist/
npm run dev       # http://localhost:3000 (dev server with Vite middleware)
```

Or build and serve the production bundle:

```bash
npm start         # serves dist/ on port 3000 (NODE_ENV=production)
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server on port 3000. Download the assets once with `npm run build` first. |
| `npm run build` | `prebuild` downloads models and audio; Vite builds `dist/`. |
| `npm start` | Production server (`NODE_ENV=production node server.js`). |
| `npm test` | Runs all tests (`node --test scripts/*.test.mjs`). |

To run the dev server without the full build: `node scripts/fetch-models.mjs && node scripts/fetch-audio.mjs && npm run dev`.

### Environment variables

| Name | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP and WebSocket port |
| `NODE_ENV` | dev | `production` serves `dist/`; otherwise Vite middleware serves the sources |
| `HEARTBEAT_MS` | `30000` | Ping/pong sweep interval for dead sockets (tests set it low) |
| `MAX_SOCKETS_PER_IP` | `64` | Socket cap per TCP client address across `/ws` and `/presence` (`render.yaml` sets `512` for Render's proxy; set the same behind a tunnel) |

## Play online

- **Live link (temporary tunnel):** <https://aqhio-15-204-65-178.free.pinggy.net/>
  This is the production build from this repo (`npm run build` + `npm start`), served
  through a free Pinggy HTTPS tunnel. Free Pinggy tunnels last 60 minutes, show a
  one-time "Enter site" page, and stop when the tunnel process ends. Use this link
  for a quick game now; it is not the permanent home.
- **Permanent host: [Render](https://render.com).** The repo has `render.yaml`, so a
  Render web service runs the Node server and its WebSocket at one public URL.
  Render's proxy sends every player from one client address, so `render.yaml` sets
  `MAX_SOCKETS_PER_IP=512` (see [docs/API.md](docs/API.md#websocket-channels)). A
  tunnel (like the Pinggy link above) does the same: start the server with
  `MAX_SOCKETS_PER_IP=512` when many tabs share the tunnel.
  To create it: open
  <https://render.com/deploy?repo=https://github.com/CampbellOhlsen/ashfall-arena>,
  sign in to Render, and click **Deploy Blueprint**. Render then builds with
  `npm install --include=dev && npm run build`, starts with `npm start`, checks
  `/api/health`, and redeploys on every push to `main` (`autoDeploy: true`).
- The service is named `ashfall-arena-ashen-court` in `render.yaml`, so its URL is
  `https://ashfall-arena-ashen-court.onrender.com` (Render adds a suffix if the
  name is taken). Do not use `https://ashfall-arena.onrender.com`; that address
  belongs to a different game.
- The client opens its WebSocket to `wss://<page host>/ws`, so rooms work on any
  host, including Render and the local dev server.
- On the free Render plan the service sleeps after 15 minutes with no traffic (the
  first load then takes about a minute), and open rooms live in server memory, so
  a restart or sleep clears them.

## How to play

Pick one of four classes before the match: Duelist (sword, fast), Raider (axe, hard cuts), Warden (spear, long reach) or Juggernaut (hammer, slow and tough). The class stays the same for the whole match.

- `W` `A` `S` `D` — move
- Mouse — look and aim (aim high for the head, low for the legs)
- `LMB` — light attack; `Shift` + `LMB` — heavy attack
- `RMB` — block; tap just before a hit lands to parry
- `Space` — roll (280 ms, 10.8 m/s, 3.0 m, 420 ms cooldown, 20 stamina)
- `C` — cinematic camera
- `F3` — performance stats
- `H` — help
- `Esc` — release the mouse; the pause menu has **Quit to main menu**

Rooms hold up to six players. Create a room, copy the invite link, and send it to friends. The host starts the round.

### Main menu player count

The main menu card shows how many people have the game open right now, for example
"3 playing now". The server counts real connections: menu tabs (a light `/presence`
socket each) plus players in lobbies and matches. The menu polls `GET /api/online`
every 3 seconds and refreshes on load and on join. With nobody connected it says
"No one is playing right now"; if the server cannot be reached it says "Can't count
players right now" and the game keeps working.

## Tests

```bash
npm test                                        # all tests
node --test scripts/server.test.mjs             # server + protocol only
node --test --experimental-test-coverage scripts/*.test.mjs   # with line coverage
```

| File | Covers |
| --- | --- |
| `scripts/classes.test.mjs` | class table, selection rules, balance spread, shared rule math |
| `scripts/flow.test.mjs` | controls and help text, roll values, knight models and credits, pause/quit flow, room leave, online count, menu wiring |
| `scripts/server.test.mjs` | real server with real WebSocket clients: hits, kill, respawn, block, parry, guard break, roll i-frames/cooldown, speed limits, protocol edge cases, room full, rate limit, ragdoll relay, Origin check, per-address cap, heartbeat, presence and room leak cycles |
| `scripts/hardening.test.mjs` | movement allowance bucket (teleport, burst, legal run), server roll window and cooldown, `/presence` channel (ignored messages, flood, oversized frame, counting), prototype-key and malformed messages, name cleanup, ragdoll number bounds, HTTP headers and path traversal, lobby class change, refused `Origin` values, ignored upgrades on other paths, unparseable request target |
| `scripts/match.test.mjs` | a full match to the score limit (kills, score, winner, rematch and its reset, `NOT_HOST` for a guest), host handover when the host's socket drops, three dropped hosts in a row, and a host drop right after the killing blow |
| `scripts/sweep.test.mjs` | the scalar weapon sweep equals the earlier collect-and-sort sweep (`scripts/sweep-reference.mjs`: 24000 seeded sweeps, all four weapons, also run in Chrome with 0 mismatches), zone priority, and shared-rule checks (hilt/tip, zone labels, vectors, pillar collision, seeded random) |
| `scripts/perf.test.mjs` | loose budgets for the shared hot paths: hit sweep, movement helpers, occlusion cull |

## Documentation

- [docs/API.md](docs/API.md) — HTTP endpoints, WebSocket channels (`/ws`, `/presence`), message reference, movement rules, environment variables.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — module map, server loop, client network flow, performance notes.
- [CONTRIBUTING.md](CONTRIBUTING.md) — setup, rules, tests and pull request checks.
- [CHANGELOG.md](CHANGELOG.md) — versions and changes.
- [CREDITS.md](CREDITS.md) — models, sounds and music and their licences.

## Credits

See [CREDITS.md](CREDITS.md) for the models, sounds and music and their licences.
