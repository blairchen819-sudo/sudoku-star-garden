import { LEVELS, puzzleFor } from './puzzles.js';
import { newRewards, recordCompletion, validRewards } from './rewards.js';

export const LEGACY_SAVE_KEY = 'sudoku-star-garden-v1';
export const SAVE_KEY = 'sudoku-star-garden-v2';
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
  const { clues, id } = puzzleFor(level, serial);
  return {
    serial, id, values: [...clues], marks: clues.map(() => 0),
    hints: 0, undo: [], award: 0, unlocked: [],
  };
}

export function newGame() {
  return {
    version: 2, level: 'warmup', score: 0, wins: 0, hardWins: 0,
    lastLevels: { 6: 'easy6', 9: 'easy' }, rewards: newRewards(),
    rounds: Object.fromEntries(Object.keys(LEVELS).map((level) => [level, newRound(level)])),
  };
}

const integer = (value, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) && value >= 0 && value <= max;

function validRound(level, round) {
  if (!round || !integer(round.serial, Number.MAX_SAFE_INTEGER - 1)) return false;
  const { size } = LEVELS[level];
  const { clues, solution, id } = puzzleFor(level, round.serial);
  const maskLimit = (1 << size) - 1;
  const validValue = (value, i) => integer(value, size) && (!clues[i] || clues[i] === value);
  return round.id === id &&
    Array.isArray(round.values) && round.values.length === clues.length &&
    round.values.every(validValue) &&
    Array.isArray(round.marks) && round.marks.length === clues.length &&
    round.marks.every((value, i) => integer(value, maskLimit) && (!round.values[i] || !value)) &&
    integer(round.hints, HINT_LIMIT) && integer(round.award, LEVELS[level].points) &&
    (!round.award || solution.every((value, i) => value === round.values[i])) &&
    Array.isArray(round.unlocked) && round.unlocked.every((name) => STICKERS.some((sticker) => sticker.name === name)) &&
    Array.isArray(round.undo) && round.undo.length <= 150 &&
    round.undo.every((entry) => entry && integer(entry.index, clues.length - 1) &&
      !clues[entry.index] && validValue(entry.value, entry.index) && integer(entry.marks, maskLimit) &&
      (!entry.value || !entry.marks));
}

export function readSave(raw) {
  if (raw === null) return newGame();
  const game = JSON.parse(raw);
  if (![1, 2].includes(game?.version) || !Object.hasOwn(LEVELS, game.level) ||
    !integer(game.score) || !integer(game.wins) || !integer(game.hardWins, game.wins) ||
    !Object.keys(LEVELS).every((level) => game.version === 1 && LEVELS[level].size === 6 ||
      validRound(level, game.rounds?.[level]))) {
    throw new Error('Invalid saved game');
  }
  if (game.version === 1) {
    if (LEVELS[game.level].size === 6) throw new Error('Invalid saved game');
    const { lastLevels, rewards, rounds } = newGame();
    if (LEVELS[game.level].size === 9) lastLevels[9] = game.level;
    for (const level of Object.keys(rounds)) {
      if (LEVELS[level].size !== 6) rounds[level] = game.rounds[level];
    }
    return { ...game, version: 2, lastLevels, rewards, rounds };
  }
  if (LEVELS[game.lastLevels?.[6]]?.size !== 6 || LEVELS[game.lastLevels?.[9]]?.size !== 9 ||
    !validRewards(game.rewards)) throw new Error('Invalid saved game');
  return game;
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
  if (round.award || !solution.every((value, i) => value === round.values[i])) return false;
  const previouslyLocked = STICKERS.filter(({ field, target }) => game[field] < target);
  round.award = Math.max(1, LEVELS[level].points - round.hints * 3);
  game.score += round.award;
  game.wins += 1;
  if (level === 'hard' || level === 'hard6') game.hardWins += 1;
  recordCompletion(game.rewards, round.id, round.award, at);
  round.unlocked = previouslyLocked.filter(({ field, target }) => game[field] >= target).map(({ name }) => name);
  round.undo = [];
  return true;
}
