import { LEVELS, puzzleFor } from './puzzles.js';
import { newRewards, recordCompletion, validRewards } from './rewards.js';
import { catalogPuzzle, hasCatalogPuzzle, libraryEntries, LIBRARY_TOTALS } from './library.js';

export const LEGACY_SAVE_KEY = 'sudoku-star-garden-v1';
export const V2_SAVE_KEY = 'sudoku-star-garden-v2';
export const SAVE_KEY = 'sudoku-star-garden-v3';
export const HINT_LIMIT = 2;
export const STICKERS = [
  { icon: '✦', name: '第一颗星', target: 1, field: 'wins', goal: '完成第一题' },
  { icon: '☾', name: '弯弯月亮', target: 25, field: 'score', goal: '累计 25 分' },
  { icon: '☀', name: '晴天太阳', target: 60, field: 'score', goal: '累计 60 分' },
  { icon: '✷', name: '流星小队', target: 120, field: 'score', goal: '累计 120 分' },
  { icon: '✺', name: '星光花园', target: 200, field: 'score', goal: '累计 200 分' },
  { icon: '♕', name: '小小观星家', target: 1, field: 'hardWins', goal: '完成一题挑战' },
];

export function newRound(level, serial = 0) {
  return { ...roundWithPuzzle(puzzleFor(level, serial)), serial };
}

function roundWithPuzzle({ clues, id }) {
  return {
    id, values: [...clues], marks: clues.map(() => 0),
    hints: 0, undo: [], award: 0, unlocked: [],
  };
}

export function newGame() {
  return {
    version: 3, level: 'warmup', score: 0, wins: 0, hardWins: 0,
    lastLevels: { 6: 'easy6', 9: 'easy' }, rewards: newRewards(),
    rounds: Object.fromEntries(Object.keys(LEVELS).map(level => [level, null])),
    completed: [], legacyHistoryIncomplete: false,
  };
}

const integer = (value, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) && value >= 0 && value <= max;

function legacyLevel(id) {
  if (typeof id !== 'string') return undefined;
  const match = /^v1-([a-z0-9]+)-(0|[1-9]\d*)$/.exec(id);
  if (match?.[0] === id && Object.hasOwn(LEVELS, match[1]) && integer(Number(match[2]))) return match[1];
}

function catalogLevel(id) {
  if (typeof id !== 'string') return undefined;
  const match = /^lib-([a-z0-9]+)-[0-9a-f]{64}$/.exec(id);
  if (match?.[0] === id && Object.hasOwn(LEVELS, match[1])) return match[1];
}

export function puzzleForRound(level, round) {
  if (!round) return undefined;
  if (legacyLevel(round.id) === level && integer(round.serial)) {
    const puzzle = puzzleFor(level, round.serial);
    if (puzzle.id === round.id) return puzzle;
  }
  if (catalogLevel(round.id) === level) return catalogPuzzle(level, round.id);
}

function validRound(level, round, puzzle) {
  const { size } = LEVELS[level];
  const { clues, solution } = puzzle ?? {};
  const length = size ** 2;
  const maskLimit = (1 << size) - 1;
  const validValue = (value, i) => integer(value, size) && (!clues?.[i] || clues[i] === value);
  return Array.isArray(round.values) && round.values.length === length &&
    round.values.every(validValue) &&
    Array.isArray(round.marks) && round.marks.length === length &&
    round.marks.every((value, i) => integer(value, maskLimit) && (!round.values[i] || !value)) &&
    integer(round.hints, HINT_LIMIT) && integer(round.award, LEVELS[level].points) &&
    (!round.award || (solution ? solution.every((value, i) => value === round.values[i]) : round.values.every(Boolean))) &&
    Array.isArray(round.unlocked) && round.unlocked.every((name) => STICKERS.some((sticker) => sticker.name === name)) &&
    Array.isArray(round.undo) && round.undo.length <= 150 &&
    round.undo.every((entry) => entry && integer(entry.index, length - 1) &&
      !clues?.[entry.index] && validValue(entry.value, entry.index) && integer(entry.marks, maskLimit) &&
      (!entry.value || !entry.marks));
}

function validLegacyRound(level, round) {
  if (!round || legacyLevel(round.id) !== level) return false;
  const puzzle = puzzleForRound(level, round);
  return Boolean(puzzle) && validRound(level, round, puzzle);
}

function validV3Round(level, round, completed) {
  if (round === null) return true;
  if (!round || completed.has(round.id) !== Boolean(round.award)) return false;
  if (legacyLevel(round.id) === level) return validLegacyRound(level, round);
  return catalogLevel(round.id) === level && validRound(level, round);
}

