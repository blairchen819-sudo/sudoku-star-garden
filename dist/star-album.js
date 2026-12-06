import { STAR_CARDS } from './media/constellations/catalog.js';
export { STAR_CARDS };

export const STAR_COLLECTION_ID = 'star-sudoku-constellations';
export const STAR_SCHEMA_VERSION = 2;

export const STAR_CARD_BY_ID = Object.freeze(Object.fromEntries(STAR_CARDS.map(card => [card.id, card])));
export const STAR_CARD_IDS = Object.freeze(STAR_CARDS.map(card => card.id));
export const STAR_CARD_TOTAL = STAR_CARDS.length;
const LEGACY_CARD_IDS = STAR_CARD_IDS.slice(0, 12);
const legacyCard = id => LEGACY_CARD_IDS.includes(id);

export function newStarAlbum() {
  return { collectionId: STAR_COLLECTION_ID, counts: {}, draws: {}, last: null };
}

export function normalizeStarAlbum(album) {
  if (!album || typeof album !== 'object') return newStarAlbum();
  const counts = {};
  for (const [id, value] of Object.entries(album.counts || {})) {
    if (legacyCard(id) && Number.isInteger(value) && value > 0) counts[id] = value;
  }
  const draws = {};
  for (const [roundId, draw] of Object.entries(album.draws || {})) {
    if (typeof roundId === 'string' && legacyCard(draw?.id) && typeof draw.first === 'boolean'
      && Number.isInteger(draw.count) && draw.count > 0) {
      draws[roundId] = { id: draw.id, first: draw.first, count: draw.count };
    }
  }
  let last = null;
  if (album.last && legacyCard(album.last.id) && typeof album.last.roundId === 'string'
    && typeof album.last.first === 'boolean' && Number.isInteger(album.last.count) && album.last.count > 0) {
    last = {
      id: album.last.id,
      first: album.last.first,
      count: album.last.count,
      roundId: album.last.roundId,
    };
  }
  const seed = validStarSeed(album.seed);
  return { collectionId: STAR_COLLECTION_ID, counts, draws, last, ...(seed ? { seed } : {}) };
}

export function validStarSeed(seed) {
  return typeof seed === 'string' && /^[0-9a-f]{32}$/.test(seed) ? seed : null;
}

export function randomStarSeed() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The family's card seed on the album: `seed` (the browser's authoritative seed) wins over the album's own.
 * Tabs that read a stale save still derive the same card for a round, because every tab uses that seed.
 * Other fields (such as the owed `pending` marker) pass through untouched.
 */
export function withStarSeed(album, seed) {
  const base = album && typeof album === 'object' ? album : newStarAlbum();
  return { ...base, seed: validStarSeed(seed) ?? validStarSeed(base.seed) ?? randomStarSeed() };
}

export function collectedStarCount(album) {
  return Object.keys(normalizeStarAlbum(album).counts).length;
}

function pickUniform(list, roll) {
  return list[roll % list.length];
}

