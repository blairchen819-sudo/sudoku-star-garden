import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { LEVELS, puzzleFor } from '../dist/puzzles.js';
import { catalogLevelForId, loadLibrary, LIBRARY_TOTALS } from '../dist/library.js';
import legacyEasy6 from '../dist/library/easy6.js';
import legacyMedium6 from '../dist/library/medium6.js';
import legacyHard6 from '../dist/library/hard6.js';

function geometry({ size, boxRows, boxCols }) {
  const line = Array.from({ length: size }, (_, index) => index);
  const rows = line.map(row => line.map(col => row * size + col));
  const columns = line.map(col => line.map(row => row * size + col));
  const boxesAcross = size / boxCols;
  const boxes = line.map(index => {
    const top = Math.floor(index / boxesAcross) * boxRows;
    const left = (index % boxesAcross) * boxCols;
    return line.map(offset => (top + Math.floor(offset / boxCols)) * size + left + offset % boxCols);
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

const expectedTiers = { warmup: 1, easy: 1, medium: 2, hard: 3, easy6: 1, medium6: 2, hard6: 3 };
const legacySixLibraries = { easy6: legacyEasy6, medium6: legacyMedium6, hard6: legacyHard6 };
const largeSerials = [0x100000000, 0x100000001, Number.MAX_SAFE_INTEGER];

test('legacy 6×6 and unchanged 4×4 and 9×9 retain their technique bands and saved tier membership', async () => {
  const ids = new Set();
  for (const [level, rules] of Object.entries(LEVELS)) {
    const layout = geometry(rules);
    const entries = legacySixLibraries[level] ?? await loadLibrary(level);
    assert.equal(entries.length, LIBRARY_TOTALS[level], level);
    for (const [id, clues] of entries) {
      assert.equal(logicalTier(Array.from(clues, Number), layout), expectedTiers[id.split('-')[1]], id);
      assert.equal(catalogLevelForId(id), level, id);
      assert.equal(ids.has(id), false, id);
      ids.add(id);
    }
  }
  assert.equal(ids.size, 7000);
});

test('legacy 6×6 and unchanged 9×9 tiers preserve their historical sorting and cutoffs', async () => {
  for (const [levels, ranges] of [
    [['easy6', 'medium6', 'hard6'], [[10, 20], [9, 10], [8, 9]]],
    [['easy', 'medium', 'hard'], [[26, 48], [24, 26], [21, 24]]],
  ]) {
    let last;
    for (const [index, level] of levels.entries()) {
      const entries = legacySixLibraries[level] ?? await loadLibrary(level);
      assert.equal(entries.length, [1500, 900, 600][index]);
      const counts = entries.map(([id, clues]) => {
        const givens = clues.replaceAll('0', '').length;
        const technique = expectedTiers[id.split('-')[1]];
        if (last) {
          assert.ok(last.givens > givens || (last.givens === givens &&
            (last.technique < technique || (last.technique === technique && last.id < id))), id);
        }
        last = { id, technique, givens };
        return givens;
      });
      assert.deepEqual([Math.min(...counts), Math.max(...counts)], ranges[index]);
    }
  }
});

test('new 6×6 tiers use exact clue quotas and every board has a logical solution', async () => {
  const cases = [['easy6', [17, 18, 19], 500], ['medium6', [14, 15, 16], 300], ['hard6', [11, 12, 13], 200]];
  const layout = geometry(LEVELS.easy6);
  const ids = new Set(Object.values(legacySixLibraries).flatMap(entries => entries.map(([id]) => id)));
  for (const [level, allowed, quota] of cases) {
    const entries = await loadLibrary(level);
    const counts = new Map(allowed.map(givens => [givens, 0]));
    assert.equal(entries.length, 3 * quota, level);
    for (const [id, clues] of entries) {
      assert.ok(!ids.has(id), id);
      ids.add(id);
      assert.equal(catalogLevelForId(id), level, id);
      const grid = Array.from(clues, Number);
      const givens = grid.filter(Boolean).length;
      assert.ok(counts.has(givens), id);
      counts.set(givens, counts.get(givens) + 1);
      const technique = logicalTier(grid, layout);
      assert.ok(technique && (level !== 'easy6' || technique === 1), id);
    }
    assert.deepEqual([...counts.values()], allowed.map(() => quota));
    if (level === 'easy6') {
      assert.ok(entries.slice(0, 5).every(([, clues]) => clues.replaceAll('0', '').length === 19));
    }
  }
});

for (const [level, rules] of Object.entries(LEVELS)) {
  test(`${level} original puzzles and variants have one solution and the advertised technique tier`, () => {
    const layout = geometry(rules);
    for (const serial of [...Array.from({ length: 64 }, (_, index) => index), ...largeSerials]) {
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

test('existing v1 puzzle serials preserve their clues and solutions', () => {
  const originalHashes = {
    warmup: 'c51e1471a9362ae53868f32a5fe342d11675ff9d8c562a14494bffb7536719d0',
    easy: '483d2a8d4d49e4e72d26954eb0093dd3c711a1cca48e8430855c236402335dc4',
    medium: '149c534a023005bb5bc993a5d4d602226f37cd01779870b26358434a8ccde926',
    hard: 'f8e59040d7716d964157db4878710c3e4170620e3f78b4c40dfc2ec9ad260fbf',
  };
  const serials = [...Array.from({ length: 128 }, (_, index) => index), ...largeSerials];
  for (const [level, expectedHash] of Object.entries(originalHashes)) {
    const puzzles = serials.map(serial => puzzleFor(level, serial));
    assert.equal(createHash('sha256').update(JSON.stringify(puzzles)).digest('hex'), expectedHash, level);
  }
});

test('startup defaults to the first warmup and invalid saved-game keys are rejected', () => {
  assert.deepEqual(puzzleFor('warmup'), puzzleFor('warmup', 0));
  assert.throws(() => puzzleFor('constructor', 0), RangeError);
  assert.throws(() => puzzleFor('warmup', -1), RangeError);
  assert.throws(() => puzzleFor('warmup', 1.5), RangeError);
});
