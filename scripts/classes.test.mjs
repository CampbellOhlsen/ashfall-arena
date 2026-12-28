// Tests for the fighter class stats and the class selection rules.
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GAME,
  WEAPONS,
  CLASS_IDS,
  CLASSES,
  DEFAULT_CLASS_ID,
  isClassId,
  pickClassId,
  getClass,
  canChangeClass,
  classMaxHealth,
  classMaxStamina,
  classRunSpeed,
  classStaminaRegen,
  classAttackTiming,
  classAttackStamina,
  classAttackDamage,
  classDamageTaken,
  classHitStun,
  classHitStop,
  classImpactPower,
  classRagdollKick,
  attackTiming,
} from '../src/shared/config.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

// Snapshot of the class table. Update these numbers on purpose when the balance changes.
const EXPECTED = {
  duelist: { model: 'plate-armour-knight', weapon: 'sword', health: 100, stamina: 110, light: 24, heavy: 36, costLight: 12, costHeavy: 19 },
  raider: { model: 'chain-mail-knight', weapon: 'axe', health: 106, stamina: 96, light: 32, heavy: 49, costLight: 17, costHeavy: 26 },
  warden: { model: 'great-helm-knight', weapon: 'spear', health: 92, stamina: 100, light: 22, heavy: 33, costLight: 10, costHeavy: 15 },
  juggernaut: { model: 'black-knight', weapon: 'hammer', health: 122, stamina: 86, light: 40, heavy: 60, costLight: 22, costHeavy: 34 },
};

test('offers at least four classes and every class is fully defined', () => {
  assert.equal(CLASS_IDS.length, 4);
  assert.equal(Object.keys(CLASSES).length, CLASS_IDS.length);
  assert.ok(CLASS_IDS.includes(DEFAULT_CLASS_ID));
  const multFields = ['speedMult', 'damageMult', 'defenseMult', 'timingMult', 'staminaCostMult', 'regenMult', 'impactMult', 'hitStunMult', 'hitStopMult'];
  for (const id of CLASS_IDS) {
    const c = CLASSES[id];
    assert.equal(c.id, id);
    assert.ok(c.name.length > 0);
    assert.ok(c.model.length > 0, `${id} needs a model`);
    assert.ok(WEAPONS[c.weapon], `${id} needs a known weapon`);
    assert.ok(c.tagline.length > 0);
    assert.ok(c.health > 0 && c.stamina > 0);
    for (const f of multFields) assert.ok(Number.isFinite(c[f]) && c[f] > 0, `${id}.${f} must be a positive number`);
  }
});

test('each class has its own model and its own weapon', () => {
  const models = CLASS_IDS.map((id) => CLASSES[id].model);
  const weapons = CLASS_IDS.map((id) => CLASSES[id].weapon);
  assert.equal(new Set(models).size, CLASS_IDS.length, 'models must not repeat');
  assert.equal(new Set(weapons).size, CLASS_IDS.length, 'weapons must not repeat');
  for (const id of CLASS_IDS) {
    assert.equal(CLASSES[id].model, EXPECTED[id].model);
    assert.equal(CLASSES[id].weapon, EXPECTED[id].weapon);
  }
});

test('class selection falls back to the duelist for missing or unknown ids', () => {
  for (const id of CLASS_IDS) {
    assert.equal(isClassId(id), true);
    assert.equal(pickClassId(id), id);
    assert.equal(getClass(id).id, id);
  }
  const bad = [undefined, null, '', 'wizard', 'Duelist', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 0, 3, {}, []];
  for (const raw of bad) {
    assert.equal(isClassId(raw), false, `isClassId(${String(raw)})`);
    assert.equal(pickClassId(raw), DEFAULT_CLASS_ID, `pickClassId(${String(raw)})`);
    assert.equal(getClass(raw).id, DEFAULT_CLASS_ID);
  }
});

test('the class stays the same for the whole match (selection lock)', () => {
  assert.equal(canChangeClass('lobby'), true);
  assert.equal(canChangeClass('ended'), true);
  assert.equal(canChangeClass('playing'), false);
  assert.equal(canChangeClass('menu'), true);
});

test('class health, stamina, speed and regen come from the class table', () => {
  for (const id of CLASS_IDS) {
    const e = EXPECTED[id];
    assert.equal(classMaxHealth(id), e.health);
    assert.equal(classMaxStamina(id), e.stamina);
  }
  close(classRunSpeed('duelist'), GAME.runSpeed * 1.08);
  close(classRunSpeed('juggernaut'), GAME.runSpeed * 0.9);
  close(classStaminaRegen('duelist'), GAME.baseStaminaRegen * 1.15);
});

test('attack timings follow the class weapon and timing multiplier', () => {
  for (const id of CLASS_IDS) {
    const c = CLASSES[id];
    for (const heavy of [false, true]) {
      const base = attackTiming(c.weapon, heavy);
      const tm = classAttackTiming(id, heavy);
      close(tm.windup, base.windup * c.timingMult);
      close(tm.active, base.active * c.timingMult);
      close(tm.recover, base.recover * c.timingMult);
      close(tm.total, base.total * c.timingMult);
      close(tm.total, tm.windup + tm.active + tm.recover);
    }
    // A heavy swing is always slower than a light swing.
    assert.ok(classAttackTiming(id, true).total > classAttackTiming(id, false).total, `${id} heavy must be slower`);
  }
  // Every class has a different light attack window.
  const totals = CLASS_IDS.map((id) => classAttackTiming(id, false).total);
  assert.equal(new Set(totals.map((t) => t.toFixed(4))).size, CLASS_IDS.length);
  // Duelist is fastest, Juggernaut is slowest.
  for (const id of CLASS_IDS) {
    if (id !== 'duelist') assert.ok(classAttackTiming('duelist').total < classAttackTiming(id).total, `duelist should be faster than ${id}`);
    if (id !== 'juggernaut') assert.ok(classAttackTiming('juggernaut').total > classAttackTiming(id).total, `juggernaut should be slower than ${id}`);
  }
});

