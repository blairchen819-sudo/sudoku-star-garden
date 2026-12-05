import { LEVELS } from './puzzles.js';
import counts from './library/manifest.js';
import membership from './library/membership.js';

export const LIBRARY_TOTALS = Object.freeze(counts);

const loading = new Map();
const libraries = new Map();
const levelsById = new Map(membership.flatMap(([level, ids]) => ids.map(id => [id, level])));

export function catalogLevelForId(id) {
  return levelsById.get(id);
}

export function loadLibrary(level) {
  if (!Object.hasOwn(LEVELS, level)) throw new RangeError('Invalid puzzle level');
  if (!loading.has(level)) {
    const pending = import(`./library/${level}.js`).then(({ default: entries }) => {
      libraries.set(level, { entries, byId: new Map(entries.map(entry => [entry[0], entry])) });
      return entries;
    }).catch(error => {
      loading.delete(level);
      throw error;
    });
    loading.set(level, pending);
  }
  return loading.get(level);
}

export function libraryEntries(level) {
  const library = libraries.get(level);
  if (!library) throw new Error(`Puzzle library not loaded: ${level}`);
  return library.entries;
}

export function hasCatalogPuzzle(level, id) {
  return catalogLevelForId(id) === level;
}

export function catalogPuzzle(level, id) {
  const puzzle = libraries.get(level)?.byId.get(id);
  if (!puzzle) return undefined;
  const [, clues, solution] = puzzle;
  return { id, clues: Array.from(clues, Number), solution: Array.from(solution, Number) };
}
