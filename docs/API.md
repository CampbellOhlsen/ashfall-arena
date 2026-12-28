# Ashfall Arena — API reference

The server is one Node process (`server.js`). It serves the static client, two HTTP
endpoints and two WebSocket channels on the same port and host.

## HTTP

| Method | Path | Response | Notes |
| --- | --- | --- | --- |
| `GET` | `/api/health` | `{ ok: true, rooms, players }` | Render health check. `rooms` = open rooms, `players` = players in rooms (not menu tabs). |
| `GET` | `/api/online` | `{ online }` | Live count of open game tabs: main-menu presence sockets + game sockets. Sent with `Cache-Control: no-store`. |
| `GET` | `/` and `/assets/*` | The built client (`dist/` in production, Vite middleware in dev) | Any other `GET` returns `index.html`. |

Errors are never returned as HTML for the two API routes; they are small JSON objects.

## WebSocket channels

Browsers may only connect from the same site: an `Origin` header that does not match
the `Host` is refused with `403`. Missing `Origin` (tools and tests) is allowed. Each
client address may hold at most `MAX_SOCKETS_PER_IP` sockets (default 64, counted over
both channels); above that the upgrade is refused with `429`.

Every socket answers WebSocket pings (dead connections are dropped by the heartbeat,
see below). The server does not send pings on game sockets.

### `/presence` — main-menu presence

Open one socket per menu tab. It carries no game data. Its only job is to make the tab
count in `/api/online`.

- Messages from the client are ignored.
- Maximum payload 1 KiB.
- The server pings every `HEARTBEAT_MS` (default 30000). A socket that misses one pong
  is terminated, so a closed or disconnected tab leaves the count at once.

### `/ws` — game socket

Messages are JSON objects with a `type` field. Maximum payload 8 KiB. Unknown types,
malformed JSON and non-object messages are ignored without a reply. Each socket may
send at most 140 messages per second; above that the server sends `error` with code
`RATE_LIMIT` and closes the socket.

A socket may be in one room at a time. The first message must be `hello` (create or
join); `hello` on a socket that already joined is ignored. After `leave`, the server
closes the socket.

#### Client → server

| `type` | Fields | When | Effect |
| --- | --- | --- | --- |
| `hello` | `name`, `cls`, `room?` | Once, first | Creates a room when `room` is empty, else joins that code. Reply: `welcome` or `error` (`ROOM_NOT_FOUND`, `ROOM_FULL`). The name is cleaned (control and zero-width characters and `<>` removed, 16 chars max, default `Wanderer`). An unknown class falls back to `duelist`. |
| `state` | `x`, `z`, `rot`, `aim` | ~20–30 per second | Position, facing (radians) and aim (−1 legs … +1 head). The server clamps the move with the speed cap and an allowance bucket (see below). |
| `attack` | `seq`, `heavy?`, `x?`, `z?`, `rot?`, `aim?` | While playing | Starts a swing. Optional `x/z/rot/aim` update the attacker's state first. Rejections: `attackRejected` with `reason` = `dead`, `stunned`, `dodging`, `blocking`, `busy` or `stamina`. |
| `block` | `active` | While playing | Raises or lowers the guard. Raising needs stamina above 2 and cancels a swing. |
| `dodge` | `dx`, `dz` | While playing | The roll: costs 20 stamina, 280 ms of i-frames, 420 ms cooldown. Broadcast as `dodge`. |
| `setLoadout` | `cls` | Lobby or ended only | Changes the class. Reply: `error` with `CLASS_LOCKED` while a round is running. |
| `start` | — | Host, lobby or ended | Starts (or restarts) the round. Reply: `roundStart`; non-host gets `error` with `NOT_HOST`. |
| `ragdoll` | `victimId`, `parts`, `settled` | Host only | Relays a dead body's bone poses (at most 12 parts of 7 numbers). Others get `ragdoll`. |
| `leave` | — | Anytime | Clean leave. Host: the room closes (`roomClosed` to the others). Guest: the slot is freed (`notice` to the others). Reply: `left`, then the socket closes. |
| `ping` | `t` | Anytime | Reply: `pong` with the same `t`. |

#### Server → client

| `type` | Fields (main ones) | Meaning |
| --- | --- | --- |
| `welcome` | `you {id,name,slot,cls,weapon}`, `room`, `host`, `config`, `snapshot` | Sent after a successful `hello`. |
| `snapshot` | `snapshot {t, code, phase, timeLeft, timeLeftMs, hostId, winnerId, isDraw, scoreLimit, roundSeconds, players[]}` | 20 per second. Each player: `id, name, cls, weapon, slot, host, x, z, rot, aim, vx, vz, hp, st, alive, blk, stun, dodge, atk, score, kills, deaths, respawnIn`. |
| `roundStart` | `t0`, `endsAt` | The round began. |
| `attack` | `id, seq, cls, weapon, heavy, aim, t0, duration, windup, active` | Someone started a swing. |
| `attackRejected` | `seq`, `reason` | The swing was refused. |
| `hit` | `attacker, target, cls, weapon, heavy, damage, zone, part, mult, blocked, parried, guardBroken, killed, health, stamina, stunUntil, stunMs, dirX, dirZ, hx, hy, hz, tx, tz, t` | A swing connected. |
| `parry` | `attacker, defender, t0, stunUntil, x, y, z, dirX, dirZ` | A block inside the 230 ms parry window. |
| `kill` | `killerId, killerName, victimId, victimName, cls, weapon, heavy, headshot, dirX, dirZ, power, authority, t` | A fighter died. `authority` is the host, who simulates the ragdoll. |
| `dodge` | `id, dx, dz, t0` | A roll started. |
| `respawn` | `id, x, z, rot, t` | A dead fighter is back. |
| `ragdoll` | `victimId, parts, settled` | Bone poses for a dead body. |
| `notice` | `event` (`join` or `leave`), `name` | Lobby and kill-feed notices. |
| `roomClosed` | `reason`, `message` | The host left. |
| `left` | `room` | The `leave` was done. |
| `error` | `code`, `message` | `ROOM_NOT_FOUND`, `ROOM_FULL`, `CLASS_LOCKED`, `NOT_HOST`, `RATE_LIMIT`, `SERVER_ERROR`. |
| `pong` | `t` | Reply to `ping`. |

## Movement rules (server side)

- Position updates are clamped by a speed cap (`STATE_CAP`) that depends on the state
  the **server** knows: running, mid-swing, blocking, in a dodge window, stunned, or
  out of play. A client flag such as `dodging` never raises the cap.
- The cap is paid from an allowance bucket (`STATE_CAP.bucket` = 0.3 m). The bucket
  refills at the cap for the time that really passed between messages and is spent by
  the distance moved. A teleport request or a burst of messages therefore moves a
  fighter only a few tenths of a metre.
- Facing is stored in `[0, 2π)`. `aim` is clamped to [−1, 1].

## Environment variables

| Name | Default | Used by |
| --- | --- | --- |
| `PORT` | `3000` | `server.js` listen port |
| `NODE_ENV` | dev | `production` serves `dist/`; anything else uses Vite middleware |
| `HEARTBEAT_MS` | `30000` | ping/pong sweep interval (tests set it low) |
| `MAX_SOCKETS_PER_IP` | `64` | per-address socket cap (tests set it low) |
