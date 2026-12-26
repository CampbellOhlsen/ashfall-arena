// Side-effect import: starts the sound system when the client module loads.
import './audio/install.js';

// Tiny WebSocket client. Messages are JSON objects with a `type` field.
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
      try {
        this.ws = new WebSocket(this.url);
      } catch (err) {
        reject(err);
        return;
      }
      this.ws.onopen = () => {
        this.isOpen = true;
        this._emit('open');
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      this.ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error('Could not connect to the game server.'));
        }
      };
      this.ws.onclose = (ev) => {
        this.isOpen = false;
        this._emit('close', { code: ev.code, reason: ev.reason, byUs: this.closedByUs });
        if (!settled) {
          settled = true;
          reject(new Error('Could not connect to the game server.'));
        }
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

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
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
