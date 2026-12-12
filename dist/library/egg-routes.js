import { shuffled } from '../games-common.js';

// Legacy v1 constants preserved only for historical egg-1 queries/in-flight rounds.
export const EGG_BANK_VERSION = 'egg-1';
export const EGG_SEED = 120502;
export const BOARD_SIZE = 8;
export const DIRECTIONS = Object.freeze({
  up: [0, -1], right: [1, 0], down: [0, 1], left: [-1, 0],
});
const SETTINGS = { low: [5, 2], high: [8, 4] };

function buildLegacyRoutes(difficulty) {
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
  return shuffled(routes, EGG_SEED + length);
}

const legacyCache = new Map();
export function eggBank(difficulty) {
  if (!legacyCache.has(difficulty)) {
    const routes = buildLegacyRoutes(difficulty);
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
    legacyCache.set(difficulty, { practice, pairs });
  }
  return legacyCache.get(difficulty);
}

// --- New 5x5 Egg Memory Engine (egg-memory-v1) ---

export const EGG_MEMORY_BANK_VERSION = 'egg-memory-v1';
export const EGG_OBSERVATION_DIFFICULTY = 'step-3';
export const EGG_OBSERVATION_CONDITION = 'fixed-3step-6s-no-rewatch';
export const EGG_GRID_SIZE = 5;
export const EGG_CELL_COUNT = EGG_GRID_SIZE * EGG_GRID_SIZE;
export const EGG_LANDMARKS = Object.freeze({
  0: 'fern', 4: 'pond', 10: 'rocks', 19: 'fern', 20: 'pond', 24: 'rocks',
});
export const EGG_TERRAIN_NAMES = Object.freeze({
  fern: '蕨叶', pond: '水塘', rocks: '石头',
});
export const EGG_DIRS = Object.freeze([
  Object.freeze({ id: 'up', glyph: '↑', name: '上', dx: 0, dy: -1, bit: 1 }),
  Object.freeze({ id: 'right', glyph: '→', name: '右', dx: 1, dy: 0, bit: 2 }),
  Object.freeze({ id: 'down', glyph: '↓', name: '下', dx: 0, dy: 1, bit: 4 }),
  Object.freeze({ id: 'left', glyph: '←', name: '左', dx: -1, dy: 0, bit: 8 }),
]);
const DIR_BY_ID = Object.fromEntries(EGG_DIRS.map(item => [item.id, item]));
const DIR_BY_GLYPH = Object.fromEntries(EGG_DIRS.map(item => [item.glyph, item]));
const OPPOSITE_DIR = Object.freeze({ up: 'down', down: 'up', left: 'right', right: 'left' });

export const EGG_LAYOUTS = Object.freeze({
  '5x5-open': Object.freeze({ id: '5x5-open', blocked: Object.freeze([]) }),
  '5x5-boulder-1': Object.freeze({ id: '5x5-boulder-1', blocked: Object.freeze([6, 18]) }),
  '5x5-boulder-2': Object.freeze({ id: '5x5-boulder-2', blocked: Object.freeze([8, 16]) }),
  '5x5-boulder-3': Object.freeze({ id: '5x5-boulder-3', blocked: Object.freeze([7, 17]) }),
  '5x5-boulder-4': Object.freeze({ id: '5x5-boulder-4', blocked: Object.freeze([11, 13]) }),
  '5x5-boulder-5': Object.freeze({ id: '5x5-boulder-5', blocked: Object.freeze([1, 23]) }),
  '5x5-boulder-6': Object.freeze({ id: '5x5-boulder-6', blocked: Object.freeze([3, 21]) }),
  '5x5-boulder-7': Object.freeze({ id: '5x5-boulder-7', blocked: Object.freeze([5, 14]) }),
  '5x5-boulder-8': Object.freeze({ id: '5x5-boulder-8', blocked: Object.freeze([9, 15]) }),
});
export const EGG_LAYOUT_IDS = Object.freeze(Object.keys(EGG_LAYOUTS));

const blockedSets = new Map(
  EGG_LAYOUT_IDS.map(id => [id, new Set(EGG_LAYOUTS[id].blocked)]),
);

export function isWalkable(cell, layoutId = '5x5-open') {
  const blocked = blockedSets.get(layoutId);
  return Boolean(blocked) && Number.isInteger(cell) && cell >= 0 && cell < EGG_CELL_COUNT && !blocked.has(cell);
}

export function blockedCellsForLayout(layoutId = '5x5-open') {
  return EGG_LAYOUTS[layoutId]?.blocked ?? [];
}

export function previewDurationMs(length) {
  return length <= 6 ? 6000 : (6 + (length - 6)) * 1000;
}

