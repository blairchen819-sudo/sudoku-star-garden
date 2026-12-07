import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import test from 'node:test';
import { STAR_CARDS, newStarAlbum, settleStarDraw } from '../dist/star-album.js';
import { PUBLIC_STAR_ASSETS } from '../dist/games-common.js';
import { exportPlaySave, importPlaySave, readFamily, serializeFamily } from '../dist/family.js';
import { awardCompletion, newRound } from '../dist/progress.js';
import { puzzleFor } from '../dist/puzzles.js';
import { recordCompletion, redeemGift, redemptionOffer, monthlyProgress, setGift } from '../dist/rewards.js';
import { applyDraw } from '../dist/dino-album.js';
import { playAssets } from '../private/play-assets.js';
import { eventRow } from '../private/events.js';
import { openStore } from '../private/store.js';
import { roles, seedSynthetic } from '../private/seed.js';

const dist = new URL('../dist/', import.meta.url);
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const at = Date.parse('2026-12-06T02:00:00Z');

function walk(url) {
  return readdirSync(url).flatMap(name => {
    const child = new URL(name, url);
    return statSync(child).isDirectory() ? walk(new URL(name + '/', url)) : [child];
  });
}

function v11Save() {
  const family = readFamily(null, true);
  family.score = 95;
  family.wins = 4;
  setGift(family.rewards, null, '贴纸本', 60);
  recordCompletion(family.rewards, 'legacy-points', 900, at - 3_600_000, 'sudoku');
  assert.equal(redeemGift(family.rewards, redemptionOffer(monthlyProgress(family.rewards, at), family.rewards.gifts[0]),
    at - 1_800_000, 'redeem:synthetic'), null);
  family.dino.album = applyDraw(family.dino.album, 'old-dino-draw', 2, [0, 0]).album;
  family.parent = { pin: { salt: '00'.repeat(16), digest: 'ab'.repeat(32) }, failures: 1, retryAt: 0, attempt: null };
  family.protection.settings.sudoku = { dailyLimit: 2, paused: false };
  family.protection.settings['egg-delivery'] = { dailyLimit: 1, paused: true };
  family.protection.rounds.push({ game: 'insect-light', mode: 'practice', round_id: 'old-insect',
    started_shanghai_date: '2026-12-05', end_reason: 'completed' });
  return serializeFamily(family);
}

function settle(family, level, roll) {
  const round = newRound(level);
  family.rounds[level] = round;
  family.level = level;
  round.values = [...puzzleFor(level).solution];
  assert.equal(awardCompletion(family, level, puzzleFor(level).solution, at), true);
  return roll === undefined ? null : settleStarDraw(family, round.id, [roll]);
}

test('constellation artwork is compressed and its documentation ships with the catalog', () => {
  for (const card of STAR_CARDS) {
    assert.ok(statSync(new URL(card.image.src, dist)).size <= 40_000, card.id);
    assert.ok(card.image.credit);
    assert.ok(card.sources.length >= 2);
  }
  const license = 'media/constellations/D3-CELESTIAL-LICENSE.txt';
  assert.equal(createHash('sha256').update(readFileSync(new URL(license, dist))).digest('hex'),
    'a8c79239001ad4bea243d1796b85084e1fc39309c5c5a663930a1b46320254c6');
  assert.match(read('../dist/media/constellations/credits.html'), /HYG v4.1/);
});

test('a pending card marker survives the family save and is consumed by the draw', () => {
  const family = readFamily(v11Save(), false);
  settle(family, 'warmup');
  const id = family.rounds.warmup.id;
  family.constellations = { pending: [id] };
  const stored = readFamily(serializeFamily(family), false);
  assert.deepEqual(stored.constellations, { pending: [id] });
  assert.equal(JSON.parse(exportPlaySave(stored)).constellations, undefined);
  const draw = settleStarDraw(stored, id, [0]);
  assert.equal(stored.constellations.pending, undefined);
  assert.deepEqual(Object.keys(stored.constellations.draws), [id]);
  assert.equal(settleStarDraw(stored, id, [5]).id, draw.id);
});

