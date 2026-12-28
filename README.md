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

## How to play

Pick one of four classes before the match: Duelist (sword, fast), Raider (axe, hard cuts), Warden (spear, long reach) or Juggernaut (hammer, slow and tough). The class stays the same for the whole match.

- `W` `A` `S` `D` — move
- Mouse — look and aim (aim high for the head, low for the legs)
- `LMB` — light attack; `Shift` + `LMB` — heavy attack
- `RMB` — block; tap just before a hit lands to parry
- `Space` — dodge
- `C` — cinematic camera
- `F3` — performance stats
- `H` — help

Rooms hold up to six players. Create a room, copy the invite link, and send it to friends. The host starts the round.

## Credits

See [CREDITS.md](CREDITS.md) for the models, sounds and music and their licences.
