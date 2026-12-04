import test from 'node:test';
import assert from 'node:assert/strict';
import { LEVELS, puzzleFor } from '../public/puzzles.js';
import { newGame, newRound, readSave, editCell, undoEdit, awardCompletion } from '../public/progress.js';

test('every difficulty awards exact points once across save and reload', () => {
  for (const [level, { points }] of Object.entries(LEVELS)) {
    for (const hints of [0, 1, 2]) {
      let game = newGame();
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
      assert.equal(round.unlocked.includes('小小观星家'), level === 'hard');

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

test('undo restores pencil marks after a reload without refunding a hint', () => {
  const game = newGame();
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
  const game = newGame();
  game.rounds.warmup.values[0] = 0;
  assert.throws(() => readSave(JSON.stringify(game)), /Invalid saved game/);
  game.rounds.warmup = newRound('warmup');
  game.rounds.warmup.award = 10;
  assert.throws(() => readSave(JSON.stringify(game)), /Invalid saved game/);
});
