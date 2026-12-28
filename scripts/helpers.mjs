// Shared helpers for the test files: start the real server on a free port and talk to
// it with real HTTP and WebSocket clients. No mocks: the tests exercise the same code
// path a browser takes.
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Pause for ms milliseconds. */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Ask the OS for a free TCP port on localhost. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/**
 * Start server.js in production mode on a free port.
 * @param {Record<string,string>} [env] extra environment (for example HEARTBEAT_MS)
 * @returns {Promise<{port:number, child:import('node:child_process').ChildProcess, log:()=>string}>}
 */
export async function startServer(env = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), NODE_ENV: 'production', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return { child, port, log: () => log };
    } catch {
      /* not up yet */
    }
    await sleep(100);
  }
  child.kill();
  throw new Error(`server did not start: ${log}`);
}

/**
 * Open a game socket and send `hello`. Resolves with a small client wrapper once the
 * server's `welcome` arrives.
 * @param {number} port
 * @param {string} name player name
 * @param {string} [room] room code to join, or empty to create a room
 * @param {string} [cls] class id
 * @param {{headers?: Record<string,string>}} [opts]
 */
/** Latest snapshot a client received, or null. */
export function snap(c) {
  for (let i = c.inbox.length - 1; i >= 0; i--) if (c.inbox[i].type === 'snapshot') return c.inbox[i].snapshot;
  return null;
}

/** Server-side view of one player from the client's latest snapshot. */
export function playerIn(c, id) {
  const s = snap(c);
  return s ? s.players.find((p) => p.id === id) : null;
}

/** Start a two-player room and begin the round. Guest class is configurable. */
export async function duel(port, hostCls = 'duelist', guestCls = 'raider') {
  const host = await connect(port, 'Alpha', '', hostCls);
  const hw = await host.next('welcome');
  const guest = await connect(port, 'Bravo', hw.room, guestCls);
  const gw = await guest.next('welcome');
  host.send({ type: 'start' });
  await host.next('roundStart');
  await guest.next('roundStart');
  await sleep(120); // one snapshot after the round start
  return { host, guest, hostId: hw.you.id, guestId: gw.you.id, room: hw.room, code: hw.room };
}

export function connect(port, name, room, cls = 'duelist', opts = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, opts.headers ? { headers: opts.headers } : undefined);
    const inbox = [];
    const waiters = [];
    const push = (msg) => {
      inbox.push(msg);
      for (let i = 0; i < waiters.length; i++) {
        if (waiters[i].match(msg)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(msg);
          return;
        }
      }
    };
    let booted = false;
    const bootFail = (err) => {
      if (!booted) reject(err);
    };
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!booted && msg.type === 'error') return bootFail(new Error(msg.message || msg.code));
      push(msg);
    });
    ws.on('error', bootFail);
    ws.on('close', () => bootFail(new Error('connection closed before welcome')));
    const client = {
      ws,
      inbox,
      /** Send one JSON message. */
      send: (obj) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(obj)),
      /** Resolve with the next (or an already received) message of `type` that matches `pred`. */
      next(type, pred = () => true, ms = 3000) {
        const match = (m) => m.type === type && pred(m);
        const hit = inbox.find(match);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { match, resolve: res };
          w.timer = setTimeout(() => {
            // A timed-out waiter must stop listening, or it would swallow a late message.
            const i = waiters.indexOf(w);
            if (i >= 0) waiters.splice(i, 1);
            rej(new Error(`timeout waiting for ${type}; got ${inbox.map((m) => m.type).join(',')}`));
          }, ms);
          waiters.push(w);
        });
      },
      /** Drop messages of `type` from the inbox so a later `next` waits for a new one. */
      clear(type) {
        for (let i = inbox.length - 1; i >= 0; i--) if (inbox[i].type === type) inbox.splice(i, 1);
      },
      closed: new Promise((res) => ws.on('close', () => res(true))),
    };
    ws.on('open', () => {
      client.send({ type: 'hello', name, cls, room: room || undefined });
      client.next('welcome').then((msg) => {
        booted = true;
        resolve(client);
        return msg;
      }, bootFail);
    });
  });
}

/** Open a main-menu presence socket on /presence. */
export function openPresence(port, opts = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/presence`, opts.headers ? { headers: opts.headers } : undefined);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

/** Read the live player count from the server. */
export async function online(port) {
  const res = await fetch(`http://127.0.0.1:${port}/api/online`);
  return (await res.json()).online;
}

/** Read the room and player totals from /api/health. */
export async function health(port) {
  const res = await fetch(`http://127.0.0.1:${port}/api/health`);
  return res.json();
}
