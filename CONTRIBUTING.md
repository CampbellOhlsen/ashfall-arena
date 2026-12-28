# Contributing to Ashfall Arena

Thanks for helping. This guide covers the setup, the rules and the checks a change
has to pass.

## Setup

```bash
npm install          # Node 22.12 or newer
npm run dev          # http://localhost:3000 (Vite middleware, no build needed)
npm test             # node --test scripts/*.test.mjs
npm run build        # fetches models + audio, builds dist/
npm start            # serves dist/ on port 3000 (NODE_ENV=production)
```

The fighter models and the audio files are downloaded by the build (`prebuild`), not
committed. `npm run dev` needs them too: run `npm run build` once, or
`node scripts/fetch-models.mjs && node scripts/fetch-audio.mjs`. Without the models
the game uses a built-in stand-in fighter, so it still starts.

## Where things live

- `server.js` — HTTP host, `/ws` game server, `/presence` count sockets, rooms.
- `src/shared/config.js` — the rules both sides use: tuning, weapons, classes,
  hitboxes, sweep math, collision. Change balance here only.
- `src/main.js` — DOM controller (landing, lobby, HUD, pause, nameplates, online count).
- `src/game/`, `src/character/`, `src/physics/`, `src/gfx/`, `src/fx/`, `src/audio/`,
  `src/core/` — the game client. See `docs/ARCHITECTURE.md`.
- `docs/API.md` — HTTP and WebSocket reference. Update it when a message changes.
- `scripts/fetch-models.mjs`, `scripts/fetch-audio.mjs` — asset download and checks.
- `CREDITS.md` — every third-party asset and its licence.

## Rules of the house

- Keep the server authoritative for hits, health, stamina and scores. The client may
  predict, never decide.
- Never trust a client value for speed, reach or timing.
- Keep gameplay values in `src/shared/config.js`; no magic numbers in `server.js`.
- Do not use real people's names in game text, placeholders, examples or tests.
- Every shipped asset must be free and licensed (CC0, CC BY or similar) and listed in
  `CREDITS.md`. Do not add AI-made or ripped models.
- Style: ES modules, 2-space indent, semicolons, single quotes in JS, about 120
  columns. Follow the style of the file you edit.

## Tests

- `npm test` must pass.
- Prefer real behaviour over mocks: `scripts/helpers.mjs` starts the real server on a
  free port, and tests drive it with real WebSocket clients.
- Add tests for new server rules and protocol messages in `scripts/server.test.mjs`
  (or `flow.test.mjs` for the menu and flow). Keep timing waits short and robust.
- Coverage: `node --test --experimental-test-coverage scripts/*.test.mjs`.

## Before you open a pull request

1. `npm test` passes.
2. `npm run build` passes.
3. Open the game in a browser, play the part you changed, and check the console for
   errors. Check a phone-width window (390 px) when the change touches the UI.
4. Update `docs/API.md`, `docs/ARCHITECTURE.md`, `README.md` or `CHANGELOG.md` when
   your change affects them.

## Commits and pushes

- Short subject line in the imperative mood, then a body that says why.
- Pushing to `main` rebuilds the site (Render `autoDeploy`). After a push, post the
  live link to the team Discord.
