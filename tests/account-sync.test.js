import assert from 'node:assert/strict';
import test from 'node:test';
import { openStore } from '../private/store.js';
import { seedSynthetic, roles } from '../private/seed.js';
import { editCell, ensureRound, puzzleForRound } from '../dist/progress.js';
import { exportPlaySave, readFamily } from '../dist/family.js';
import { monthKey, recordCompletion, redemptionOffer, monthlyProgress, redeemGift, setGift } from '../dist/rewards.js';
import { applyDraw, collectedCount } from '../dist/dino-album.js';
import { dinoAction, dinoRoundDuration, solutions, startDino } from '../dist/dino.js';
import { createAccountSync } from '../dist/account-sync.js';
import { readFile } from 'node:fs/promises';
import { stageAccountPlay } from '../scripts/stage-sudoku-account.mjs';

const first = Date.parse('2026-12-05T15:59:50Z');
const newSave = () => readFamily(null, true);

test('site staging keeps the private bridge ahead of game module evaluation and marks the optimistic opening save', async () => {
  const entry = await readFile(new URL('../dist/game-link.js', import.meta.url), 'utf8');
  assert.ok(entry.indexOf('globalThis.syntheticGame = {') < entry.indexOf("const gameModule = import('/play/game.js')"));
  const source = await readFile(new URL('../dist/play/game.js', import.meta.url), 'utf8');
  const staged = stageAccountPlay('game.js', source);
  assert.ok(staged.indexOf('const view = sudokuView;') < staged.indexOf('const apply = () => write(() => {'));
  assert.match(staged, /if \(privateGame\?\.atomicSudoku\) \{\s*const saved = rawSave;\s*writeFirstAccountMove\(\(\) => applyMove\(true, '数字填好了。', 'edit'\)\)/);
  assert.match(staged, /if \(privateGame\?\.atomicSudoku && \(sudokuStarting \|\| sudokuInputPending\)\)/);
  assert.match(staged, /sudokuInputPending = false;\s*syncSudokuAccess\(\);/);
  assert.match(staged, /view !== sudokuView \|\| location\.hash !== '#sudoku'/);
  assert.match(staged, /saveStorage\.setItem\(saveKey, snapshot, \{ sudokuOpening: openingSudoku \}\)/);
});

test('same-revision account reads attach cached active rounds again in a fresh page', async t => {
  const priorStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const priorNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    locks: { request: async (_name, work) => work() },
  } });
  t.after(() => {
    if (priorStorage) Object.defineProperty(globalThis, 'localStorage', priorStorage);
    else delete globalThis.localStorage;
    if (priorNavigator) Object.defineProperty(globalThis, 'navigator', priorNavigator);
    else delete globalThis.navigator;
  });

  const family = newSave();
  const board = ensureRound(family, 'warmup');
  family.protection.rounds.push({
    game: 'sudoku', mode: 'play', round_id: board.id,
    started_shanghai_date: '2026-12-05', started_at: first, end_reason: null,
  });
  const snapshot = JSON.parse(exportPlaySave(family, { includeOnline: true })).save;
  const resumed = [];
  const sync = createAccountSync({
    request: async path => {
      assert.equal(path, '/game/play-state');
      return { revision: 4, snapshot };
    },
    key: 'synthetic-profile:same-revision:account:sudoku-star-garden-v6',
    grant: { epoch: 3, collect: false },
    beforeAdopt: async current => { await Promise.resolve(); resumed.push(current); },
    changed: () => {},
  });

  assert.equal(await sync.sync(), true);
  assert.equal(resumed.length, 1);
  assert.equal(await sync.sync(), true);
  assert.equal(resumed.length, 2);
  assert.equal(resumed[1].protection.rounds[0].round_id, board.id);
});

test('rejected authoritative save replacement is marked so the UI drops its optimistic board', async t => {
  const priorStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const priorNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: async (_name, work) => work() } } });
  t.after(() => {
    if (priorStorage) Object.defineProperty(globalThis, 'localStorage', priorStorage);
    else delete globalThis.localStorage;
    if (priorNavigator) Object.defineProperty(globalThis, 'navigator', priorNavigator);
    else delete globalThis.navigator;
  });
  const remote = JSON.parse(exportPlaySave(newSave(), { includeOnline: true })).save;
  const changes = [];
  const sync = createAccountSync({
    request: async (_path, method) => {
      if (method === 'PUT') throw Object.assign(new Error('game_paused'), { status: 409 });
      return { revision: 0, snapshot: remote };
    },
    key: 'synthetic-profile:rejected:account:sudoku-star-garden-v6',
    grant: { epoch: 9, collect: false }, beforeAdopt: async () => {}, changed: detail => changes.push(detail),
  });
  await sync.sync();
  const local = readFamily(null, true);
  const round = ensureRound(local, 'warmup');
  const cell = puzzleForRound('warmup', round).clues.indexOf(0);
  editCell(round, cell, 1);
  sync.storage.setItem('unused', JSON.stringify(local));
  await sync.sync();
  assert.ok(changes.some(detail => detail?.rejected === true));
});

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
  assert.equal(monthlyProgress(result.rewards, first).earned, 5);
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
