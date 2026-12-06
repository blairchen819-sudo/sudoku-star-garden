import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STAR_CARD_IDS, STAR_ROLL_LIMIT, STAR_WEIGHTS, STAR_WEIGHT_TOTAL, combinedStarAlbum, isStarAwardRoll,
  settleStarDraw, starResultFor, weightedDrawForLedger, weightedStarCard,
  normalizeStarAlbum,
} from '../dist/star-album.js';
import { starLedgerProjection, updateStarLedger } from '../dist/star-ledger.js';
import { STAR_CARDS, STAR_DATA } from '../dist/media/constellations/catalog.js';

const seed = 'abc123'.repeat(5) + 'de';
const rare = 'cru umi lyr sco and peg sgr oph dra del pav tra'.split(' ').map(id => `constellation-${id}`);
const ordinary = 'ori cas uma cyg aql tau gem leo ari aur boo cap cep aqr cma cmi col cnc gru her lib per psc vir'.split(' ');

test('catalog covers exactly 12 rare and 24 ordinary ids with total weight 660', () => {
  const regular = ordinary.map(id => `constellation-${id}`);
  assert.equal(new Set(STAR_CARD_IDS).size, 36);
  assert.equal(STAR_WEIGHT_TOTAL, 660);
  assert.deepEqual(STAR_WEIGHTS.map(({ id }) => id), STAR_CARD_IDS);
  assert.deepEqual(STAR_WEIGHTS.filter(card => card.weight === 5).map(card => card.id).sort(), rare.sort());
  assert.deepEqual(STAR_WEIGHTS.filter(card => card.weight === 25).map(card => card.id).sort(), regular.sort());
  for (const card of STAR_CARDS) {
    assert.ok(card.starChart.length > 0);
    for (const star of card.featuredStars) assert.ok(STAR_DATA[star.hip], `${card.id} HIP ${star.hip}`);
  }
});

test('25% threshold and every weighted boundary map exactly', () => {
  const threshold = STAR_ROLL_LIMIT / 4;
  for (const roll of [0, threshold - 2, threshold - 1]) assert.equal(isStarAwardRoll(roll), true);
  for (const roll of [threshold, threshold + 1, STAR_ROLL_LIMIT - 1]) assert.equal(isStarAwardRoll(roll), false);
  let start = 0;
  for (const { id, weight } of STAR_WEIGHTS) {
    for (const offset of [0, weight - 1]) {
      assert.equal(weightedStarCard(start + offset), id);
      assert.equal(weightedStarCard(660 + start + offset), id);
    }
    start += weight;
  }
  assert.equal(weightedStarCard(659), STAR_CARD_IDS.at(-1));
  assert.equal(weightedStarCard(660), STAR_CARD_IDS[0]);
  assert.equal(weightedStarCard(STAR_ROLL_LIMIT - 1), weightedStarCard((STAR_ROLL_LIMIT - 1) % 660));
});

test('fixed 240,000 rounds match expected award and conditional rarity rates', () => {
  const hits = new Map(STAR_CARD_IDS.map(id => [id, 0]));
  const rounds = 240_000;
  for (let i = 0; i < rounds; i++) {
    const id = starResultFor(seed, `fixed-round-${i}`);
    if (id) hits.set(id, hits.get(id) + 1);
  }
  const awards = [...hits.values()].reduce((sum, count) => sum + count, 0);
  const rareAwards = rare.reduce((sum, id) => sum + hits.get(id), 0);
  // Six binomial standard deviations: about 0.00531 for awards and 0.00704 for rarity at 60k awards.
  assert.ok(Math.abs(awards / rounds - 0.25) < 0.0054, `awards=${awards}`);
  assert.ok(Math.abs(rareAwards / awards - 1 / 11) < 0.0072, `rare=${rareAwards}, awards=${awards}`);
  for (const { id, weight } of STAR_WEIGHTS) {
    const expected = weight / 660;
    const tolerance = 6 * Math.sqrt(expected * (1 - expected) / awards);
    assert.ok(Math.abs(hits.get(id) / awards - expected) < tolerance, id);
  }
});

function pickRounds(predicate, count) {
  const rounds = [];
  for (let i = 0; rounds.length < count && i < 10000; i++) {
    const id = `round-${i}`;
    if (predicate(starResultFor(seed, id))) rounds.push(id);
  }
  assert.equal(rounds.length, count);
  return rounds;
}

test('weighted wins add one card, no-card results are durable, and replays change no fields', () => {
  const card = STAR_CARD_IDS[0];
  const [first, repeat] = pickRounds(result => result === card, 2);
  const [none] = pickRounds(result => result === null, 1);
  const game = { constellations: { counts: { [card]: 4 }, draws: {}, last: null } };
  const base = { counts: {}, draws: {}, last: null, pending: [] };
  const legacy = normalizeStarAlbum(game.constellations);
  const draw = (id, ledger) => weightedDrawForLedger(seed, id, ledger, legacy);
  const { ledger, applied } = updateStarLedger(base, [first, repeat, none], draw);
  assert.deepEqual(applied.get(first), { id: card, first: false, count: 5, rule: 'v2' });
  assert.deepEqual(applied.get(repeat), { id: card, first: false, count: 6, rule: 'v2' });
  game.constellationsV2 = starLedgerProjection(ledger);
  assert.deepEqual(game.constellationsV2.draws[none], { id: null });
  assert.equal(combinedStarAlbum(game).counts[card], 6);
  assert.equal(game.constellationsV2.last.roundId, repeat);
  const before = structuredClone(game);
  assert.equal(settleStarDraw(game, none), null);
  const replay = updateStarLedger(ledger, [first, none], () => assert.fail('settled draws must be reused'));
  assert.equal(replay.ledger, ledger);
  assert.equal(replay.applied.size, 0);
  assert.deepEqual(game, before);
});
