# Game project rules

This project builds small browser games that Campbell plays with friends. Most are 2D canvas or Three.js games with a Vite build. Some have a Node server with WebSockets for multiplayer rooms.

## How this game works
- This game is Ashfall Arena (the 3D melee arena game). The stack is Three.js and cannon-es on the client, a Node server with Express and WebSockets, and a Vite build.
- Install: `npm install`. Run in dev: `npm run dev` (home page at `http://localhost:3000`).
- Build: `npm run build`. Start the production server: `npm start`.
- Deploy: push to GitHub. Render (`render.yaml`, `autoDeploy: true`) runs build `npm install --include=dev && npm run build` and start `npm start`.
- Live link: none yet on Render (the service `ashfall-arena-ashen-court` still needs the owner's Deploy Blueprint click; see README "Play online"). A temporary Pinggy tunnel link is in the README. Do not use `https://ashfall-arena.onrender.com`; it serves a different game.
- Secrets the agent needs: `DISCORD_WEBHOOK_URL` (for Discord posts). The server reads only `PORT` and `NODE_ENV`.

## Before you finish any task
- Open the game in a real browser and play the changed part. Do not report a change as done from code alone.
- Check the console for errors and fix them first.
- Main target is desktop and phone browser unless the user says otherwise, so check both widths.
- Take a screenshot of the result and tell the user what you checked and what you could not check.

## Show progress in the chat
- During a long task, after each big step, stop and post a short update in the chat.
- Include a screenshot of the game right now, shown in the chat as an image in your message, not only a file path.
- Keep each update short: what changed and what is next.

## Gameplay and controls
- Change only what was asked. Do not rebalance or redesign unasked.
- Keep existing saves working. If a save format changes, migrate old saves.
- After changing controls, check keyboard and anything on screen matches, and test the opposite direction too.
- Keep multiplayer server-authoritative for hits, health and scores.

## Art and content
- Use real licensed art from online packs for characters and sprites. Do not ship code-drawn characters unless the user asks for that.
- Use original art, names and moves. Do not copy Pokemon, Nintendo or other game sprites, fonts or data.
- Never use the owner's real name (Campbell, Ohlsen) in game text, placeholders, examples or tests. Use neutral made-up names.
- Follow any style the game already has. Do not switch art style unless asked.
- Use real free licensed music and sound effects from online sources (CC0 or CC-BY) and record them in CREDITS.md. No silent games.
- Use the account skills when the request matches: web-game-playtest, threejs-debug-profiler, design-game, frontend-design, game-visuals, create-game-assets, game-deploy, game-feel, audio-design, performance-optimization, campbell-game-taste.

## Sharing and hosting
- A private preview link only works for the owner. When a game will be shared, make sure there is a public link and say how it is hosted.
- Games with a Node server, WebSockets or a database need a server host such as Render. Static games can use GitHub Pages or similar.
- Never ask the user to paste passwords, API keys or tokens in chat. Say where to save them.

## Discord updates
- During any long task, post a short progress update to Discord every 10 to 15 minutes while you work, not only after a deploy.
- Each progress update has four parts: the game name, what you are doing now, what is done, and what is next.
- Send at most one progress update per 10 minutes.
- Never include a full log or any secret value in a progress update. Send it with `curl` to `$DISCORD_WEBHOOK_URL`, and never print the URL. If the secret is missing, skip the update and say so in your reply.
- When a deploy finishes and the game is live, post to Discord: a short message with the game name, what changed, and the live link.
- After every push to main (any git update), post the play link to Discord, even when the change is small. Use the live link from the README; if the link in the README is dead, make a new public link first, update the README, then post it.
- When you make a visual change, post a screenshot of it with the reply. For a deploy, also post the screenshot to Discord with the live link.
- Post to Discord by sending the webhook URL from the `DISCORD_WEBHOOK_URL` secret. Use `curl` with multipart form data (`-F`) so the screenshot image attaches as a file (`file=@path`), and the text is the message content (`content=...`). Use the game's live link from its README (if it has none, use the link from `render.yaml` and say so).
- Never print the webhook URL or the secret value in the chat, logs, screenshots or commits.
- If the secret is missing or the post fails, say so in the reply.

## How to report back
- Lead with what works and how to try it.
- List anything left out or untested plainly.
- If something only the owner can do (sign in, pay, approve), say exactly what and why.
