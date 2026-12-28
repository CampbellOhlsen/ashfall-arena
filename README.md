# Ashfall Arena

A 3D melee PvP browser game for up to six players. Pick a class, share a room link, and fight in the ruined Ashen Court.

## Run locally

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

- `npm run build` builds the client into `dist/` (also fetches models and audio).
- `npm start` serves the production build on port 3000.
- `npm test` runs the class stat and selection tests plus the pause-quit, roll and room-leave tests.

## Play online

- **Live link (temporary tunnel):** <https://hskoc-15-204-65-178.free.pinggy.net/>
  This is the production build from this repo (`npm run build` + `npm start`), served
  through a free Pinggy HTTPS tunnel. Free Pinggy tunnels last 60 minutes, show a
  one-time "Enter site" page, and stop when the tunnel process ends. Use this link
  for a quick game now; it is not the permanent home.
- **Permanent host: [Render](https://render.com).** The repo has `render.yaml`, so a
  Render web service runs the Node server and its WebSocket at one public URL.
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
- `Space` — roll (same balance as the old dash: 280 ms, 10.8 m/s, 3.0 m, 420 ms cooldown, 20 stamina)
- `C` — cinematic camera
- `F3` — performance stats
- `H` — help

Rooms hold up to six players. Create a room, copy the invite link, and send it to friends. The host starts the round.

## Credits

See [CREDITS.md](CREDITS.md) for the models, sounds and music and their licences.
