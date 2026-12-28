import { Vector3 } from 'three';
import { Game } from './game/game.js';
import { NetClient } from './net.js';
import {
  WEAPONS,
  CLASSES,
  CLASS_IDS,
  PLAYER_COLORS,
  GAME,
  zoneLabel,
  getClass,
  pickClassId,
  classAttackDamage,
  classAttackTiming,
  classMaxHealth,
  classMaxStamina,
} from './shared/config.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function esc(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function normalizeRoom(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4);
}

/** Room code in the current page URL (?room=CODE), if any. */
function invitedRoom() {
  return normalizeRoom(new URLSearchParams(location.search).get('room'));
}

function colorHex(n) {
  return '#' + Number(n).toString(16).padStart(6, '0');
}

function slotColor(slot) {
  return colorHex(PLAYER_COLORS[slot % PLAYER_COLORS.length]);
}

function weaponName(id) {
  return (WEAPONS[id] || WEAPONS.sword).name;
}

function className(id) {
  return getClass(id).name;
}

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem('ashfall.prefs') || '{}') || {};
  } catch {
    return {};
  }
}

function savePrefs() {
  try {
    localStorage.setItem(
      'ashfall.prefs',
      JSON.stringify({ name: getPlayerName(), cls: selectedClass }),
    );
  } catch {
    /* storage may be blocked in private or embedded contexts */
  }
}

function getPlayerName() {
  const raw = ($('name-input')?.value || '').replace(/[<>]/g, '').trim().slice(0, 16);
  return raw || 'Wanderer';
}

// ---------------------------------------------------------------------------
// UI state
// ---------------------------------------------------------------------------

const prefs = loadPrefs();
let selectedClass = pickClassId(prefs.cls);
let game = null;
let net = null;
let joined = false;
let connecting = false;
let currentRoom = null;
let currentSnapshot = null;
let loadoutLocked = false;
let helpOpen = false;
let lastToast = { text: '', t: 0 };
let hitmarkerTimer = null;
let vignetteTimer = null;
let crosshairTimer = null;
const isTouchDevice = !!(
  (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
  (navigator.maxTouchPoints > 0 && 'ontouchstart' in window)
);
if (isTouchDevice) document.body.classList.add('touch');

// ---------------------------------------------------------------------------
// Weapon icons and loadout cards
// ---------------------------------------------------------------------------

const ICONS = {
  sword: '<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 3.5l4 1-1 4L10 22l-4-4L19.5 4.5z"/><path d="M5 17l6 6"/><path d="M4 24l4-4"/></svg>',
  axe: '<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 25L19 5"/><path d="M17 5c4-2 8 .2 8.8 4.2-3 .9-6.2 1.2-9 .2z"/><path d="M8.5 16.5l5 3"/></svg>',
  hammer: '<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 25L19 6"/><path d="M16.5 2.8l8.6 4.2-3 6.2-8.8-4.2z"/><path d="M8.5 15l5.2 2.8"/></svg>',
  spear: '<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 25L21 6"/><path d="M16.5 3l8 1-1 8-6.4-2.2z"/><path d="M9.5 18l4.4 3.8"/><path d="M5 22.5l2.2 2.2"/></svg>',
};

function classSpeedLabel(id) {
  const total = classAttackTiming(id).total;
  if (total <= 0.68) return 'Fast';
  if (total <= 1.05) return 'Medium';
  return 'Slow';
}

function classCardHTML(id) {
  const c = CLASSES[id];
  const w = WEAPONS[c.weapon];
  return `
    <button class="class-card" type="button" data-cls="${id}" aria-pressed="false">
      <span class="w-icon" aria-hidden="true">${ICONS[c.weapon] || ''}</span>
      <span class="w-name">${c.name}</span>
      <span class="w-stats">HP ${c.health} · DMG ${classAttackDamage(id)} · ${classSpeedLabel(id)}</span>
      <span class="w-tag">${w.name} · RNG ${w.range.toFixed(1)} · ${c.tagline}</span>
    </button>`;
}

function buildLoadoutUI() {
  const html = CLASS_IDS.map((id) => classCardHTML(id)).join('');
  $('landing-classes').innerHTML = html;
  $('lobby-classes').innerHTML = html;
  for (const rootId of ['landing-classes', 'lobby-classes']) {
    $(rootId).addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cls]');
      if (!btn || btn.disabled) return;
      selectClass(btn.dataset.cls);
    });
  }
}