test('damage, stamina cost, hit stun and hit stop match the class table', () => {
  for (const id of CLASS_IDS) {
    const e = EXPECTED[id];
    assert.equal(classAttackDamage(id, false), e.light, `${id} light damage`);
    assert.equal(classAttackDamage(id, true), e.heavy, `${id} heavy damage`);
    assert.equal(classAttackStamina(id, false), e.costLight, `${id} light stamina`);
    assert.equal(classAttackStamina(id, true), e.costHeavy, `${id} heavy stamina`);
    assert.ok(classHitStun(id, true) > classHitStun(id, false), `${id} heavy hit stun`);
    assert.ok(classHitStop(id, true) > classHitStop(id, false), `${id} heavy hit stop`);
    assert.ok(classHitStop(id, true, true) < classHitStop(id, true, false), `${id} blocked hit stop`);
  }
  // Fast classes hit lighter than slow classes.
  assert.ok(classAttackDamage('duelist') < classAttackDamage('raider'));
  assert.ok(classAttackDamage('raider') < classAttackDamage('juggernaut'));
  assert.ok(classAttackDamage('warden') <= classAttackDamage('duelist'));
});

test('incoming damage uses the class guard', () => {
  assert.equal(classDamageTaken('juggernaut', 50), 44);
  assert.equal(classDamageTaken('juggernaut', 30), 26);
  assert.equal(classDamageTaken('duelist', 30), 30);
  assert.equal(classDamageTaken('raider', 30), 30);
  assert.equal(classDamageTaken('warden', 30), 30);
  assert.equal(classDamageTaken('juggernaut', 0), 1, 'a hit never rounds down to zero');
});

test('balance: no class dominates another', () => {
  const ids = CLASS_IDS;
  const lightTtk = (atk, def) => Math.ceil(classMaxHealth(def) / classDamageTaken(def, classAttackDamage(atk, false)));
  const heavyTtk = (atk, def) => Math.ceil(classMaxHealth(def) / classDamageTaken(def, classAttackDamage(atk, true)));

  for (const atk of ids) {
    for (const def of ids) {
      if (atk === def) continue;
      assert.ok(lightTtk(atk, def) >= 3, `${atk} kills ${def} in under 3 light hits`);
      assert.ok(heavyTtk(atk, def) >= 2, `${atk} kills ${def} in one heavy hit`);
    }
  }

  // Light attack damage per second stays within 25% across classes.
  const dps = ids.map((id) => classAttackDamage(id) / classAttackTiming(id).total);
  assert.ok(Math.max(...dps) / Math.min(...dps) <= 1.25, `light DPS spread too wide: ${dps.map((d) => d.toFixed(1)).join(', ')}`);

  // Effective health (health / damage taken multiplier) stays within 60%.
  const ehp = ids.map((id) => classMaxHealth(id) / CLASSES[id].defenseMult);
  assert.ok(Math.max(...ehp) / Math.min(...ehp) <= 1.6, `effective health spread too wide: ${ehp.map((v) => v.toFixed(0)).join(', ')}`);

  // Movement speed stays within 25%, with the Juggernaut slowest and Duelist fastest.
  const speeds = ids.map((id) => classRunSpeed(id));
  assert.ok(Math.max(...speeds) / Math.min(...speeds) <= 1.25);
  for (const id of ids) {
    if (id !== 'juggernaut') assert.ok(classRunSpeed('juggernaut') < classRunSpeed(id));
    if (id !== 'duelist') assert.ok(classRunSpeed('duelist') > classRunSpeed(id));
  }

  // Every class can pay for one heavy attack and then two light attacks from full stamina.
  for (const id of ids) {
    assert.ok(classAttackStamina(id, true) + 2 * classAttackStamina(id, false) <= classMaxStamina(id), `${id} runs dry too fast`);
  }

  // Slow classes have more health or more damage than fast ones.
  assert.ok(classMaxHealth('juggernaut') > classMaxHealth('duelist'));
  assert.ok(classMaxHealth('duelist') > classMaxHealth('warden'));
  assert.ok(classMaxHealth('raider') > classMaxHealth('duelist'));
});

test('hit force scales with the class and drives the ragdoll kick', () => {
  assert.ok(classImpactPower('juggernaut', true) > classImpactPower('raider', true));
  assert.ok(classImpactPower('raider') > classImpactPower('duelist'));
  close(classImpactPower('juggernaut', true), 8.2 * 1.1 * 1.5);

  const light = classRagdollKick('duelist');
  close(light.speed, 0.65);
  close(light.up, 0.22);
  close(light.spin, 0.9);
  const heavy = classRagdollKick('juggernaut', true);
  assert.ok(heavy.speed > light.speed && heavy.spin > light.spin);
  assert.ok(classRagdollKick('juggernaut', true).speed > classRagdollKick('duelist', true).speed);

  const reduced = classRagdollKick('juggernaut', true, true);
  close(reduced.speed, heavy.speed * 0.35);
  close(reduced.up, heavy.up * 0.35);
  close(reduced.spin, heavy.spin * 0.35);
});