export function offsetCell(cell, dirOrMove, layoutId = '5x5-open') {
  const move = typeof dirOrMove === 'string' ? DIR_BY_ID[dirOrMove] ?? DIR_BY_GLYPH[dirOrMove] : dirOrMove;
  if (!move || !isWalkable(cell, layoutId)) return -1;
  const x = cell % EGG_GRID_SIZE + move.dx;
  const y = Math.floor(cell / EGG_GRID_SIZE) + move.dy;
  if (x < 0 || x >= EGG_GRID_SIZE || y < 0 || y >= EGG_GRID_SIZE) return -1;
  const target = y * EGG_GRID_SIZE + x;
  return isWalkable(target, layoutId) ? target : -1;
}

export function directionBetween(fromCell, toCell, layoutId = '5x5-open') {
  if (!isWalkable(fromCell, layoutId) || !isWalkable(toCell, layoutId)) return null;
  const dx = toCell % EGG_GRID_SIZE - fromCell % EGG_GRID_SIZE;
  const dy = Math.floor(toCell / EGG_GRID_SIZE) - Math.floor(fromCell / EGG_GRID_SIZE);
  return EGG_DIRS.find(item => item.dx === dx && item.dy === dy) ?? null;
}

function neighborMask(cell, layoutId) {
  let mask = 0;
  let count = 0;
  for (const move of EGG_DIRS) {
    if (offsetCell(cell, move, layoutId) >= 0) {
      mask |= move.bit;
      count += 1;
    }
  }
  return { mask, count };
}

export function routeStats(cells, layoutId = '5x5-open') {
  if (!Array.isArray(cells) || cells.length < 2 || !isWalkable(cells[0], layoutId)) return null;
  const steps = [];
  const glyphs = [];
  const masks = [];
  let branches = 0;
  let turns = 0;
  for (let i = 0; i < cells.length; i++) {
    if (!isWalkable(cells[i], layoutId)) return null;
    const { mask, count } = neighborMask(cells[i], layoutId);
    masks.push(mask);
    if (i < cells.length - 1) branches += count;
    if (i > 0) {
      const move = directionBetween(cells[i - 1], cells[i], layoutId);
      if (!move) return null;
      if (steps.length && OPPOSITE_DIR[steps.at(-1)] === move.id) return null;
      if (steps.length && steps.at(-1) !== move.id) turns += 1;
      steps.push(move.id);
      glyphs.push(move.glyph);
    }
  }
  const dirs = glyphs.join('');
  return {
    layout: layoutId,
    cells: [...cells],
    steps,
    dirs,
    length: steps.length,
    turns,
    branches,
    branchProfile: masks.join('-'),
    revisits: cells.length - new Set(cells).size,
    signature: `${layoutId}:${cells[0]}:${cells.join('-')}:${dirs}`,
  };
}

export function routeSignature(cells, layoutId = '5x5-open') {
  return routeStats(cells, layoutId)?.signature ?? null;
}

export function parseSeenSignature(entry) {
  if (typeof entry !== 'string') return null;
  const parts = entry.split(':');
  if (parts.length !== 4) return null;
  const [layoutId, startText, pathText, dir] = parts;
  if (!Object.hasOwn(EGG_LAYOUTS, layoutId) || !/^\d+$/.test(startText)) return null;
  const cells = pathText.split('-').map(Number);
  if (cells[0] !== Number(startText) || cells.some(c => !Number.isInteger(c))) return null;
  const stats = routeStats(cells, layoutId);
  if (!stats || stats.dirs !== dir) return null;
  return { ...stats, branchKey: `${stats.dirs}|${stats.branchProfile}` };
}

export const TEACHING_ROUTE = Object.freeze({
  id: 'egg-teach-3-1',
  ...routeStats([16, 11, 12, 7], '5x5-open'),
});

function enumerateRoutes(length, layoutId = '5x5-open') {
  const routes = [];
  const walk = (cells, steps) => {
    if (steps.length === length) {
      if (new Set(steps).size >= 2) {
        routes.push(routeStats(cells, layoutId));
      }
      return;
    }
    const last = cells.at(-1);
    for (const move of EGG_DIRS) {
      if (steps.length && OPPOSITE_DIR[steps.at(-1)] === move.id) continue;
      const next = offsetCell(last, move, layoutId);
      if (next >= 0) walk([...cells, next], [...steps, move.id]);
    }
  };
  for (let start = 0; start < EGG_CELL_COUNT; start++) {
    if (isWalkable(start, layoutId)) walk([start], []);
  }
  return routes;
}