function syncLoadoutUI() {
  document.querySelectorAll('[data-cls]').forEach((btn) => {
    const on = btn.dataset.cls === selectedClass;
    btn.classList.toggle('selected', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.disabled = loadoutLocked && joined;
  });
}

function selectClass(id) {
  if (!Object.hasOwn(CLASSES, id) || loadoutLocked) return;
  selectedClass = id;
  savePrefs();
  syncLoadoutUI();
  sendLoadout();
}

function sendLoadout() {
  if (joined && net) net.send({ type: 'setLoadout', cls: selectedClass });
}

// ---------------------------------------------------------------------------
// Landing / connection
// ---------------------------------------------------------------------------

function setLandingHint(text, tone = '') {
  const el = $('landing-hint');
  el.textContent = text || '';
  el.className = 'hint' + (tone ? ' ' + tone : '');
}

function setConnecting(flag) {
  connecting = flag;
  const createBtn = $('create-btn');
  const enterBtn = $('enter-btn');
  createBtn.disabled = flag;
  enterBtn.disabled = flag;
  if (flag) {
    $('landing-hint').textContent = 'Connecting to the court...';
    $('landing-hint').className = 'hint';
  }
  updateEnterButton();
}

function updateEnterButton() {
  const btn = $('enter-btn');
  if (connecting) {
    btn.textContent = 'Connecting...';
    return;
  }
  const code = normalizeRoom($('room-input').value);
  btn.textContent = code.length === 4 ? `Join room ${code}` : 'Join with code';
}

function inviteUrl() {
  const url = new URL(location.href);
  url.search = '';
  if (currentRoom) url.searchParams.set('room', currentRoom);
  url.hash = '';
  return url.toString();
}

async function copyInviteLink() {
  const code = currentRoom || normalizeRoom($('room-input').value);
  if (!code) {
    toast('No room code yet', 'error');
    return;
  }
  const text = new URL(inviteUrl().replace(/room=[^&]*/, 'room=' + code)).toString();
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch {
      ok = false;
    }
  }
  toast(ok ? `Invite link copied for room ${code}` : `Share this link: ${text}`, ok ? '' : 'error');
}

// ---------------------------------------------------------------------------
// Live player count on the main menu
// ---------------------------------------------------------------------------
// While the menu is open the page holds a light WebSocket to /presence. The server
// counts those sockets plus the game sockets of players in rooms (/api/online), so
// the number is the real number of people who have the game open right now. If the
// server cannot be reached the badge says so and the rest of the game keeps working.
const PRESENCE_URL = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/presence`;
const ONLINE_POLL_MS = 3000;
let presenceWs = null;
let presenceRetry = 0;
let onlineTimer = 0;

function setOnlineText(text, tone = '') {
  const el = $('online-count');
  if (!el) return;
  $('online-text').textContent = text;
  el.className = 'online-count' + (tone ? ' ' + tone : '');
}

function onlineLabel(n) {
  if (n === 1) return '1 playing now';
  if (n > 1) return `${n} playing now`;
  return 'No one is playing right now';
}

async function refreshOnline() {
  try {
    const res = await fetch('/api/online', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || !Number.isFinite(data.online)) throw new Error('bad payload');
    setOnlineText(onlineLabel(data.online), data.online > 0 ? 'live' : 'idle');
    return data.online;
  } catch {
    setOnlineText("Can't count players right now", 'offline');
    return null;
  }
}

function stopPresence() {
  clearTimeout(presenceRetry);
  clearInterval(onlineTimer);
  onlineTimer = 0;
  if (presenceWs) {
    const old = presenceWs;
    presenceWs = null;
    try {
      old.close();
    } catch {
      /* ignore */
    }
  }
}

function startPresence() {
  stopPresence();
  const open = () => {
    let ws;
    try {
      ws = new WebSocket(PRESENCE_URL);
    } catch {
      setOnlineText("Can't count players right now", 'offline');
      presenceRetry = setTimeout(() => {
        if (!joined && !connecting) open();
      }, ONLINE_POLL_MS);
      return;
    }
    presenceWs = ws;
    ws.onopen = () => {
      if (presenceWs === ws) refreshOnline();
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (presenceWs !== ws) return;
      presenceWs = null;
      // The menu is still open but the presence link dropped: say so and keep trying.
      setOnlineText("Can't count players right now", 'offline');
      presenceRetry = setTimeout(() => {
        if (!joined && !connecting) open();
      }, ONLINE_POLL_MS);
    };
  };
  open();
  refreshOnline();
  onlineTimer = setInterval(() => {
    if (!joined) refreshOnline();
  }, ONLINE_POLL_MS);
}

function startHello(room) {
  if (connecting) return;
  setConnecting(true);
  setLandingHint('');
  savePrefs();
  // The game socket takes over from the menu presence socket, so the player stays counted once.
  stopPresence();
  if (net) {
    const old = net;
    net = null;
    joined = false;
    old.close();
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const client = new NetClient(`${proto}//${location.host}/ws`);
  net = client;
  game.setNet(client);

  client.on('open', () => {
    if (net !== client) return;
    client.send({
      type: 'hello',
      name: getPlayerName(),
      cls: selectedClass,
      room: room || undefined,
    });
  });

  client.on('welcome', (msg) => {
    if (net !== client) return;
    onWelcome(msg);
  });

  client.on('error', (msg) => {
    if (net !== client) return;
    if (!joined) {
      setConnecting(false);
      setLandingHint(msg.message || 'Could not join that room.', 'error');
      net = null;
      game.setNet(null);
      client.close();
      startPresence();
    } else {
      game.onError(msg);
    }
  });

  client.on('close', () => {
    if (net !== client) return;
    net = null;
    game.setNet(null);
    if (joined) {
      joined = false;
      game.onDisconnect('The room connection closed. The host may have left, or the server restarted.');
    } else {
      setConnecting(false);
      // Never joined: back on the menu, so start counting this tab again.
      startPresence();
    }
  });

  client.on('snapshot', (msg) => {
    if (net !== client || !joined) return;
    const snap = msg.snapshot;
    if (!snap) return;
    game.onSnapshot(snap);
    handleSnapshotUI(snap);
    refreshUiNow();
  });
  client.on('attack', (msg) => {
    if (net !== client) return;
    game.onAttack(msg);
  });
  client.on('attackRejected', (msg) => {
    if (net !== client) return;
    game.onAttackRejected(msg);
  });
  client.on('dodge', (msg) => {
    if (net !== client) return;
    game.onDodge(msg);
  });
  client.on('hit', (msg) => {
    if (net !== client) return;
    game.onHit(msg);
  });
  client.on('ragdoll', (msg) => {
    if (net !== client) return;
    game.onRagdoll(msg);
  });
  client.on('parry', (msg) => {
    if (net !== client) return;
    game.onParry(msg);
  });
  client.on('kill', (msg) => {
    if (net !== client) return;
    game.onKill(msg);
  });
  client.on('notice', (msg) => {
    if (net !== client) return;
    game.onNotice(msg);
  });
  client.on('roomClosed', (msg) => {
    if (net !== client) return;
    // The host quit: the room is closed for everyone. Back to the landing screen with a clear message.
    leaveToTitle(msg.message || 'The host left, so the room was closed.', true);
  });
  client.on('roundStart', (msg) => {
    if (net !== client) return;
    if (helpOpen) setHelp(false);
    game.onRoundStart(msg);
    $('landing').classList.add('hidden');
    $('lobby').classList.add('hidden');
    $('endscreen').classList.add('hidden');
    $('hud').classList.remove('hidden');
    game.setControlsEnabled(!helpOpen);
    ui.roundStart?.();
  });
  client.on('respawn', (msg) => {
    if (net !== client) return;
    game.onRespawn(msg);
    if (msg.id === game.local.id) {
      toast('Back in the fight');
      if (helpOpen) setHelp(false);
    }
  });

  client.connect().catch((err) => {
    if (net !== client) return;
    net = null;
    game.setNet(null);
    client.close();
    setConnecting(false);
    setLandingHint(err && err.message ? err.message : 'Could not connect to the game server.', 'error');
    // The menu presence socket was stopped for the join; start it again so the tab is counted.
    startPresence();
  });
}

