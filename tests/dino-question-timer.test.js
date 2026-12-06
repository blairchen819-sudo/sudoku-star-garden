import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DINO_QUESTION_SECONDS, DINO_REQUIRED_ANSWERS, allowance, completedQuestionCount, currentQuestion,
  dinoAction, dinoQuestionTimed, dinoRoundDuration, finishDino, settleExpired, solutions, startDino,
} from '../dist/dino.js';
import { readFamily, serializeFamily } from '../dist/family.js';
import { monthlyProgress } from '../dist/rewards.js';
import { DINO_TWO_BANK } from '../dist/library/dino-two.js';
import { DINO_THREE_BANK } from '../dist/library/dino-three.js';
import { DINO_EXTENDED_BANKS } from '../dist/library/dino-wide.js';

const at = Date.parse('2026-12-06T08:00:00Z');
const Q = DINO_QUESTION_SECONDS * 1000;
const fresh = () => readFamily(null, true);
const rolls = () => Array.from({ length: 400 }, (_, index) => index * 7 + 3);
const keyOf = values => [...values].sort((a, b) => a - b).join('+');

// Index sets for every distinct value combination on the current table.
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

function submit(game, selected, now, number = game.dino.run.questions.length, bag = rolls()) {
  const run = game.dino.run;
  currentQuestion(run).selected = [...selected];
  return dinoAction(game, { id: run.id, number, selected: selected.join(',') }, { type: 'submit' }, now, bag);
}

function clear(game, now) {
  const [first, second] = combos(game.dino.run);
  assert.equal(submit(game, first, now), null);
  assert.equal(submit(game, second, now), null);
}

const reload = game => readFamily(serializeFamily(game), false);

test('every normal-bank question has at least two distinct combinations', () => {
  for (const [count, bank] of [[2, DINO_TWO_BANK], [3, DINO_THREE_BANK],
    [2, DINO_EXTENDED_BANKS[2]], [3, DINO_EXTENDED_BANKS[3]]]) {
    for (const row of bank) assert.ok(solutions(row.cards, count).size >= DINO_REQUIRED_ANSWERS, row.id);
  }
});

test('normal rounds use a 20-second question clock and ignore the stored per-round seconds', () => {
  for (const [count, variant] of [[2, 'classic'], [3, 'classic'], [2, 'extended'], [3, 'extended']]) {
    const game = fresh();
    game.dino.settings.seconds = 600;
    assert.equal(startDino(game.dino, count, at, `dino:clock-${count}-${variant}`, rolls(), variant), null);
    const { run } = game.dino;
    assert.ok(dinoQuestionTimed(run));
    assert.equal(run.deadline, at + Q);
    assert.equal(run.limit, at + 10 * Q);
    assert.equal(dinoRoundDuration(run), 200_000);
    assert.equal(run.settings.seconds, 60);
  }
});

test('order swaps, same-number cards, wrong sums and one combination keep the same question', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:same-question', rolls());
  const { run } = game.dino;
  currentQuestion(run).cards = [1, 9, 9, 2, 8, 4];
  assert.equal(submit(game, [0, 1], at + 1000), null);
  assert.equal(run.feedback.kind, 'correct');
  assert.match(run.feedback.text, /再找一组/);
  assert.equal(submit(game, [1, 0], at + 2000), null);
  assert.equal(run.feedback.kind, 'repeat');
  assert.equal(submit(game, [0, 2], at + 2500), null);
  assert.equal(run.feedback.kind, 'repeat');
  assert.equal(submit(game, [3, 5], at + 3000), null);
  assert.equal(run.feedback.kind, 'wrong');
  assert.equal(run.questions.length, 1);
  assert.equal(completedQuestionCount(run), 0);
  assert.equal(run.score, 15);
  assert.equal(run.deadline, at + Q);
  assert.match(dinoAction(game, { id: run.id, number: 1, selected: '' }, { type: 'next' }, at + 3100), /自动进下一题/);
  assert.equal(submit(game, [3, 4], at + 4000), null);
  assert.equal(run.questions.length, 2);
  assert.equal(completedQuestionCount(run), 1);
});

