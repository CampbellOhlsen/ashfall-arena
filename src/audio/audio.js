
// Music and sound effects for Ashfall Arena.
// Every clip is a real CC0 recording (see CREDITS.md), fetched at build time into
// public/audio. Browsers block autoplay, so unlock() runs inside the first click,
// tap or key press and the music starts once its file has decoded.

const ROOT = '/audio/';

const LIBRARY = {
  music: ['music/battle-loop.ogg'],
  swing: ['sfx/swing-1.ogg', 'sfx/swing-2.ogg', 'sfx/swing-3.ogg', 'sfx/swing-4.ogg'],
  hit: ['sfx/hit-1.ogg', 'sfx/hit-2.ogg', 'sfx/hit-3.ogg', 'sfx/hit-4.ogg'],
  step: ['sfx/step-1.ogg', 'sfx/step-2.ogg', 'sfx/step-3.ogg', 'sfx/step-4.ogg'],
  dodge: ['sfx/dodge-1.wav', 'sfx/dodge-2.wav'],
  click: ['ui/click.ogg'],
  confirm: ['ui/confirm.ogg'],
};

// Mix: master -> music / sfx / ui buses. Per-clip gains were set from the measured
// loudness of each recording so music, steps, swings, hits and buttons sit together:
// music averages about -23 dBFS, swings and hits peak near -8 dBFS, steps stay subtle.
const MIX = {
  master: 0.9,
  music: 0.3,
  sfx: 0.65,
  ui: 0.55,
  gain: { swing: 0.5, hit: 0.62, step: 7.0, dodge: 0.55, click: 0.9, confirm: 0.5 },
};

const STORE_KEY = 'ashfall.audio.muted';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

