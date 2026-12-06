import { LEVELS, puzzleFor } from './puzzles.js';
import { newRewards, recordCompletion, validRewards } from './rewards.js';
import { catalogLevelForId, catalogPuzzle, hasCatalogPuzzle, libraryEntries, LIBRARY_TOTALS } from './library.js';

export const LEGACY_SAVE_KEY = 'sudoku-star-garden-v1';
export const V2_SAVE_KEY = 'sudoku-star-garden-v2';
export const V3_SAVE_KEY = 'sudoku-star-garden-v3';
export const V4_SAVE_KEY = 'sudoku-star-garden-v4';
// Keep the v4 payload, while preventing tabs with the previous catalog from
// interpreting new IDs as missing and replacing them in the active snapshot.
export const SAVE_KEY = 'sudoku-star-garden-v5';
const LEGACY_HINT_LIMIT = 2;
const UNDO_LIMIT = 150;
const historicalPoints = { warmup: 10, easy: 20, medium: 35, hard: 50, easy6: 20, medium6: 35, hard6: 50 };
const levels = Object.keys(LEVELS);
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
    version: 4, level: 'warmup', score: 0, wins: 0, hardWins: 0,
    lastLevels: { 6: 'easy6', 9: 'easy' }, rewards: newRewards(),
    rounds: Object.fromEntries(levels.map(level => [level, null])),
    queuedRounds: {},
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

function historicalCatalogLevel(id) {
  if (typeof id !== 'string') return undefined;
  const match = /^lib-([a-z0-9]+)-[0-9a-f]{64}$/.exec(id);
  if (match?.[0] === id && Object.hasOwn(LEVELS, match[1])) return match[1];
}

function savedLevel(id) {
  return legacyLevel(id) ?? catalogLevelForId(id) ?? historicalCatalogLevel(id);
}

export function puzzleForRound(level, round) {
  if (!round) return undefined;
  if (legacyLevel(round.id) === level && integer(round.serial)) {
    const puzzle = puzzleFor(level, round.serial);
    if (puzzle.id === round.id) return puzzle;
  }
  return catalogPuzzle(level, round.id);
}

function validRound(level, round, puzzle, maximum = Math.max(LEVELS[level].points,
  historicalPoints[historicalCatalogLevel(round.id) ?? level])) {
  const { size } = LEVELS[level];
  const { clues, solution } = puzzle ?? {};
  const length = size ** 2;
  const maskLimit = (1 << size) - 1;
  const validValue = (value, i) => integer(value, size) && (!clues?.[i] || clues[i] === value);
  return Array.isArray(round.values) && round.values.length === length &&
    round.values.every(validValue) &&
    Array.isArray(round.marks) && round.marks.length === length &&
    round.marks.every((value, i) => integer(value, maskLimit) && (!round.values[i] || !value)) &&
    integer(round.hints, LEGACY_HINT_LIMIT) && integer(round.award, maximum) &&
    (!round.award || (solution ? solution.every((value, i) => value === round.values[i]) : round.values.every(Boolean))) &&
    Array.isArray(round.unlocked) && round.unlocked.every((name) => STICKERS.some((sticker) => sticker.name === name)) &&
    Array.isArray(round.undo) && round.undo.length <= UNDO_LIMIT &&
    round.undo.every((entry) => entry && integer(entry.index, length - 1) &&
      !clues?.[entry.index] && validValue(entry.value, entry.index) && integer(entry.marks, maskLimit) &&
      (!entry.value || !entry.marks) && (entry.batch === undefined || integer(entry.batch)));
}

function validLegacyRound(level, round, maximum) {
  if (!round || legacyLevel(round.id) !== level) return false;
  const puzzle = puzzleForRound(level, round);
  return Boolean(puzzle) && validRound(level, round, puzzle, maximum);
}

function validSavedRound(level, round, completed, version) {
  if (round === null) return true;
  if (!round || completed.has(round.id) !== Boolean(round.award)) return false;
  const maximum = version === 3 ? historicalPoints[level] : undefined;
  if (legacyLevel(round.id) === level) return validLegacyRound(level, round, maximum);
  const location = version === 3 ? historicalCatalogLevel(round.id) : savedLevel(round.id);
  return location === level && validRound(level, round, undefined, maximum);
}

function rewardCompletions(rewards) {
  return Object.values(rewards.months).flatMap(record => record.completions);
}

