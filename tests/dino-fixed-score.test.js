import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DINO_QUESTION_SECONDS, DINO_ROUND_POINTS, allowance, currentQuestion, dinoAction, dinoRoundDuration,
  finishDino, settleExpired, startDino,
} from '../dist/dino.js';
import { readFamily, serializeFamily } from '../dist/family.js';
import { monthlyProgress, recordCompletion } from '../dist/rewards.js';
import { applyDraw, collectedCount } from '../dist/dino-album.js';
import { openStore } from '../private/store.js';
import { seedSynthetic, roles } from '../private/seed.js';

const at = Date.parse('2026-12-06T08:00:00Z');
const Q = DINO_QUESTION_SECONDS * 1000;
const fresh = () => readFamily(null, true);
const rolls = () => Array.from({ length: 400 }, (_, index) => index * 7 + 3);
const keyOf = values => [...values].sort((a, b) => a - b).join('+');
const reload = game => readFamily(serializeFamily(game), false);
const earned = (game, now) => monthlyProgress(game.rewards, now).earned;
const completions = game => Object.values(game.rewards.months).flatMap(month => month.completions);
const draws = game => Object.keys(game.dino.album.draws).length;

function combos(run) {
  const { cards } = currentQuestion(run);
  const found = new Map();
  (function walk(start, picked) {
    if (picked.length === run.count) {
      const values = picked.map(index => cards[index]);
      if (values.reduce((sum, value) => sum + value, 0) === 10 && !found.has(keyOf(values))) {
        found.set(keyOf(values), picked);
      }
      return;
    }
    for (let index = start; index < cards.length; index += 1) walk(index + 1, [...picked, index]);
  })(0, []);
  return [...found.values()];
}

function submit(game, selected, now) {
  const run = game.dino.run;
  currentQuestion(run).selected = [...selected];
  return dinoAction(game, { id: run.id, number: run.questions.length, selected: selected.join(',') },
    { type: 'submit' }, now, rolls());
}

// Answers question `step` (0-based) at `offset` ms after it was dealt.
function clearAt(game, offset) {
  const question = currentQuestion(game.dino.run);
  const [first, second] = combos(game.dino.run);
  assert.equal(submit(game, first, question.dealtAt + offset - 1), null);
  assert.equal(submit(game, second, question.dealtAt + offset), null);
}

for (const variant of ['classic', 'extended']) for (const count of [2, 3]) {
  for (const [pace, offset] of [['fast', 400], ['slow', Q - 1]]) {
    test(`${variant} ${count}-card ${pace} round: nothing before the 10th question, then exactly 5 points, one card and one slot`, () => {
      const game = fresh();
      assert.equal(startDino(game.dino, count, at, `dino:fixed-${count}-${pace}`, rolls(), variant), null);
      for (let step = 0; step < 9; step += 1) clearAt(game, offset);
      const run = game.dino.run;
      assert.equal(run.questions.length, 10);
      assert.equal(run.score, 0);
      const ninth = run.questions[8].dealtAt + offset;
      assert.equal(earned(game, ninth), 0);
      assert.equal(draws(game), 0);
      assert.equal(allowance(game.dino, ninth).completes, 3);

      const question = currentQuestion(run);
      const [first, second] = combos(run);
      assert.equal(submit(game, first, question.dealtAt + offset - 1), null);
      assert.equal(earned(game, question.dealtAt + offset), 0);
      assert.equal(submit(game, second, question.dealtAt + offset), null);
      const { last } = game.dino;
      assert.equal(game.dino.run, null);
      assert.deepEqual([last.reason, last.completed, last.credited], ['completed', 10, true]);
      assert.deepEqual([last.score, last.base, last.bonus], [DINO_ROUND_POINTS, 5, 0]);
      assert.equal(earned(game, last.at), 5);
      assert.deepEqual(completions(game).map(entry => [entry.roundId, entry.points, entry.source]),
        [[`dino:fixed-${count}-${pace}`, 5, 'dino']]);
      assert.equal(draws(game), 1);
      assert.equal(collectedCount(game.dino.album), 1);
      assert.equal(allowance(game.dino, last.at).completes, 2);
    });
  }
}

