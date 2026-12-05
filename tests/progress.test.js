import test from 'node:test';
import assert from 'node:assert/strict';
import { LEVELS, puzzleFor } from '../dist/puzzles.js';
import { newGame, newRound, readSave, editCell, undoEdit, awardCompletion } from '../dist/progress.js';
import { monthlyProgress, monthKey, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';

function legacyRounds() {
  const game = newGame();
  for (const level of Object.keys(LEVELS)) game.rounds[level] = newRound(level);
  return game;
}

test('every difficulty awards exact points once across save and reload', () => {
  for (const [level, { points }] of Object.entries(LEVELS)) {
    for (const hints of [0, 1, 2]) {
      let game = legacyRounds();
      let round = game.rounds[level];
      const { solution } = puzzleFor(level);
      assert.equal(awardCompletion(game, level, solution), false);
      round.hints = hints;
      round.values = [...solution];
      assert.equal(awardCompletion(game, level, solution), true);
      const expected = points - 3 * hints;
      assert.equal(game.score, expected);
      assert.equal(game.wins, 1);
      assert.ok(round.unlocked.includes('第一颗星'));
      assert.equal(round.unlocked.includes('小小观星家'), ['hard', 'hard6'].includes(level));

      game = readSave(JSON.stringify(game));
      round = game.rounds[level];
      assert.equal(awardCompletion(game, level, solution), false);
      assert.equal(editCell(round, 0, 0), false);
      assert.equal(undoEdit(round), null);
      game.rounds[level] = newRound(level, 1);
      assert.notEqual(game.rounds[level].id, round.id);
      assert.equal(game.score, expected);
    }
  }
});

const before = Date.parse('2026-12-31T15:59:59.999Z');
const after = before + 1;

test('Beijing month rollover records completion at solve time and preserves both months', () => {
  assert.equal(monthKey(before), '2026-12');
  assert.equal(monthKey(after), '2027-01');
  const game = legacyRounds();
  const { solution } = puzzleFor('easy6');
  game.rounds.easy6.values = [...solution];
  assert.equal(awardCompletion(game, 'easy6', solution, before), true);
  assert.equal(awardCompletion(game, 'easy6', solution, after), false);
  const next = puzzleFor('easy6', 1);
  game.rounds.easy6 = newRound('easy6', 1);
  game.rounds.easy6.values = [...next.solution];
  game.rounds.easy6.hints = 1;
  assert.equal(awardCompletion(game, 'easy6', next.solution, after), true);
  const restored = readSave(JSON.stringify(game));
  assert.equal(monthlyProgress(restored.rewards, before).earned, 20);
  assert.equal(monthlyProgress(restored.rewards, after).earned, 17);
  assert.equal(restored.score, 37);
});

test('v1 upgrade preserves in-progress rounds, old awarded rounds, totals, and badges only as history', () => {
  const legacy = { version: 1, level: 'hard', score: 120, wins: 5, hardWins: 1,
    rounds: Object.fromEntries(['warmup', 'easy', 'medium', 'hard'].map(level => [level, newRound(level, 5)])) };
  const { clues, solution } = puzzleFor('warmup', 5);
  editCell(legacy.rounds.warmup, clues.indexOf(0), 0, 3);
  legacy.rounds.hard.values = [...puzzleFor('hard', 5).solution];
  legacy.rounds.hard.award = 50;
  legacy.rounds.hard.unlocked = ['小小观星家'];
  const game = readSave(JSON.stringify(legacy));
  assert.deepEqual(game.lastLevels, { 6: 'easy6', 9: 'hard' });
  for (const level of Object.keys(legacy.rounds)) assert.deepEqual(game.rounds[level], legacy.rounds[level]);
  assert.equal(game.version, 3);
  assert.equal(game.score, 120);
  assert.equal(game.wins, 5);
  assert.equal(game.hardWins, 1);
  assert.deepEqual(game.completed, ['v1-hard-5']);
  assert.equal(game.legacyHistoryIncomplete, true);
  assert.equal(awardCompletion(game, 'hard', game.rounds.hard.values, before), false);
  assert.equal(monthlyProgress(game.rewards, before).available, 0);
  assert.equal(monthlyProgress(game.rewards, before).goal, 100);
  game.rounds.warmup.values = [...solution];
  game.rounds.warmup.marks.fill(0);
  assert.equal(awardCompletion(game, 'warmup', solution, before), true);
  assert.equal(monthlyProgress(game.rewards, before).available, 10);
  assert.deepEqual(readSave(JSON.stringify(game)), game);
});

test('redemption checks unlock, balance, stale offers, gift snapshots, and month boundaries', () => {
  const game = legacyRounds();
  const { rewards } = game;
  rewards.goal = 30;
  assert.equal(setGift(rewards, null, '  选故事  ', 10), true);
  assert.equal(setGift(rewards, null, ' ', 10), false);
  assert.equal(setGift(rewards, null, '冰淇淋', 30), true);
  assert.equal(setGift(rewards, null, '无效价格', 1.5), false);
  const offer = (id) => redemptionOffer(monthlyProgress(rewards, before), rewards.gifts[id - 1]);
  assert.match(redeemGift(rewards, offer(1), before), /先解锁/);
  for (const level of ['easy6', 'warmup']) {
    const { solution } = puzzleFor(level);
    game.rounds[level].values = [...solution];
    assert.equal(awardCompletion(game, level, solution, before), true);
  }
  const first = offer(1);
  assert.equal(redeemGift(rewards, first, before), null);
  assert.match(redeemGift(rewards, first, before), /已有一笔/);
  assert.match(redeemGift(rewards, offer(2), before), /不足/);
  assert.match(redeemGift(rewards, offer(1), after), /新月份/);
  const renamed = offer(1);
  assert.equal(setGift(rewards, 1, '选电影', 18), true);
  assert.match(redeemGift(rewards, renamed, before), /变化/);
  rewards.gifts[0].active = false;
  assert.match(redeemGift(rewards, offer(1), before), /变化/);
  const restored = readSave(JSON.stringify(game));
  const old = monthlyProgress(restored.rewards, before);
  assert.equal(old.earned, 30);
  assert.equal(old.available, 20);
  assert.equal(old.unlocked, true);
  assert.deepEqual(old.redemptions, [{ giftId: 1, name: '选故事', cost: 10, at: before }]);
  assert.equal(restored.score, 30);
  assert.equal(restored.rewards.gifts[0].name, '选电影');
  assert.equal(monthlyProgress(restored.rewards, after).available, 0);
  assert.equal(monthlyProgress(restored.rewards, after).unlocked, false);
});

test('undo restores pencil marks after a reload without refunding a hint', () => {
  const game = legacyRounds();
  const round = game.rounds.warmup;
  const { clues, solution } = puzzleFor('warmup');
  const index = clues.indexOf(0);
  editCell(round, index, 0, 0b110);
  round.hints += 1;
  editCell(round, index, solution[index]);
  const restored = readSave(JSON.stringify(game)).rounds.warmup;
  assert.equal(undoEdit(restored), index);
  assert.equal(restored.values[index], 0);
  assert.equal(restored.marks[index], 0b110);
  assert.equal(restored.hints, 1);
});

test('a save with altered fixed clues or an invalid completion is rejected', () => {
  const game = legacyRounds();
  game.rounds.warmup.values[0] = 0;
  assert.throws(() => readSave(JSON.stringify(game)), /Invalid saved game/);
  game.rounds.warmup = newRound('warmup');
  game.rounds.warmup.award = 10;
  assert.throws(() => readSave(JSON.stringify(game)), /Invalid saved game/);
});
