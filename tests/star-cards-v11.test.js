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

// sha256 of the accepted candidate acf7ff2c249092598455489d42d6444a531afea9.
const CANDIDATE_SHA256 = {
  'media/constellations/cards.json': '80ba25aab2e6131b8d30b89bf2865bc46a65b972201aa1a74bc64b94cc96a140',
  'media/constellations/constellation-aql.webp': '5fd6a37b5e2c4e2476d81f32c819315c2bb0c4b9dffbef5305c2633ab36c2e32',
  'media/constellations/constellation-cas.webp': '3f48ff7e46f5cfdd96f7429ce6caabfb632e6d88cad2b6edfb870f6e0926abd9',
  'media/constellations/constellation-cru.webp': '403632aff209539bf4393f035b4b54faf737f63fd3bf392f3a449c568c1c6be2',
  'media/constellations/constellation-cyg.webp': '2197747b653c3ea8f3d37341f548c1468e3704f06bc45b46f0183fe0621af504',
  'media/constellations/constellation-gem.webp': 'cac8169c4f582f92be247f865aca18ee1d4b7f1c1b05638f49baec70db0c1531',
  'media/constellations/constellation-leo.webp': '90195512a25cb98a427e014b818c9d3ffadad33934bf3e1e2344a0cf9420cf14',
  'media/constellations/constellation-lyr.webp': '9fd9cd69dfbdc969e6b04d8649c7b9ba212742eb43b10b36a5550fba0db978ae',
  'media/constellations/constellation-ori.webp': '5029484fd792df4ad403192b07eb25ff2ef466edaaa8ff2f8d3c34e980f9a421',
  'media/constellations/constellation-sco.webp': 'ada8e3cace541e76bdbbb8757e63a9dc921414030064c6d8b3a2df69ef96f2fc',
  'media/constellations/constellation-tau.webp': 'c1c36798b8e2ca646f796fe581658f3001ab49742b50ab99fe101e8b499412b1',
  'media/constellations/constellation-uma.webp': '444bd99cfb05ab29c9374b9c12be6deaeaf632657b320ebd9a812015b5c70332',
  'media/constellations/constellation-umi.webp': 'eabe2279739e038d9dfd24cca6f83a15bc97aa594803f5a925c0a7a391fb0e32',
  'source/D3-CELESTIAL-LICENSE.txt': 'a8c79239001ad4bea243d1796b85084e1fc39309c5c5a663930a1b46320254c6',
  'star-cards.css': 'ed21e436e4a627fe6bfd7c4527b3a8a6df622eabfdd5f9c4bb694c38cf859efa',
};
// star-album.js differs from the candidate only by the family card seed and its hash (see star-cards-v11-integration.md).
const V14_STAR_ALBUM_SHA256 = 'c574a40a8022809cd6065fcd2e3d431010c0ee106fe8e500a7fd6d06349bdbaa';
// v11 renders album tiles once and updates them in place (candidate sha d5903617…); see docs/star-cards-v11-integration.md.
const V11_STAR_VIEW_SHA256 = '98d17cc3a7962ff2cc4611d09f028f1fce97bc043a95bf65c297f9bc9db3dd57';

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
  recordCompletion(family.rewards, 'legacy-points', 120, at - 3_600_000, 'sudoku');
  redeemGift(family.rewards, redemptionOffer(monthlyProgress(family.rewards, at), family.rewards.gifts[0]),
    at - 1_800_000, 'redeem:synthetic');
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

test('constellation assets stay byte-identical to the accepted candidate', () => {
  for (const [path, sha] of Object.entries(CANDIDATE_SHA256)) {
    assert.equal(createHash('sha256').update(readFileSync(new URL(path, dist))).digest('hex'), sha, path);
  }
  assert.equal(createHash('sha256').update(readFileSync(new URL('star-view.js', dist))).digest('hex'), V11_STAR_VIEW_SHA256);
  assert.equal(createHash('sha256').update(readFileSync(new URL('star-album.js', dist))).digest('hex'), V14_STAR_ALBUM_SHA256);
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

test('public offline cache lists every album module and card image at cache v8, shell keyed by /', () => {
  assert.deepEqual(PUBLIC_STAR_ASSETS, ['star-album.js', 'star-view.js', 'star-cards.css',
    ...STAR_CARDS.map(card => card.image.src)]);
  for (const path of PUBLIC_STAR_ASSETS) assert.ok(statSync(new URL(path, dist)).size > 0, path);
  const worker = read('../dist/games-common.js');
  // Live v14 already uses v6 (root shell, no album); the album build must move past it.
  assert.match(worker, /cachePrefix \+ 'v8:'/);
  assert.match(worker, /const paths = \[\n {4}'', 'style\.css'/);
  assert.doesNotMatch(worker, /'index\.html', 'style\.css'/);
  assert.match(worker, /\.\.\.PUBLIC_STAR_ASSETS,\n {2}\];/);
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
  assert.match(game, /function retryOwedStars\(\) \{\n  if \(stars && !starSeed && pendingStars\(\)\.length\) void ensureStarSeed\(\);/);
  assert.equal(game.match(/resolveStarSeed\(/g).length, 2);
  const privateCode = [...walk(new URL('../private/', import.meta.url)), ...walk(new URL('../supabase/', import.meta.url))]
    .filter(url => /\.(js|ts|sql|html)$/.test(url.pathname));
  assert.ok(privateCode.length > 10);
  for (const url of privateCode) {
    assert.doesNotMatch(readFileSync(url, 'utf8'), /constellation|star-album|star-view|star-cards|star-seed/i, url.pathname);
  }
});

test('local family save keeps the album while play-save export and import drop it', () => {
  const family = readFamily(v11Save(), false);
  settle(family, 'warmup', 3);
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
