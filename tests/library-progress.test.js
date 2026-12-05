import test from 'node:test';
import assert from 'node:assert/strict';
import { LEVELS, puzzleFor } from '../dist/puzzles.js';
import { catalogLevelForId, loadLibrary, loadSavedPuzzle } from '../dist/library.js';
import oldEasy from '../dist/library/easy6.js';
import {
  advanceRound, awardCompletion, editCell, ensureRound, libraryUsage, newGame, newRound,
  puzzleForRound, readSave, resumeSavedRound,
} from '../dist/progress.js';
import { monthlyProgress, recordCompletion } from '../dist/rewards.js';

const december = Date.parse('2026-12-31T15:59:59.999Z');
const january = december + 1;
const reload = game => readSave(JSON.stringify(game));

function finish(game, level, at) {
  const round = game.rounds[level];
  const { solution } = puzzleForRound(level, round);
  round.values = [...solution];
  return awardCompletion(game, level, solution, at);
}

test('v3 rehomes colliding boards, preserves awarded rounds and excludes historical wins across bands', async () => {
  const [easy, medium, hard] = await Promise.all(['easy6', 'medium6', 'hard6'].map(loadLibrary));
  const [activeRow, completedRow, rewardRow] = oldEasy.filter(([id]) => id.startsWith('lib-hard6-'));
  const parkedRow = oldEasy.find(([id]) => id.startsWith('lib-easy6-'));
  const finishedRow = oldEasy.find(([id]) => id.startsWith('lib-medium6-'));
  await loadSavedPuzzle('easy6', activeRow[0]);
  const roundsFrom = ([id, clues]) => ({
    id, values: Array.from(clues, Number), marks: Array.from(clues, () => 0),
    hints: 0, undo: [], award: 0, unlocked: [],
  });
  const active = roundsFrom(activeRow);
  const blank = active.values.indexOf(0);
  assert.ok(editCell(active, blank, 0, 3));
  active.hints = 1;
  assert.ok(editCell(active, blank, Number(activeRow[2][blank])));
  const parked = roundsFrom(parkedRow);
  assert.ok(editCell(parked, parked.values.indexOf(0), 0, 6));
  const finished = roundsFrom(finishedRow);
  finished.values = Array.from(finishedRow[2], Number);
  finished.award = 35;
  finished.unlocked = ['弯弯月亮'];
  const legacy = newRound('medium', 65);
  legacy.hints = 2;
  const v3 = { ...newGame(), version: 3, level: 'hard6', lastLevels: { 6: 'hard6', 9: 'medium' },
    score: 129, wins: 3, hardWins: 2, completed: [finished.id, completedRow[0]] };
  delete v3.queuedRounds;
  Object.assign(v3.rounds, { hard6: active, easy6: parked, medium6: finished, medium: legacy });
  recordCompletion(v3.rewards, finished.id, 35, december);
  recordCompletion(v3.rewards, completedRow[0], 50, december);
  recordCompletion(v3.rewards, rewardRow[0], 44, january);

  let game = reload(v3);
  assert.equal(game.version, 4);
  assert.equal(game.level, 'easy6');
  assert.deepEqual(game.lastLevels, { 6: 'easy6', 9: 'medium' });
  assert.deepEqual(game.rounds.easy6, active);
  assert.deepEqual(game.queuedRounds.easy6, [parked]);
  assert.deepEqual(game.rounds.medium, legacy);
  assert.deepEqual(game.rewards, v3.rewards);
  assert.deepEqual([game.score, game.wins, game.hardWins], [129, 3, 2]);
  assert.deepEqual(game.completed, [finished.id, completedRow[0], rewardRow[0]]);
  assert.equal(catalogLevelForId(active.id), 'easy6');
  assert.deepEqual(libraryUsage(game, 'easy6'), { total: 1500, solved: 0, remaining: 1500 });
  assert.deepEqual(libraryUsage(game, 'medium6'), { total: medium.length, solved: 0, remaining: medium.length });
  assert.deepEqual(libraryUsage(game, 'hard6'), { total: hard.length, solved: 0, remaining: hard.length });

  assert.ok(resumeSavedRound(game, 'easy6'));
  assert.deepEqual(game.rounds.easy6, parked);
  game = reload(game);
  assert.ok(resumeSavedRound(game, 'easy6'));
  assert.deepEqual(game.rounds.easy6, active);
  assert.deepEqual(game.queuedRounds.easy6, [parked]);
  const stale = structuredClone(game.rounds.easy6);
  assert.ok(finish(game, 'easy6', january));
  assert.equal(game.rounds.easy6.award, 10);
  assert.deepEqual([game.score, game.wins, game.hardWins], [139, 4, 2]);
  assert.equal(monthlyProgress(game.rewards, december).earned, 85);
  assert.equal(monthlyProgress(game.rewards, january).earned, 54);
  game = reload(game);
  assert.equal(ensureRound(game, 'easy6').id, active.id);
  assert.equal(libraryUsage(game, 'easy6').solved, 0);
  game.rounds.easy6 = stale;
  assert.equal(finish(game, 'easy6', january), false);
  assert.ok(advanceRound(game, 'easy6'));
  assert.equal(game.rounds.easy6.id, easy[0][0]);
  assert.deepEqual(game.queuedRounds.easy6, [parked]);
  assert.ok(finish(game, 'easy6', january));
  assert.equal(libraryUsage(game, 'easy6').solved, 1);

  v3.level = 'medium6';
  const showingVictory = reload(v3);
  assert.deepEqual(ensureRound(showingVictory, 'easy6'), finished);
  assert.equal(finish(showingVictory, 'easy6', january), false);
  assert.ok(advanceRound(showingVictory, 'easy6'));
  assert.equal(showingVictory.rounds.easy6.id, easy[0][0]);
  assert.ok(advanceRound(showingVictory, 'easy6'));
  assert.equal(showingVictory.rounds.easy6.id, easy[1][0]);
  assert.deepEqual(showingVictory.queuedRounds.easy6, [parked, active]);
});