class AudioManager {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.musicBus = null;
    this.sfxBus = null;
    this.uiBus = null;
    this.buffers = {};
    this.loaded = 0;
    this.total = 0;
    this.failed = [];
    this.unlocked = false;
    this.musicStarted = false;
    this.musicNode = null;
    this._lastPick = {};
    this._avail = {};
    this.muted = false;
    try {
      this.muted = localStorage.getItem(STORE_KEY) === '1';
    } catch {
      this.muted = false;
    }
    if (typeof document !== 'undefined') this._syncButtons();
  }

  /** Call from a real user gesture (click, tap, key press). Safe to call again. */
  unlock() {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    this.unlocked = true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
    } catch (err) {
      console.warn('[audio] Web Audio is not available:', err && err.message ? err.message : err);
      return;
    }
    this._buildGraph();
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    this._loadAll();
  }

  _buildGraph() {
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : MIX.master;
    this.master.connect(ctx.destination);
    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = MIX.music;
    this.musicBus.connect(this.master);
    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = MIX.sfx;
    this.sfxBus.connect(this.master);
    this.uiBus = ctx.createGain();
    this.uiBus.gain.value = MIX.ui;
    this.uiBus.connect(this.master);
  }

  async _loadAll() {
    const jobs = [];
    for (const [group, files] of Object.entries(LIBRARY)) {
      files.forEach((file, i) => {
        this.total += 1;
        jobs.push(this._loadOne(group, file, i));
      });
    }
    await Promise.all(jobs);
    if (this.buffers.music && this.buffers.music.some(Boolean)) this._startMusic();
  }

  async _loadOne(group, file, index) {
    try {
      const res = await fetch(ROOT + file);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.arrayBuffer();
      const buffer = await new Promise((resolve, reject) => {
        this.ctx.decodeAudioData(data, resolve, reject);
      });
      if (!this.buffers[group]) this.buffers[group] = [];
      this.buffers[group][index] = buffer;
      if (!this._avail[group]) this._avail[group] = [];
      if (!this._avail[group].includes(index)) this._avail[group].push(index);
      this.loaded += 1;
    } catch (err) {
      this.failed.push(file);
      console.warn(`[audio] could not load ${file} (${err && err.message ? err.message : err}); the game continues without it`);
    }
  }

  _startMusic() {
    if (this.musicStarted || !this.ctx) return;
    const list = this.buffers.music || [];
    const buffer = list.find(Boolean);
    if (!buffer) return;
    this.musicStarted = true;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const fade = ctx.createGain();
    const now = ctx.currentTime;
    fade.gain.setValueAtTime(0.0001, now);
    fade.gain.linearRampToValueAtTime(1, now + 1.5);
    src.connect(fade);
    fade.connect(this.musicBus);
    src.start(now);
    this.musicNode = src;
  }

  _voice(group, bus, gain, { rate = 1, rateJitter = 0.04, gainJitter = 0.08 } = {}) {
    if (this.muted || !this.ctx || !bus) return;
    const list = this.buffers[group];
    const available = this._avail[group];
    if (!list || !available || !available.length) return;
    let pick = available[Math.floor(Math.random() * available.length)];
    // Do not play the same variation twice in a row when there is a choice.
    if (available.length > 1 && pick === this._lastPick[group]) {
      pick = available[(available.indexOf(pick) + 1) % available.length];
    }
    this._lastPick[group] = pick;
    const ctx = this.ctx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const src = ctx.createBufferSource();
    src.buffer = list[pick];
    src.playbackRate.value = clamp(rate * (1 + (Math.random() * 2 - 1) * rateJitter), 0.5, 2);
    const g = ctx.createGain();
    g.gain.value = Math.max(0, gain * (1 + (Math.random() * 2 - 1) * gainJitter));
    src.connect(g);
    g.connect(bus);
    src.start(ctx.currentTime);
    src.onended = () => {
      try {
        src.disconnect();
        g.disconnect();
      } catch {
        /* already disconnected */
      }
    };
  }

  /** Sword, axe, hammer or spear swing. Heavy swings are lower and louder. */
  swing(weapon = 'sword', heavy = false) {
    const pitch = { sword: 1, axe: 0.86, hammer: 0.76, spear: 1.12 }[weapon] || 1;
    this._voice('swing', this.sfxBus, MIX.gain.swing * (heavy ? 1.25 : 1), {
      rate: pitch * (heavy ? 0.9 : 1),
      rateJitter: 0.05,
    });
  }

  /** Blade contact: clean hit, blocked hit, guard break or parry. */
  hit({ blocked = false, guardBroken = false, parried = false, heavy = false, killed = false } = {}) {
    let gain = MIX.gain.hit;
    let rate = 1;
    if (parried) {
      gain *= 1.25;
      rate = 1.12;
    } else if (guardBroken) {
      gain *= 1.15;
      rate = 0.82;
    } else if (blocked) {
      gain *= 0.8;
      rate = 1.06;
    } else {
      gain *= heavy ? 1.1 : 0.95;
      rate = heavy ? 0.88 : 1;
    }
    if (killed) gain *= 1.1;
    this._voice('hit', this.sfxBus, gain, { rate, rateJitter: 0.035 });
  }

  dodge() {
    this._voice('dodge', this.sfxBus, MIX.gain.dodge, { rate: 1, rateJitter: 0.08 });
  }

  /** One footstep. speedFrac is 0..1 of the run speed. */
  step(speedFrac = 1) {
    this._voice('step', this.sfxBus, MIX.gain.step * (0.7 + 0.3 * speedFrac), {
      rate: 0.96 + 0.08 * speedFrac,
      rateJitter: 0.05,
      gainJitter: 0.12,
    });
  }

  uiClick() {
    this._voice('click', this.uiBus, MIX.gain.click, { rateJitter: 0.03, gainJitter: 0.04 });
  }

  uiConfirm() {
    this._voice('confirm', this.uiBus, MIX.gain.confirm, { rateJitter: 0, gainJitter: 0 });
  }

  setMuted(muted) {
    this.muted = !!muted;
    try {
      localStorage.setItem(STORE_KEY, this.muted ? '1' : '0');
    } catch {
      /* storage may be blocked in private or embedded contexts */
    }
    if (this.master && this.ctx) {
      const t = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(t);
      this.master.gain.setTargetAtTime(this.muted ? 0 : MIX.master, t, 0.02);
    }
    this._syncButtons();
    return this.muted;
  }

  toggleMute() {
    return this.setMuted(!this.muted);
  }

  _syncButtons() {
    const buttons = document.querySelectorAll('[data-audio-mute]');
    for (const btn of buttons) {
      btn.classList.toggle('muted', this.muted);
      btn.setAttribute('aria-pressed', this.muted ? 'true' : 'false');
      btn.setAttribute('aria-label', this.muted ? 'Unmute sound' : 'Mute sound');
      btn.title = this.muted ? 'Sound off (click to unmute)' : 'Sound on (click to mute)';
    }
  }

  /** Small snapshot for debugging and tests. */
  status() {
    const counts = {};
    for (const [k, v] of Object.entries(this.buffers)) counts[k] = v.filter(Boolean).length;
    return {
      unlocked: this.unlocked,
      context: this.ctx ? this.ctx.state : 'none',
      loaded: this.loaded,
      total: this.total,
      failed: [...this.failed],
      muted: this.muted,
      music: this.musicStarted,
      buffers: counts,
    };
  }
}

export const audio = new AudioManager();
