import test from 'node:test';
import assert from 'node:assert/strict';
import { LEVELS, puzzleFor } from '../dist/puzzles.js';
import { loadLibrary } from '../dist/library.js';
import {
  advanceRound, awardCompletion, editCell, ensureRound, libraryUsage, newGame, newRound,
  puzzleForRound, readSave,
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
  assert.match(game.rounds.easy6.id, /^lib-easy6-/);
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
  assert.equal(game.score, 20);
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