function onWelcome(msg) {
  joined = true;
  connecting = false;
  currentRoom = msg.room;
  selectedClass = pickClassId(msg.you.cls);
  savePrefs();
  $('room-input').value = currentRoom;
  try {
    history.replaceState(null, '', `?room=${currentRoom}`);
  } catch {
    /* ignore */
  }
  $('landing').classList.add('hidden');
  $('disconnect').classList.add('hidden');
  syncLoadoutUI();
  game.onWelcome(msg);
  handleSnapshotUI(msg.snapshot, true);
  refreshUiNow();
  toast(`Room ${currentRoom} joined`);
}

/**
 * Return to the landing screen and clean up everything the old session owned.
 * `tellServer` sends an explicit leave first so the room frees the slot (or closes
 * when the host leaves) before the socket closes. `notice` is shown on the landing screen.
 */
function leaveToTitle(notice = '', tellServer = false) {
  const old = net;
  const wasInRoom = !!old && joined;
  net = null;
  joined = false;
  connecting = false;
  currentSnapshot = null;
  currentRoom = null;
  loadoutLocked = false;
  if (old) {
    if (tellServer && wasInRoom) {
      old.send({ type: 'leave' });
      // Let the leave message reach the server, then close the socket. Every handler
      // on the old client checks `net !== client`, so late messages are ignored.
      setTimeout(() => old.close(), 80);
    } else {
      old.close();
    }
  }
  if (game) {
    game.quitSession();
    game.clearSession();
    game.setNet(null);
  }
  clearTimeout(hitmarkerTimer);
  clearTimeout(vignetteTimer);
  clearTimeout(crosshairTimer);
  try {
    history.replaceState(null, '', location.pathname);
  } catch {
    /* ignore */
  }
  $('room-input').value = '';
  $('disconnect').classList.add('hidden');
  $('lobby').classList.add('hidden');
  $('endscreen').classList.add('hidden');
  $('hud').classList.add('hidden');
  $('help').classList.add('hidden');
  $('pause').classList.add('hidden');
  $('pause-confirm').classList.add('hidden');
  helpOpen = false;
  $('landing').classList.remove('hidden');
  $('kill-feed').innerHTML = '';
  $('nameplates').innerHTML = '';
  npEls.clear();
  resetHudCache();
  setConnecting(false);
  updateEnterButton();
  const invite = invitedRoom();
  setLandingHint(notice || (invite ? `You were invited to room ${invite}. Pick a class and join.` : ''), notice ? 'ok' : '');
  if (notice) toast(notice);
  syncLoadoutUI();
  startPresence();
}

/** QUIT TO MAIN MENU (confirmed): leave the round and room cleanly, back to the class picker. */
function quitToMenu() {
  $('pause-confirm').classList.add('hidden');
  const inRoom = !!net && joined;
  leaveToTitle(inRoom ? 'You quit the round and returned to the main menu.' : 'You returned to the main menu.', true);
}