test('the second distinct combination deals the next question with a fresh 20 seconds', () => {
  const game = fresh();
  startDino(game.dino, 3, at, 'dino:advance', rolls());
  const { run } = game.dino;
  clear(game, at + 7_000);
  assert.equal(run.questions.length, 2);
  assert.equal(completedQuestionCount(run), 1);
  assert.equal(currentQuestion(run).dealtAt, at + 7_000);
  assert.equal(run.deadline, at + 7_000 + Q);
  assert.match(run.feedback.text, /第 1 题找齐两组/);
  assert.match(dinoAction(game, { id: run.id, number: 1, selected: '' }, { type: 'pick', index: 0 }, at + 7_001),
    /题目已更新/);
});

test('a three-solution question passes on any two of its combinations', () => {
  let found = null;
  for (let seed = 0; seed < 400 && !found; seed += 1) {
    const candidate = fresh();
    startDino(candidate.dino, 3, at, `dino:three-${seed}`, Array.from({ length: 400 }, (_, i) => seed * 31 + i));
    if (combos(candidate.dino.run).length === 3) found = candidate;
  }
  assert.ok(found, 'expected a dealt three-solution table');
  const [, second, third] = combos(found.dino.run);
  assert.equal(submit(found, third, at + 100), null);
  assert.equal(submit(found, second, at + 200), null);
  assert.equal(found.dino.run.questions.length, 2);
});

test('submissions are judged at confirm time: before the deadline passes, at the deadline times out', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:edge', rolls());
  const [first, second] = combos(game.dino.run);
  assert.equal(submit(game, first, at + Q - 2), null);
  assert.equal(submit(game, second, at + Q - 1), null);
  assert.equal(game.dino.run.questions.length, 2);
  const deadline = game.dino.run.deadline;
  assert.equal(deadline, at + Q - 1 + Q);
  const [late] = combos(game.dino.run);
  assert.match(submit(game, late, deadline), /20 秒到了.*未完成/);
  assert.equal(game.dino.run, null);
  assert.deepEqual([game.dino.last.reason, game.dino.last.at, game.dino.last.issued, game.dino.last.completed],
    ['time', deadline, 2, 1]);
  assert.equal(game.dino.last.questionMs, Q);
});

test('a timeout late in the round keeps the daily slots, points and cards unchanged', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:late-timeout', rolls());
  for (let step = 0; step < 9; step += 1) clear(game, at + step * 3000);
  assert.equal(completedQuestionCount(game.dino.run), 9);
  const deadline = game.dino.run.deadline;
  assert.equal(settleExpired(game, deadline - 1), false);
  assert.equal(settleExpired(game, deadline), true);
  assert.equal(game.dino.last.reason, 'time');
  assert.equal(game.dino.last.completed, 9);
  assert.equal(game.dino.last.credited, false);
  assert.equal(game.dino.last.draw, null);
  assert.equal(allowance(game.dino, deadline).completes, 3);
  assert.equal(monthlyProgress(game.rewards, deadline).earned, 0);
  assert.deepEqual(game.dino.album.counts, {});
  assert.equal(finishDino(game, deadline + 5, 'time'), false);
  assert.equal(startDino(game.dino, 2, deadline + 10, 'dino:retry', rolls()), null);
});

test('reload keeps the same question deadline and two-answer progress', () => {
  let game = fresh();
  startDino(game.dino, 2, at, 'dino:reload', rolls());
  clear(game, at + 4000);
  clear(game, at + 9000);
  const [first] = combos(game.dino.run);
  assert.equal(submit(game, first, at + 10_000), null);
  const before = structuredClone(game.dino.run);
  game = reload(game);
  const { run } = game.dino;
  assert.equal(run.deadline, before.deadline);
  assert.equal(run.deadline, at + 9000 + Q);
  assert.equal(run.questions.length, 3);
  assert.equal(completedQuestionCount(run), 2);
  assert.deepEqual(currentQuestion(run).answers, currentQuestion(before).answers);
  game = reload(reload(game));
  assert.equal(completedQuestionCount(game.dino.run), 2);
  const second = combos(game.dino.run).find(indexes =>
    !currentQuestion(game.dino.run).answers.includes(keyOf(indexes.map(index => currentQuestion(game.dino.run).cards[index]))));
  assert.equal(submit(game, second, at + 11_000), null);
  assert.equal(completedQuestionCount(game.dino.run), 3);
  assert.equal(game.dino.run.deadline, at + 11_000 + Q);
});