test('wrong sums, reordered and same-number repeats never add points or advance', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:fixed-wrong', rolls());
  const run = game.dino.run;
  currentQuestion(run).cards = [1, 9, 9, 2, 8, 4];
  assert.equal(submit(game, [0, 1], at + 1000), null);
  for (const [selected, kind] of [[[1, 0], 'repeat'], [[0, 2], 'repeat'], [[3, 5], 'wrong']]) {
    assert.equal(submit(game, selected, at + 2000), null);
    assert.equal(run.feedback.kind, kind);
    assert.doesNotMatch(run.feedback.text, /分/);
  }
  assert.equal(run.questions.length, 1);
  assert.equal(run.score, 0);
  assert.equal(earned(game, at + 2000), 0);
});

test('a 20-second timeout scores 0, draws nothing, keeps the slot and allows an immediate restart', () => {
  const game = fresh();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const start = at + attempt * 60_000;
    assert.equal(startDino(game.dino, 2, start, `dino:fixed-timeout-${attempt}`, rolls()), null);
    clearAt(game, 3000);
    assert.equal(submit(game, combos(game.dino.run)[0], game.dino.run.deadline - 1), null);
    assert.equal(settleExpired(game, game.dino.run.deadline), true);
    assert.deepEqual([game.dino.last.reason, game.dino.last.score, game.dino.last.credited, game.dino.last.draw],
      ['time', 0, false, null]);
    assert.equal(allowance(game.dino, start + Q * 3).completes, 3);
  }
  assert.equal(earned(game, at), 0);
  assert.equal(draws(game), 0);
  assert.equal(completions(game).length, 0);
  assert.equal(startDino(game.dino, 2, at + 300_000, 'dino:fixed-after-timeouts', rolls()), null);
});

test('observation and early end never credit', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:fixed-ended', rolls());
  clearAt(game, 500);
  assert.equal(finishDino(game, at + 5000, 'ended'), true);
  assert.deepEqual([game.dino.last.score, game.dino.last.credited], [0, false]);
  startDino(game.dino, 2, at + 10_000, 'dino:fixed-observe', rolls(), 'observation');
  assert.equal(game.dino.run.variant, 'observation');
  assert.equal(finishDino(game, at + 11_000, 'completed'), true);
  assert.deepEqual([game.dino.last.score, game.dino.last.credited, game.dino.last.draw], [0, false, null]);
  assert.equal(earned(game, at + 11_000), 0);
});

test('a round resumed from the speed-scoring build settles once at 5 points', () => {
  let game = fresh();
  startDino(game.dino, 2, at, 'dino:fixed-resumed', rolls());
  for (let step = 0; step < 6; step += 1) clearAt(game, 900);
  // What the previous build had accrued on the same run: 12 answers at 10 + speed.
  Object.assign(game.dino.run, { score: 165, base: 120, bonus: 45 });
  game = reload(game);
  assert.equal(game.dino.run.score, 165);
  for (let step = 6; step < 10; step += 1) clearAt(game, 900);
  assert.deepEqual([game.dino.last.score, game.dino.last.base, game.dino.last.bonus], [5, 5, 0]);
  assert.equal(earned(game, game.dino.last.at), 5);
  const settled = structuredClone(game);
  game.dino.run = { ...structuredClone(game.dino.last), questions: [], settings: { seconds: 60 } };
  assert.equal(finishDino(game, game.dino.last.at + 10, 'completed'), false);
  assert.deepEqual(game.rewards, settled.rewards);
  assert.deepEqual(game.dino.album, settled.dino.album);
});

test('a completion already booked by an older tab is not booked, drawn or counted again', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:fixed-old-tab', rolls());
  for (let step = 0; step < 9; step += 1) clearAt(game, 900);
  recordCompletion(game.rewards, 'dino:fixed-old-tab', 250, at + 9000, 'dino');
  clearAt(game, 900);
  assert.deepEqual(completions(game).map(entry => entry.points), [250]);
  assert.deepEqual([game.dino.last.reason, game.dino.last.credited, game.dino.last.score, game.dino.last.draw],
    ['completed', false, 250, null]);
  assert.equal(draws(game), 0);
  assert.equal(allowance(game.dino, game.dino.last.at).completes, 3);
});