// ---------------------------------------------------------------------------
// Snapshot-driven overlays
// ---------------------------------------------------------------------------

function handleSnapshotUI(snap, welcome = false) {
  if (!snap) return;
  const prev = currentSnapshot;
  currentSnapshot = snap;
  const phase = snap.phase;

  setOverlayPhase(phase);
  if (phase !== 'playing') game.setControlsEnabled(false);
  else game.setControlsEnabled(!helpOpen);

  if (phase === 'playing' && (!prev || prev.phase !== 'playing')) {
    $('kill-feed').innerHTML = '';
    if (welcome || prev) toast('Fight!');
  }
}

function refreshUiNow() {
  if (!game) return;
  try {
    ui.updateHud(game._buildHud());
  } catch {
    /* non-fatal */
  }
}

// ---------------------------------------------------------------------------
// Lobby UI
// ---------------------------------------------------------------------------

function renderLobby(state) {
  $('lobby-code').textContent = state.room || '----';
  $('lobby-count').textContent = `${state.players.length} / ${GAME.maxPlayers}`;
  const bySlot = new Map();
  for (const p of state.players) bySlot.set(p.slot, p);
  const hostPlayer = state.players.find((p) => p.id === state.hostId);
  const rows = [];
  for (let slot = 0; slot < GAME.maxPlayers; slot++) {
    const p = bySlot.get(slot);
    if (p) {
      const isSelf = p.id === state.selfId;
      rows.push(`
        <div class="lobby-row ${isSelf ? 'you' : ''}">
          <span class="slot-dot" style="--dot:${slotColor(slot)}"></span>
          <span class="lobby-name">${esc(p.name)}${p.host ? '<span class="host-badge">HOST</span>' : ''}${isSelf ? '<span class="you-tag">YOU</span>' : ''}</span>
          <span class="lobby-gear"><b>${className(p.cls)}</b> · ${weaponName(p.weapon)}</span>
        </div>`);
    } else {
      rows.push(`
        <div class="lobby-row empty">
          <span class="slot-dot" style="--dot:#39424f"></span>
          <span class="lobby-name">Open slot</span>
          <span class="lobby-gear">Share the invite link</span>
        </div>`);
    }
  }
  setHTML('lobby-players', rows.join(''));

  const startBtn = $('start-btn');
  startBtn.disabled = !state.host;
  startBtn.textContent = state.host ? (state.players.length <= 1 ? 'Start solo round' : 'Start round') : 'Waiting for host';
  const statusText = state.host
    ? state.players.length <= 1
      ? 'You are the host. Start solo to practise, or send the invite link to friends.'
      : 'You are the host. Start when everyone has picked a class.'
    : `Waiting for ${hostPlayer ? esc(hostPlayer.name) : 'the host'} to start. You can change class until the round begins.`;
  setHTML('lobby-status', loadoutLocked ? 'Your class is locked for the whole round.' : statusText);
}

// ---------------------------------------------------------------------------
// End screen UI
// ---------------------------------------------------------------------------

function renderEndScreen(state) {
  const players = state.players || [];
  const sorted = [...players].sort((a, b) => b.score - a.score || b.kills - a.kills || a.deaths - b.deaths || a.slot - b.slot);
  const winner = state.winnerId ? players.find((p) => p.id === state.winnerId) : null;
  const isDraw = !!state.isDraw || !winner;
  const title = $('end-title');
  if (isDraw) {
    title.textContent = 'Draw';
    title.className = 'draw';
  } else if (winner.id === state.selfId) {
    title.textContent = 'Victory';
    title.className = '';
  } else {
    title.textContent = 'Defeat';
    title.className = 'defeat';
  }
  $('end-eyebrow').textContent = 'ROUND COMPLETE';
  $('end-sub').textContent = isDraw
    ? 'No one holds the Ashen Court. Fight again.'
    : winner.id === state.selfId
      ? `You claim the Ashen Court with ${winner.score} points.`
      : `${winner.name} claims the Ashen Court with ${winner.score} points.`;
  setHTML('score-body', sorted
    .map((p, i) => {
      const cls = [p.id === state.selfId ? 'row-self' : '', winner && p.id === winner.id ? 'row-winner' : ''].join(' ').trim();
      return `
        <tr class="${cls}">
          <td>${i + 1}</td>
          <td><span class="td-dot" style="--dot:${slotColor(p.slot)}"></span>${esc(p.name)}${p.id === state.selfId ? ' <span style="color:#e7b86a;font-size:11px">(you)</span>' : ''}</td>
          <td class="td-weapon">${className(p.cls)} · ${weaponName(p.weapon)}</td>
          <td>${p.kills}</td>
          <td>${p.deaths}</td>
          <td>${p.score}</td>
        </tr>`;
    })
    .join(''));
  const rematch = $('rematch-btn');
  rematch.disabled = !state.host;
  rematch.textContent = state.host ? 'Rematch' : 'Waiting for host';
  $('end-wait').textContent = state.host ? 'A new round starts for everyone in the room.' : 'Only the host can start a rematch.';
}

