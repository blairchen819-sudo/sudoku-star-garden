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
  assert.equal(allowance(game.dino, at + 4999).questions, 14);
  assert.equal(allowance(game.dino, at + 5000).questions, 15);
  assert.match(answer(pairs[1], run.deadline, [0]), /时间到.*0 分/);
  assert.equal(game.dino.run, null);
  assert.equal(game.dino.last.at, run.deadline);
  assert.equal(monthlyProgress(game.rewards, at).earned, 0);
  assert.equal(monthlyProgress(game.rewards, run.deadline).earned, 15);
  assert.equal(settleExpired(game, run.deadline + 8000), false);
  assert.equal(Object.values(game.rewards.months).flatMap(month => month.completions).length, 1);
  assert.ok(game.dino.last.draw?.id);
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

test('finding every answer on the final question automatically settles the whole round', () => {
  const game = fresh();
  game.dino.settings.questions = 1;
  startDino(game.dino, 2, at, 'dino:complete', [0, 0, 1, 2, 3, 4, 5]);
  const question = currentQuestion(game.dino.run);
  const unique = new Map();
  for (const selected of pairIndexes(question.cards)) {
    const key = selected.map(index => question.cards[index]).sort((a, b) => a - b).join('+');
    if (!unique.has(key)) unique.set(key, selected);
  }
  assert.ok(unique.size >= 2);
  for (const selected of unique.values()) {
    if (!game.dino.run) break;
    currentQuestion(game.dino.run).selected = selected;
    assert.equal(dinoAction(game, { id: 'dino:complete', number: 1, selected: selected.join(',') },
      { type: 'submit' }, at, [0]), null);
  }
  assert.equal(game.dino.run, null);
  assert.equal(game.dino.last.reason, 'completed');
  assert.ok(game.dino.last.score >= 20);
  assert.equal(monthlyProgress(game.rewards, at).available, game.dino.last.score);
  assert.ok(game.dino.last.draw?.id);
});