test('ten cleared questions settle once with the existing completion ledger', () => {
  let game = fresh();
  startDino(game.dino, 2, at, 'dino:full', rolls());
  for (let step = 0; step < 10; step += 1) {
    if (step === 5) game = reload(game);
    clear(game, at + step * 1000 + 500);
  }
  const { last } = game.dino;
  assert.equal(game.dino.run, null);
  assert.deepEqual([last.reason, last.completed, last.issued, last.credited], ['completed', 10, 10, true]);
  assert.equal(last.base, 200);
  assert.equal(last.score, last.base + last.bonus);
  assert.equal(monthlyProgress(game.rewards, last.at).earned, last.score);
  assert.equal(allowance(game.dino, last.at).completes, 2);
  const cards = structuredClone(game.dino.album);
  game.dino.run = { ...structuredClone(last), id: 'dino:full', questions: [], settings: { seconds: 60 } };
  assert.equal(finishDino(game, last.at + 10, 'completed'), false);
  assert.deepEqual(game.dino.album, cards);
  assert.equal(monthlyProgress(game.rewards, last.at).earned, last.score);
});

test('a stale tab cannot carry an old question input into the next question', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:tabs', rolls());
  const stale = structuredClone(game.dino.run);
  clear(game, at + 2000);
  const [first] = combos({ ...stale, questions: stale.questions });
  const answer = { id: stale.id, number: 1, selected: first.join(',') };
  assert.match(dinoAction(game, answer, { type: 'submit' }, at + 2100), /题目已更新/);
  assert.equal(currentQuestion(game.dino.run).answers.length, 0);
});

test('a round started before the update finishes under its original whole-round rule', () => {
  const game = fresh();
  game.dino.usage = { day: '2026-12-06', questions: 1, starts: 1, completes: 0 };
  game.dino.run = {
    id: 'dino:legacy', count: 2, variant: 'classic', settings: { seconds: 300, questions: 10, dailyQuestions: 30, dailyStarts: 3 },
    deadline: at + 300_000, questions: [], score: 0, base: 0, bonus: 0, feedback: null,
  };
  game.dino.run.questions.push({ puzzleId: 'p', cards: [1, 9, 2, 8, 3, 6], dealtAt: at, selected: [], answers: [] });
  const migrated = reload(game);
  const { run } = migrated.dino;
  assert.equal(dinoQuestionTimed(run), false);
  assert.equal(run.deadline, at + 300_000);
  const bag = rolls();
  for (let step = 0; step < 10; step += 1) {
    const [first] = combos(migrated.dino.run);
    assert.equal(submit(migrated, first, at + 25_000 + step * 25_000, step + 1, bag), null);
    if (step < 9) {
      assert.equal(migrated.dino.run.questions.length, step + 1);
      assert.equal(dinoAction(migrated, { id: 'dino:legacy', number: step + 1, selected: '' }, { type: 'next' },
        at + 25_001 + step * 25_000, bag), null);
    }
  }
  assert.equal(migrated.dino.last.reason, 'completed');
  assert.equal(migrated.dino.last.credited, true);
  assert.equal(allowance(migrated.dino, at + 300_000).completes, 2);
  assert.equal(finishDino(migrated, at + 300_001, 'completed'), false);
});

test('observation keeps 60 seconds, four questions, one answer each and zero points', () => {
  const game = fresh();
  assert.equal(startDino(game.dino, 2, at, 'dino:observe', [], 'observation'), null);
  const { run } = game.dino;
  assert.equal(dinoQuestionTimed(run), false);
  assert.equal(run.deadline, at + 60_000);
  for (let step = 0; step < 4; step += 1) {
    const [first] = combos(game.dino.run);
    assert.equal(submit(game, first, at + step * 100), null);
    if (step < 3) {
      assert.equal(game.dino.run.deadline, at + 60_000);
      assert.equal(dinoAction(game, { id: run.id, number: step + 1, selected: '' }, { type: 'next' }, at + step * 100 + 1), null);
    }
  }
  assert.deepEqual([game.dino.last.completed, game.dino.last.score, game.dino.last.credited], [4, 0, false]);
});
