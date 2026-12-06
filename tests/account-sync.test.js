import assert from 'node:assert/strict';
import test from 'node:test';
import { openStore } from '../private/store.js';
import { seedSynthetic, roles } from '../private/seed.js';
import { editCell, ensureRound, puzzleForRound } from '../dist/progress.js';
import { exportPlaySave, readFamily } from '../dist/family.js';
import { monthKey, recordCompletion, redemptionOffer, monthlyProgress, redeemGift, setGift } from '../dist/rewards.js';
import { applyDraw, collectedCount } from '../dist/dino-album.js';
import { dinoAction, dinoRoundDuration, solutions, startDino } from '../dist/dino.js';

const first = Date.parse('2026-12-05T15:59:50Z');
const newSave = () => readFamily(null, true);

function oldSave(at) {
  const family = newSave();
  family.score = 72;
  setGift(family.rewards, null, '旧礼物', 100);
  setGift(family.rewards, null, '新礼物', 150);
  recordCompletion(family.rewards, 'old-points', 900, at, 'sudoku');
  redeemGift(family.rewards, redemptionOffer(monthlyProgress(family.rewards, at), family.rewards.gifts[0]), at, 'redeem:old');
  family.dino.album = applyDraw(family.dino.album, 'old-draw', 2, [0, 0]).album;
  family.dino.settings.seconds = 91;
  family.protection.settings['egg-delivery'] = { dailyLimit: 1, paused: false };
  family.protection.rounds.push({
    game: 'egg-delivery', mode: 'practice', round_id: 'old-egg',
    started_shanghai_date: '2026-12-05', end_reason: 'completed',
  });
  return JSON.parse(exportPlaySave(family));
}

test('account game grants are independent of consent, device-secret, family and parent permissions', async t => {
  const store = openStore(':memory:', () => first, { accountSync: true, retentionDays: null });
  t.after(() => store.close());
  await seedSynthetic(store, first, { accountSync: true });
  const parents = roles.map(credentials => store.auth(store.login(credentials).token, 'parent'));
  const profiles = store.profiles(parents[0]);
  assert.equal(profiles.length, 2);
  const profile = profiles[0].id;
  assert.throws(() => store.accountSession(parents[1], profile), { status: 404 });
  const a = store.accountSession(parents[0], profile);
  const b = store.accountSession(parents[0], profile);
  assert.notEqual(a.token, b.token);
  assert.equal(a.collect, false);
  assert.throws(() => store.auth(a.token, 'parent'), { status: 403 });
  const game = store.auth(a.token, 'game');
  assert.equal(store.accountRead(game).revision, 0);
  assert.equal(store.start(game, { round_id: 'ui-basic', game: 'sudoku', mode: 'play' }).collect, false);
  assert.throws(() => store.start(game, { round_id: 'ui-observation', game: 'sudoku', mode: 'observation' }), { status: 403 });
  assert.throws(() => store.submit(game, [{ round_id: 'ui-basic' }]), { status: 403 });
  store.deleteProfile(parents[0], profile);
  assert.throws(() => store.auth(a.token, 'game'), { status: 401 });
  assert.throws(() => store.auth(b.token, 'game'), { status: 401 });
  assert.equal(store.profiles(parents[0]).length, 1);
});

