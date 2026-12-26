// Starts the audio system as early as possible. Imported for its side effects by
// src/net.js, which main.js loads on boot. It:
//  - unlocks Web Audio on the first click, tap or key press (browsers block autoplay),
//  - plays a small click for menu buttons and wires the sound toggle button,
//  - installs the per-game sound hooks the first time a Game gets a network client.
import { Game } from '../game/game.js';
import { audio } from './audio.js';
import { installAudioHooks } from '../game/audioHooks.js';

const unlockAudio = () => audio.unlock();
window.addEventListener('pointerdown', unlockAudio, { capture: true });
window.addEventListener('keydown', unlockAudio, { capture: true });
window.addEventListener('touchstart', unlockAudio, { capture: true, passive: true });

// A small click for every enabled menu button. The sound toggle handles itself.
document.addEventListener(
  'click',
  (e) => {
    const target = e.target;
    const btn = target && target.closest ? target.closest('button') : null;
    if (!btn || btn.disabled || btn.hasAttribute('data-audio-mute')) return;
    audio.uiClick();
  },
  true,
);

function wireMuteButton() {
  const btn = document.getElementById('mute-btn');
  if (btn) btn.addEventListener('click', () => audio.toggleMute());
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wireMuteButton, { once: true });
else wireMuteButton();

// Expose the audio manager on window.__ashfall once main.js assigns it, so the
// debug object keeps the same shape as the rest of the game state.
let ashfall = null;
try {
  Object.defineProperty(window, '__ashfall', {
    configurable: true,
    enumerable: true,
    get: () => ashfall,
    set: (value) => {
      ashfall = value;
      if (value && typeof value === 'object') {
        try {
          Object.defineProperty(value, 'audio', { get: () => audio, enumerable: true, configurable: true });
        } catch {
          /* ignore */
        }
      }
    },
  });
} catch {
  /* a locked-down window object is not worth failing the game over */
}

// Sound hooks need a Game instance; setNet is the first call every session makes,
// before any server event or round input can arrive.
const setNet = Game.prototype.setNet;
Game.prototype.setNet = function setNetWithAudio(net) {
  if (!this.__audioReady) {
    this.__audioReady = true;
    installAudioHooks(this);
    this.audio = audio;
  }
  return setNet.call(this, net);
};
