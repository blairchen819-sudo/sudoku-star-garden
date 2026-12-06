import test from 'node:test';
import assert from 'node:assert/strict';
import { LEVELS, puzzleFor } from '../dist/puzzles.js';
import {
  newGame, newRound, readSave, editCell, undoEdit, awardCompletion, clearEntries, handEntries,
} from '../dist/progress.js';
import {
  monthlyProgress, monthKey, newRewards, recordCompletion, redeemGift, redemptionOffer, setGift, setGiftActive,
} from '../dist/rewards.js';

function legacyRounds() {
  const game = newGame();
  for (const level of Object.keys(LEVELS)) game.rounds[level] = newRound(level);
  return game;
}

test('every difficulty awards exact points once across save and reload', () => {
  const tierPoints = { warmup: 10, easy6: 10, medium6: 20, hard6: 40, easy: 30, medium: 50, hard: 100 };
  assert.deepEqual(Object.keys(tierPoints).sort(), Object.keys(LEVELS).sort());
  for (const [level, points] of Object.entries(tierPoints)) {
    for (const hints of [0, 1, 2]) {
      let game = legacyRounds();
      let round = game.rounds[level];
      const { solution } = puzzleFor(level);
      assert.equal(awardCompletion(game, level, solution), false);
      round.hints = hints;
      round.values = [...solution];
      assert.equal(awardCompletion(game, level, solution), true);
      const expected = points - (level === 'warmup' ? 3 * hints : 0);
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
  assert.equal(monthlyProgress(restored.rewards, before).earned, 10);
  assert.equal(monthlyProgress(restored.rewards, after).earned, 10);
  assert.equal(restored.score, 20);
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
  assert.equal(game.version, 4);
  assert.equal(game.score, 120);
  assert.equal(game.wins, 5);
  assert.equal(game.hardWins, 1);
  assert.deepEqual(game.completed, ['v1-hard-5']);
  assert.equal(game.legacyHistoryIncomplete, true);
  assert.equal(awardCompletion(game, 'hard', game.rounds.hard.values, before), false);
  assert.equal(monthlyProgress(game.rewards, before).available, 0);
  assert.equal(monthlyProgress(game.rewards, before).goal, 800);
  game.rounds.warmup.values = [...solution];
  game.rounds.warmup.marks.fill(0);
  assert.equal(awardCompletion(game, 'warmup', solution, before), true);
  assert.equal(monthlyProgress(game.rewards, before).available, 10);
  assert.deepEqual(readSave(JSON.stringify(game)), game);
});

const monday = Date.parse('2027-01-03T16:00:00.000Z');
const pickGift = (rewards, id, at) => redemptionOffer(monthlyProgress(rewards, at), rewards.gifts[id - 1]);
let fixtureEntry = 0;
const earn = (rewards, points, at) => recordCompletion(rewards, `fixture-${++fixtureEntry}`, points, at);

test('799 is locked and 800 unlocks, regardless of a saved monthly goal', () => {
  const rewards = newRewards();
  rewards.goal = 30;
  assert.equal(setGift(rewards, null, '  选故事  ', 10), true);
  assert.equal(setGift(rewards, null, ' ', 10), false);
  assert.equal(setGift(rewards, null, '无效价格', 1.5), false);
  earn(rewards, 799, before - 1);
  assert.equal(monthlyProgress(rewards, before).unlocked, false);
  assert.match(redeemGift(rewards, pickGift(rewards, 1, before), before), /累计达到 800/);
  rewards.goal = 900;
  earn(rewards, 1, before);
  assert.equal(monthlyProgress(rewards, before).unlocked, true);
  assert.equal(redeemGift(rewards, pickGift(rewards, 1, before), before), null);
  const progress = monthlyProgress(rewards, before);
  assert.equal(progress.goal, 800);
  assert.equal(progress.earned, 800);
  assert.equal(progress.available, 790);
  assert.equal(progress.unlocked, true);
  earn(rewards, 50, before);
  assert.equal(monthlyProgress(rewards, before).available, 840);
});

test('a Beijing week spans a month change and resets at Monday midnight', () => {
  const rewards = newRewards();
  setGift(rewards, null, '选故事', 10);
  setGift(rewards, null, '选电影', 10);
  earn(rewards, 800, before);
  const december = pickGift(rewards, 1, before);
  assert.equal(redeemGift(rewards, december, before), null);
  assert.match(redeemGift(rewards, december, after), /新月份/);
  assert.equal(monthlyProgress(rewards, after).earned, 0);
  assert.match(redeemGift(rewards, pickGift(rewards, 2, after), after), /累计达到 800/);
  earn(rewards, 800, after);
  assert.match(redeemGift(rewards, pickGift(rewards, 1, after), after), /本周已兑换/);
  assert.equal(monthlyProgress(rewards, after).available, 800);
  const sunday = pickGift(rewards, 1, monday - 1);
  assert.match(redeemGift(rewards, sunday, monday - 1), /本周已兑换/);
  assert.match(redeemGift(rewards, sunday, monday), /新的一周/);
  assert.equal(redeemGift(rewards, pickGift(rewards, 1, monday), monday), null);
  assert.equal(monthlyProgress(rewards, monday).available, 790);
  assert.equal(monthlyProgress(rewards, before).available, 790);
});

test('renaming and reactivating keep the gift identity and invalidate stale confirmations', () => {
  const rewards = newRewards();
  setGift(rewards, null, '选故事', 10);
  earn(rewards, 800, before);
  const original = pickGift(rewards, 1, before);
  setGift(rewards, 1, '选电影', 20);
  assert.match(redeemGift(rewards, original, before), /变化/);
  setGift(rewards, 1, '选故事', 10);
  assert.match(redeemGift(rewards, original, before), /变化/);
  const beforeToggle = pickGift(rewards, 1, before);
  setGiftActive(rewards, 1, false);
  assert.match(redeemGift(rewards, beforeToggle, before), /变化/);
  setGiftActive(rewards, 1, true);
  assert.match(redeemGift(rewards, beforeToggle, before), /变化/);
  assert.equal(redeemGift(rewards, pickGift(rewards, 1, before), before), null);
  setGift(rewards, 1, '选电影', 20);
  setGiftActive(rewards, 1, false);
  setGiftActive(rewards, 1, true);
  assert.match(redeemGift(rewards, pickGift(rewards, 1, before), before), /本周已兑换/);
  assert.deepEqual(monthlyProgress(rewards, before).redemptions, [
    { giftId: 1, name: '选故事', cost: 10, at: before },
  ]);
});

test('two sets of confirmations against the latest save charge only once and recheck balance', () => {
  const rewards = newRewards();
  earn(rewards, 800, before);
  setGift(rewards, null, '选故事', 600);
  setGift(rewards, null, '选电影', 201);
  const first = pickGift(rewards, 1, before);
  const anotherTab = pickGift(structuredClone(rewards), 1, before);
  const anotherGift = pickGift(rewards, 2, before);
  assert.equal(redeemGift(rewards, first, before), null);
  const latest = JSON.parse(JSON.stringify(rewards));
  assert.match(redeemGift(latest, anotherTab, before), /本周已兑换/);
  assert.match(redeemGift(latest, anotherGift, before), /可用积分不足/);
  assert.deepEqual(latest, rewards);
  assert.equal(monthlyProgress(latest, before).available, 200);
});

test('previously valid history survives round-trip with duplicate old redemptions and large totals', () => {
  const game = newGame();
  const { rewards } = game;
  rewards.goal = 100;
  setGift(rewards, null, '旧礼物', 900);
  earn(rewards, 1_200_000, before - 2);
  rewards.months['2026-12'].redemptions.push(
    { giftId: 1, name: '旧礼物', cost: 900, at: before - 1 },
    { giftId: 1, name: '旧礼物', cost: 900, at: before },
  );
  const restored = readSave(JSON.stringify(game));
  assert.deepEqual(restored.rewards, rewards);
  assert.equal(monthlyProgress(restored.rewards, before).earned, 1_200_000);
  assert.equal(monthlyProgress(restored.rewards, before).available, 1_198_200);
  assert.match(redeemGift(restored.rewards, pickGift(restored.rewards, 1, before), before), /本周已兑换/);
  assert.equal(restored.score, game.score);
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

test('clearing hand entries is one undoable batch that keeps clues and survives reload', () => {
  for (const level of ['warmup', 'easy6', 'easy']) {
    const game = legacyRounds();
    const round = game.rounds[level];
    const { clues, solution } = puzzleFor(level);
    const blanks = clues.flatMap((clue, index) => clue ? [] : [index]);
    assert.deepEqual(clearEntries(round, clues), []);
    editCell(round, blanks[0], solution[blanks[0]]);
    editCell(round, blanks[1], 0, 0b11);
    editCell(round, blanks[2], solution[blanks[2]]);
    const filled = structuredClone(round.values);
    const marks = structuredClone(round.marks);
    assert.deepEqual(handEntries(round, clues), blanks.slice(0, 3));
    assert.deepEqual(clearEntries(round, clues), blanks.slice(0, 3));
    assert.deepEqual(round.values, clues);
    assert.ok(round.marks.every(mark => mark === 0));
    assert.deepEqual(handEntries(round, clues), []);

    const restored = readSave(JSON.stringify(game)).rounds[level];
    assert.equal(undoEdit(restored), blanks[0]);
    assert.deepEqual(restored.values, filled);
    assert.deepEqual(restored.marks, marks);
    assert.equal(undoEdit(restored), blanks[2]);
    assert.equal(restored.values[blanks[2]], 0);
    assert.equal(restored.values[blanks[0]], solution[blanks[0]]);
  }
});

test('a completed board cannot be cleared and the undo cap drops whole batches', () => {
  const game = legacyRounds();
  const round = game.rounds.easy;
  const { clues, solution } = puzzleFor('easy');
  const blanks = clues.flatMap((clue, index) => clue ? [] : [index]);
  const entry = { index: blanks[0], value: 0, marks: 0 };
  round.undo = [...Array(3).fill({ ...entry, batch: 1 }), ...Array(147).fill(entry)];
  editCell(round, blanks[1], solution[blanks[1]]);
  assert.equal(round.undo.length, 148);
  assert.ok(round.undo.every(item => item.batch === undefined));
  assert.deepEqual(clearEntries(round, clues), [blanks[1]]);
  assert.deepEqual(round.undo.at(-1), { index: blanks[1], value: solution[blanks[1]], marks: 0, batch: 1 });
  readSave(JSON.stringify(game));

  round.values = [...solution];
  assert.equal(awardCompletion(game, 'easy', solution), true);
  const score = game.score;
  assert.deepEqual(clearEntries(round, clues), []);
  assert.deepEqual(round.values, solution);
  assert.equal(awardCompletion(game, 'easy', solution), false);
  assert.equal(game.score, score);
});

test('a save with an invalid undo batch is rejected', () => {
  const game = legacyRounds();
  const { clues } = puzzleFor('warmup');
  game.rounds.warmup.undo.push({ index: clues.indexOf(0), value: 0, marks: 0, batch: -1 });
  assert.throws(() => readSave(JSON.stringify(game)), /Invalid saved game/);
});

test('a save with altered fixed clues or an invalid completion is rejected', () => {
  const game = legacyRounds();
  game.rounds.warmup.values[0] = 0;
  assert.throws(() => readSave(JSON.stringify(game)), /Invalid saved game/);
  game.rounds.warmup = newRound('warmup');
  game.rounds.warmup.award = 10;
  assert.throws(() => readSave(JSON.stringify(game)), /Invalid saved game/);
});
