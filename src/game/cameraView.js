// Camera, HUD diff input and adaptive-resolution methods for Game.
// Attached to Game.prototype in game.js via Object.assign.
import { GAME, WEAPONS, PILLARS, AIM, groundHeight, forwardOf, rightOf, clamp } from '../shared/config.js';

// Scratch objects reused every frame.
const _camFwd = { x: 0, z: 0 };
const _camRight = { x: 0, z: 0 };
const _camSafe = { x: 0, y: 0, z: 0 };

/** Set the field of view and rebuild the projection only when it really changes. */
function setFov(cam, fov) {
  if (cam.fov === fov) return;
  cam.fov = fov;
  cam.updateProjectionMatrix();
}

/** Aim value used when the camera ray is not usable (menu, lobby, camera behind the target). */
export function aimFallback(camPitch) {
  return clamp(0.6 - camPitch * 1.9, -1, 1);
}

export const cameraViewMethods = {
  // -----------------------------------------------------------------------
  // Camera
  // -----------------------------------------------------------------------

  _collideCamera(from, desired) {
    // from and desired are Vector3. Shorten the camera boom if a pillar or the outer
    // ruin ring blocks the view.
    const dx = desired.x - from.x;
    const dy = desired.y - from.y;
    const dz = desired.z - from.z;
    let tHit = 1.0;
    const A = dx * dx + dz * dz;
    if (A > 1e-6) {
      for (const p of PILLARS) {
        const fx = from.x - p.x;
        const fz = from.z - p.z;
        const r = p.r + 0.34;
        const B = 2 * (fx * dx + fz * dz);
        const C = fx * fx + fz * fz - r * r;
        const disc = B * B - 4 * A * C;
        if (disc < 0) continue;
        const sq = Math.sqrt(disc);
        const t = (-B - sq) / (2 * A);
        if (t > 0.05 && t < tHit) tHit = t;
      }
      // Keep the camera inside the outer ruin ring.
      const endR = Math.hypot(desired.x, desired.z);
      if (endR > 22.2) {
        // Solve |from.xz + t*dir.xz| = 22.2 for the smaller root near the end.
        const b = 2 * (from.x * dx + from.z * dz);
        const c = from.x * from.x + from.z * from.z - 22.2 * 22.2;
        const disc = b * b - 4 * A * c;
        if (disc > 0) {
          const sq = Math.sqrt(disc);
          const t1 = (-b - sq) / (2 * A);
          const t2 = (-b + sq) / (2 * A);
          const t = t1 > 0.05 ? t1 : t2;
          if (t > 0.05 && t < tHit) tHit = t;
        }
      }
    }
    const t = Math.max(0.16, tHit - 0.04);
    const x = from.x + dx * t;
    const y = from.y + dy * t;
    const z = from.z + dz * t;
    _camSafe.x = x;
    _camSafe.y = Math.max(y, groundHeight(x, z) + 0.35);
    _camSafe.z = z;
    return _camSafe;
  },

  // The reticle sits on the camera's centre aim point: a fixed 50% / 50% of the screen.
  // The camera looks along the character's forward direction, and the attack aim is
  // computed from that same centre ray, so reticle, facing and hit height always agree.
  _updateCrosshair() {
    if (this._crosshairKey === 'center') return;
    const el = this.crosshairEl || (this.crosshairEl = document.getElementById('crosshair'));
    if (!el) return;
    this._crosshairKey = 'center';
    el.style.left = '50%';
    el.style.top = '50%';
  },

  /**
   * Attack height (aim) taken from the screen-centre aim ray: where the camera's centre
   * ray crosses the weapon-reach plane in front of the fighter. The same value drives
   * the HUD readout and the command sent to the server, where it sets the swing height
   * used by the hit test (tipAt in shared/config.js).
   */
  _updateAimFromCamera(view) {
    const st = this.local;
    if (!view || !this.camera) {
      st.aim = aimFallback(st.camPitch);
      return;
    }
    const w = WEAPONS[view.weapon] || WEAPONS.sword;
    const gy = groundHeight(view.x, view.z);
    const f = forwardOf(st.rot, _camFwd);
    const cam = this.camera;
    cam.getWorldDirection(this._tmpV2);
    const denom = this._tmpV2.x * f.x + this._tmpV2.z * f.z;
    if (denom <= 0.05) {
      st.aim = aimFallback(st.camPitch);
      return;
    }
    const planeX = view.x + f.x * w.range;
    const planeZ = view.z + f.z * w.range;
    const t = ((planeX - cam.position.x) * f.x + (planeZ - cam.position.z) * f.z) / denom;
    const tipY = cam.position.y + this._tmpV2.y * t;
    st.aim = clamp((tipY - gy - AIM.centerHeight) / AIM.heightScale, -1, 1);
  },

  _updateCamera(dt, nowPerf) {
    const cam = this.camera;
    const st = this.local;
    const view = st.id ? this.views.get(st.id) : null;

    // Shake and the hit-landing kick decay independently of camera mode.
    st.shake = Math.max(0, st.shake - dt * 1.8);
    let shakeX = 0;
    let shakeY = 0;
    if (st.shake > 0.001) {
      const s = st.shake * st.shake * 0.35;
      shakeX = (Math.random() - 0.5) * s;
      shakeY = (Math.random() - 0.5) * s;
    }
    st.kickPitch = (st.kickPitch || 0) * Math.exp(-dt * 15);
    st.kickRoll = (st.kickRoll || 0) * Math.exp(-dt * 13);
    if (Math.abs(st.kickPitch) < 0.0001) st.kickPitch = 0;
    if (Math.abs(st.kickRoll) < 0.0001) st.kickRoll = 0;

    const hasSession = !!st.id && this.sessionActive;
    const autoCine = hasSession && this.phase === 'ended';
    const cinematic = hasSession && (this.manualCinematic || autoCine);
    this.cinematicActive = cinematic;

    const camInfo = this._camInfo;
    if (!hasSession || this.phase === 'lobby' || (this.phase !== 'playing' && this.phase !== 'ended')) {
      return this._menuOrbit(cam, camInfo);
    }
    if (cinematic) return this._cinematicOrbit(cam, camInfo);
    return this._followOrbit(cam, camInfo, st, view, shakeX, shakeY);
  },

  /** Menu/lobby orbit around the arena. */
  _menuOrbit(cam, camInfo) {
    const t = this.time;
    const ang = t * 0.055 + 0.7;
    const rad = 14.2 + Math.sin(t * 0.09) * 0.9;
    cam.position.set(Math.sin(ang) * rad, 5.6 + Math.sin(t * 0.12) * 0.6, Math.cos(ang) * rad);
    cam.lookAt(0, 1.9, 0);
    setFov(cam, 55);
    this.cinematicFocus = 15;
    camInfo.focus = 15;
    camInfo.cinematic = false;
    return camInfo;
  },

  /** Cinematic orbit around the center of the action. */
  _cinematicOrbit(cam, camInfo) {
    let cx = 0;
    let cy = 1.2;
    let cz = 0;
    let n = 0;
    const players = this.snapshot ? this.snapshot.players : null;
    if (players) {
      for (const p of players) {
        const v = this.views.get(p.id);
        if (!v) continue;
        if (p.alive || n === 0) {
          cx += v.x;
          cz += v.z;
          cy += groundHeight(v.x, v.z) + 1.1;
          n++;
        }
      }
    }
    if (n > 0) {
      cx /= n;
      cz /= n;
      cy /= n;
    }
    const t = this.time;
    const ang = t * 0.12 + 0.9;
    const rad = 8.8 + Math.sin(t * 0.13) * 1.1;
    cam.position.set(cx + Math.sin(ang) * rad, cy + 2.9 + Math.sin(t * 0.19) * 0.55, cz + Math.cos(ang) * rad);
    // Keep the orbit from clipping into a pillar.
    const safe = this._collideCamera(this._tmpV.set(cx, cy, cz), cam.position);
    cam.position.set(safe.x, Math.max(safe.y, cy + 1.2), safe.z);
    cam.lookAt(cx, cy + 0.25, cz);
    setFov(cam, 46);
    const focus = cam.position.distanceTo(this._tmpV.set(cx, cy + 0.3, cz));
    camInfo.focus = Math.max(3, focus);
    camInfo.cinematic = true;
    return camInfo;
  },

  /** Third-person follow camera. */
  _followOrbit(cam, camInfo, st, view, shakeX, shakeY) {
    const targetX = view ? view.x : st.x;
    const targetZ = view ? view.z : st.z;
    const gy = groundHeight(targetX, targetZ);
    const target = this._tmpV.set(targetX, gy + 1.5, targetZ);
    const f = forwardOf(st.camYaw, _camFwd);
    const r = rightOf(st.camYaw, _camRight);
    const dist = st.camDist;
    const horiz = Math.cos(st.camPitch) * dist;
    const vert = Math.sin(st.camPitch) * dist;
    const shoulder = 0.42;
    const from = this._tmpV2.set(target.x + r.x * shoulder, target.y, target.z + r.z * shoulder);
    const desired = this._tmpV3.set(
      from.x - f.x * horiz + shakeX,
      from.y + vert + 0.25 + shakeY,
      from.z - f.z * horiz,
    );
    const safe = this._collideCamera(from, desired);
    cam.position.set(safe.x, safe.y, safe.z);
    cam.lookAt(target.x + f.x * 1.0 + r.x * shoulder, target.y + 0.12, target.z + f.z * 1.0 + r.z * shoulder);
    // A landed hit gives the attacker a small downward thump and a hint of roll.
    if (st.kickPitch) cam.rotateX(st.kickPitch);
    if (st.kickRoll) cam.rotateZ(st.kickRoll);
    setFov(cam, 58);
    camInfo.focus = 0;
    camInfo.cinematic = false;
    return camInfo;
  },

  // -----------------------------------------------------------------------
  // HUD and stats
  // -----------------------------------------------------------------------

  _buildHud() {
    const st = this.local;
    const snap = this.snapshot;
    const view = st.id ? this.views.get(st.id) : null;
    const self = snap ? snap.players.find((p) => p.id === st.id) : null;
    return {
      connected: !!st.id && this.sessionActive,
      phase: this.phase,
      room: this.roomCode,
      selfId: st.id,
      hostId: snap?.hostId || null,
      host: !!snap && snap.hostId === st.id,
      me: this._buildSelfHud(st, view, self),
      timeLeft: snap?.timeLeft || 0,
      timeLeftMs: snap?.timeLeftMs || 0,
      scoreLimit: snap?.scoreLimit || GAME.scoreLimit,
      roundSeconds: snap?.roundSeconds || GAME.roundSeconds,
      players: this._buildPlayersHud(snap),
      winnerId: snap?.winnerId ?? null,
      isDraw: !!snap?.isDraw,
      stats: this.showStats ? this.stats : null,
      statsVisible: this.showStats,
    };
  },

  _buildSelfHud(st, view, self) {
    return {
      hp: Math.round(st.hp),
      stamina: Math.round(st.stamina),
      alive: st.alive,
      blocking: st.blocking,
      waiting: !st.alive && this.phase === 'playing',
      respawnIn: self?.respawnIn || 0,
      cls: view?.cls || self?.cls || 'duelist',
      weapon: view?.weapon || self?.weapon || 'sword',
      aim: st.aim,
      dodging: st.dodging,
      cinematic: this.cinematicActive,
      manualCinematic: this.manualCinematic,
    };
  },

  /** Reused array: the HUD reads it during the same call, so no array per update. */
  _buildPlayersHud(snap) {
    const list = this._hudPlayers || (this._hudPlayers = []);
    list.length = 0;
    if (snap) for (const p of snap.players) list.push(this._buildPlayerHud(p));
    return list;
  },

  _buildPlayerHud(p) {
    return {
      id: p.id,
      name: p.name,
      slot: p.slot,
      host: p.host,
      cls: p.cls,
      weapon: p.weapon,
      score: p.score,
      kills: p.kills,
      deaths: p.deaths,
      alive: p.alive,
      hp: p.hp,
      respawnIn: p.respawnIn,
    };
  },

  _updateHud(nowPerf) {
    if (!this.hudDirty && nowPerf - this.lastHudAt < 90) return;
    this.lastHudAt = nowPerf;
    this.hudDirty = false;
    this._hudState = this._buildHud();
    this.ui.updateHud?.(this._hudState);
  },

  /** Push one frame time into the ring buffer and return the 60-frame average (ms). */
  _sampleFrameTime(rawDt) {
    // Use the real (unclamped) frame time so the readout and adaptive controller
    // see real hitches instead of the simulation's 50 ms clamp.
    const ms = Math.min(Math.max(rawDt, 0.0001) * 1000, 2000);
    // Fixed ring buffer: no push/shift/reduce garbage every frame.
    if (this._ftN === 60) this._ftSum -= this._ft[this._ftI];
    else this._ftN += 1;
    this._ft[this._ftI] = ms;
    this._ftSum += ms;
    this._ftI = (this._ftI + 1) % 60;
    return this._ftSum / this._ftN;
  },

  /** Adaptive resolution. The render scale only changes while no round is live
   *  (lobby, menu) and never mid-fight: resizing the canvas or a render target
   *  during play clears the drawing buffer and makes the frame flash black. */
  _updateAdaptiveResolution(avg) {
    if (this.phase === 'playing' || this.cinematicActive || this._ftN < 60) return;
    if (avg > 26) {
      this._slowFrames = (this._slowFrames || 0) + 1;
      this._fastFrames = 0;
    } else if (avg < 15 && this.renderScale < 1) {
      this._fastFrames = (this._fastFrames || 0) + 1;
      this._slowFrames = 0;
    } else {
      this._slowFrames = 0;
      this._fastFrames = 0;
    }
    if (this._slowFrames > 45) {
      this._slowFrames = 0;
      this._setRenderScale(this.renderScale * 0.85);
    } else if (this._fastFrames > 120) {
      this._fastFrames = 0;
      this._setRenderScale(this.renderScale * 1.12);
    }
  },

  _updateStats(rawDt, nowPerf) {
    const avg = this._sampleFrameTime(rawDt);
    this.stats.fps = avg > 0 ? 1000 / avg : 0;
    this.stats.ms = avg;
    this.stats.pixelRatio = this.pixelRatio;
    this.stats.views = this.views.size;
    this.stats.bodies = this.physics.world.bodies.length;
    this.stats.drops = this.physics.drops.length;
    this._updateAdaptiveResolution(avg);

    if (nowPerf - this.lastStatsAt > 250) {
      this.lastStatsAt = nowPerf;
      if (this.showStats || this._statsWasVisible) {
        this._statsWasVisible = this.showStats;
        this.ui.updateStats?.({ ...this.stats, visible: this.showStats });
      }
    }
  },

  /** Change the render resolution (between rounds only) and resize render targets. */
  _setRenderScale(scale) {
    const nextScale = clamp(scale, 0.55, 1);
    const pr = clamp(this.basePixelRatio * nextScale, this.minPixelRatio, this.maxPixelRatio);
    if (Math.abs(pr - this.pixelRatio) < 0.01) return;
    this.renderScale = nextScale;
    this.pixelRatio = pr;
    this.resize();
  },
};