let cachedPool = null;
function ensurePools() {
  if (cachedPool) return cachedPool;
  const all3Open = enumerateRoutes(3, '5x5-open');
  // Select 32 disjoint 3-route sessions (96 distinct 3-step routes) with turns = 2 and
  // matched branch counts (16 sessions with branches = 10, 16 sessions with branches = 11).
  const ordered3 = shuffled(
    all3Open.filter(route => route.turns === 2 && route.signature !== TEACHING_ROUTE.signature),
    20261207,
  );
  const sessions = [];
  const usedRoutes = new Set([TEACHING_ROUTE.signature]);
  for (const targetBranches of [10, 11]) {
    const bucket = ordered3.filter(route => route.branches === targetBranches && !usedRoutes.has(route.signature));
    let created = 0;
    while (created < 16) {
      const picked = [];
      const usedDirs = new Set();
      const usedStarts = new Set();
      for (const candidate of bucket) {
        if (usedRoutes.has(candidate.signature)) continue;
        if (usedDirs.has(candidate.dirs) || usedStarts.has(candidate.cells[0])) continue;
        picked.push(candidate);
        usedDirs.add(candidate.dirs);
        usedStarts.add(candidate.cells[0]);
        if (picked.length === 3) break;
      }
      if (picked.length < 3) break;
      const sessionNumber = sessions.length + 1;
      const sessionId = `egg-obs-${String(sessionNumber).padStart(2, '0')}`;
      const routes = picked.map((route, idx) => {
        usedRoutes.add(route.signature);
        return Object.freeze({
          ...route,
          id: `${sessionId}-${idx + 1}`,
        });
      });
      sessions.push(Object.freeze({
        id: sessionId,
        difficulty: EGG_OBSERVATION_DIFFICULTY,
        condition: EGG_OBSERVATION_CONDITION,
        bank_version: EGG_MEMORY_BANK_VERSION,
        turns: 2,
        branches: targetBranches,
        routes: Object.freeze(routes),
      }));
      created++;
    }
  }
  const observationRouteSigs = new Set(sessions.flatMap(session => session.routes.map(route => route.signature)));
  cachedPool = {
    all3Open,
    all4Open: enumerateRoutes(4, '5x5-open'),
    sessions: Object.freeze(sessions),
    observationRouteSigs,
  };
  return cachedPool;
}

export function observationSessions() {
  return ensurePools().sessions;
}

export function observationExcludedSignatures() {
  return ensurePools().observationRouteSigs;
}

function defaultRandom() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] / 4294967296;
}

function pickRandom(list, rand) {
  return list[Math.floor(rand() * list.length)];
}

function randomWalk(length, layoutId, rand, { requireRevisit = false } = {}) {
  const starts = [];
  for (let cell = 0; cell < EGG_CELL_COUNT; cell++) {
    if (isWalkable(cell, layoutId)) starts.push(cell);
  }
  const start = pickRandom(starts, rand);
  const cells = [start];
  const steps = [];
  for (let step = 0; step < length; step++) {
    const prevDir = steps.at(-1);
    const options = EGG_DIRS.filter(move => {
      if (prevDir && OPPOSITE_DIR[prevDir] === move.id) return false;
      return offsetCell(cells.at(-1), move, layoutId) >= 0;
    });
    if (!options.length) return null;
    const move = pickRandom(options, rand);
    steps.push(move.id);
    cells.push(offsetCell(cells.at(-1), move, layoutId));
  }
  if (new Set(steps).size < 2) return null;
  if (requireRevisit && new Set(cells).size === cells.length) return null;
  return routeStats(cells, layoutId);
}

