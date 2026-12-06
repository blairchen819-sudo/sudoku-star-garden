import assert from 'node:assert/strict';
import test from 'node:test';
import { allowance, currentQuestion, dinoAction, settleExpired, solutions, speedBonus, startDino } from '../dist/dino.js';
import { beginPinAttempt, createFamilyClock, readFamily, verifyPinAttempt } from '../dist/family.js';
import { monthlyProgress } from '../dist/rewards.js';

const at = Date.parse('2026-12-31T15:59:55Z');
const fresh = () => readFamily(null, true);

function pairIndexes(cards) {
  const pairs = [];
  for (let left = 0; left < cards.length; left += 1) {
    for (let right = left + 1; right < cards.length; right += 1) {
      if (cards[left] + cards[right] === 10) pairs.push([left, right]);
    }
  }
  return pairs;
}

test('both banks have real multi-answer questions and every deal is solvable', () => {
  for (const count of [2, 3]) {
    let multi = 0;
    for (let sample = 0; sample < 12; sample += 1) {
      const game = fresh();
      const rolls = Array.from({ length: 40 }, (_, index) => sample * 17 + index * 3);
      startDino(game.dino, count, at, `dino:bank:${count}:${sample}`, rolls);
      const { cards } = currentQuestion(game.dino.run);
      const answers = solutions(cards, count);
      assert.equal(cards.length, 6);
      assert.ok(answers.size >= 2);
      if (answers.size > 1) multi += 1;
    }
    assert.ok(multi >= 2);
  }
});

test('speed decreases by full two-second steps and is clamped at zero', () => {
  assert.deepEqual([0, 1999, 2000, 4000, 6000, 8000, 9999, 10_000, 60_000].map(speedBonus),
    [5, 5, 4, 3, 2, 1, 1, 0, 0]);
});

test('expiry beats queued submit and records the absolute Shanghai day/month only once', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:deadline', [0, 0, 1, 2, 3, 4, 5]);
  const { run } = game.dino;
  const question = currentQuestion(run);
  const pairs = pairIndexes(question.cards);
  assert.ok(pairs.length >= 2);
  const answer = (selected, time, rolls) => {
    question.selected = selected;
    return dinoAction(game, { id: run.id, number: 1, selected: selected.join(',') }, { type: 'submit' }, time, rolls);
  };
  assert.equal(answer(pairs[0], at + 800), null);
  assert.equal(run.score, 15);
  // Timeout is incomplete: session score is kept for feedback only; no ledger credit.
  assert.equal(allowance(game.dino, at + 800).completes, 3);
  assert.equal(run.deadline, at + 20_000);
  assert.match(answer(pairs[1], run.deadline, [0]), /20 秒到了.*未完成/);
  assert.equal(game.dino.run, null);
  assert.equal(game.dino.last.at, run.deadline);
  assert.equal(game.dino.last.draw, null);
  assert.equal(game.dino.last.reason, 'time');
  assert.equal(game.dino.last.credited, false);
  assert.equal(game.dino.last.score, 15);
  assert.equal(monthlyProgress(game.rewards, at).earned, 0);
  assert.equal(monthlyProgress(game.rewards, run.deadline).earned, 0);
  assert.equal(settleExpired(game, run.deadline + 8000), false);
  assert.equal(Object.values(game.rewards.months).flatMap(month => month.completions).length, 0);
  assert.equal(allowance(game.dino, run.deadline).completes, 3);
});

test('a rollback is recognized within the document and across a reload', () => {
  let wall = at;
  let monotonic = 0;
  const makeClock = () => createFamilyClock(() => wall, () => monotonic);
  const old = makeClock();
  wall += 3000;
  monotonic += 3000;
  const observed = old(0, 0);
  wall -= 2;
  monotonic += 2;
  assert.equal(old(observed.now, observed.wall).rollback, true);
  const reloaded = makeClock()(observed.now, observed.wall);
  assert.equal(reloaded.rollback, true);
  assert.ok(reloaded.now >= observed.now);
});

test('PIN attempts are reserved across callers, delayed after repeated errors and reset only on success', () => {
  const { parent } = fresh();
  // Derived-value stand-ins exercise throttling with no plaintext credential.
  parent.pin = { digest: 'a'.repeat(64) };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const now = at + attempt * 1500;
    assert.equal(beginPinAttempt(parent, attempt + 1, now), null);
    assert.match(beginPinAttempt(parent, 100, now), /太快/);
    assert.match(verifyPinAttempt(parent, attempt + 1, 'b'.repeat(64)), /不正确/);
  }
  assert.match(beginPinAttempt(parent, 6, parent.retryAt - 1), /太快/);
  assert.equal(beginPinAttempt(parent, 6, parent.retryAt), null);
  assert.equal(verifyPinAttempt(parent, 6, parent.pin.digest), null);
  assert.equal(parent.retryAt, 0);
  assert.equal(parent.failures, 0);
});

test('the second distinct combination on the tenth question settles the round and draws once', () => {
  const game = fresh();
  const rolls = Array.from({ length: 400 }, (_, index) => index * 3 + 1);
  assert.equal(startDino(game.dino, 2, at, 'dino:complete', rolls), null);
  for (let step = 0; step < 10; step += 1) {
    const run = game.dino.run;
    assert.ok(run);
    const question = currentQuestion(run);
    const [first, second] = pairIndexes(question.cards)
      .filter((pair, index, all) => all.findIndex(other =>
        Math.min(question.cards[other[0]], question.cards[other[1]]) === Math.min(question.cards[pair[0]], question.cards[pair[1]])) === index);
    for (const selected of [first, second]) {
      question.selected = selected;
      assert.equal(dinoAction(game, {
        id: 'dino:complete', number: step + 1, selected: selected.join(','),
      }, { type: 'submit' }, at + step * 20, rolls), null);
    }
    if (step < 9) assert.equal(game.dino.run.questions.length, step + 2);
  }
  assert.equal(game.dino.run, null);
  assert.equal(game.dino.last.reason, 'completed');
  assert.equal(game.dino.last.completed, 10);
  assert.equal(game.dino.last.base, 200);
  assert.equal(game.dino.last.score, 300);
  assert.equal(monthlyProgress(game.rewards, at).available, game.dino.last.score);
  assert.ok(game.dino.last.draw?.id);
  assert.equal(allowance(game.dino, at).completes, 2);
});