function migrate(game) {
  const next = newGame();
  const completed = new Map();
  let unrecognizedEvent = false;
  if (game.version === 1) {
    if (LEVELS[game.level].size === 9) next.lastLevels[9] = game.level;
  } else {
    next.rewards = game.rewards;
    next.lastLevels = game.lastLevels;
    for (const record of Object.values(game.rewards.months)) {
      for (const { roundId, points } of record.completions) {
        if (legacyLevel(roundId)) completed.set(roundId, points);
        else unrecognizedEvent = true;
      }
    }
  }
  for (const [level, round] of Object.entries(game.rounds)) {
    if (!Object.hasOwn(LEVELS, level) || (game.version === 1 && LEVELS[level].size === 6)) continue;
    if (round.award) completed.set(round.id, round.award);
  }
  for (const level of Object.keys(LEVELS)) {
    if (game.version === 1 && LEVELS[level].size === 6) continue;
    const round = game.rounds[level];
    // An untouched initial slot in a different tier has no progress to resume.
    // Other legacy rounds stay available, unless their exact ID was already solved.
    const pristine = level !== game.level && round.serial === 0 && !round.award &&
      !round.hints && !round.undo.length && !round.marks.some(Boolean) &&
      puzzleFor(level).clues.every((clue, index) => clue === round.values[index]);
    if (!pristine && (round.award || !completed.has(round.id))) next.rounds[level] = round;
  }
  const trackedScore = [...completed.values()].reduce((total, points) => total + points, 0);
  const legacyHistoryIncomplete = unrecognizedEvent || game.wins > completed.size || game.score > trackedScore;
  return { ...next, level: game.level, score: game.score, wins: game.wins, hardWins: game.hardWins,
    completed: [...completed.keys()], legacyHistoryIncomplete };
}

export function readSave(raw) {
  if (raw === null) return newGame();
  const game = JSON.parse(raw);
  if (![1, 2, 3].includes(game?.version) || !Object.hasOwn(LEVELS, game.level) ||
    !integer(game.score) || !integer(game.wins) || !integer(game.hardWins, game.wins)) {
    throw new Error('Invalid saved game');
  }
  if (game.version === 1 && LEVELS[game.level].size === 6 ||
    game.version !== 1 && (LEVELS[game.lastLevels?.[6]]?.size !== 6 ||
      LEVELS[game.lastLevels?.[9]]?.size !== 9 || !validRewards(game.rewards))) {
    throw new Error('Invalid saved game');
  }
  if (game.version < 3) {
    if (!Object.keys(LEVELS).every(level => game.version === 1 && LEVELS[level].size === 6 ||
      validLegacyRound(level, game.rounds?.[level]))) throw new Error('Invalid saved game');
    return migrate(game);
  }
  if (!Array.isArray(game.completed) || typeof game.legacyHistoryIncomplete !== 'boolean') {
    throw new Error('Invalid saved game');
  }
  const completed = new Set(game.completed);
  if (completed.size !== game.completed.length || !game.completed.every(id => legacyLevel(id) || catalogLevel(id)) ||
    !Object.keys(LEVELS).every(level => validV3Round(level, game.rounds?.[level], completed))) {
    throw new Error('Invalid saved game');
  }
  return game;
}

function nextLibraryRound(game, level, current) {
  const entries = libraryEntries(level);
  const done = new Set(game.completed);
  const start = current ? entries.findIndex(([id]) => id === current.id) + 1 : 0;
  for (let step = 0; step < entries.length; step += 1) {
    const [id] = entries[(start + step) % entries.length];
    if (!done.has(id) && id !== current?.id) return roundWithPuzzle(catalogPuzzle(level, id));
  }
  return null;
}

// The caller loads the tier first. Other tiers remain structurally validated
// until the player opens them and the audited clues are available.
export function ensureRound(game, level) {
  const round = game.rounds[level];
  if (!round) return game.rounds[level] = nextLibraryRound(game, level);
  const puzzle = puzzleForRound(level, round);
  if (puzzle && validRound(level, round, puzzle)) return round;
  const reset = puzzle && !game.completed.includes(round.id) ? roundWithPuzzle(puzzle) : nextLibraryRound(game, level);
  game.rounds[level] = reset;
  return reset;
}

export function advanceRound(game, level) {
  const next = nextLibraryRound(game, level, game.rounds[level]);
  if (!next) return false;
  game.rounds[level] = next;
  return true;
}

export function libraryUsage(game, level) {
  const total = LIBRARY_TOTALS[level];
  const solved = Math.min(total, game.completed.filter(id =>
    catalogLevel(id) === level && hasCatalogPuzzle(level, id) !== false).length);
  return { total, solved, remaining: total - solved };
}

export function editCell(round, index, value, marks = 0) {
  if (round.award || (round.values[index] === value && round.marks[index] === marks)) return false;
  round.undo.push({ index, value: round.values[index], marks: round.marks[index] });
  if (round.undo.length > 150) round.undo.shift();
  round.values[index] = value;
  round.marks[index] = marks;
  return true;
}

export function undoEdit(round) {
  if (round.award) return null;
  const entry = round.undo.pop();
  if (!entry) return null;
  const { index, value, marks } = entry;
  round.values[index] = value;
  round.marks[index] = marks;
  return index;
}

export function awardCompletion(game, level, solution, at = Date.now()) {
  const round = game.rounds[level];
  if (!round || round.award || solution.length !== round.values.length ||
    !solution.every((value, i) => value === round.values[i]) ||
    game.completed.includes(round.id)) return false;
  const previouslyLocked = STICKERS.filter(({ field, target }) => game[field] < target);
  round.award = Math.max(1, LEVELS[level].points - round.hints * 3);
  game.score += round.award;
  game.wins += 1;
  if (level === 'hard' || level === 'hard6') game.hardWins += 1;
  game.completed.push(round.id);
  recordCompletion(game.rewards, round.id, round.award, at);
  round.unlocked = previouslyLocked.filter(({ field, target }) => game[field] >= target).map(({ name }) => name);
  round.undo = [];
  return true;
}