function migrateLegacy(game) {
  const next = newGame();
  const completed = new Map();
  let unrecognizedEvent = false;
  if (game.version === 1) {
    if (LEVELS[game.level].size === 9) next.lastLevels[9] = game.level;
  } else {
    next.rewards = game.rewards;
    next.lastLevels = game.lastLevels;
    for (const { roundId, points } of rewardCompletions(game.rewards)) {
      if (legacyLevel(roundId) || catalogLevelForId(roundId)) completed.set(roundId, points);
      else unrecognizedEvent = true;
    }
  }
  for (const [level, round] of Object.entries(game.rounds)) {
    if (!Object.hasOwn(LEVELS, level) || (game.version === 1 && LEVELS[level].size === 6)) continue;
    if (round.award) completed.set(round.id, round.award);
  }
  for (const level of levels) {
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

function migrateV3(game) {
  const next = { ...newGame(), score: game.score, wins: game.wins, hardWins: game.hardWins,
    rewards: game.rewards, completed: [...game.completed], legacyHistoryIncomplete: game.legacyHistoryIncomplete };
  const completed = new Set(next.completed);
  for (const { roundId } of rewardCompletions(game.rewards)) {
    if (savedLevel(roundId)) completed.add(roundId);
    else next.legacyHistoryIncomplete = true;
  }
  next.completed = [...completed];
  const destinations = Object.fromEntries(levels.map(level => [level, savedLevel(game.rounds[level]?.id) ?? level]));
  next.level = destinations[game.level];
  next.lastLevels = { 6: destinations[game.lastLevels[6]], 9: destinations[game.lastLevels[9]] };
  const otherLevels = levels.filter(level => level !== game.level && game.rounds[level]);
  // Keep the displayed board, then prioritize unfinished boards in every tier.
  const priority = [game.level, ...otherLevels.filter(level => !game.rounds[level].award),
    ...otherLevels.filter(level => game.rounds[level].award)];
  for (const level of priority) {
    const round = game.rounds[level];
    if (!round || (!round.award && completed.has(round.id))) continue;
    const destination = destinations[level];
    if (!next.rounds[destination]) next.rounds[destination] = round;
    else if (!round.award) (next.queuedRounds[destination] ??= []).push(round);
  }
  return next;
}

function validQueuedRounds(game, completed) {
  if (!game.queuedRounds || Object.getPrototypeOf(game.queuedRounds) !== Object.prototype) return false;
  return Object.entries(game.queuedRounds).every(([level, queued]) => {
    if (!Object.hasOwn(LEVELS, level) || !Array.isArray(queued)) return false;
    const ids = [game.rounds[level]?.id, ...queued.map(round => round?.id)].filter(Boolean);
    return new Set(ids).size === ids.length &&
      queued.every(round => round && !round.award && validSavedRound(level, round, completed, game.version));
  });
}

export function readSave(raw) {
  if (raw === null) return newGame();
  const game = JSON.parse(raw);
  if (![1, 2, 3, 4].includes(game?.version) || !Object.hasOwn(LEVELS, game.level) ||
    !integer(game.score) || !integer(game.wins) || !integer(game.hardWins, game.wins)) {
    throw new Error('Invalid saved game');
  }
  if (game.version === 1 && LEVELS[game.level].size === 6 ||
    game.version !== 1 && (LEVELS[game.lastLevels?.[6]]?.size !== 6 ||
      LEVELS[game.lastLevels?.[9]]?.size !== 9 || !validRewards(game.rewards))) {
    throw new Error('Invalid saved game');
  }
  if (game.version < 3) {
    if (!levels.every(level => game.version === 1 && LEVELS[level].size === 6 ||
      validLegacyRound(level, game.rounds?.[level], historicalPoints[level]))) throw new Error('Invalid saved game');
    return migrateLegacy(game);
  }
  if (!Array.isArray(game.completed) || typeof game.legacyHistoryIncomplete !== 'boolean') {
    throw new Error('Invalid saved game');
  }
  const completed = new Set(game.completed);
  if (completed.size !== game.completed.length || !game.completed.every(savedLevel) ||
    !levels.every(level => validSavedRound(level, game.rounds?.[level], completed, game.version)) ||
    (game.version === 4 && !validQueuedRounds(game, completed))) {
    throw new Error('Invalid saved game');
  }
  return game.version === 3 ? migrateV3(game) : game;
}

function nextLibraryRound(game, level, current) {
  const entries = libraryEntries(level);
  const done = new Set(game.completed);
  for (const round of game.queuedRounds[level] ?? []) done.add(round.id);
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
  if (!round) return game.rounds[level] = nextAutomaticRound(game, level);
  const puzzle = puzzleForRound(level, round);
  if (puzzle && validRound(level, round, puzzle)) return round;
  const reset = puzzle && !game.completed.includes(round.id)
    ? roundWithPuzzle(puzzle) : nextAutomaticRound(game, level);
  game.rounds[level] = reset;
  return reset;
}

function takeQueuedRound(game, level) {
  const queued = game.queuedRounds[level];
  while (queued?.length) {
    const round = queued.shift();
    if (!queued.length) delete game.queuedRounds[level];
    const puzzle = puzzleForRound(level, round);
    if (puzzle && !round.award && !game.completed.includes(round.id) && validRound(level, round, puzzle)) return round;
  }
  return null;
}

export function resumeSavedRound(game, level) {
  const next = takeQueuedRound(game, level);
  if (!next) return false;
  const current = game.rounds[level];
  if (current && !current.award) (game.queuedRounds[level] ??= []).push(current);
  game.rounds[level] = next;
  return true;
}

export function advanceRound(game, level) {
  const next = nextAutomaticRound(game, level, game.rounds[level]);
  if (!next) return false;
  game.rounds[level] = next;
  return true;
}

function nextAutomaticRound(game, level, current) {
  const saved = LEVELS[level].size === 6 ? null : takeQueuedRound(game, level);
  return saved ?? nextLibraryRound(game, level, current);
}

export function libraryUsage(game, level) {
  const total = LIBRARY_TOTALS[level];
  const solved = game.completed.filter(id => hasCatalogPuzzle(level, id)).length;
  return { total, solved, remaining: total - solved };
}

// Entries of one multi-cell edit share a `batch` number so undo restores them
// together. Older readers ignore the field and undo those cells one at a time.
function trimUndo(undo) {
  while (undo.length > UNDO_LIMIT) {
    const { batch } = undo.shift();
    while (batch !== undefined && undo[0]?.batch === batch) undo.shift();
  }
}

export function editCell(round, index, value, marks = 0) {
  if (round.award || (round.values[index] === value && round.marks[index] === marks)) return false;
  round.undo.push({ index, value: round.values[index], marks: round.marks[index] });
  trimUndo(round.undo);
  round.values[index] = value;
  round.marks[index] = marks;
  return true;
}

export function handEntries(round, clues) {
  return round.values.flatMap((value, index) => !clues[index] && (value || round.marks[index]) ? [index] : []);
}

export function clearEntries(round, clues) {
  if (round.award) return [];
  const cells = handEntries(round, clues);
  if (!cells.length) return [];
  const batch = Math.max(0, ...round.undo.map(entry => entry.batch ?? 0)) + 1;
  for (const index of cells) {
    round.undo.push({ index, value: round.values[index], marks: round.marks[index], batch });
    round.values[index] = 0;
    round.marks[index] = 0;
  }
  trimUndo(round.undo);
  return cells;
}

export function undoEdit(round) {
  if (round.award) return null;
  const entry = round.undo.pop();
  if (!entry) return null;
  const restored = [entry];
  while (entry.batch !== undefined && round.undo.at(-1)?.batch === entry.batch) restored.push(round.undo.pop());
  for (const { index, value, marks } of restored) {
    round.values[index] = value;
    round.marks[index] = marks;
  }
  return Math.min(...restored.map(({ index }) => index));
}

export function awardCompletion(game, level, solution, at = Date.now()) {
  const round = game.rounds[level];
  if (!round || round.award || solution.length !== round.values.length ||
    !solution.every((value, i) => value === round.values[i]) ||
    game.completed.includes(round.id)) return false;
  const previouslyLocked = STICKERS.filter(({ field, target }) => game[field] < target);
  // Older in-progress warmups still settle with their recorded hint usage.
  round.award = LEVELS[level].points - (level === 'warmup' ? round.hints * 3 : 0);
  game.score += round.award;
  game.wins += 1;
  if (level === 'hard' || level === 'hard6') game.hardWins += 1;
  game.completed.push(round.id);
  recordCompletion(game.rewards, round.id, round.award, at);
  round.unlocked = previouslyLocked.filter(({ field, target }) => game[field] >= target).map(({ name }) => name);
  round.undo = [];
  return true;
}
