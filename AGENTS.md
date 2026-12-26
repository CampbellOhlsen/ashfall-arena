# Game project rules

This project builds small browser games that Campbell plays with friends. Most are 2D canvas or Three.js games with a Vite build. Some have a Node server with WebSockets for multiplayer rooms.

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

## How to report back
- Lead with what works and how to try it.
- List anything left out or untested plainly.
- If something only the owner can do (sign in, pay, approve), say exactly what and why.