test('album assets stay listed while the retired public worker drops every old offline cache', () => {
  assert.deepEqual(PUBLIC_STAR_ASSETS, ['star-album.js', 'star-ledger.js', 'star-view.js', 'star-cards.css',
    'media/constellations/catalog.js', 'media/constellations/credits.html',
    'media/constellations/D3-CELESTIAL-LICENSE.txt', ...STAR_CARDS.map(card => card.image.src)]);
  for (const path of PUBLIC_STAR_ASSETS) assert.ok(statSync(new URL(path, dist)).size > 0, path);
  const worker = read('../dist/games-common.js');
  // The welcome page needs the family code, so installed v19 public tabs must not keep serving the old shell.
  assert.match(worker, /RETIRED_PUBLIC_CACHE_PREFIX = 'star-garden-offline-'/);
  assert.match(worker, /if \(name\.startsWith\(RETIRED_PUBLIC_CACHE_PREFIX\)\) await caches\.delete\(name\);/);
  assert.match(worker, /await self\.registration\.unregister\(\);/);
  assert.doesNotMatch(worker, /addEventListener\('fetch'|cache\.addAll/);
});

test('private shell, Edge bundle and family modules do not load the album', () => {
  assert.ok(playAssets.every(path => !/star-|constellation/.test(path)));
  for (const module of ['family.js', 'games-common.js', 'progress.js', 'rewards.js', 'lobby-host.js', 'dino-view.js']) {
    assert.doesNotMatch(read('../dist/' + module), /from ['"]\.\/star-/, module);
  }
  const game = read('../dist/game.js');
  assert.doesNotMatch(game, /from ['"]\.\/star-/);
  assert.match(game, /privateGame \? Promise\.resolve\(null\) : loadStars\(\)/);
  assert.equal(game.match(/(?<!function )ensureStarSeed\(\)/g).length, 2);
  assert.match(game, /seedEnsuring \?\?= resolveSeed\(\)/);
  assert.match(game, /if \(!loaded\) return;[\s\S]*void ensureStarSeed\(\);\n\}\);/);
  assert.match(game, /function retryOwedStars\(\) \{\n  if \(!stars \|\| !hasPendingStars\(\)\) return;\n  if \(!starSeedIsAuthoritative\) void ensureStarSeed\(\);/);
  assert.equal(game.match(/resolveStarSeed\(/g).length, 2);
  const privateCode = [...walk(new URL('../private/', import.meta.url)), ...walk(new URL('../supabase/', import.meta.url))]
    // Staged Edge copies are checked by scripts/edge-artifact-check.mjs against what the function loads.
    .filter(url => /\.(js|ts|sql|html)$/.test(url.pathname) && !url.pathname.includes('/supabase/functions/_generated/'));
  assert.ok(privateCode.length > 10);
  for (const url of privateCode) {
    assert.doesNotMatch(readFileSync(url, 'utf8'), /constellation|star-album|star-view|star-cards|star-seed/i, url.pathname);
  }
});

test('local family save keeps the album while play-save export and import drop it', () => {
  const family = readFamily(v11Save(), false);
  settle(family, 'warmup', 3);
  family.constellationsV2 = { draws: { 'round-v2': { id: null } } };
  const local = JSON.parse(serializeFamily(family));
  assert.equal(local.constellations.draws[family.rounds.warmup.id].id, STAR_CARDS[3].id);
  assert.equal(typeof local.constellations.seed, 'string');
  assert.deepEqual(readFamily(JSON.stringify(local), false).constellations, local.constellations);
  for (const includeOnline of [false, true]) {
    const packet = exportPlaySave(family, { includeOnline });
    assert.doesNotMatch(packet, /constellation/);
    assert.equal(packet.includes(local.constellations.seed), false, 'the card seed never leaves the local save');
    assert.equal(Object.hasOwn(JSON.parse(packet).save, 'constellations'), false);
  }
  const forged = JSON.parse(exportPlaySave(family));
  forged.save.constellations = local.constellations;
  forged.save.constellationsV2 = local.constellationsV2;
  const storage = new Map();
  importPlaySave({ getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    'imported', JSON.stringify(forged));
  assert.doesNotMatch(storage.get('imported'), /constellation/);
});

test('private account play-state projection never stores constellation fields', async t => {
  const store = openStore(':memory:', () => at, { accountSync: true, retentionDays: null });
  t.after(() => store.close());
  await seedSynthetic(store, at, { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  const packet = JSON.parse(exportPlaySave(readFamily(v11Save(), false)));
  packet.save.constellations = { ...newStarAlbum(), seed: 'a'.repeat(32), counts: { [STAR_CARDS[0].id]: 1 } };
  assert.equal(store.importPlay(parent, profile, packet).revision, 1);
  const game = store.auth(store.accountSession(parent, profile).token, 'game');
  const first = store.accountRead(game);
  assert.equal(Object.hasOwn(first.snapshot, 'constellations'), false);
  const snapshot = { ...structuredClone(first.snapshot), constellations: packet.save.constellations };
  assert.equal(store.accountWrite(game, { operation_id: 'with-album', revision: 1, snapshot }).duplicate, false);
  assert.doesNotMatch(JSON.stringify(store.accountRead(game)), /constellation/);
  assert.doesNotMatch(JSON.stringify(store.accountRead(game)), /a{32}/, 'the card seed stays out of account sync');
});

test('private event contract rejects constellation fields', () => {
  const round = { game: 'sudoku', mode: 'play', profile_id: 'synthetic-profile' };
  const event = { round_id: 'r1', event_id: 'r1-1', seq: 1, phase: 'formal', category: 'play',
    bank_version: 'sudoku-catalog', event_type: 'edit', schema_version: 1,
    occurred_at_utc: new Date(at).toISOString(), details: { cell: 1, digit: 2 } };
  assert.equal(eventRow(event, round, new Date(at).toISOString()).event_type, 'edit');
  assert.throws(() => eventRow({ ...event, constellations: newStarAlbum() }, round, new Date(at).toISOString()),
    { message: 'invalid_field' });
  assert.throws(() => eventRow({ ...event, details: { ...event.details, star_card: STAR_CARDS[0].id } }, round,
    new Date(at).toISOString()), { message: 'invalid_field' });
});

test('a v11 save upgrade only gains the album and its settlement mark', () => {
  const raw = v11Save();
  const plain = readFamily(raw, false);
  const drawn = readFamily(raw, false);
  settle(plain, 'easy6');
  const draw = settle(drawn, 'easy6', 5);
  const { constellations, ...rest } = JSON.parse(serializeFamily(drawn));
  assert.deepEqual(rest, JSON.parse(serializeFamily(plain)));
  assert.deepEqual(Object.keys(constellations.draws), [drawn.rounds.easy6.id]);
  assert.deepEqual(constellations.counts, { [draw.id]: 1 });
  assert.equal(drawn.score, plain.score);
  assert.deepEqual(drawn.rewards, plain.rewards);
  assert.deepEqual(drawn.parent, JSON.parse(raw).parent);
  assert.deepEqual(drawn.protection.settings, JSON.parse(raw).protection.settings);
});
