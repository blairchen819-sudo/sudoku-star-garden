import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEVELS, puzzleFor } from '../public/puzzles.js';

function geometry({ size, box }) {
  const line = Array.from({ length: size }, (_, index) => index);
  const rows = line.map(row => line.map(col => row * size + col));
  const columns = line.map(col => line.map(row => row * size + col));
  const boxes = line.map(index => {
    const top = Math.floor(index / box) * box;
    const left = (index % box) * box;
    return line.map(offset => (top + Math.floor(offset / box)) * size + left + offset % box);
  });
  const units = [...rows, ...columns, ...boxes];
  const peers = rows.flat().map(cell =>
    [...new Set(units.filter(unit => unit.includes(cell)).flat())].filter(peer => peer !== cell));
  return { boxes, columns, rows, units, peers, digits: line.map(index => index + 1) };
}

function countSolutions(grid, { digits, peers }) {
  const board = grid.slice();
  function search(limit) {
    let cell = -1;
    let options = digits;
    for (const [index, value] of board.entries()) {
      if (value) continue;
      const candidates = digits.filter(digit => peers[index].every(peer => board[peer] !== digit));
      if (candidates.length === 0) return 0;
      if (cell < 0 || candidates.length < options.length) {
        cell = index;
        options = candidates;
      }
    }
    if (cell < 0) return 1;

    let found = 0;
    for (const digit of options) {
      board[cell] = digit;
      found += search(limit - found);
      if (found >= limit) break;
    }
    board[cell] = 0;
    return found;
  }
  return search(2);
}

// Technique-only solver with no guessing: singles, hidden singles, then pointing.
function logicalTier(grid, { boxes, columns, rows, units, peers, digits }) {
  const remaining = new Set(grid.keys());
  const candidates = grid.map((value, cell) => {
    if (!value) return new Set(digits.filter(digit => peers[cell].every(peer => grid[peer] !== digit)));
    remaining.delete(cell);
    return new Set([value]);
  });
  let tier = 1;

  function assign(cell, digit) {
    remaining.delete(cell);
    candidates[cell] = new Set([digit]);
    for (const peer of peers[cell]) {
      if (remaining.has(peer)) candidates[peer].delete(digit);
    }
  }

  function hiddenSingle() {
    for (const unit of units) {
      for (const digit of digits) {
        const matches = unit.filter(cell => candidates[cell].has(digit));
        if (matches.length === 1 && remaining.has(matches[0])) return [matches[0], digit];
      }
    }
    return null;
  }

  function pointing() {
    let changed = false;
    for (const box of boxes) {
      for (const digit of digits) {
        const matches = box.filter(cell => remaining.has(cell) && candidates[cell].has(digit));
        if (matches.length < 2) continue;
        for (const line of [...rows, ...columns]) {
          if (!matches.every(cell => line.includes(cell))) continue;
          for (const cell of line) {
            if (remaining.has(cell) && !box.includes(cell) && candidates[cell].delete(digit)) {
              changed = true;
            }
          }
        }
      }
    }
    return changed;
  }

  while (remaining.size) {
    const single = [...remaining].find(cell => candidates[cell].size === 1);
    if (single !== undefined) {
      assign(single, candidates[single].values().next().value);
      continue;
    }
    const hidden = hiddenSingle();
    if (hidden) {
      assign(...hidden);
      tier = Math.max(tier, 2);
      continue;
    }
    if (!pointing()) return null;
    tier = 3;
  }
  return tier;
}

const expectedTiers = { warmup: 1, easy: 1, medium: 2, hard: 3 };

for (const [level, rules] of Object.entries(LEVELS)) {
  test(`${level} original puzzles and variants have one solution and the advertised technique tier`, () => {
    const layout = geometry(rules);
    for (let serial = 0; serial < 64; serial += 1) {
      const { id, clues, solution } = puzzleFor(level, serial);
      assert.equal(clues.length, rules.size ** 2, id);
      assert.equal(solution.length, clues.length, id);
      assert.ok(clues.includes(0), id);
      assert.ok(clues.every((clue, cell) => clue === 0 || clue === solution[cell]), id);
      for (const unit of layout.units) {
        assert.deepEqual(unit.map(cell => solution[cell]).sort((a, b) => a - b), layout.digits, id);
      }
      assert.equal(countSolutions(clues, layout), 1, id);
      assert.equal(logicalTier(clues, layout), expectedTiers[level], id);
    }
  });

  test(`${level} serials are stable and consecutive rounds differ`, () => {
    const seen = new Set();
    let previous;
    for (let serial = 0; serial < 128; serial += 1) {
      const puzzle = puzzleFor(level, serial);
      assert.equal(puzzle.id, `v1-${level}-${serial}`);
      assert.deepEqual(puzzleFor(level, serial), puzzle);
      const grid = puzzle.clues.join('');
      assert.notEqual(grid, previous);
      previous = grid;
      seen.add(grid);
    }
    assert.ok(seen.size >= 112, `Found ${seen.size} distinct boards in 128 rounds`);
  });
}

test('startup defaults to the first warmup and invalid saved-game keys are rejected', () => {
  assert.deepEqual(puzzleFor('warmup'), puzzleFor('warmup', 0));
  assert.throws(() => puzzleFor('constructor', 0), RangeError);
  assert.throws(() => puzzleFor('warmup', -1), RangeError);
  assert.throws(() => puzzleFor('warmup', 1.5), RangeError);
});
