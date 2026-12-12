import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roles, seedSynthetic } from '../private/seed.js';
import { openStore } from '../private/store.js';
import { routes } from '../private/routes.js';
import { allowance, insectLevelRules, shanghaiDate } from '../dist/games-common.js';
import { settleEggDaily, startEggLevel } from '../dist/egg-delivery.js';
import { readFamily, remainingStarts, reserveStart, resetLocalStarts, serializeFamily } from '../dist/family.js';
import { insectScoredToday, planInsect, settleExpiredInsect } from '../dist/insect-light.js';
import { currentQuestion, dinoAction, dinoRoundDuration, startDino } from '../dist/dino.js';
import {
  PARENT_CREDIT_MAX, monthlyProgress, recordCompletion, recordParentCredit, redeemGift, redemptionOffer, setGift,
  validCreditPoints,
} from '../dist/rewards.js';

// 10:00 on 2026-12-07 in Beijing.
const start = Date.parse('2026-12-07T02:00:00.000Z');
const entries = rewards => Object.values(rewards.months).flatMap(month => month.completions);
const available = (snapshot, at) => monthlyProgress(snapshot.rewards, at).available;

async function setup(t) {
  let now = start;
  const store = openStore(':memory:', () => now, { accountSync: true });
  t.after(() => store.close());
  await seedSynthetic(store, now, { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const [profile, sibling] = store.profiles(parent);
  store.consent(parent, profile.id, { enabled: true });
  const device = () => store.auth(store.accountSession(parent, profile.id).token, 'game');
  const other = store.auth(store.login(roles[1]).token, 'parent');
  return { store, parent, profile, sibling, other, dev1: device(), dev2: device(), clock: () => now,
    advance: ms => { now += ms; }, set: at => { now = at; } };
}

function levelRecord(level) {
  const { sequence } = planInsect({ mode: 'practice', level });
  return { level, item_id: sequence.id, signature: sequence.signature,
    hits: sequence.goals.filter(goal => goal === 'go').length, false_alarms: 0 };
}

function levelsDuration(count) {
  let total = 0;
  for (let level = 1; level <= count; level++) {
    const rules = insectLevelRules(level, 'practice');
    total += rules.trials * rules.window_ms + (rules.trials - 1) * rules.gap_ms;
  }
  return total;
}

// A real insect challenge: the server starts it, the device plays `passed` levels and saves.
function insectRound(env, device, id, passed, { scored = true } = {}) {
  env.store.start(device, { round_id: 'ui-' + id, game: 'insect-light', mode: 'play', duration_ms: 1 });
  const base = env.store.accountRead(device);
  const levels = Array.from({ length: passed }, (_, index) => levelRecord(index + 1));
  const snapshot = structuredClone(base.snapshot);
  const points = scored ? passed : 0;
  snapshot.protection.rounds.push({
    round_id: id, game: 'insect-light', mode: 'practice', started_shanghai_date: shanghaiDate(env.clock()),
    started_at: env.clock(), plan: { ...planInsect({ mode: 'practice', level: passed + 1 }), passed, levels },
    item_ids: levels.map(entry => entry.item_id), end_reason: 'completed', summary: { points },
  });
  env.advance(levelsDuration(passed));
  if (points) recordCompletion(snapshot.rewards, id, points, env.clock(), 'insect-light');
  return { base, snapshot, write: (operation, revision = base.revision, body = snapshot) =>
    env.store.accountWrite(device, { operation_id: operation, revision, snapshot: body }) };
}

test('parent routes: credit and reset are parent-only', () => {
  const find = (method, path) => routes.find(([verb, pattern]) => verb === method && pattern.test(path));
  assert.equal(find('POST', '/api/profiles/p1/play-credit')[2], 'parent');
  assert.equal(find('POST', '/api/profiles/p1/limits/egg-delivery/reset')[2], 'parent');
});

test('parent credit: confirmed balance, exactly once, invalid input, other family and game sessions refused', async t => {
  const env = await setup(t);
  const { store, parent, profile, sibling, other, dev1 } = env;
  const credit = body => store.playCredit(parent, profile.id, body);
  assert.throws(() => credit({ credit_id: 'credit-empty', points: 5 }), { status: 409, message: 'play_state_missing' });

  const earned = insectRound(env, dev1, 'insect-earn', 5);
  const saved = earned.write('earn-insect');
  const read = () => store.parentPlay(parent, profile.id, undefined);
  const before = read();
  assert.equal(available(before.snapshot, env.clock()), 5);

  for (const points of [0, -1, 1.5, PARENT_CREDIT_MAX + 1, '5', null]) {
    assert.throws(() => credit({ credit_id: 'credit-bad', points }), { status: 400 }, String(points));
  }
  assert.throws(() => credit({ credit_id: 'credit-bad' }), { status: 400 });
  assert.throws(() => credit({ credit_id: 'credit-bad', points: 5, extra: 1 }), { status: 400 });
  assert.equal(read().revision, saved.revision);

  const first = credit({ credit_id: 'credit-a', points: 17 });
  assert.deepEqual([first.available_before, first.points, first.available_after, first.duplicate], [5, 17, 22, false]);
  assert.equal(first.revision, saved.revision + 1);
  // Double tap or a timeout retry sends the same ID: one entry, same receipt.
  const again = credit({ credit_id: 'credit-a', points: 17 });
  assert.deepEqual({ ...again, duplicate: false }, first);
  assert.equal(again.duplicate, true);
  assert.throws(() => credit({ credit_id: 'credit-a', points: 18 }), { status: 409, message: 'operation_conflict' });

  const after = read();
  assert.equal(after.revision, first.revision);
  assert.equal(available(after.snapshot, env.clock()), 22);
  const parentEntries = entries(after.snapshot.rewards).filter(entry => entry.source === 'parent');
  assert.deepEqual(parentEntries.map(entry => [entry.roundId, entry.points]), [['parent-credit:credit-a', 17]]);
  // Not a game score: sudoku score, wins and game rounds are untouched.
  assert.equal(after.snapshot.score, before.snapshot.score);
  assert.equal(after.snapshot.wins, before.snapshot.wins);
  assert.deepEqual(after.snapshot.protection.rounds, before.snapshot.protection.rounds);

  assert.throws(() => store.playCredit(other, profile.id, { credit_id: 'credit-x', points: 5 }), { status: 404 });
  assert.throws(() => store.playCredit(parent, sibling.id, { credit_id: 'credit-s', points: 5 }),
    { status: 409, message: 'play_state_missing' });
  assert.throws(() => store.auth(store.accountSession(parent, profile.id).token, 'parent'),
    { status: 403, message: 'wrong_role' });
  assert.equal(available(read().snapshot, env.clock()), 22);
});

test('parent credit while another device earns offline: both kept, device re-reads, forgeries refused', async t => {
  const env = await setup(t);
  const { store, parent, profile, dev1, dev2 } = env;
  store.playSettings(parent, profile.id, { gift_id: null, name: '贴纸', cost: 3 });
  // A parent credit counts toward the 800-point monthly unlock as well as the balance.
  store.playCredit(parent, profile.id, { credit_id: 'credit-unlock', points: 800 });
  // Device 2 earns and redeems offline from a base the parent then changes.
  const offline = insectRound(env, dev2, 'insect-offline', 4);
  const pending = offline.snapshot;
  const progress = monthlyProgress(pending.rewards, env.clock());
  assert.equal(redeemGift(pending.rewards, redemptionOffer(progress, pending.rewards.gifts[0]), env.clock(), 'redeem-a'), null);

  const receipt = store.playCredit(parent, profile.id, { credit_id: 'credit-b', points: 5 });
  assert.equal(receipt.available_before, 800);

  // The device save does not know the credit; it is rebased instead of save_conflict.
  const result = offline.write('offline-redeem');
  assert.equal(result.duplicate, false);
  assert.equal(result.revision, receipt.revision + 2, 'a revision gap makes the device reload');
  assert.equal(result.credits, 1);
  // A retry after a lost receipt reports the same rebase, so the device still moves to that revision.
  const retried = offline.write('offline-redeem');
  assert.deepEqual([retried.revision, retried.duplicate, retried.credits], [result.revision, true, 1]);
  // The device's next queued save (still without the credit) continues from that revision.
  const queued = structuredClone(pending);
  queued.clockFloor += 1;
  const second = store.accountWrite(dev2, { operation_id: 'offline-next', revision: result.revision, snapshot: queued });
  assert.deepEqual([second.revision, second.credits], [result.revision + 2, 1]);
  const merged = store.accountRead(dev1);
  assert.equal(merged.revision, second.revision);
  assert.equal(merged.snapshot.clockFloor, queued.clockFloor);
  assert.equal(monthlyProgress(merged.snapshot.rewards, env.clock()).earned, 809);
  assert.equal(available(merged.snapshot, env.clock()), 809 - 3);
  assert.equal(entries(merged.snapshot.rewards).filter(entry => entry.source === 'parent').length, 2);
  assert.equal(offline.write('offline-redeem').duplicate, true);

  // A device that has read the credit saves normally (+1).
  const next = store.accountWrite(dev1, { operation_id: 'same', revision: merged.revision, snapshot: merged.snapshot });
  assert.equal(next.revision, merged.revision + 1);

  const forged = structuredClone(merged.snapshot);
  recordParentCredit(forged.rewards, 'device-made', 50, env.clock());
  assert.throws(() => store.accountWrite(dev1, { operation_id: 'forge', revision: merged.revision, snapshot: forged }),
    { status: 409, message: 'parent_credit_required' });
  const edited = structuredClone(merged.snapshot);
  entries(edited.rewards).find(entry => entry.source === 'parent').points = 500;
  assert.throws(() => store.accountWrite(dev1, { operation_id: 'edit', revision: merged.revision, snapshot: edited }),
    { status: 409, message: 'ledger_history_changed' });

  // Any other write between the device base and now still conflicts as before.
  const stale = store.accountRead(dev2);
  store.playCredit(parent, profile.id, { credit_id: 'credit-c', points: 1 });
  const busy = structuredClone(store.accountRead(dev1).snapshot);
  busy.clockFloor += 1;
  store.accountWrite(dev1, { operation_id: 'other-device', revision: stale.revision + 1, snapshot: busy });
  const late = structuredClone(stale.snapshot);
  late.clockFloor += 2;
  // A later stale clock bump merges onto the other device's write instead of wiping it.
  const lateWrite = store.accountWrite(dev2, { operation_id: 'late', revision: stale.revision, snapshot: late });
  assert.equal(lateWrite.duplicate, false);
  assert.equal(store.accountRead(dev1).snapshot.clockFloor, late.clockFloor);
});

test('reset today: limit 3 → 3 → 2, idempotent, keeps pause, points and other games and children', async t => {
  const env = await setup(t);
  const { store, parent, profile, sibling, other, dev1 } = env;
  store.setLimit(parent, profile.id, 'number-detective', { daily_limit: 3, observation_limit: 1, paused: false });
  for (const id of ['nd-1', 'nd-2', 'nd-3']) store.start(dev1, { round_id: 'ui-' + id, game: 'number-detective', mode: 'play' });
  store.start(dev1, { round_id: 'ui-sd-1', game: 'sudoku', mode: 'play' });
  const day = shanghaiDate(env.clock());
  const left = game => store.gameLimits(dev1).games[game].remaining.total;
  assert.equal(left('number-detective'), 0);
  assert.throws(() => store.start(dev1, { round_id: 'ui-nd-4', game: 'number-detective', mode: 'play' }),
    { status: 409, message: 'daily_limit' });
  const sudokuBefore = left('sudoku');
  const siblingBefore = store.parentLimits(parent, sibling.id);

  env.advance(1000);
  const reset = store.resetLimit(parent, profile.id, 'number-detective', { reset_id: 'reset-1', day });
  assert.equal(reset.reset.duplicate, false);
  assert.equal(reset.games['number-detective'].remaining.total, 3);
  assert.equal(left('number-detective'), 3);
  store.start(dev1, { round_id: 'ui-nd-4', game: 'number-detective', mode: 'play' });
  assert.equal(left('number-detective'), 2);
  // The retry of the same reset does not reopen the start just used.
  const retry = store.resetLimit(parent, profile.id, 'number-detective', { reset_id: 'reset-1', day });
  assert.equal(retry.reset.duplicate, true);
  assert.equal(retry.games['number-detective'].remaining.total, 2);
  assert.throws(() => store.resetLimit(parent, profile.id, 'sudoku', { reset_id: 'reset-1', day }),
    { status: 409, message: 'operation_conflict' });
  assert.equal(left('sudoku'), sudokuBefore);
  assert.deepEqual(store.parentLimits(parent, sibling.id).games, siblingBefore.games);
  assert.throws(() => store.resetLimit(other, profile.id, 'sudoku', { reset_id: 'reset-x', day }), { status: 404 });
  assert.throws(() => store.resetLimit(parent, profile.id, 'chess', { reset_id: 'reset-y', day }), { status: 400 });
  assert.throws(() => store.resetLimit(parent, profile.id, 'sudoku', { reset_id: 'reset-y', day, extra: 1 }), { status: 400 });

  // Pause stays: reset restores the count but a paused game still cannot start.
  store.setLimit(parent, profile.id, 'number-detective', { daily_limit: 3, observation_limit: 1, paused: true });
  const paused = store.resetLimit(parent, profile.id, 'number-detective', { reset_id: 'reset-2', day });
  assert.equal(paused.games['number-detective'].paused, true);
  assert.equal(paused.games['number-detective'].daily_limit, 3);
  assert.throws(() => store.start(dev1, { round_id: 'ui-nd-5', game: 'number-detective', mode: 'play' }), { status: 409 });

  // A page left open past midnight sends yesterday's day: refused, nothing changes.
  env.set(Date.parse('2026-12-07T16:00:01.000Z'));
  assert.throws(() => store.resetLimit(parent, profile.id, 'sudoku', { reset_id: 'reset-3', day }),
    { status: 409, message: 'reset_day_changed' });
  const tomorrow = store.parentLimits(parent, profile.id);
  assert.equal(tomorrow.shanghai_date, '2026-12-08');
  assert.equal(tomorrow.games['number-detective'].reset_at, null);
  assert.equal(tomorrow.games.sudoku.remaining.total, 3);
});

test('old family tab keeps queued offline points after a parent credit without advancing revision', async t => {
  const env = await setup(t);
  const { store, parent, profile, dev1, dev2 } = env;
  store.playSettings(parent, profile.id, { gift_id: null, name: '贴纸', cost: 3 });
  store.playCredit(parent, profile.id, { credit_id: 'credit-stale-unlock', points: 800 });
  const offline = insectRound(env, dev2, 'stale-a', 4);
  const pending = offline.snapshot;
  const progress = monthlyProgress(pending.rewards, env.clock());
  assert.equal(redeemGift(pending.rewards, redemptionOffer(progress, pending.rewards.gifts[0]), env.clock(), 'stale-redeem'), null);
  store.playCredit(parent, profile.id, { credit_id: 'credit-stale-five', points: 5 });
  const firstWrite = offline.write('stale-a');
  assert.equal(firstWrite.credits, 1);
  // Live v24 tabs clear pending but keep the stale base revision after a rebase.
  const queued = structuredClone(pending);
  queued.clockFloor += 1;
  const again = store.accountWrite(dev2, {
    operation_id: 'stale-b', revision: offline.base.revision, snapshot: queued,
  });
  assert.equal(again.duplicate, false);
  assert.ok(again.credits >= 1);
  const merged = store.accountRead(dev1);
  assert.equal(monthlyProgress(merged.snapshot.rewards, env.clock()).earned, 809);
  assert.equal(available(merged.snapshot, env.clock()), 809 - 3);
  assert.equal(entries(merged.snapshot.rewards).filter(entry => entry.source === 'parent').length, 2);
});

test('reset keeps away slots already handed to a paired device counted', async t => {
  const env = await setup(t);
  const { store, parent, profile, dev1 } = env;
  const day = shanghaiDate(env.clock());
  store.setLimit(parent, profile.id, 'number-detective', { daily_limit: 2, observation_limit: 1, paused: false });
  store.start(dev1, { round_id: 'ui-nd-before', game: 'number-detective', mode: 'play' });
  const paired = store.auth(store.bindDevice(parent, profile.id, { device_secret: 'cd'.repeat(32) }).token, 'game');
  const slot = store.awaySlots(paired).find(entry => entry.game === 'number-detective' && entry.day === day);
  assert.ok(slot);
  const left = () => store.gameLimits(dev1).games['number-detective'].remaining.total;
  assert.equal(left(), 0);
  env.advance(1000);
  assert.equal(store.resetLimit(parent, profile.id, 'number-detective', { reset_id: 'reset-away', day })
    .games['number-detective'].remaining.total, 1);
  env.advance(1000);
  store.redeemAway(paired, { slot_id: slot.slot_id, round_id: 'ui-nd-away', started_at: new Date(env.clock()).toISOString() });
  assert.equal(left(), 1);
  store.start(dev1, { round_id: 'ui-nd-after', game: 'number-detective', mode: 'play' });
  assert.equal(left(), 0);
});

test('reset reopens the insect challenge without a second score; egg reopens after reset', async t => {
  const env = await setup(t);
  const { store, parent, profile, dev1 } = env;
  const day = shanghaiDate(env.clock());
  const first = insectRound(env, dev1, 'insect-first', 3);
  first.write('insect-first');
  assert.equal(store.gameLimits(dev1).games['insect-light'].remaining.play, 0);
  store.resetLimit(parent, profile.id, 'insect-light', { reset_id: 'reset-insect', day });
  assert.equal(store.gameLimits(dev1).games['insect-light'].remaining.play, 1);
  const scoredAgain = insectRound(env, dev1, 'insect-second', 2);
  assert.throws(() => scoredAgain.write('insect-second'), { status: 409, message: 'invalid_settlement' });
  const unscored = structuredClone(scoredAgain.snapshot);
  unscored.protection.rounds.at(-1).summary.points = 0;
  for (const month of Object.values(unscored.rewards.months)) {
    month.completions = month.completions.filter(entry => entry.roundId !== 'insect-second');
  }
  assert.equal(scoredAgain.write('insect-second-unscored', scoredAgain.base.revision, unscored).duplicate, false);
  assert.equal(monthlyProgress(store.accountRead(dev1).snapshot.rewards, env.clock()).earned, 3);

  store.setLimit(parent, profile.id, 'egg-delivery', { daily_limit: 3, observation_limit: 1, paused: false });
  store.start(dev1, { round_id: 'ui-egg-1', game: 'egg-delivery', mode: 'play' });
  store.start(dev1, { round_id: 'ui-egg-obs', game: 'egg-delivery', mode: 'observation' });
  let egg = store.gameLimits(dev1).games['egg-delivery'].remaining;
  assert.deepEqual([egg.total, egg.play, egg.observation], [1, 0, 0]);
  env.advance(1000);
  store.resetLimit(parent, profile.id, 'egg-delivery', { reset_id: 'reset-egg', day });
  egg = store.gameLimits(dev1).games['egg-delivery'].remaining;
  assert.deepEqual([egg.total, egg.play, egg.observation], [3, 1, 1]);
  store.start(dev1, { round_id: 'ui-egg-2', game: 'egg-delivery', mode: 'play' });
  assert.equal(store.gameLimits(dev1).games['egg-delivery'].remaining.play, 0);
  store.start(dev1, { round_id: 'ui-egg-obs2', game: 'egg-delivery', mode: 'observation' });
});

test('reset: two scored insect challenges of one day sent in one save are refused', async t => {
  const env = await setup(t);
  const { store, parent, profile, dev1 } = env;
  const day = shanghaiDate(env.clock());
  const first = insectRound(env, dev1, 'insect-batch-a', 3);
  env.advance(1000);
  store.resetLimit(parent, profile.id, 'insect-light', { reset_id: 'reset-batch', day });
  const second = insectRound(env, dev1, 'insect-batch-b', 2);
  const both = structuredClone(first.snapshot);
  both.protection.rounds.push(structuredClone(second.snapshot.protection.rounds.at(-1)));
  recordCompletion(both.rewards, 'insect-batch-b', 2, env.clock(), 'insect-light');
  assert.throws(() => first.write('insect-batch', first.base.revision, both), { status: 409, message: 'invalid_settlement' });
  const unscored = structuredClone(first.snapshot);
  unscored.protection.rounds.push({ ...structuredClone(second.snapshot.protection.rounds.at(-1)), summary: { points: 0 } });
  assert.equal(first.write('insect-batch-unscored', first.base.revision, unscored).duplicate, false);
  assert.equal(monthlyProgress(store.accountRead(dev1).snapshot.rewards, env.clock()).earned, 3);
});

const rolls = () => Array.from({ length: 400 }, (_, index) => index * 7 + 3);
function combos(run) {
  const { cards } = currentQuestion(run);
  const found = [];
  (function walk(from, picked) {
    if (picked.length === run.count) {
      if (picked.reduce((sum, index) => sum + cards[index], 0) === 10) found.push(picked);
      return;
    }
    for (let index = from; index < cards.length; index += 1) walk(index + 1, [...picked, index]);
  })(0, []);
  const seen = new Set();
  return found.filter(picked => {
    const key = picked.map(index => cards[index]).sort((a, b) => a - b).join('+');
    return !seen.has(key) && seen.add(key);
  });
}

test('reset lets the dino server book completions again after three today', async t => {
  const env = await setup(t);
  const { store, parent, profile, dev1 } = env;
  store.setLimit(parent, profile.id, 'dino-ten', { daily_limit: 6, observation_limit: 1, paused: false });
  const day = shanghaiDate(env.clock());
  const round = (id, { settle = true } = {}) => {
    const shared = store.accountRead(dev1);
    const game = readFamily(JSON.stringify(shared.snapshot), false);
    game.dino.usage = null;
    assert.equal(startDino(game.dino, 2, env.clock(), id, rolls()), null);
    const { deadline_utc } = store.start(dev1, { round_id: 'ui-' + id, game: 'dino-ten', mode: 'play',
      duration_ms: dinoRoundDuration(game.dino.run) });
    game.protection.rounds.push({ game: 'dino-ten', mode: 'play', round_id: id, started_shanghai_date: day,
      started_at: env.clock(), deadline: Date.parse(deadline_utc), end_reason: null });
    const begun = store.accountWrite(dev1, { operation_id: 'start-' + id, revision: shared.revision,
      snapshot: JSON.parse(serializeFamily(game)) });
    for (let step = 0; step < 10; step += 1) {
      const question = currentQuestion(game.dino.run);
      for (const selected of combos(game.dino.run).slice(0, 2)) {
        question.selected = [...selected];
        assert.equal(dinoAction(game, { id, number: step + 1, selected: selected.join(',') }, { type: 'submit' }, env.clock()), null);
      }
    }
    game.protection.rounds.find(row => row.round_id === id).end_reason = 'completed';
    const write = () => store.accountWrite(dev1, { operation_id: 'end-' + id, revision: begun.revision,
      snapshot: JSON.parse(serializeFamily(game)) });
    env.advance(60_000);
    return settle ? write() : write;
  };
  for (const id of ['dino-r1', 'dino-r2', 'dino-r3']) round(id);
  const fourth = round('dino-r4', { settle: false });
  assert.throws(fourth, { status: 409, message: 'daily_limit' });
  assert.equal(store.gameLimits(dev1).games['dino-ten'].remaining.total, 2);
  store.resetLimit(parent, profile.id, 'dino-ten', { reset_id: 'reset-dino', day });
  assert.equal(store.gameLimits(dev1).games['dino-ten'].remaining.total, 6);
  assert.equal(fourth().duplicate, false);
  env.advance(1000);
  round('dino-r5');
  const saved = store.accountRead(dev1).snapshot;
  assert.equal(monthlyProgress(saved.rewards, env.clock()).earned, 25);
  assert.equal(store.gameLimits(dev1).games['dino-ten'].remaining.total, 5);
});

test('public device: reset restores starts today only, survives saving limits and reload, idempotent by ID', () => {
  const at = start;
  const family = readFamily(null, true);
  family.protection.settings['number-detective'] = { dailyLimit: 3, paused: false };
  for (let index = 0; index < 3; index += 1) {
    assert.ok(reserveStart(family, 'number-detective', 'practice', at + index, 'nd-' + index));
  }
  assert.equal(remainingStarts(family, 'number-detective', at + 10), 0);
  assert.equal(resetLocalStarts(family, 'number-detective', at + 20, 'reset-a'), null);
  assert.equal(remainingStarts(family, 'number-detective', at + 30), 3);
  reserveStart(family, 'number-detective', 'practice', at + 40, 'nd-after');
  assert.equal(remainingStarts(family, 'number-detective', at + 50), 2);
  assert.equal(resetLocalStarts(family, 'number-detective', at + 60, 'reset-a'), null);
  assert.equal(remainingStarts(family, 'number-detective', at + 70), 2);
  family.protection.settings['number-detective'] = { dailyLimit: 4, paused: false };
  const reloaded = readFamily(serializeFamily(family), false);
  assert.equal(remainingStarts(reloaded, 'number-detective', at + 80), 2); // DETECTIVE_PLAY_LIMIT 3 − 1 after reset
  assert.equal(remainingStarts(reloaded, 'sudoku', at + 80), 3);
  // Tomorrow the reset no longer applies and the day starts fresh.
  assert.equal(remainingStarts(reloaded, 'number-detective', at + 86_400_000), 3); // capped by DETECTIVE_PLAY_LIMIT

  const rows = [{ game: 'egg-delivery', mode: 'practice', started_shanghai_date: '2026-12-07', started_at: at, end_reason: 'completed' }];
  assert.equal(allowance(rows, { game: 'egg-delivery', mode: 'practice', date: '2026-12-07', resetAt: at + 1 }), 1);
  assert.equal(allowance(rows, { game: 'egg-delivery', mode: 'observation', date: '2026-12-07', resetAt: at + 1 }), 1);
  assert.equal(allowance(rows, { game: 'egg-delivery', mode: 'practice', date: '2026-12-07' }), 0);
  assert.equal(allowance(rows, { game: 'egg-delivery', mode: 'practice', date: '2026-12-07', resetAt: at + 1, paused: true }), 0);
  assert.equal(resetLocalStarts(family, 'chess', at, 'x'), '请选择游戏。');
});


test('public egg: reset reopens today and settleEggDaily keeps the first award', () => {
  const at = start;
  const family = readFamily(null, true);
  const first = startEggLevel(family, at, { roundId: 'egg-a', length: 3 });
  assert.ok(first.route);
  family.egg.daily.bestPassed = 3;
  family.egg.daily.passedLengths = [3];
  family.egg.daily.cleared = [family.egg.daily.route.slice(0, 4)];
  // Mirror a finished walk long enough to settle.
  family.egg.daily.presented = family.egg.daily.presented.slice(0, 1);
  family.egg.daily.phase = 'passed';
  const awarded = settleEggDaily(family, at + 1000, 'manual_end');
  assert.equal(awarded.points, 3);
  assert.equal(monthlyProgress(family.rewards, at + 1000).earned, 3);
  assert.equal(resetLocalStarts(family, 'egg-delivery', at + 2000, 'reset-egg'), null);
  assert.equal(remainingStarts(family, 'egg-delivery', at + 2100, 'practice'), 1);
  assert.equal(family.egg.daily, null);
  const replay = startEggLevel(family, at + 2200, { roundId: 'egg-b', length: 3, replay: true });
  assert.ok(replay.route);
  family.egg.daily.bestPassed = 4;
  family.egg.daily.passedLengths = [3, 4];
  family.egg.daily.cleared = [family.egg.daily.route.slice(0, 4), family.egg.daily.route.slice(0, 5)];
  family.egg.daily.presented = family.egg.daily.presented.slice(0, 2);
  family.egg.daily.phase = 'passed';
  const second = settleEggDaily(family, at + 3000, 'manual_end');
  assert.equal(second.points, 0);
  assert.equal(second.replay, true);
  assert.equal(family.egg.last.roundId, 'egg-a');
  assert.equal(family.egg.daily, null, 'replay settle clears daily so v24 can read the save');
  assert.equal(monthlyProgress(family.rewards, at + 3000).earned, 3);
  // Candidate reads the post-replay save; exact v24 rejects a zero-award settled daily if left in place.
  assert.ok(readFamily(serializeFamily(family), false).egg.last);
});

test('public device: dino reset clears today usage; insect replay after reset settles without points', () => {
  const at = start;
  const family = readFamily(null, true);
  family.dino.usage = { day: '2026-12-07', starts: 5, completes: 3, questions: 30 };
  family.dino.observationDay = '2026-12-07';
  resetLocalStarts(family, 'dino-ten', at, 'reset-d');
  assert.deepEqual([family.dino.usage.starts, family.dino.usage.completes, family.dino.observationDay], [0, 0, null]);

  const scored = { round_id: 'insect-a', game: 'insect-light', mode: 'practice', started_shanghai_date: '2026-12-07',
    started_at: at, end_reason: 'completed', summary: { points: 4 }, plan: { bank_version: 'insect-2' } };
  const replay = { round_id: 'insect-b', game: 'insect-light', mode: 'practice', started_shanghai_date: '2026-12-07',
    started_at: at + 1000, end_reason: null, plan: { ...planInsect({ mode: 'practice', level: 2 }), passed: 1,
      levels: [levelRecord(1)] }, item_ids: [levelRecord(1).item_id], deadline: at + 2000 };
  family.protection.rounds.push(scored, replay);
  assert.equal(insectScoredToday(family, replay), scored);
  assert.equal(insectScoredToday(family, { ...replay, plan: { bank_version: 'insect-1' } }), null);
  settleExpiredInsect(family, at + 5000);
  assert.equal(replay.end_reason, 'timeout');
  assert.equal(replay.summary.points, 0);
  assert.equal(entries(family.rewards).length, 0);
});

test('public parent credit: idempotent, spendable, not a score; invalid amounts refused', () => {
  const at = start;
  const family = readFamily(null, true);
  recordCompletion(family.rewards, 'sudoku-a', 17, at, 'sudoku');
  family.score = 17;
  setGift(family.rewards, null, '贴纸', 20);
  for (const points of [0, -2, 2.5, PARENT_CREDIT_MAX + 1, '3']) {
    assert.equal(validCreditPoints(points), false);
    assert.equal(recordParentCredit(family.rewards, 'bad', points, at), false);
  }
  assert.equal(recordParentCredit(family.rewards, 'c1', 5, at + 1), true);
  assert.equal(recordParentCredit(family.rewards, 'c1', 5, at + 2), false);
  assert.equal(monthlyProgress(family.rewards, at + 2).available, 22);
  assert.equal(recordParentCredit(family.rewards, 'c2', 778, at + 3), true);
  const reloaded = readFamily(serializeFamily(family), false);
  const progress = monthlyProgress(reloaded.rewards, at + 3);
  assert.deepEqual([progress.earned, progress.available, progress.unlocked], [800, 800, true]);
  assert.equal(reloaded.score, 17);
  assert.equal(redeemGift(reloaded.rewards, redemptionOffer(progress, reloaded.rewards.gifts[0]), at + 4, 'r1'), null);
  assert.equal(monthlyProgress(reloaded.rewards, at + 5).available, 780);
});

test('dual device: parent credit, A writes, B offline earn still lands once (no wipe)', async t => {
  const env = await setup(t);
  const { store, parent, profile, dev1, dev2 } = env;
  // Create play_state without consuming today's insect score slot.
  const seed = structuredClone(store.accountRead(dev1).snapshot);
  store.accountWrite(dev1, { operation_id: 'dual-seed', revision: 0, snapshot: seed });
  store.playCredit(parent, profile.id, { credit_id: 'dual-unlock', points: 800 });
  const base = store.accountRead(dev1);
  store.playCredit(parent, profile.id, { credit_id: 'dual-five', points: 5 });
  const aSnap = structuredClone(base.snapshot);
  aSnap.clockFloor = (aSnap.clockFloor ?? 0) + 7;
  const aWrite = store.accountWrite(dev1, { operation_id: 'dual-a', revision: base.revision, snapshot: aSnap });
  assert.equal(aWrite.duplicate, false);
  assert.ok(aWrite.credits >= 1);
  const offline = insectRound(env, dev2, 'dual-b-insect', 3);
  const bWrite = store.accountWrite(dev2, {
    operation_id: 'dual-b', revision: base.revision, snapshot: offline.snapshot,
  });
  assert.equal(bWrite.duplicate, false);
  const merged = store.accountRead(dev1);
  assert.equal(monthlyProgress(merged.snapshot.rewards, env.clock()).earned, 800 + 5 + 3);
  assert.equal(merged.snapshot.clockFloor, aSnap.clockFloor, "A's offline bump survives B's earn");
  assert.ok(merged.snapshot.protection.rounds.some(row => row.round_id === 'dual-b-insect' && row.end_reason));
});

test('dual device: different local edits from the same revision keep both', async t => {
  const env = await setup(t);
  const { store, parent, profile, dev1, dev2 } = env;
  insectRound(env, dev1, 'board-seed', 3).write('board-seed');
  const base = store.accountRead(dev1);
  const aSnap = structuredClone(base.snapshot);
  const bSnap = structuredClone(base.snapshot);
  aSnap.clockFloor = (aSnap.clockFloor ?? 0) + 1;
  bSnap.wallFloor = (bSnap.wallFloor ?? 0) + 2;
  store.accountWrite(dev1, { operation_id: 'board-a', revision: base.revision, snapshot: aSnap });
  const second = store.accountWrite(dev2, { operation_id: 'board-b', revision: base.revision, snapshot: bSnap });
  assert.equal(second.duplicate, false);
  const merged = store.accountRead(dev1).snapshot;
  assert.equal(merged.clockFloor, aSnap.clockFloor);
  assert.equal(merged.wallFloor, bSnap.wallFloor);
});

test('dual device: each opens a different sudoku board and fills one cell — both kept', async t => {
  const { editCell, newRound, puzzleForRound } = await import('../dist/progress.js');
  const env = await setup(t);
  const { store, dev1, dev2 } = env;
  insectRound(env, dev1, 'sudoku-dual-seed', 3).write('sudoku-dual-seed');
  const base = store.accountRead(dev1);
  const level = 'easy';
  const fillOne = (snap, serial) => {
    const board = newRound(level, serial);
    const puzzle = puzzleForRound(level, board);
    const blank = puzzle.clues.findIndex(clue => !clue);
    editCell(board, blank, puzzle.solution[blank]);
    snap.rounds = { ...snap.rounds, [level]: board };
    snap.level = level;
    snap.protection.rounds.push({
      game: 'sudoku', mode: 'play', round_id: board.id, level,
      started_at: env.clock(), started_shanghai_date: shanghaiDate(env.clock()), end_reason: null,
    });
    return board;
  };
  const aSnap = structuredClone(base.snapshot);
  const bSnap = structuredClone(base.snapshot);
  const boardA = fillOne(aSnap, 0);
  const boardB = fillOne(bSnap, 1);
  assert.notEqual(boardA.id, boardB.id);
  store.start(dev1, { round_id: 'ui-' + boardA.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play' });
  store.start(dev2, { round_id: 'ui-' + boardB.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play' });
  const first = store.accountWrite(dev1, { operation_id: 'sudoku-a-open', revision: base.revision, snapshot: aSnap });
  assert.equal(first.duplicate, false);
  const second = store.accountWrite(dev2, { operation_id: 'sudoku-b-open', revision: base.revision, snapshot: bSnap });
  assert.equal(second.duplicate, false);
  const merged = store.accountRead(dev1).snapshot;
  const active = merged.rounds[level];
  const queued = merged.queuedRounds?.[level] ?? [];
  const ids = new Set([active?.id, ...queued.map(board => board.id)].filter(Boolean));
  assert.ok(ids.has(boardA.id), 'board A kept');
  assert.ok(ids.has(boardB.id), 'board B kept');
  assert.ok(merged.protection.rounds.some(row => row.round_id === boardA.id));
  assert.ok(merged.protection.rounds.some(row => row.round_id === boardB.id));
});

test('dual device: opening-only 9×9 and 6×6 from the same revision both land, then first cells', async t => {
  const { editCell, newRound, puzzleForRound } = await import('../dist/progress.js');
  const env = await setup(t);
  const { store, dev1, dev2 } = env;
  insectRound(env, dev1, 'sudoku-open-seed', 3).write('sudoku-open-seed');
  const seeded = store.accountRead(dev1);
  const boardA = newRound('easy', 0);
  const boardB = newRound('easy6', 0);
  const withBoards = structuredClone(seeded.snapshot);
  withBoards.rounds = { ...withBoards.rounds, easy: boardA, easy6: boardB };
  store.accountWrite(dev1, { operation_id: 'size-boards', revision: seeded.revision, snapshot: withBoards });
  const base = store.accountRead(dev1);
  assert.equal(base.snapshot.rounds.easy.id, boardA.id);
  assert.equal(base.snapshot.rounds.easy6.id, boardB.id);

  const openOnly = (snap, level, board) => {
    snap.level = level;
    snap.protection.rounds.push({
      game: 'sudoku', mode: 'play', round_id: board.id, level,
      started_at: env.clock(), started_shanghai_date: shanghaiDate(env.clock()), end_reason: null,
    });
  };
  const aOpen = structuredClone(base.snapshot);
  const bOpen = structuredClone(base.snapshot);
  openOnly(aOpen, 'easy', boardA);
  openOnly(bOpen, 'easy6', boardB);
  // Normal first tap: reservation only; blank cells stay 0.
  assert.ok(puzzleForRound('easy', boardA).clues.every((clue, i) => clue || aOpen.rounds.easy.values[i] === 0));
  assert.ok(puzzleForRound('easy6', boardB).clues.every((clue, i) => clue || bOpen.rounds.easy6.values[i] === 0));
  store.start(dev1, { round_id: 'ui-' + boardA.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play' });
  store.start(dev2, { round_id: 'ui-' + boardB.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play' });
  const first = store.accountWrite(dev1, { operation_id: 'open-a-only', revision: base.revision, snapshot: aOpen });
  assert.equal(first.duplicate, false);
  const second = store.accountWrite(dev2, { operation_id: 'open-b-only', revision: base.revision, snapshot: bOpen });
  assert.equal(second.duplicate, false, 'B opening-only must merge after A, not 409');
  let merged = store.accountRead(dev1).snapshot;
  assert.ok(merged.protection.rounds.some(row => row.round_id === boardA.id && !row.end_reason));
  assert.ok(merged.protection.rounds.some(row => row.round_id === boardB.id && !row.end_reason));

  const fill = (snap, level, board) => {
    const puzzle = puzzleForRound(level, board);
    const blank = puzzle.clues.findIndex(clue => !clue);
    const next = structuredClone(board);
    editCell(next, blank, puzzle.solution[blank]);
    snap.rounds = { ...snap.rounds, [level]: next };
    snap.level = level;
    return { blank, value: puzzle.solution[blank], board: next };
  };
  const afterOpen = store.accountRead(dev1);
  const aFillSnap = structuredClone(afterOpen.snapshot);
  const bFillSnap = structuredClone(afterOpen.snapshot);
  const filledA = fill(aFillSnap, 'easy', boardA);
  const filledB = fill(bFillSnap, 'easy6', boardB);
  store.accountWrite(dev1, { operation_id: 'fill-a', revision: afterOpen.revision, snapshot: aFillSnap });
  store.accountWrite(dev2, {
    operation_id: 'fill-b', revision: afterOpen.revision, snapshot: bFillSnap,
  });
  merged = store.accountRead(dev1).snapshot;
  const ids = new Set([
    ...Object.values(merged.rounds ?? {}).map(board => board?.id),
    ...Object.values(merged.queuedRounds ?? {}).flat().map(board => board?.id),
  ].filter(Boolean));
  assert.ok(ids.has(boardA.id) && ids.has(boardB.id));
  const liveA = merged.rounds.easy?.id === boardA.id ? merged.rounds.easy
    : (merged.queuedRounds?.easy ?? []).find(board => board.id === boardA.id);
  const liveB = merged.rounds.easy6?.id === boardB.id ? merged.rounds.easy6
    : (merged.queuedRounds?.easy6 ?? []).find(board => board.id === boardB.id);
  assert.equal(liveA.values[filledA.blank], filledA.value);
  assert.equal(liveB.values[filledB.blank], filledB.value);
});

test('dual device: concurrent fills on the same open sudoku board still conflict', async t => {
  const { editCell, newRound, puzzleForRound } = await import('../dist/progress.js');
  const env = await setup(t);
  const { store, dev1, dev2 } = env;
  insectRound(env, dev1, 'sudoku-same-open-seed', 3).write('sudoku-same-open-seed');
  const seeded = store.accountRead(dev1);
  const board = newRound('easy', 0);
  const withBoard = structuredClone(seeded.snapshot);
  withBoard.rounds = { ...withBoard.rounds, easy: board };
  store.accountWrite(dev1, { operation_id: 'one-board', revision: seeded.revision, snapshot: withBoard });
  const base = store.accountRead(dev1);
  const puzzle = puzzleForRound('easy', board);
  const blanks = puzzle.clues.map((clue, index) => clue ? -1 : index).filter(index => index >= 0);
  assert.ok(blanks.length >= 2);
  const openRow = {
    game: 'sudoku', mode: 'practice', round_id: board.id, level: 'easy',
    started_at: env.clock(), started_shanghai_date: shanghaiDate(env.clock()), end_reason: null,
  };
  const fill = (index, value) => {
    const snap = structuredClone(base.snapshot);
    snap.protection.rounds.push({ ...openRow });
    editCell(snap.rounds.easy, index, value);
    return snap;
  };
  store.start(dev1, { round_id: 'ui-' + board.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play' });
  const aSnap = fill(blanks[0], puzzle.solution[blanks[0]]);
  const bSnap = fill(blanks[1], puzzle.solution[blanks[1]]);
  store.accountWrite(dev1, { operation_id: 'same-board-a', revision: base.revision, snapshot: aSnap });
  assert.throws(
    () => store.accountWrite(dev2, { operation_id: 'same-board-b', revision: base.revision, snapshot: bSnap }),
    { status: 409, message: 'save_conflict' },
  );
});

test('hosted atomicSudoku: concurrent open+digit on different boards both keep cells', async t => {
  const { editCell, newRound, puzzleForRound } = await import('../dist/progress.js');
  let now = start;
  const store = openStore(':memory:', () => now, { accountSync: true, atomicSudoku: true });
  t.after(() => store.close());
  await seedSynthetic(store, now, { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const [profile] = store.profiles(parent);
  store.consent(parent, profile.id, { enabled: true });
  const device = () => store.auth(store.accountSession(parent, profile.id).token, 'game');
  const dev1 = device(), dev2 = device();
  const boardA = newRound('easy', 0);
  const boardB = newRound('easy6', 0);
  const seeded = store.accountRead(dev1);
  const withBoards = structuredClone(seeded.snapshot);
  withBoards.rounds = { ...withBoards.rounds, easy: boardA, easy6: boardB };
  store.accountWrite(dev1, { operation_id: 'atomic-boards', revision: seeded.revision, snapshot: withBoards });
  const base = store.accountRead(dev1);
  assert.equal(store.start(dev1, {
    round_id: 'ui-' + boardA.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play',
  }).provisional, true);
  assert.equal(store.start(dev2, {
    round_id: 'ui-' + boardB.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play',
  }).provisional, true);
  const pack = (level, board, value) => {
    const snap = structuredClone(base.snapshot);
    snap.level = level;
    const puzzle = puzzleForRound(level, board);
    const blank = puzzle.clues.findIndex(clue => !clue);
    editCell(snap.rounds[level], blank, value);
    snap.protection.rounds.push({
      game: 'sudoku', mode: 'practice', round_id: board.id, level,
      started_at: now, started_shanghai_date: shanghaiDate(now), end_reason: null,
    });
    return { snap, blank, value };
  };
  const a = pack('easy', boardA, 7);
  const b = pack('easy6', boardB, 3);
  assert.equal(store.accountWrite(dev1, {
    operation_id: 'atomic-a', revision: base.revision, snapshot: a.snap,
  }).duplicate, false);
  assert.equal(store.accountWrite(dev2, {
    operation_id: 'atomic-b', revision: base.revision, snapshot: b.snap,
  }).duplicate, false);
  const merged = store.accountRead(dev1).snapshot;
  const liveA = merged.rounds.easy?.id === boardA.id ? merged.rounds.easy
    : (merged.queuedRounds?.easy ?? []).find(board => board.id === boardA.id);
  const liveB = merged.rounds.easy6?.id === boardB.id ? merged.rounds.easy6
    : (merged.queuedRounds?.easy6 ?? []).find(board => board.id === boardB.id);
  assert.equal(liveA.values[a.blank], 7);
  assert.equal(liveB.values[b.blank], 3);
});

test('dual device: opening then first-cell drafts keep digits after normalized open rows', async t => {
  const { editCell, newRound, puzzleForRound } = await import('../dist/progress.js');
  const env = await setup(t);
  const { store, dev1, dev2 } = env;
  insectRound(env, dev1, 'sudoku-digit-seed', 3).write('sudoku-digit-seed');
  const seeded = store.accountRead(dev1);
  const boardA = newRound('easy', 0);
  const boardB = newRound('easy6', 0);
  const withBoards = structuredClone(seeded.snapshot);
  withBoards.rounds = { ...withBoards.rounds, easy: boardA, easy6: boardB };
  store.accountWrite(dev1, { operation_id: 'digit-boards', revision: seeded.revision, snapshot: withBoards });
  const base = store.accountRead(dev1);
  const open = (snap, level, board, startedAt) => {
    snap.level = level;
    snap.protection.rounds.push({
      game: 'sudoku', mode: 'practice', round_id: board.id, level,
      started_at: startedAt, started_shanghai_date: shanghaiDate(env.clock()), end_reason: null,
    });
  };
  store.start(dev1, { round_id: 'ui-' + boardA.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play' });
  env.advance(1000);
  store.start(dev2, { round_id: 'ui-' + boardB.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play' });
  const aOpen = structuredClone(base.snapshot);
  const bOpen = structuredClone(base.snapshot);
  // Local open clocks differ from the reserved play round; the first write normalizes them.
  open(aOpen, 'easy', boardA, env.clock() + 5000);
  open(bOpen, 'easy6', boardB, env.clock() + 9000);
  store.accountWrite(dev1, { operation_id: 'digit-open-a', revision: base.revision, snapshot: aOpen });
  store.accountWrite(dev2, { operation_id: 'digit-open-b', revision: base.revision, snapshot: bOpen });
  const afterOpen = store.accountRead(dev1);
  assert.notEqual(
    afterOpen.snapshot.protection.rounds.find(row => row.round_id === boardA.id).started_at,
    aOpen.protection.rounds.find(row => row.round_id === boardA.id).started_at,
  );

  const fill = (openSnap, level, board, value) => {
    const snap = structuredClone(openSnap);
    const puzzle = puzzleForRound(level, board);
    const blank = puzzle.clues.findIndex(clue => !clue);
    editCell(snap.rounds[level], blank, value);
    snap.clockFloor = (snap.clockFloor ?? 0) + 1;
    return { snap, blank, value };
  };
  const aFill = fill(aOpen, 'easy', boardA, 7);
  const bFill = fill(bOpen, 'easy6', boardB, 3);
  // Real continuous path: digit drafts leave from the opening base revision / +1.
  assert.equal(store.accountWrite(dev1, {
    operation_id: 'digit-fill-a', revision: base.revision + 1, snapshot: aFill.snap,
  }).duplicate, false);
  assert.equal(store.accountWrite(dev2, {
    operation_id: 'digit-fill-b', revision: base.revision, snapshot: bFill.snap,
  }).duplicate, false);
  const merged = store.accountRead(dev1).snapshot;
  const liveA = merged.rounds.easy?.id === boardA.id ? merged.rounds.easy
    : (merged.queuedRounds?.easy ?? []).find(board => board.id === boardA.id);
  const liveB = merged.rounds.easy6?.id === boardB.id ? merged.rounds.easy6
    : (merged.queuedRounds?.easy6 ?? []).find(board => board.id === boardB.id);
  assert.equal(liveA.values[aFill.blank], 7);
  assert.equal(liveB.values[bFill.blank], 3);
  assert.ok(merged.protection.rounds.some(row => row.round_id === boardA.id && !row.end_reason));
  assert.ok(merged.protection.rounds.some(row => row.round_id === boardB.id && !row.end_reason));
});

test('dual device: open sudoku reservation without a kept board is refused', async t => {
  const env = await setup(t);
  const { store, dev1, dev2 } = env;
  insectRound(env, dev1, 'sudoku-orphan-seed', 3).write('sudoku-orphan-seed');
  const base = store.accountRead(dev1);
  const aSnap = structuredClone(base.snapshot);
  aSnap.clockFloor = (aSnap.clockFloor ?? 0) + 1;
  store.accountWrite(dev1, { operation_id: 'bump-a', revision: base.revision, snapshot: aSnap });
  const bSnap = structuredClone(base.snapshot);
  bSnap.protection.rounds.push({
    game: 'sudoku', mode: 'play', round_id: 'lib-easy-missing-board', level: 'easy',
    started_at: env.clock(), started_shanghai_date: shanghaiDate(env.clock()), end_reason: null,
  });
  assert.throws(
    () => store.accountWrite(dev2, { operation_id: 'orphan-open', revision: base.revision, snapshot: bSnap }),
    { status: 409, message: 'save_conflict' },
  );
});

test('egg replay settle is readable by candidate and by exact v24 normalize rules', () => {
  const at = start;
  const family = readFamily(null, true);
  startEggLevel(family, at, { roundId: 'egg-compat-a', length: 3 });
  family.egg.daily.bestPassed = 3;
  family.egg.daily.passedLengths = [3];
  family.egg.daily.cleared = [family.egg.daily.route.slice(0, 4)];
  family.egg.daily.presented = family.egg.daily.presented.slice(0, 1);
  family.egg.daily.phase = 'passed';
  settleEggDaily(family, at + 1000, 'manual_end');
  resetLocalStarts(family, 'egg-delivery', at + 2000, 'reset-compat');
  startEggLevel(family, at + 2200, { roundId: 'egg-compat-b', length: 3, replay: true });
  family.egg.daily.bestPassed = 4;
  family.egg.daily.passedLengths = [3, 4];
  family.egg.daily.cleared = [family.egg.daily.route.slice(0, 4), family.egg.daily.route.slice(0, 5)];
  family.egg.daily.presented = family.egg.daily.presented.slice(0, 2);
  family.egg.daily.phase = 'passed';
  settleEggDaily(family, at + 3000, 'manual_end');
  assert.equal(family.egg.daily, null);
  const raw = JSON.parse(serializeFamily(family));
  // Candidate
  assert.ok(readFamily(JSON.stringify(raw), false));
  // Exact v24 rule: settled daily must have outcomePoints === bestPassed; null daily passes.
  assert.equal(raw.egg.daily, null);
  assert.equal(raw.egg.last.points, raw.egg.last.bestPassed);
});


test('dual device: egg +3 and insect +3 with parent +5 both land (11, not 8)', async t => {
  const env = await setup(t);
  const { store, parent, profile, dev1, dev2 } = env;
  const { startEggLevel, settleEggDaily, syncEggPreview, walkEggStep } = await import('../dist/egg-delivery.js');
  const { previewDurationMs } = await import('../dist/library/egg-routes.js');
  const { exportPlaySave, localId } = await import('../dist/family.js');
  store.accountWrite(dev1, { operation_id: 'seed-both', revision: 0,
    snapshot: structuredClone(store.accountRead(dev1).snapshot) });
  const base = store.accountRead(dev1);
  const roundId = localId();
  store.start(dev1, { round_id: 'ui-' + roundId.replaceAll(':', '-'), game: 'egg-delivery', mode: 'play' });
  let famA = readFamily(JSON.stringify(base.snapshot), false);
  famA.protection.rounds.push({ game: 'egg-delivery', mode: 'play', round_id: roundId,
    started_shanghai_date: shanghaiDate(env.clock()), started_at: env.clock(), end_reason: null,
    plan: { mode: 'play', bank_version: 'egg-memory-1' } });
  for (let len = 3; len <= 3; len++) {
    const started = startEggLevel(famA, env.clock(), { roundId, length: len });
    env.advance(previewDurationMs(len));
    syncEggPreview(famA, env.clock());
    for (let i = 1; i < started.route.cells.length; i++) {
      walkEggStep(famA, started.route.cells[i], env.clock() + i * 200);
    }
    env.advance(1000);
  }
  settleEggDaily(famA, env.clock(), 'manual_end');
  const snapA = JSON.parse(exportPlaySave(famA, { includeOnline: true })).save;
  const offline = insectRound(env, dev2, 'cross-insect', 3);
  store.playCredit(parent, profile.id, { credit_id: 'cross-five', points: 5 });
  const aWrite = store.accountWrite(dev1, { operation_id: 'cross-egg', revision: base.revision, snapshot: snapA });
  assert.equal(aWrite.duplicate, false);
  const bWrite = store.accountWrite(dev2, {
    operation_id: 'cross-insect', revision: base.revision, snapshot: offline.snapshot,
  });
  assert.equal(bWrite.duplicate, false);
  const merged = store.accountRead(dev1);
  assert.equal(monthlyProgress(merged.snapshot.rewards, env.clock()).earned, 5 + 3 + 3);
  assert.equal(entries(merged.snapshot.rewards).filter(e => e.source === 'egg-delivery').length, 1);
  assert.equal(entries(merged.snapshot.rewards).filter(e => e.source === 'insect-light').length, 1);
  assert.equal(store.accountWrite(dev2, {
    operation_id: 'cross-insect', revision: base.revision, snapshot: offline.snapshot,
  }).duplicate, true);
});
