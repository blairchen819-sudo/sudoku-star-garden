import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STAR_CARD_IDS, STAR_CARD_TOTAL, STAR_COLLECTION_ID, STAR_SCHEMA_VERSION,
  applyStarDraw, chooseStarCard, newStarAlbum, normalizeStarAlbum, settleStarDraw, starCardFor, withStarSeed,
} from '../dist/star-album.js';
import { awardCompletion, newGame, newRound, readSave } from '../dist/progress.js';
import { readFamily } from '../dist/family.js';
import { puzzleFor } from '../dist/puzzles.js';
import { monthlyProgress } from '../dist/rewards.js';

test('Edna schema 2 retains the first twelve ids and their order', () => {
  assert.equal(STAR_SCHEMA_VERSION, 2);
  assert.equal(STAR_COLLECTION_ID, 'star-sudoku-constellations');
  assert.equal(STAR_CARD_TOTAL, 36);
  assert.deepEqual(STAR_CARD_IDS.slice(0, 12), [
    'constellation-ori', 'constellation-cas', 'constellation-cru', 'constellation-uma',
    'constellation-umi', 'constellation-cyg', 'constellation-lyr', 'constellation-aql',
    'constellation-sco', 'constellation-tau', 'constellation-gem', 'constellation-leo',
  ]);
});

test('star draws are equal-probability across the v18 catalog', () => {
  const hits = new Map();
  for (let index = 0; index < 12; index += 1) {
    const { id } = chooseStarCard([index]);
    assert.equal(id, STAR_CARD_IDS[index % 12]);
    hits.set(id, (hits.get(id) || 0) + 1);
  }
  assert.equal(hits.size, 12);
});

test('a seeded card is equal-probability across the v18 catalog for many rounds', () => {
  const seed = 'abcdef01'.repeat(4);
  const hits = new Map(STAR_CARD_IDS.slice(0, 12).map(id => [id, 0]));
  for (let index = 0; index < 12000; index += 1) {
    const id = starCardFor(seed, `round-${index}`);
    hits.set(id, hits.get(id) + 1);
  }
  assert.equal(hits.size, 12);
  for (const count of hits.values()) assert.ok(count >= 900 && count <= 1100, `count ${count} outside 900–1100`);
});

test('the same seed and round id always give the same card, and different seeds vary it', () => {
  const seed = 'f'.repeat(31) + '0';
  assert.equal(starCardFor(seed, 'round-a'), starCardFor(seed, 'round-a'));
  const cards = new Set(Array.from({ length: 40 }, (_, index) => starCardFor(`${index}`.padStart(32, '0'), 'round-a')));
  assert.ok(cards.size > 1);
});

test('tabs holding stale copies of one save settle a round to the same card and the same album', () => {
  const game = { constellations: withStarSeed(newStarAlbum()) };
  const stale = { constellations: structuredClone(game.constellations) };
  const first = settleStarDraw(game, 'round-shared');
  const second = settleStarDraw(stale, 'round-shared');
  assert.equal(second.id, first.id);
  assert.equal(second.replayed, false);
  assert.equal(second.first, true);
  assert.deepEqual(stale.constellations, game.constellations);
  assert.equal(stale.constellations.counts[first.id], 1);
});

test('withStarSeed keeps the owed marker and never replaces a stored seed', () => {
  const owed = withStarSeed({ ...newStarAlbum(), pending: ['round-owed'] });
  assert.deepEqual(owed.pending, ['round-owed']);
  assert.match(owed.seed, /^[0-9a-f]{32}$/);
  assert.equal(withStarSeed(owed).seed, owed.seed);
  assert.equal(normalizeStarAlbum({ seed: 'not-a-seed' }).seed, undefined);
  assert.equal(normalizeStarAlbum(owed).seed, owed.seed);
});

test('the browser seed replaces a stale or missing album seed, and stale tabs then draw the same card', () => {
  const authoritative = 'c'.repeat(32);
  assert.equal(withStarSeed({ ...newStarAlbum(), seed: 'd'.repeat(32) }, authoritative).seed, authoritative);
  assert.equal(withStarSeed({ ...newStarAlbum(), seed: 'd'.repeat(32) }, 'bad').seed, 'd'.repeat(32));
  const fresh = { constellations: withStarSeed(newStarAlbum(), authoritative) };
  const seedless = { constellations: withStarSeed({ counts: {}, draws: {} }, authoritative) };
  assert.equal(settleStarDraw(seedless, 'round-x').id, settleStarDraw(fresh, 'round-x').id);
  assert.equal(seedless.constellations.seed, authoritative);
});

