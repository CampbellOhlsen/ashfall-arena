// Side-effect import: starts the sound system when the client module loads.
import './audio/install.js';

// How long connect() waits for the server before giving up, and how much unsent data
// may pile up on a slow link before real-time messages start to drop.
const CONNECT_TIMEOUT_MS = 8000;
const MAX_BUFFERED_BYTES = 512 * 1024;

/** Tiny WebSocket client. Messages are JSON objects with a `type` field. */
export class NetClient {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.handlers = new Map();
    this.closedByUs = false;
    this.isOpen = false;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
    return this;
  }

  _emit(type, payload) {
    for (const fn of this.handlers.get(type) || []) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`handler for ${type} failed`, err);
      }
    }
  }

  connect() {
    return new Promise((resolve, reject) => {
      let settled = false;
      // A server or proxy that never answers must not leave the UI on "Connecting...".
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          if (this.ws) this.ws.close();
        } catch {
          /* ignore */
        }
        reject(new Error('The game server did not answer. Try again.'));
      }, CONNECT_TIMEOUT_MS);
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };
      try {
        this.ws = new WebSocket(this.url);
      } catch (err) {
        settle(reject, err);
        return;
      }
      this.ws.onopen = () => {
        this.isOpen = true;
        this._emit('open');
        settle(resolve);
      };
      this.ws.onerror = () => {
        settle(reject, new Error('Could not connect to the game server.'));
      };
      this.ws.onclose = (ev) => {
        this.isOpen = false;
        this._emit('close', { code: ev.code, reason: ev.reason, byUs: this.closedByUs });
        settle(reject, new Error('Could not connect to the game server.'));
      };
      this.ws.onmessage = (ev) => {
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (!msg || typeof msg.type !== 'string') return;
        this._emit(msg.type, msg);
        this._emit('*', msg);
      };
    });
  }

  /** Send one message. Drops it when the socket is closed or badly backed up. */
  send(obj) {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    // A stalled connection would otherwise queue messages until the tab runs out of memory.
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) return false;
    ws.send(JSON.stringify(obj));
    return true;
  }

  close() {
    this.closedByUs = true;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* ignore */
      }
    }
    this.ws = null;
    this.isOpen = false;
  }
}