test('every regrouped catalog tier awards fixed points with zero, one and two hints', async () => {
  for (const [level, points] of [['easy6', 10], ['medium6', 20], ['hard6', 40], ['easy', 30], ['medium', 50], ['hard', 100]]) {
    await loadLibrary(level);
    let game = newGame();
    ensureRound(game, level);
    for (const hints of [0, 1, 2]) {
      game.rounds[level].hints = hints;
      assert.ok(finish(game, level, december), level);
      assert.equal(game.rounds[level].award, points, level);
      game = reload(game);
      assert.equal(finish(game, level, january), false, level);
      if (hints < 2) assert.ok(advanceRound(game, level), level);
    }
    assert.equal(game.score, 3 * points, level);
    assert.equal(monthlyProgress(game.rewards, december).earned, 3 * points, level);
    assert.equal(monthlyProgress(game.rewards, january).earned, 0, level);
    assert.equal(libraryUsage(game, level).solved, 3, level);
  }
});

test('the first audited round of each tier starts independently and persists by ID', async () => {
  const game = newGame();
  assert.ok(Object.values(game.rounds).every(round => round === null));
  for (const level of Object.keys(LEVELS)) {
    const entries = await loadLibrary(level);
    const round = ensureRound(game, level);
    assert.equal(round.id, entries[0][0]);
    assert.deepEqual(libraryUsage(game, level), { total: entries.length, solved: 0, remaining: entries.length });
    const { clues, solution } = puzzleForRound(level, round);
    const cell = clues.indexOf(0);
    assert.ok(editCell(round, cell, solution[cell]));
    assert.equal(ensureRound(reload(game), level).values[cell], solution[cell]);
  }
  assert.deepEqual(reload(game), game);
});

test('real v2 reward history restores exact IDs across months and keeps only played legacy slots', async () => {
  const old = newGame();
  old.version = 2;
  delete old.completed;
  delete old.legacyHistoryIncomplete;
  old.level = 'easy6';
  old.lastLevels[6] = 'easy6';
  old.lastLevels[9] = 'medium';
  for (const level of Object.keys(LEVELS)) old.rounds[level] = newRound(level);
  for (const [level, serial] of [['warmup', 18], ['easy6', 34], ['hard', 79]]) old.rounds[level] = newRound(level, serial);
  const playing = old.rounds.easy6;
  const { clues } = puzzleFor('easy6', playing.serial);
  editCell(playing, clues.indexOf(0), 0, 3);
  const finished = old.rounds.hard;
  finished.values = [...puzzleFor('hard', finished.serial).solution];
  finished.award = 50;
  // The same completed ID must not return as a play-ready legacy round.
  recordCompletion(old.rewards, old.rounds.warmup.id, 10, december);
  recordCompletion(old.rewards, 'v1-medium-101', 35, january);
  recordCompletion(old.rewards, 'v1-medium-0104', 35, january);
  recordCompletion(old.rewards, 'v1-medium-9007199254740992', 35, january);
  old.score = 200;
  old.wins = 7;
  old.hardWins = 1;

  const game = reload(old);
  assert.deepEqual(game.completed, ['v1-warmup-18', 'v1-medium-101', 'v1-hard-79']);
  assert.equal(game.legacyHistoryIncomplete, true);
  assert.equal(game.score, old.score);
  assert.equal(game.wins, old.wins);
  assert.equal(game.hardWins, old.hardWins);
  assert.deepEqual(game.rewards, old.rewards);
  assert.deepEqual(game.lastLevels, old.lastLevels);
  assert.deepEqual(game.rounds.easy6, playing);
  assert.deepEqual(game.rounds.hard, finished);
  assert.equal(game.rounds.warmup, null);
  assert.equal(game.rounds.medium, null);
  await loadLibrary('warmup');
  assert.match(ensureRound(game, 'warmup').id, /^lib-warmup-/);
  assert.equal(libraryUsage(game, 'warmup').solved, 0);
  await loadLibrary('easy6');
  assert.ok(advanceRound(game, 'easy6'));
  assert.equal(catalogLevelForId(game.rounds.easy6.id), 'easy6');
  assert.deepEqual(reload(game), game);
});