// cyrb53: a 53-bit hash of seed and round id. If its output is uniform over 2^53 values, modulo 12 adds a bias
// below 2^-49; the hash is not proven uniform, so the unit test checks the spread over many rounds.
function cyrb53(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** v18 draw rule retained for existing pending rounds and old game.js imports. */
export function starCardFor(seed, roundId) {
  return pickUniform(LEGACY_CARD_IDS, cyrb53(`${seed}:${roundId}`));
}

/** Equal-probability draw across the full first-batch catalog. Inject rolls for tests. */
export function chooseStarCard(rolls = []) {
  const next = () => {
    if (rolls.length) return rolls.shift() >>> 0;
    return crypto.getRandomValues(new Uint32Array(1))[0];
  };
  return { id: pickUniform(LEGACY_CARD_IDS, next()) };
}

/** Idempotent per sudoku round id: one draw, duplicate counts, no score side effects. */
export function applyStarDraw(album, roundId, rolls) {
  const next = normalizeStarAlbum(album);
  if (next.draws[roundId]) {
    const draw = { ...next.draws[roundId], replayed: true };
    next.last = { id: draw.id, first: draw.first, count: draw.count, roundId };
    return { album: next, draw, applied: false };
  }
  next.seed ??= randomStarSeed();
  const chosen = rolls?.length ? chooseStarCard(rolls) : { id: starCardFor(next.seed, roundId) };
  const previous = next.counts[chosen.id] || 0;
  const countAfter = previous + 1;
  next.counts[chosen.id] = countAfter;
  const draw = {
    id: chosen.id,
    first: previous === 0,
    count: countAfter,
  };
  next.draws[roundId] = draw;
  next.last = { ...draw, roundId };
  return { album: next, draw, applied: true };
}

/** Settle one constellation card after a first valid sudoku award. */
export function settleStarDraw(game, roundId, rolls) {
  if (!game || typeof roundId !== 'string' || !roundId) return null;
  // A v18 page can dynamically import this module after the new worker takes control.
  if (Object.hasOwn(game.constellationsV2?.draws ?? {}, roundId) ||
      game.constellationsV2?.pending?.includes(roundId)) return null;
  game.constellations = normalizeStarAlbum(game.constellations);
  const { album, draw } = applyStarDraw(game.constellations, roundId, rolls);
  game.constellations = album;
  return { id: draw.id, first: draw.first, count: draw.count, replayed: Boolean(draw.replayed) };
}

const rare = new Set('cru umi lyr sco and peg sgr oph dra del pav tra'.split(' '));
export const STAR_WEIGHTS = Object.freeze(STAR_CARD_IDS.map(id =>
  Object.freeze({ id, weight: rare.has(id.slice('constellation-'.length)) ? 5 : 25 })));
export const STAR_WEIGHT_TOTAL = STAR_WEIGHTS.reduce((sum, card) => sum + card.weight, 0);
export const STAR_ROLL_LIMIT = 2 ** 53;

export function isStarAwardRoll(roll) {
  return roll < STAR_ROLL_LIMIT / 4;
}

// A uniform 53-bit roll gives exactly 25% at the threshold above. Modulo 660 gives each
// residue at most one extra input: absolute bias per card <= weight / 2^53 (<= 25 / 2^53).
// This bound is for the mapping; distribution of the hash itself is tested separately.
export function weightedStarCard(roll) {
  let slot = roll % STAR_WEIGHT_TOTAL;
  for (const { id, weight } of STAR_WEIGHTS) {
    if (slot < weight) return id;
    slot -= weight;
  }
}

export function starResultFor(seed, roundId) {
  if (!isStarAwardRoll(cyrb53(`stars:v2:award:${seed}:${roundId}`))) return null;
  return weightedStarCard(cyrb53(`stars:v2:card:${seed}:${roundId}`));
}

function undisputedLegacyCounts(legacy, weighted) {
  const counts = { ...legacy.counts };
  for (const id of Object.keys(weighted?.draws ?? {})) {
    const duplicate = legacy.draws[id]?.id;
    if (duplicate && counts[duplicate] && --counts[duplicate] === 0) delete counts[duplicate];
  }
  return counts;
}

export function combinedStarAlbum(game, witnesses = {}) {
  const legacy = normalizeStarAlbum(game.constellations);
  const current = game.constellationsV2;
  const witnessed = Object.fromEntries(Object.entries(witnesses).filter(([, draw]) => legacyCard(draw?.id)));
  const confirmed = { ...witnessed, ...current?.draws };
  const counts = undisputedLegacyCounts(legacy, { draws: confirmed });
  const draws = { ...legacy.draws, ...confirmed };
  for (const draw of Object.values(confirmed)) {
    if (draw.id) counts[draw.id] = (counts[draw.id] ?? 0) + 1;
  }
  // Repairs can remove a formerly counted draw. Derive both the current count
  // and the discovery/duplicate label from the same effective collection.
  for (const [roundId, draw] of Object.entries(draws)) {
    if (!draw.id) continue;
    const count = counts[draw.id] ?? 0;
    draws[roundId] = { ...draw, count, first: count === 1 };
  }
  const awardTimes = new Map(Object.values(game.rewards?.months ?? {}).flatMap(month =>
    month.completions.map(({ roundId, at }) => [roundId, at])));
  const activeIntents = new Set(current?.pending);
  const visible = Object.keys(draws).filter(id => draws[id].id && !activeIntents.has(id));
  // Existing historical saves may have no timestamps on their old reward rows.
  const legacyLast = legacy.last?.roundId;
  const weightedLast = current?.last?.roundId;
  const preferred = id => id === weightedLast ? 2 : id === legacyLast ? 1 : 0;
  const time = id => awardTimes.get(id) ?? draws[id].at ?? 0;
  // Untimed history keeps its existing last hints. Equal times otherwise use roundId order.
  visible.sort((a, b) => time(a) - time(b) || (!time(a) ? preferred(a) - preferred(b) : 0)
    || (a < b ? -1 : a > b ? 1 : 0));
  const lastId = visible.at(-1);
  return { ...legacy, counts, draws, last: lastId ? { ...draws[lastId], roundId: lastId } : null };
}

export function weightedDrawForLedger(seed, roundId, ledger, legacy) {
  const existing = legacy.draws[roundId];
  if (existing) return { ...existing, rule: 'legacy' };
  const id = starResultFor(seed, roundId);
  if (!id) return { id: null, first: false, count: 0 };
  const witnessed = Object.fromEntries(Object.entries(ledger.legacyWitnesses ?? {})
    .filter(([, draw]) => legacyCard(draw?.id)).map(([id, draw]) => [id, { ...draw, rule: 'legacy' }]));
  const confirmed = { ...witnessed, ...ledger.draws };
  const counts = undisputedLegacyCounts(legacy, { draws: confirmed });
  for (const draw of Object.values(confirmed)) {
    if (draw.rule === 'legacy' && draw.id) counts[draw.id] = (counts[draw.id] ?? 0) + 1;
  }
  const previous = (counts[id] ?? 0) + (ledger.counts[id] ?? 0);
  return { id, first: previous === 0, count: previous + 1 };
}

export function starDrawForRound(game, roundId, witnesses) {
  if (game.constellationsV2?.pending?.includes(roundId)) return undefined;
  return combinedStarAlbum(game, witnesses).draws[roundId];
}