test('a settlement call before every question is cleared ends the round without credit', () => {
  const game = fresh();
  startDino(game.dino, 3, at, 'dino:fixed-early-call', rolls());
  for (let step = 0; step < 9; step += 1) clearAt(game, 900);
  const before = game.dino.run.questions[8].dealtAt + 1000;
  assert.equal(finishDino(game, before, 'completed', rolls()), true);
  assert.deepEqual([game.dino.last.reason, game.dino.last.completed, game.dino.last.score, game.dino.last.credited,
    game.dino.last.draw], ['ended', 9, 0, false, null]);
  assert.equal(earned(game, before), 0);
  assert.equal(draws(game), 0);
  assert.equal(allowance(game.dino, before).completes, 3);
});

// Family account: the server is the source of record for the shared ledger.
async function accountRound(t, id) {
  const first = Date.parse('2026-12-05T15:59:50Z');
  const store = openStore(':memory:', () => first, { accountSync: true });
  t.after(() => store.close());
  await seedSynthetic(store, first, { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  const [a, b] = Array.from({ length: 2 }, () => store.auth(store.accountSession(parent, profile).token, 'game'));
  const family = readFamily(null, true);
  startDino(family.dino, 2, first, id, rolls());
  const { deadline_utc } = store.start(a, {
    round_id: 'ui-' + id, game: 'dino-ten', mode: 'play', duration_ms: dinoRoundDuration(family.dino.run),
  });
  family.protection.rounds.push({ game: 'dino-ten', mode: 'play', round_id: id,
    started_shanghai_date: '2026-12-05', deadline: Date.parse(deadline_utc), end_reason: null });
  store.accountWrite(a, { operation_id: 'start-' + id, revision: 0, snapshot: family });
  const shared = store.accountRead(b);
  const game = readFamily(JSON.stringify(shared.snapshot), false);
  const play = step => {
    const question = currentQuestion(game.dino.run);
    const [x, y] = combos(game.dino.run);
    for (const selected of [x, y]) {
      question.selected = [...selected];
      assert.equal(dinoAction(game, { id, number: step + 1, selected: selected.join(',') }, { type: 'submit' }, first), null);
    }
  };
  return { store, a, b, first, shared, game, play };
}

test('family server books 5 once; a speed-scored settlement from an unrefreshed page is refused', async t => {
  const { store, a, b, first, shared, game, play } = await accountRound(t, 'synthetic-dino-fixed');
  for (let step = 0; step < 10; step += 1) play(step);
  game.protection.rounds[0].end_reason = 'completed';

  const forged = structuredClone(game);
  const [entry] = Object.values(forged.rewards.months).flatMap(month => month.completions);
  Object.assign(entry, { points: 280 });
  Object.assign(forged.dino.last, { score: 280, base: 200, bonus: 80 });
  assert.throws(() => store.accountWrite(b, { operation_id: 'old-rule', revision: shared.revision, snapshot: forged }),
    { status: 409, message: 'invalid_settlement' });
  let saved = store.accountRead(a);
  assert.equal(saved.revision, shared.revision);
  assert.equal(monthlyProgress(saved.snapshot.rewards, first).earned, 0);
  assert.equal(collectedCount(saved.snapshot.dino.album), 0);

  const body = { operation_id: 'new-rule', revision: shared.revision, snapshot: game };
  assert.equal(store.accountWrite(b, body).duplicate, false);
  assert.equal(store.accountWrite(a, body).duplicate, true);
  assert.equal(store.accountWrite(b, body).duplicate, true);
  saved = store.accountRead(a);
  assert.equal(monthlyProgress(saved.snapshot.rewards, first).earned, 5);
  assert.equal(collectedCount(saved.snapshot.dino.album), 1);
  assert.equal(saved.snapshot.protection.rounds.filter(row => row.end_reason === 'completed').length, 1);

  // A reloaded page re-sending the settled save under a fresh operation books nothing new.
  const resent = store.accountWrite(a, { operation_id: 'reload-resend', revision: saved.revision, snapshot: saved.snapshot });
  assert.equal(resent.duplicate, false);
  const doubled = structuredClone(saved.snapshot);
  const month = Object.values(doubled.rewards.months).find(record => record.completions.length);
  month.completions.push({ ...month.completions[0], id: 'earn:synthetic-dino-fixed:again' });
  assert.throws(() => store.accountWrite(b, { operation_id: 'double-book', revision: resent.revision, snapshot: doubled }),
    { status: 409, message: 'duplicate_ledger_entry' });
  saved = store.accountRead(a);
  assert.equal(monthlyProgress(saved.snapshot.rewards, first).earned, 5);
  assert.equal(collectedCount(saved.snapshot.dino.album), 1);
});

// What the family server keeps after a refused write: nothing booked, drawn or spent.
function unchanged(store, session, shared, first, quota) {
  const saved = store.accountRead(session);
  assert.equal(saved.revision, shared.revision);
  assert.equal(monthlyProgress(saved.snapshot.rewards, first).earned, 0);
  assert.equal(collectedCount(saved.snapshot.dino.album), 0);
  assert.equal(saved.snapshot.protection.rounds.filter(row => row.end_reason === 'completed').length, 0);
  assert.equal(saved.snapshot.dino.last, shared.snapshot.dino.last);
  assert.deepEqual(store.gameLimits(session).games['dino-ten'].remaining, quota);
}

test('family server refuses a settlement that is not one whole round with its own card', async t => {
  const { store, b, first, shared, game } = await accountRound(t, 'synthetic-dino-forged');
  const quota = store.gameLimits(b).games['dino-ten'].remaining;
  // A hand-made settlement with a correctly drawn card, a 5-point entry and a completed protection row.
  const forged = structuredClone(game);
  recordCompletion(forged.rewards, 'synthetic-dino-forged', 5, first, 'dino');
  const { album, draw } = applyDraw(forged.dino.album, 'synthetic-dino-forged', 2, rolls());
  forged.dino.album = album;
  forged.dino.last = { id: 'synthetic-dino-forged', score: 5, base: 5, bonus: 0, issued: 10, completed: 10, at: first,
    reason: 'completed', feedback: null, count: 2, credited: true, variant: 'classic',
    draw: { id: draw.id, first: draw.first, count: draw.count, pool: draw.pool } };
  forged.dino.run = null;
  forged.protection.rounds[0].end_reason = 'completed';
  const noLedger = structuredClone(forged);
  noLedger.rewards = structuredClone(game.rewards);
  const cases = [
    [{ issued: 1, reason: 'ended' }, 'invalid_dino_draw'],
    [{ issued: 1 }, 'invalid_settlement'],
    [{ completed: 9 }, 'invalid_dino_draw'],
    [{ variant: 'observation' }, 'invalid_dino_draw'],
    [{ score: 280, base: 200, bonus: 80 }, 'invalid_settlement'],
    [{ credited: false }, 'invalid_settlement'],
  ];
  for (const [index, [change, message]] of cases.entries()) {
    const attempt = structuredClone(forged);
    Object.assign(attempt.dino.last, change);
    assert.throws(() => store.accountWrite(b, { operation_id: 'forged-' + index, revision: shared.revision,
      snapshot: attempt }), { status: 409, message }, JSON.stringify(change));
    unchanged(store, b, shared, first, quota);
  }
  assert.throws(() => store.accountWrite(b, { operation_id: 'forged-no-ledger', revision: shared.revision,
    snapshot: noLedger }), { status: 409, message: 'invalid_dino_draw' });
  unchanged(store, b, shared, first, quota);
});

test('family server refuses 5 points before the tenth question and accepts a resumed older round at 5', async t => {
  const { store, b, first, shared, game, play } = await accountRound(t, 'synthetic-dino-resumed');
  const quota = store.gameLimits(b).games['dino-ten'].remaining;
  for (let step = 0; step < 9; step += 1) play(step);
  // An older page that settles after nine questions books a completion the round never reached.
  const early = structuredClone(game);
  finishDino(early, first, 'completed');
  assert.deepEqual([early.dino.last.reason, early.dino.last.completed, early.dino.last.credited], ['ended', 9, false]);
  recordCompletion(early.rewards, early.dino.last.id, 5, first, 'dino');
  Object.assign(early.dino.last, { reason: 'completed', score: 5, base: 5, credited: true });
  early.protection.rounds[0].end_reason = 'completed';
  assert.throws(() => store.accountWrite(b, { operation_id: 'early', revision: shared.revision, snapshot: early }),
    { status: 409, message: 'invalid_settlement' });
  unchanged(store, b, shared, first, quota);

  Object.assign(game.dino.run, { score: 230, base: 180, bonus: 50 });
  play(9);
  game.protection.rounds[0].end_reason = 'completed';
  assert.equal(store.accountWrite(b, { operation_id: 'resumed', revision: shared.revision, snapshot: game }).duplicate, false);
  assert.equal(monthlyProgress(store.accountRead(b).snapshot.rewards, first).earned, 5);
});