test('applyStarDraw is idempotent per round id and counts duplicates', () => {
  let album = newStarAlbum();
  const first = applyStarDraw(album, 'round-a', [0]);
  album = first.album;
  assert.equal(first.applied, true);
  assert.equal(first.draw.id, 'constellation-ori');
  assert.equal(first.draw.first, true);
  assert.equal(first.draw.count, 1);

  const replay = applyStarDraw(album, 'round-a', [7]);
  assert.equal(replay.applied, false);
  assert.equal(replay.draw.id, 'constellation-ori');
  assert.equal(replay.draw.replayed, true);
  assert.equal(replay.album.counts['constellation-ori'], 1);

  const second = applyStarDraw(replay.album, 'round-b', [0]);
  assert.equal(second.draw.first, false);
  assert.equal(second.draw.count, 2);
  assert.equal(second.album.counts['constellation-ori'], 2);
});

test('first valid sudoku settlement draws one card without bonus points', () => {
  const at = Date.parse('2026-12-06T02:00:00Z');
  const family = readFamily(null, true);
  const level = 'warmup';
  const round = newRound(level);
  const { solution } = puzzleFor(level);
  family.rounds[level] = round;
  family.level = level;
  round.values = [...solution];

  assert.equal(awardCompletion(family, level, solution, at), true);
  const draw = settleStarDraw(family, round.id, [2]);
  assert.equal(draw.id, 'constellation-cru');
  assert.equal(draw.first, true);
  assert.equal(family.constellations.counts[draw.id], 1);
  assert.equal(family.constellations.draws[round.id].id, draw.id);
  assert.equal(monthlyProgress(family.rewards, at).earned, round.award);
  assert.equal(family.score, round.award);

  // Same board again: no second award and settle only replays the stored draw.
  assert.equal(awardCompletion(family, level, solution, at + 1), false);
  const again = settleStarDraw(family, round.id, [9]);
  assert.equal(again.replayed, true);
  assert.equal(again.id, draw.id);
  assert.equal(family.constellations.counts[draw.id], 1);
});

test('wrong fill and already-settled boards do not create constellation draws', () => {
  const family = readFamily(null, true);
  const level = 'easy6';
  const round = newRound(level);
  const { solution, clues } = puzzleFor(level);
  family.rounds[level] = round;
  const wrong = solution.map((value, index) => (clues[index] ? value : (value % 6) + 1));
  round.values = wrong;
  assert.equal(awardCompletion(family, level, solution), false);
  assert.equal(family.constellations, undefined);

  round.values = [...solution];
  assert.equal(awardCompletion(family, level, solution), true);
  settleStarDraw(family, round.id, [1]);
  const before = structuredClone(family.constellations);
  assert.equal(awardCompletion(family, level, solution), false);
  assert.deepEqual(family.constellations, before);
});

// v11 keeps family.js free of the public-only album module; the album is created at the first draw.
test('legacy family upgrade reads as an empty album without retroactive draws', () => {
  const legacy = newGame();
  for (const level of Object.keys(legacy.rounds)) legacy.rounds[level] = newRound(level);
  const { solution } = puzzleFor('warmup');
  legacy.rounds.warmup.values = [...solution];
  assert.equal(awardCompletion(legacy, 'warmup', solution), true);
  const raw = JSON.stringify(legacy);
  const family = readFamily(raw, true);
  assert.equal(family.constellations, undefined);
  const album = normalizeStarAlbum(family.constellations);
  assert.equal(album.collectionId, STAR_COLLECTION_ID);
  assert.deepEqual(album.counts, {});
  assert.deepEqual(album.draws, {});
  assert.equal(awardCompletion(family, 'warmup', solution), false);
  assert.equal(family.constellations, undefined);
  assert.equal(family.score, legacy.score);
  assert.ok(family.dino);
  assert.equal(family.completed.includes(legacy.rounds.warmup.id), true);
});

test('existing v6 family saves without constellations normalize to empty album', () => {
  const family = readFamily(null, true);
  delete family.constellations;
  const restored = readFamily(JSON.stringify(family), false);
  assert.deepEqual(normalizeStarAlbum(restored.constellations).counts, {});
  assert.equal(typeof restored.dino.album.counts, 'object');
});

test('progress readSave path stays independent of constellation namespace', () => {
  const game = newGame();
  for (const level of Object.keys(game.rounds)) game.rounds[level] = newRound(level);
  const restored = readSave(JSON.stringify(game));
  assert.equal(restored.constellations, undefined);
});