// ---------------------------------------------------------------------------
// HUD
// ---------------------------------------------------------------------------

function formatTime(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function showHitmarker(text, cls = '', duration = 360) {
  const el = $('hitmarker');
  if (!el) return;
  el.textContent = text;
  el.className = 'hitmarker';
  // Force a reflow so the pop animation restarts on every hit.
  void el.offsetWidth;
  el.className = `hitmarker show ${cls}`.trim();
  clearTimeout(hitmarkerTimer);
  hitmarkerTimer = setTimeout(() => el.classList.remove('show'), duration);
}

function pulseCrosshair() {
  const ch = $('crosshair');
  if (!ch) return;
  ch.classList.add('pulse');
  clearTimeout(crosshairTimer);
  crosshairTimer = setTimeout(() => ch.classList.remove('pulse'), 90);
}

function flashVignette() {
  const v = $('damage-vignette');
  if (!v) return;
  v.classList.add('show');
  clearTimeout(vignetteTimer);
  vignetteTimer = setTimeout(() => v.classList.remove('show'), 110);
}

// The HUD refreshes at most about 11 times a second (every 90 ms), while snapshots
// arrive at 20 Hz. Cache the last value written to each field so the DOM is only
// touched when something actually changes.
const hudCache = {};
function resetHudCache() {
  for (const key of Object.keys(hudCache)) delete hudCache[key];
}
function setText(id, text) {
  if (hudCache[id] === text) return;
  hudCache[id] = text;
  $(id).textContent = text;
}
function setHTML(id, html) {
  if (hudCache[id] === html) return;
  hudCache[id] = html;
  $(id).innerHTML = html;
}

/** Show the overlay that matches the server phase. */
function setOverlayPhase(phase) {
  $('landing').classList.add('hidden');
  $('lobby').classList.toggle('hidden', phase !== 'lobby');
  $('endscreen').classList.toggle('hidden', phase !== 'ended');
  $('hud').classList.toggle('hidden', phase !== 'playing');
}

function updateHud(state) {
  if (!state || !state.connected) return;
  const phase = state.phase;

  // Overlays follow the server phase.
  setOverlayPhase(phase);

  // Room code appears in both lobby and HUD.
  if (state.room) updateRoomCode(state.room);

  // The picked class stays the same for the whole round.
  const nextLock = phase === 'playing';
  if (nextLock !== loadoutLocked) {
    loadoutLocked = nextLock;
    syncLoadoutUI();
  }

  if (phase === 'lobby') renderLobby(state);
  if (phase === 'ended') renderEndScreen(state);

  if (phase !== 'playing') {
    $('damage-vignette').classList.remove('low', 'show');
    $('respawn').classList.add('hidden');
    return;
  }
  updatePlayingHud(state);
}

function updateRoomCode(room) {
  setText('hud-code', room);
  if ($('room-input').value !== room && !document.activeElement?.matches?.('#room-input')) {
    $('room-input').value = room;
  }
}

function updatePlayingHud(state) {
  const me = state.me;
  updateVitals(me);
  updateMatchStatus(state, me);
  updateAimReadout(me);
  $('cine-badge').classList.toggle('hidden', !me.cinematic);
  updateScoreStrip(state);
  updateRespawnTimer(me);
}

function updateVitals(me) {
  const maxHp = classMaxHealth(me.cls);
  const maxSt = classMaxStamina(me.cls);
  const hp = clamp(me.hp, 0, maxHp);
  const st = clamp(me.stamina, 0, maxSt);
  const hpFill = $('hp-fill');
  hpFill.style.width = `${(hp / maxHp) * 100}%`;
  hpFill.parentElement.classList.toggle('low', hp <= maxHp * 0.3 && me.alive);
  $('hp-text').textContent = Math.round(hp);
  $('st-fill').style.width = `${(st / maxSt) * 100}%`;
  $('st-fill').parentElement.classList.toggle('empty', st < 12);
  $('st-text').textContent = Math.round(st);

  // Damage vignette also warns at low health.
  const v = $('damage-vignette');
  v.classList.toggle('low', hp <= maxHp * 0.3 && me.alive && hp > 0);
  if (!me.alive) v.classList.remove('low');
}

function updateMatchStatus(state, me) {
  setText('hud-objective', `First to ${state.scoreLimit} kills · ${state.roundSeconds}s`);
  setText('hud-timer', formatTime(state.timeLeft));
  $('hud-timer').classList.toggle('danger', state.timeLeft <= 10);
  setText('hud-phase', me.cinematic ? 'CINEMATIC' : state.timeLeft <= 10 ? 'FINAL SECONDS' : 'ROUND');
  setText('hud-cls', className(me.cls));
  setText('hud-weapon', weaponName(me.weapon));
  $('hud-guard').classList.toggle('hidden', !me.blocking);
}

function updateAimReadout(me) {
  const aimLabel = me.aim >= 0.35 ? 'HEAD' : me.aim <= -0.35 ? 'LEGS' : 'TORSO';
  setText('aim-readout', aimLabel);
  const aimColor = aimLabel === 'HEAD' ? '#ffd66b' : aimLabel === 'LEGS' ? '#8fe3ff' : '#e7b86a';
  if (hudCache.aimColor !== aimColor) {
    hudCache.aimColor = aimColor;
    $('aim-readout').style.color = aimColor;
  }
}

function updateScoreStrip(state) {
  // Score strip: highest score first.
  const ranked = [...state.players].sort((a, b) => b.score - a.score || b.kills - a.kills || a.slot - b.slot);
  setHTML(
    'hud-scores',
    ranked
      .map(
        (p) => `
        <span class="score-chip ${p.id === state.selfId ? 'self' : ''} ${p.alive ? '' : 'dead'}">
          <span class="sc-dot" style="--dot:${slotColor(p.slot)}"></span>
          <span class="sc-name">${esc(p.name)}</span><b>${p.score}</b>
        </span>`,
      )
      .join(''),
  );
}

function updateRespawnTimer(me) {
  const respawnEl = $('respawn');
  if (me.waiting) {
    respawnEl.classList.remove('hidden');
    setText('respawn-count', Math.max(0, me.respawnIn / 1000).toFixed(1));
  } else {
    respawnEl.classList.add('hidden');
  }
}

// ---------------------------------------------------------------------------
// Toasts, kill feed, hit/parry feedback, stats
// ---------------------------------------------------------------------------

function toast(text, tone = '') {
  if (!text) return;
  const now = performance.now();
  if (lastToast.text === text && now - lastToast.t < 450) return;
  lastToast = { text, t: now };
  const stack = $('toast-stack');
  if (!stack) return;
  while (stack.children.length >= 3) stack.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = 'toast' + (tone === 'error' ? ' error' : '');
  el.textContent = text;
  stack.appendChild(el);
  setTimeout(() => el.classList.add('out'), 2800);
  setTimeout(() => el.remove(), 3250);
}

function clearKillFeed() {
  $('kill-feed').innerHTML = '';
}

function addKillFeed(msg) {
  const feed = $('kill-feed');
  if (!feed) return;
  while (feed.children.length >= 5) feed.firstElementChild.remove();
  const selfId = game?.local?.id;
  const involves = selfId && (msg.killerId === selfId || msg.victimId === selfId);
  const row = document.createElement('div');
  row.className = 'kill-row' + (involves ? ' involves-self' : '');
  row.innerHTML = `<b>${esc(msg.killerName)}</b><span class="kk-weapon">${weaponName(msg.weapon)}</span><b>${esc(msg.victimName)}</b>${msg.headshot ? '<span class="kk-head">HEADSHOT</span>' : ''}${msg.heavy ? '<span class="kk-head">HEAVY</span>' : ''}`;
  feed.appendChild(row);
  setTimeout(() => row.classList.add('out'), 6200);
  setTimeout(() => row.remove(), 6750);
}

function hitFeedback(msg, isAttacker, isTarget) {
  if (isAttacker) {
    pulseCrosshair();
    if (msg.blocked && msg.guardBroken) showHitmarker('GUARD BROKEN', 'break', 520);
    else if (msg.blocked) showHitmarker('BLOCKED', 'block', 320);
    else if (msg.killed) showHitmarker(msg.zone === 'head' ? 'HEADSHOT · KILL' : 'KILL', 'kill', 620);
    else {
      const label = zoneLabel(msg.zone, msg.part);
      showHitmarker(`${label} −${msg.damage}`, msg.zone === 'head' ? 'head' : '', 380);
    }
  }
  if (isTarget) {
    if (!msg.blocked || msg.guardBroken) flashVignette();
    if (msg.blocked && msg.guardBroken) showHitmarker('GUARD BROKEN', 'break', 560);
  }
}

function parryFeedback(evt) {
  if (evt.parried) showHitmarker('PARRIED', 'parry', 520);
  else if (evt.parriedSomeone) {
    showHitmarker('PARRY!', 'parry', 560);
    pulseCrosshair();
  }
}

function updateStats(stats) {
  const el = $('stats');
  if (!el) return;
  if (!stats || !stats.visible) {
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  const ms = stats.ms;
  const msCls = ms <= 17.2 ? 'good' : ms <= 21 ? 'warn' : 'bad';
  const fpsCls = stats.fps >= 57 ? 'good' : stats.fps >= 45 ? 'warn' : 'bad';
  const rows = [
    ['stat-head', 'PERFORMANCE'],
    ['FPS', stats.fps.toFixed(0), fpsCls],
    ['Frame time', `${ms.toFixed(1)} ms`, msCls],
    ['Budget', '16.7 ms @ 60 fps', ''],
    ['Draw calls', `${stats.calls}`, ''],
    ['Triangles', `${Math.round(stats.triangles).toLocaleString()}`, ''],
    ['Pixel ratio', `${Number(stats.pixelRatio).toFixed(2)}`, ''],
    ['Occluded now', `${stats.occluded}`, ''],
    ['Player views', `${stats.views}`, ''],
    ['Physics bodies', `${stats.bodies}`, ''],
    ['Dropped weapons', `${stats.drops}`, ''],
  ];
  el.innerHTML = rows
    .map(([k, v, cls]) =>
      k === 'stat-head'
        ? `<div class="stat-head">${v}</div>`
        : `<div class="stat-row"><span class="stat-key">${k}</span><span class="stat-val ${cls}">${v}</span></div>`,
    )
    .join('');
}

// ---------------------------------------------------------------------------
// Round reset / disconnect handling
// ---------------------------------------------------------------------------

const ui = {
  updateHud,
  updateStats,
  hitFeedback,
  parryFeedback,
  killFeed: addKillFeed,
  toast,
  setPaused(show) {
    $('pause').classList.toggle('hidden', !show);
    // Every time the pause screen opens or closes, start on the first step (no stale confirm).
    $('pause-confirm').classList.add('hidden');
    $('pause-actions').classList.remove('hidden');
    if (show) {
      const inRoom = !!currentRoom;
      $('pause-text').textContent = 'The mouse cursor is free. Resume to capture it again and keep fighting, or quit to the main menu.';
      $('pause-confirm-text').textContent = inRoom
        ? 'Quit to the main menu? This ends your round and leaves the room. If you are the host, the room closes for everyone.'
        : 'Quit to the main menu? This ends your round.';
    }
  },
  setMouseLock(locked) {
    const el = $('mouse-hint');
    if (el) el.classList.toggle('hidden', !locked || isTouchDevice);
  },
  roundStart() {
    clearKillFeed();
    $('pause').classList.add('hidden');
    $('hitmarker').classList.remove('show');
    $('respawn').classList.add('hidden');
    $('damage-vignette').classList.remove('show', 'low');
    $('endscreen').classList.add('hidden');
    $('lobby').classList.add('hidden');
    $('landing').classList.add('hidden');
    $('hud').classList.remove('hidden');
    $('cine-badge').classList.add('hidden');
    resetHudCache();
  },
  disconnected(reason) {
    $('hud').classList.add('hidden');
    $('lobby').classList.add('hidden');
    $('endscreen').classList.add('hidden');
    $('landing').classList.add('hidden');
    $('help').classList.add('hidden');
    helpOpen = false;
    $('nameplates').innerHTML = '';
    npEls.clear();
    resetHudCache();
    $('disconnect-text').textContent = reason || 'The room connection closed.';
    $('disconnect').classList.remove('hidden');
    loadoutLocked = false;
  },
};

// ---------------------------------------------------------------------------
// Help overlay
// ---------------------------------------------------------------------------

function setHelp(open) {
  helpOpen = !!open;
  $('help').classList.toggle('hidden', !helpOpen);
  if (game) {
    const playing = currentSnapshot?.phase === 'playing';
    game.setControlsEnabled(playing && !helpOpen);
  }
}

// ---------------------------------------------------------------------------
// Nameplates (DOM labels projected from 3D)
// ---------------------------------------------------------------------------

// id -> { el, nameEl, fillEl, name, color, display, transform, width }
const npEls = new Map();
const _proj = new Vector3();
let npWasActive = false;

function updateNameplates() {
  requestAnimationFrame(updateNameplates);
  if (!game || !game.camera || !game.views) return;
  const active = joined && currentSnapshot?.phase === 'playing';
  removeStaleNameplates();
  if (!active) {
    hideNameplates();
    return;
  }
  npWasActive = true;
  const w = window.innerWidth;
  const h = window.innerHeight;
  for (const [id, view] of game.views) {
    if (view.isLocal) continue;
    updateNameplate(id, view, w, h);
  }
}

function removeStaleNameplates() {
  for (const [id, st] of npEls) {
    if (!game.views.has(id)) {
      st.el.remove();
      npEls.delete(id);
    }
  }
}

function hideNameplates() {
  // Hidden once when play ends; after that this loop does no work.
  if (!npWasActive) return;
  for (const st of npEls.values()) {
    if (st.display !== 'none') {
      st.el.style.display = 'none';
      st.display = 'none';
    }
  }
  npWasActive = false;
}

function updateNameplate(id, view, w, h) {
  let st = npEls.get(id);
  if (!st) {
    const el = document.createElement('div');
    el.className = 'nameplate';
    el.innerHTML = '<div class="np-name"></div><div class="np-bar"><div class="np-fill"></div></div>';
    $('nameplates').appendChild(el);
    st = {
      el,
      nameEl: el.querySelector('.np-name'),
      fillEl: el.querySelector('.np-fill'),
      name: '',
      color: '',
      display: '',
      px: -1,
      py: -1,
      transform: '',
      width: '',
    };
    npEls.set(id, st);
  }
  // Only touch the DOM when a value actually changed.
  if (st.name !== view.name) {
    st.name = view.name;
    st.nameEl.textContent = view.name;
  }
  if (st.color !== view.colorCss) {
    st.color = view.colorCss;
    st.el.style.setProperty('--np-color', view.colorCss);
  }
  const display = nameplateDisplay(view);
  if (st.display !== display) {
    st.display = display;
    st.el.style.display = display;
  }
  if (display !== 'block') return;
  // Round to 0.1 px so the transform string is rebuilt only when the label really moved.
  const px = Math.round((_proj.x * 0.5 + 0.5) * w * 10) / 10;
  const py = Math.round((-_proj.y * 0.5 + 0.5) * h * 10) / 10;
  if (st.px !== px || st.py !== py) {
    st.px = px;
    st.py = py;
    st.transform = `translate(${px}px, ${py}px) translate(-50%, -100%)`;
    st.el.style.transform = st.transform;
  }
  const width = `${clamp(view.hp, 0, 100)}%`;
  if (st.width !== width) {
    st.width = width;
    st.fillEl.style.width = width;
  }
}

/** 'block' when the nameplate is on screen, else 'none'. Projects into the shared _proj vector. */
function nameplateDisplay(view) {
  if (view.animator.dead || view.occluded || !view.initialized) return 'none';
  _proj.set(view.x, view.y + 2.12, view.z).project(game.camera);
  if (_proj.z > 1 || _proj.z < -1 || Math.abs(_proj.x) > 1.15 || Math.abs(_proj.y) > 1.15) return 'none';
  return 'block';
}

// ---------------------------------------------------------------------------
// Boot and event wiring
// ---------------------------------------------------------------------------

async function boot() {
  if (!CLASS_IDS.length) return;
  buildLoadoutUI();
  $('name-input').value = prefs.name || `Wanderer-${Math.floor(100 + Math.random() * 900)}`;
  const invite = invitedRoom();
  $('room-input').value = invite || '';
  savePrefs();
  syncLoadoutUI();
  setConnecting(false);
  updateEnterButton();
  if (invite) {
    setLandingHint(`You were invited to room ${invite}. Pick a class, then join the room.`, 'ok');
  }
  bindUiEvents();

  // Initialize the 3D game.
  await initGame();
}

/** Wire every landing, lobby, help and keyboard listener once. */
function bindUiEvents() {
  // Landing events.
  $('create-btn').addEventListener('click', () => startHello(null));
  $('enter-btn').addEventListener('click', () => {
    const code = normalizeRoom($('room-input').value);
    if (code.length !== 4) {
      setLandingHint('Enter the 4-character room code from your invite link.', 'error');
      $('room-input').focus();
      return;
    }
    startHello(code);
  });
  $('room-input').addEventListener('input', () => {
    $('room-input').value = normalizeRoom($('room-input').value);
    updateEnterButton();
  });
  $('room-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('enter-btn').click();
    }
  });
  $('name-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (normalizeRoom($('room-input').value).length === 4) $('enter-btn').click();
      else $('create-btn').click();
    }
  });
  $('name-input').addEventListener('change', savePrefs);

  // Lobby and score screen actions.
  $('copy-link-lobby').addEventListener('click', copyInviteLink);
  $('leave-btn').addEventListener('click', () => leaveToTitle('', true));
  $('start-btn').addEventListener('click', () => {
    if (net && joined) net.send({ type: 'start' });
  });
  $('rematch-btn').addEventListener('click', () => {
    if (net && joined) net.send({ type: 'start' });
  });
  // Pause overlay (shown when Esc frees the mouse): Resume captures the mouse again;
  // QUIT TO MAIN MENU asks for confirmation before it leaves the round and room.
  $('pause').addEventListener('click', (e) => {
    if (e.target === $('pause')) game.resume();
  });
  $('pause-resume').addEventListener('click', () => game.resume());
  $('pause-quit').addEventListener('click', () => {
    $('pause-actions').classList.add('hidden');
    $('pause-confirm').classList.remove('hidden');
    const no = $('pause-quit-no');
    if (no) no.focus();
  });
  $('pause-quit-no').addEventListener('click', () => {
    $('pause-confirm').classList.add('hidden');
    $('pause-actions').classList.remove('hidden');
  });
  $('pause-quit-yes').addEventListener('click', () => quitToMenu());
  $('help-close').addEventListener('click', () => setHelp(false));
  $('help').addEventListener('click', (e) => {
    if (e.target === $('help')) setHelp(false);
  });
  $('reconnect-btn').addEventListener('click', () => leaveToTitle());

  window.addEventListener('keydown', (e) => {
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
    if (e.code === 'KeyH' && !e.repeat) {
      if ($('loading').classList.contains('hidden') || joined) setHelp(!helpOpen);
    } else if (e.code === 'Escape' && helpOpen) {
      setHelp(false);
    }
  });

}

async function initGame() {
  const canvas = $('game-canvas');
  game = new Game(canvas, ui);
  window.__ashfall = {
    get game() {
      return game;
    },
    get snapshot() {
      return currentSnapshot;
    },
    get net() {
      return net;
    },
  };
  try {
    $('loading-text').textContent = 'Carving runes and forging steel...';
    await game.init();
  } catch (err) {
    console.error('init failed', err);
    window.__ashfallError = { message: err?.message || String(err), stack: err?.stack || '' };
    $('loading-text').textContent =
      'Could not start the 3D renderer. WebGL 2 is required. Try a desktop browser with hardware acceleration enabled.';
    return;
  }

  $('loading').classList.add('hidden');
  // If someone opened a room link, show the invite immediately; otherwise the landing page.
  $('landing').classList.remove('hidden');
  startPresence();
  requestAnimationFrame(updateNameplates);
}

boot();
