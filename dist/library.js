import { LEVELS } from './puzzles.js';
import counts from './library/manifest.js';
import membership from './library/membership.js';
import sixMembership from './library/membership6-new.js';

export const LIBRARY_TOTALS = Object.freeze(counts);

const loading = new Map();
const libraries = new Map();
const idLevels = groups => new Map(groups.flatMap(([level, ids]) => ids.map(id => [id, level])));
const previousLevels = idLevels(membership);
const currentLevels = idLevels([
  ...membership.filter(([level]) => LEVELS[level].size !== 6),
  ...sixMembership,
]);

export function catalogLevelForId(id) {
  return currentLevels.get(id) ?? previousLevels.get(id);
}

// Literal imports keep the catalogs available to the Edge Function bundler.
const catalogFiles = {
  warmup: () => import('./library/warmup.js'),
  easy: () => import('./library/easy.js'),
  medium: () => import('./library/medium.js'),
  hard: () => import('./library/hard.js'),
  easy6: () => import('./library/easy6.js'),
  medium6: () => import('./library/medium6.js'),
  hard6: () => import('./library/hard6.js'),
  'easy6-new': () => import('./library/easy6-new.js'),
  'medium6-new': () => import('./library/medium6-new.js'),
  'hard6-new': () => import('./library/hard6-new.js'),
};

function loadFile(name) {
  if (!loading.has(name)) {
    const pending = catalogFiles[name]().then(({ default: entries }) => {
      libraries.set(name, { entries, byId: new Map(entries.map(entry => [entry[0], entry])) });
      return entries;
    }).catch(error => {
      loading.delete(name);
      throw error;
    });
    loading.set(name, pending);
  }
  return loading.get(name);
}

function currentFile(level) {
  return LEVELS[level].size === 6 ? `${level}-new` : level;
}

// Request a fixed set of public catalogs before consulting household progress.
export function preloadLibraries() {
  const levels = Object.keys(LEVELS);
  const files = new Set([...levels.map(currentFile), ...levels.filter(level => LEVELS[level].size === 6)]);
  return Promise.allSettled([...files].map(loadFile));
}

export function loadLibrary(level) {
  if (!Object.hasOwn(LEVELS, level)) throw new RangeError('Invalid puzzle level');
  return loadFile(currentFile(level));
}

export function loadSavedPuzzle(level, id) {
  if (previousLevels.get(id) === level && !currentLevels.has(id)) return loadFile(level);
}

export function puzzleCatalogReady(level, id) {
  if (!Object.hasOwn(LEVELS, level)) return true;
  if (!libraries.has(currentFile(level))) return false;
  if (id && previousLevels.get(id) === level && !currentLevels.has(id)) return libraries.has(level);
  return true;
}

export function libraryEntries(level) {
  const library = libraries.get(currentFile(level));
  if (!library) throw new Error(`Puzzle library not loaded: ${level}`);
  return library.entries;
}

export function hasCatalogPuzzle(level, id) {
  return currentLevels.get(id) === level;
}

export function catalogPuzzle(level, id) {
  const file = hasCatalogPuzzle(level, id) ? currentFile(level) : level;
  const puzzle = libraries.get(file)?.byId.get(id);
  if (!puzzle) return undefined;
  const [, clues, solution] = puzzle;
  return { id, clues: Array.from(clues, Number), solution: Array.from(solution, Number) };
}
