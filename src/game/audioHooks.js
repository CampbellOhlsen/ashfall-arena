// Wires the server events and local movement of a Game instance to the audio
// module. Kept in its own file so src/game/game.js stays untouched: installAudioHooks
// wraps the existing methods on the instance and calls the originals.
import { audio } from '../audio/audio.js';
import { GAME } from '../shared/config.js';

function hookAttack(game) {
  const onAttack = game.onAttack.bind(game);
  game.onAttack = (msg) => {
    onAttack(msg);
    const view = game.views.get(msg.id);
    if (view && !view.animator.dead) audio.swing(msg.weapon, !!msg.heavy);
  };
}

function hookDodge(game) {
  const onDodge = game.onDodge.bind(game);
  game.onDodge = (msg) => {
    onDodge(msg);
    audio.dodge();
  };
}

function hookParry(game) {
  const onParry = game.onParry.bind(game);
  game.onParry = (msg) => {
    audio.hit({ parried: true });
    onParry(msg);
  };
}

function hookHit(game) {
  const onHit = game.onHit.bind(game);
  game.onHit = (msg) => {
    // Parries play their own clash in onParry.
    if (msg && !msg.parried) {
      if (msg.blocked && msg.guardBroken) audio.hit({ guardBroken: true, heavy: msg.heavy });
      else if (msg.blocked) audio.hit({ blocked: true, heavy: msg.heavy });
      else audio.hit({ heavy: msg.heavy, killed: msg.killed });
    }
    onHit(msg);
  };
}

function hookRoundStart(game) {
  const onRoundStart = game.onRoundStart.bind(game);
  game.onRoundStart = (msg) => {
    audio.uiConfirm();
    onRoundStart(msg);
  };
}

function canFootstep(game, view, speed) {
  const st = game.local;
  const anim = view.animator.state;
  if (anim === 'stun' || anim === 'hit' || anim === 'parry') return false;
  return (
    game.phase === 'playing' &&
    st.alive &&
    !st.dodging &&
    !view.animator.dead &&
    game.controlsEnabled &&
    speed >= 0.8
  );
}

// Footsteps: one step every half cycle of the run, slower while walking or blocking.
function hookFootsteps(game) {
  const updateMovement = game._updateLocalMovement.bind(game);
  game._updateLocalMovement = (dt, now, view) => {
    updateMovement(dt, now, view);
    const speed = Math.hypot(game.local.vx, game.local.vz);
    if (!canFootstep(game, view, speed)) {
      game._audioStepT = Math.min(game._audioStepT || 0, 0.08);
      return;
    }
    game._audioStepT = (game._audioStepT || 0) - dt;
    if (game._audioStepT > 0) return;
    const fast = speed > GAME.runSpeed * 0.7;
    game._audioStepT += fast ? 0.31 : 0.42;
    audio.step(fast ? 1 : speed / GAME.runSpeed);
  };
}

export function installAudioHooks(game) {
  hookAttack(game);
  hookDodge(game);
  hookParry(game);
  hookHit(game);
  hookRoundStart(game);
  hookFootsteps(game);
}