function findLongCandidate(length, layouts, rand, accept, { requireRevisit = false, maxAttempts = 600 } = {}) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const layoutId = pickRandom(layouts, rand);
    const candidate = randomWalk(length, layoutId, rand, { requireRevisit });
    if (candidate && accept(candidate)) return candidate;
  }
  // Bounded deterministic DFS fallback when random sampling misses rare remaining combinations.
  for (const layoutId of layouts) {
    let found = null;
    let budget = 15000;
    const visit = (cells, steps) => {
      if (found || --budget <= 0) return;
      if (steps.length === length) {
        if (new Set(steps).size >= 2 && (!requireRevisit || new Set(cells).size < cells.length)) {
          const stats = routeStats(cells, layoutId);
          if (stats && accept(stats)) found = stats;
        }
        return;
      }
      const order = [...EGG_DIRS];
      const offset = Math.floor(rand() * 4);
      for (let i = 0; i < 4; i++) {
        const move = order[(i + offset) % 4];
        if (steps.length && OPPOSITE_DIR[steps.at(-1)] === move.id) continue;
        const next = offsetCell(cells.at(-1), move, layoutId);
        if (next >= 0) visit([...cells, next], [...steps, move.id]);
        if (found) return;
      }
    };
    const starts = Array.from({ length: EGG_CELL_COUNT }, (_, i) => i).filter(c => isWalkable(c, layoutId));
    const startOffset = Math.floor(rand() * Math.max(1, starts.length));
    for (let i = 0; i < starts.length; i++) {
      visit([starts[(i + startOffset) % starts.length]], []);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Select an unseen daily route of `length` (>= 3) without replacement.
 * - Phase 1: rotates through unseen direction sequences first on the primary 5x5-open board.
 * - Phase 2: once finite direction sequences are traversed, expands walkable layouts while avoiding
 *   the most recent 31 direction sequences, previously seen exact route signatures, and mere
 *   translations with identical local branch structure.
 * - Exhausted: returns null if no qualifying non-repeating variant exists.
 */
export function nextDailyRoute(length, seenRecords = [], {
  random = defaultRandom,
  layouts = EGG_LAYOUT_IDS,
  excludeSigs = null,
  requireRevisit = false,
  candidatesByLayout = null,
} = {}) {
  if (!Number.isInteger(length) || length < 3) return null;
  const pools = ensurePools();
  const blocked = new Set([TEACHING_ROUTE.signature, ...pools.observationRouteSigs]);
  if (excludeSigs) for (const sig of excludeSigs) blocked.add(sig);

  const parsedSeen = [];
  const seenDirs = new Set();
  const seenSigs = new Set();
  const seenBranchKeys = new Set();
  for (const entry of seenRecords) {
    const parsed = typeof entry === 'string' ? parseSeenSignature(entry) : entry;
    if (!parsed) continue;
    parsedSeen.push(parsed);
    seenDirs.add(parsed.dirs);
    seenSigs.add(parsed.signature);
    seenBranchKeys.add(`${parsed.dirs}|${parsed.branchProfile}`);
  }
  const recent31Dirs = new Set(parsedSeen.slice(-31).map(item => item.dirs));
  const primaryLayout = layouts[0] ?? '5x5-open';

  if (candidatesByLayout || length <= 4) {
    const getPool = layoutId => {
      if (candidatesByLayout) return candidatesByLayout[layoutId] ?? [];
      if (layoutId === '5x5-open' && length === 3) return pools.all3Open;
      if (layoutId === '5x5-open' && length === 4) return pools.all4Open;
      return enumerateRoutes(length, layoutId);
    };

    // Phase 1: unseen direction sequences on primary layout.
    const primaryPool = getPool(primaryLayout).filter(route =>
      !seenDirs.has(route.dirs) && !seenSigs.has(route.signature) && !blocked.has(route.signature));
    if (primaryPool.length) {
      const byDir = new Map();
      for (const route of primaryPool) {
        let group = byDir.get(route.dirs);
        if (!group) byDir.set(route.dirs, group = []);
        group.push(route);
      }
      const chosenDir = pickRandom([...byDir.keys()], random);
      return pickRandom(byDir.get(chosenDir), random);
    }

    // Phase 2: finite directions exhausted -> expand walkable layouts, avoid last 31 dirs and translations.
    const phase2 = [];
    for (const layoutId of layouts) {
      for (const route of getPool(layoutId)) {
        if (recent31Dirs.has(route.dirs)) continue;
        if (seenSigs.has(route.signature) || blocked.has(route.signature)) continue;
        if (seenBranchKeys.has(`${route.dirs}|${route.branchProfile}`)) continue;
        phase2.push(route);
      }
    }
    if (!phase2.length) return null;
    const byDir = new Map();
    for (const route of phase2) {
      let group = byDir.get(route.dirs);
      if (!group) byDir.set(route.dirs, group = []);
      group.push(route);
    }
    const chosenDir = pickRandom([...byDir.keys()], random);
    return pickRandom(byDir.get(chosenDir), random);
  }

  // Length >= 5: fast randomized walk preferring unseen direction sequences on primary layout first.
  const phase1 = findLongCandidate(length, [primaryLayout], random, route =>
    !seenDirs.has(route.dirs) && !seenSigs.has(route.signature) && !blocked.has(route.signature),
  { requireRevisit });
  if (phase1) return phase1;

  return findLongCandidate(length, layouts, random, route =>
    !recent31Dirs.has(route.dirs) && !seenSigs.has(route.signature) &&
    !blocked.has(route.signature) && !seenBranchKeys.has(`${route.dirs}|${route.branchProfile}`),
  { requireRevisit });
}