test('a duplicate migration preserves the authoritative balance, quota and redemption ledger', async t => {
  let at = first;
  const store = openStore(':memory:', () => at, { accountSync: true });
  t.after(() => store.close());
  await seedSynthetic(store, first, { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  const fixture = oldSave(at);
  assert.deepEqual(store.importPlay(parent, profile, fixture), { revision: 1, duplicate: false });
  const a = store.auth(store.accountSession(parent, profile).token, 'game');
  const b = store.auth(store.accountSession(parent, profile).token, 'game');
  const firstRead = store.accountRead(a);
  assert.deepEqual(firstRead, store.accountRead(b));
  assert.equal(firstRead.snapshot.score, 72);
  assert.equal(monthlyProgress(firstRead.snapshot.rewards, at).available, 800);
  assert.equal(collectedCount(firstRead.snapshot.dino.album), 1);
  assert.equal(firstRead.snapshot.dino.settings.seconds, 91);
  assert.equal(store.gameLimits(a).games['egg-delivery'].remaining.total, 0);
  assert.throws(() => store.start(b, { round_id: 'ui-old-limit', game: 'egg-delivery', mode: 'play' }), { message: 'daily_limit' });
  at += 10_000;
  assert.equal(store.gameLimits(a).games['egg-delivery'].remaining.total, 1);
  const snapshot = structuredClone(firstRead.snapshot);
  const offer = redemptionOffer(monthlyProgress(snapshot.rewards, at), snapshot.rewards.gifts[1]);
  assert.equal(redeemGift(snapshot.rewards, offer, at, 'redeem:new'), null);
  const body = { operation_id: 'redemption', revision: 1, snapshot };
  assert.deepEqual(store.accountWrite(a, body), { revision: 2, duplicate: false });
  assert.deepEqual(store.accountWrite(b, body), { revision: 2, duplicate: true });
  const equivalent = { ...body, operation_id: 'stale-device' };
  equivalent.snapshot = structuredClone(snapshot);
  equivalent.snapshot.protection.settings = {};
  assert.deepEqual(store.accountWrite(b, equivalent), { revision: 2, duplicate: true });
  assert.deepEqual(store.accountWrite(b, equivalent), { revision: 2, duplicate: true });
  assert.throws(() => store.accountWrite(b, { ...equivalent, snapshot: firstRead.snapshot }), { message: 'operation_conflict' });
  assert.throws(() => store.accountWrite(b, { ...body, operation_id: 'divergent-device', snapshot: firstRead.snapshot }),
    { message: 'save_conflict' });
  assert.deepEqual(store.importPlay(parent, profile, fixture), { revision: 2, duplicate: true });
  assert.throws(() => store.importPlay(parent, profile, { ...fixture, save: { ...fixture.save, score: 73 } }),
    { message: 'profile_save_exists' });
  const now = store.accountRead(b);
  assert.equal(monthlyProgress(now.snapshot.rewards, at).available, 650);
  assert.equal(now.snapshot.rewards.months[monthKey(at)].redemptions.length, 2);
  const tampered = structuredClone(now.snapshot);
  tampered.rewards.gifts[0].cost = 1;
  assert.throws(() => store.accountWrite(b, { operation_id: 'gift-edit', revision: 2, snapshot: tampered }), { status: 403 });
  assert.equal(store.playSettings(parent, profile, { seconds: 92 }).revision, 3);
  assert.deepEqual(store.accountWrite(b, equivalent), { revision: 2, duplicate: true });
  assert.equal(store.accountRead(b).revision, 3);
});

test('two game grants share a Dino settlement and its album draw exactly once', async t => {
  const store = openStore(':memory:', () => first, { accountSync: true });
  t.after(() => store.close());
  await seedSynthetic(store, first, { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  const [a, b] = Array.from({ length: 2 }, () => store.auth(store.accountSession(parent, profile).token, 'game'));
  const family = newSave();
  const round = 'synthetic-dino';
  startDino(family.dino, 2, first, round);
  const { deadline_utc } = store.start(a, {
    round_id: 'ui-' + round, game: 'dino-ten', mode: 'play', duration_ms: dinoRoundDuration(family.dino.run),
  });
  assert.equal(Date.parse(deadline_utc) - Date.parse(new Date(first).toISOString()), 200_000);
  family.protection.rounds.push({ game: 'dino-ten', mode: 'play', round_id: round,
    started_shanghai_date: '2026-12-05', deadline: Date.parse(deadline_utc), end_reason: null });
  store.accountWrite(a, { operation_id: 'dino-start', revision: 0, snapshot: family });
  const shared = store.accountRead(b);
  const resumed = readFamily(JSON.stringify(shared.snapshot), false);
  function action(type, index) {
    const run = resumed.dino.run;
    const selected = run.questions.at(-1).selected.join(',');
    assert.equal(dinoAction(resumed, { id: run.id, number: run.questions.length, selected }, { type, index }, first), null);
  }
  for (let number = 0; number < 10; number++) {
    const { cards } = resumed.dino.run.questions.at(-1);
    for (const key of [...solutions(cards, 2)].slice(0, 2)) {
      const picks = [];
      for (const value of key.split('+').map(Number)) {
        const index = cards.findIndex((card, i) => card === value && !picks.includes(i));
        picks.push(index);
        action('pick', index);
      }
      action('submit');
    }
  }
  resumed.protection.rounds[0].end_reason = 'completed';
  const body = { operation_id: 'dino-settled', revision: shared.revision, snapshot: resumed };
  assert.equal(store.accountWrite(b, body).duplicate, false);
  assert.equal(store.accountWrite(a, body).duplicate, true);
  const result = store.accountRead(a).snapshot;
  assert.equal(collectedCount(result.dino.album), 1);
  assert.equal(monthlyProgress(result.rewards, first).earned, 300);
});

test('account Sudoku preview and rejected first saves leave quota and dictionary unchanged', t => {
  const store = openStore(':memory:', () => first, { accountSync: true, atomicSudoku: true });
  t.after(() => store.close());
  const { profile } = store.createFamily('first-move-fixture', 'synthetic-fixture-secret');
  const parent = store.auth(store.login({ username: 'first-move-fixture', password: 'synthetic-fixture-secret' }).token, 'parent');
  store.consent(parent, profile, { enabled: true });
  const game = store.auth(store.accountSession(parent, profile).token, 'game');
  const { revision, snapshot } = store.accountRead(game);
  const level = snapshot.level;
  const board = ensureRound(snapshot, level);
  const roundId = 'ui-' + board.id.replaceAll(':', '-');
  const ticket = { round_id: roundId, game: 'sudoku', mode: 'play' };
  const remaining = () => store.gameLimits(game).games.sudoku.remaining.total;
  const events = () => store.query(parent, profile, new URLSearchParams('from=2026-12-05&to=2026-12-05')).events;
  const starts = remaining();
  assert.equal(store.start(game, ticket).provisional, true);
  assert.equal(store.start(game, ticket).provisional, true);
  assert.equal(remaining(), starts);
  assert.equal(events().length, 0);
  snapshot.protection.rounds.push({ ...ticket, round_id: board.id, level, started_at: first,
    started_shanghai_date: '2026-12-05', end_reason: null });
  const operation = { snapshot, revision, operation_id: 'synthetic-first-actual-move' };
  assert.throws(() => store.accountWrite(game, operation), { message: 'sudoku_move_required' });
  const puzzle = puzzleForRound(level, board);
  const cell = puzzle.clues.indexOf(0);
  assert.equal(editCell(board, cell, puzzle.solution[cell]), true);
  snapshot.score++;
  assert.throws(() => store.accountWrite(game, operation), { message: 'invalid_score' });
  assert.equal(remaining(), starts);
  assert.equal(events().length, 0);
  snapshot.score--;
  assert.equal(store.accountWrite(game, operation).duplicate, false);
  assert.equal(store.accountWrite(game, operation).duplicate, true);
  assert.equal(remaining(), starts - 1);
  assert.deepEqual(events().map(row => row.event_type), ['start', 'present', 'edit']);
});
