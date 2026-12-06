import { shuffled } from '../games-common.js';

export const EGG_BANK_VERSION = 'egg-1';
export const EGG_SEED = 120502;
export const BOARD_SIZE = 8;
export const DIRECTIONS = Object.freeze({
  up: [0, -1], right: [1, 0], down: [0, 1], left: [-1, 0],
});
const SETTINGS = { low: [5, 2], high: [8, 4] };

function buildRoutes(difficulty) {
  const [length, turns] = SETTINGS[difficulty];
  const routes = [];
  function visit(cells, steps, turnCount) {
    if (turnCount > turns) return;
    if (steps.length === length) {
      if (turnCount === turns) {
        const key = cells.map(([x, y]) => `${x}${y}`).join('-');
        routes.push({ id: `egg-${key}`, key, cells, steps, length, turns, branches: length * 3 });
      }
      return;
    }
    const [x, y] = cells.at(-1);
    for (const [direction, [dx, dy]] of Object.entries(DIRECTIONS)) {
      const next = [x + dx, y + dy];
      if (next.some(value => value < 1 || value >= BOARD_SIZE - 1)) continue;
      if (cells.some(([a, b]) => a === next[0] && b === next[1])) continue;
      const turn = steps.length > 0 && direction !== steps.at(-1);
      visit([...cells, next], [...steps, direction], turnCount + Number(turn));
    }
  }
  for (let x = 1; x < BOARD_SIZE - 1; x++) {
    for (let y = 1; y < BOARD_SIZE - 1; y++) visit([[x, y]], [], 0);
  }
  // Exact ordered board positions define the visible board task. Paired routes also differ in motor sequence.
  return shuffled(routes, EGG_SEED + length);
}

const cache = new Map();
export function eggBank(difficulty) {
  if (!cache.has(difficulty)) {
    const routes = buildRoutes(difficulty);
    const practice = [];
    const pairs = [];
    const used = new Set();
    for (let index = 0; index < routes.length && pairs.length < 28; index++) {
      const first = routes[index];
      if (used.has(first.id)) continue;
      const second = routes.find(candidate => !used.has(candidate.id) &&
        candidate.steps.join() !== first.steps.join() &&
        candidate.cells[0].join() === first.cells[0].join() &&
        candidate.cells.at(-1).join() === first.cells.at(-1).join());
      if (!second) continue;
      used.add(first.id);
      used.add(second.id);
      pairs.push({ id: `egg-${difficulty}-pair-${pairs.length + 1}`, routes: [first, second] });
    }
    for (const route of routes) if (!used.has(route.id) && practice.length < 112) practice.push(route);
    cache.set(difficulty, { practice, pairs });
  }
  return cache.get(difficulty);
}