test('fully recoverable v2 records do not flag missing history', () => {
  const old = newGame();
  old.version = 2;
  for (const level of Object.keys(LEVELS)) old.rounds[level] = newRound(level);
  old.score = 20;
  old.wins = 1;
  recordCompletion(old.rewards, 'v1-easy-7', 20, december);
  const game = reload(old);
  assert.deepEqual(game.completed, ['v1-easy-7']);
  assert.equal(game.legacyHistoryIncomplete, false);
  assert.equal(game.rounds.warmup.id, 'v1-warmup-0');
  assert.equal(game.rounds.easy, null);
});

test('skips wrap, solved rounds are excluded, and the completion ledger survives a month change', async () => {
  const level = 'warmup';
  const entries = await loadLibrary(level);
  let game = newGame();
  // Focus on the first two remaining puzzles, with a previously finished tail.
  game.completed = entries.slice(2).map(([id]) => id);
  const first = ensureRound(game, level).id;
  assert.ok(advanceRound(game, level));
  const second = game.rounds[level].id;
  assert.notEqual(second, first);
  assert.equal(libraryUsage(game, level).remaining, 2);

  assert.ok(finish(game, level, december));
  assert.equal(finish(game, level, january), false);
  game = reload(game);
  assert.equal(ensureRound(game, level).id, second);
  assert.ok(advanceRound(game, level));
  assert.equal(game.rounds[level].id, first);
  assert.equal(advanceRound(game, level), false);
  assert.equal(libraryUsage(game, level).remaining, 1);

  assert.ok(finish(game, level, january));
  game = reload(game);
  assert.equal(libraryUsage(game, level).remaining, 0);
  assert.equal(advanceRound(game, level), false);
  assert.equal(game.rounds[level].id, first);
  assert.equal(monthlyProgress(game.rewards, december).earned, 10);
  assert.equal(monthlyProgress(game.rewards, january).earned, 10);
  assert.equal(game.score, 20);
  assert.equal(game.wins, 2);
  game.rounds[level] = null;
  assert.equal(ensureRound(reload(game), level), null);
});

test('a stale attempt at an already recorded puzzle cannot award points or track it again', async () => {
  const level = 'easy';
  await loadLibrary(level);
  const game = newGame();
  const round = ensureRound(game, level);
  const stale = structuredClone(round);
  assert.ok(finish(game, level, december));
  game.rounds[level] = stale;
  assert.equal(finish(game, level, january), false);
  assert.equal(game.score, 30);
  assert.equal(game.wins, 1);
  assert.deepEqual(game.completed, [round.id]);
  assert.equal(monthlyProgress(game.rewards, january).earned, 0);
});

test('active catalog recovery keeps the ledger and score when the saved board no longer matches', async () => {
  const game = newGame();
  await loadLibrary('warmup');
  ensureRound(game, 'warmup');
  assert.ok(finish(game, 'warmup', december));
  assert.ok(advanceRound(game, 'warmup'));
  const round = game.rounds.warmup;
  const location = round.values.findIndex(Boolean);
  round.values[location] = 0;
  const restored = reload(game);
  const repaired = ensureRound(restored, 'warmup');
  assert.equal(repaired.id, round.id);
  assert.deepEqual(repaired.values, puzzleForRound('warmup', round).clues);
  assert.deepEqual(restored.completed, game.completed);
  assert.equal(restored.score, game.score);

  restored.rounds.warmup.id = `lib-warmup-${'0'.repeat(64)}`;
  const missing = reload(restored);
  assert.equal(ensureRound(missing, 'warmup').id, round.id);
  assert.deepEqual(missing.completed, game.completed);
  assert.equal(missing.score, game.score);

  game.rounds.hard = round;
  game.rounds.warmup = null;
  assert.throws(() => reload(game), /Invalid saved game/);
});
