import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayMs } from '../private/events.js';
import { mapRendererEvent } from '../private/game-link.js';
import { eventRow } from '../private/events.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { openStore } from '../private/store.js';
import { exportPlaySave, readFamily } from '../dist/family.js';
import {
  DETECTIVE_OBSERVATION_MS, DETECTIVE_ROUND_MS, TRAY_LEVELS, TRAY_MIN_ATTEMPT_MS, createTrayDetective, planDetective, planTrays,
} from '../dist/number-detective.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';

const game = 'number-detective';

async function setup(t) {
  let now = Date.parse('2026-12-06T15:30:00.000Z'); // 23:30 Beijing, 2026-12-06
  const store = openStore(':memory:', () => now, { accountSync: true });
  t.after(() => store.close());
  await seedSynthetic(store, now, { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const [profile] = store.profiles(parent);
  store.consent(parent, profile.id, { enabled: true });
  const device = () => store.auth(store.accountSession(parent, profile.id).token, 'game');
  return { store, parent, profile, device, clock: () => now, advance: ms => { now += ms; } };
}

const start = (store, session, id, duration = DETECTIVE_ROUND_MS, mode = 'play') =>
  store.start(session, { round_id: 'ui-' + id, game, mode, duration_ms: duration, ...(mode === 'observation' && { difficulty: 'low' }) });

function attempts(count, { exact = true } = {}) {
  return Array.from({ length: count }, (_, index) => {
    const { min, minGap } = TRAY_LEVELS[index];
    const counts = [min + minGap, min];
    return { level: index + 1, counts, choice: 0, guess: exact ? [...counts] : null };
  });
}

function trayRow(id, list, extra = {}) {
  return { round_id: id, game, mode: 'practice', started_shanghai_date: '2026-12-06',
    trays: { ...planTrays(), attempts: list }, item_ids: [], ...extra };
}

const completions = snapshot => Object.values(snapshot.rewards.months).flatMap(month => month.completions);

test('the server caps normal play at three a Beijing day, keeps observation and refuses the last start twice', async t => {
  const { store, parent, profile, device, advance } = await setup(t);
  const [dev1, dev2] = [device(), device()];
  const fresh = store.gameLimits(dev1).games[game];
  assert.deepEqual(fresh.remaining, { total: 3, observation: 1, play: 3 });

  store.setLimit(parent, profile.id, game, { daily_limit: 10, observation_limit: 1, paused: false });
  start(store, dev1, 'nd-1');
  start(store, dev2, 'nd-2');
  start(store, dev1, 'nd-3');
  assert.equal(store.gameLimits(dev2).games[game].remaining.play, 0, 'a higher parent limit does not add normal rounds');
  assert.throws(() => start(store, dev2, 'nd-4'), { status: 409, message: 'daily_limit' });
  assert.equal(start(store, dev2, 'nd-1').resumed, true, 'continuing a round on another device does not book again');
  assert.equal(store.gameLimits(dev1).games[game].remaining.total, 7);
  assert.ok(start(store, dev1, 'nd-obs', DETECTIVE_OBSERVATION_MS, 'observation'));

  advance(dayMs);
  assert.equal(store.gameLimits(dev1).games[game].remaining.play, 3, 'Beijing midnight gives three new rounds');
  store.setLimit(parent, profile.id, game, { daily_limit: 1, observation_limit: 1, paused: false });
  start(store, dev1, 'nd-last-a');
  assert.throws(() => start(store, dev2, 'nd-last-b'), { status: 409, message: 'daily_limit' });
  store.setLimit(parent, profile.id, game, { daily_limit: 3, observation_limit: 1, paused: true });
  assert.throws(() => start(store, dev1, 'nd-paused'), { status: 409, message: 'game_paused' });
});

test('tray events keep their own fields in the event stream', () => {
  const plan = planTrays();
  const rows = [];
  const tray = createTrayDetective(plan, { roundId: 'tray-events', onEvent: event => rows.push(event) });
  const puzzle = tray.startWatch();
  tray.cover();
  tray.choose(puzzle.counts[0] > puzzle.counts[1] ? 0 : 1);
  tray.beginNumbers();
  tray.setGuess(puzzle.counts[0]);
  tray.setGuess(puzzle.counts[1]);
  tray.submitNumbers();
  tray.next();
  tray.startWatch();
  tray.interrupt('manual_exit');
  const round = { game, mode: 'play', profile_id: 'synthetic' };
  const mapped = rows.map((event, index) => ({ ...mapRendererEvent(event, { plan, item: plan.condition }),
    round_id: 'ui-tray-events', event_id: 'ui-tray-events-' + (index + 1), seq: index + 1, schema_version: 1 }));
  for (const event of mapped) assert.ok(eventRow(event, round, new Date().toISOString()));
  const count = mapped.find(event => event.details.kind === 'tray_count');
  assert.deepEqual(count.details.guesses, puzzle.counts);
  assert.equal(count.details.exact, 2);
  assert.deepEqual(count.response, { action: 'enter', values: puzzle.counts });
  assert.equal(mapped.find(event => event.event_type === 'hide').details.kind, 'tray_compare');
  assert.equal(mapped.at(-2).outcome, 'interrupted');
});

test('tray settlements: once, from the attempts, past midnight, paused, timed out, legacy and existing points', async t => {
  const { store, parent, profile, device, clock, advance } = await setup(t);

  // Existing balance and a redemption from before the update.
  const family = readFamily(null, true);
  setGift(family.rewards, null, '合成贴纸', 5);
  recordCompletion(family.rewards, 'sudoku:history', 900, clock() - 3_600_000, 'sudoku');
  assert.equal(redeemGift(family.rewards, redemptionOffer(monthlyProgress(family.rewards, clock()), family.rewards.gifts[0]),
    clock() - 1_800_000, 'redeem:history'), null);
  assert.equal(store.importPlay(parent, profile.id, JSON.parse(exportPlaySave(family))).revision, 1);
  const [dev1, dev2] = [device(), device()];

  // 23:30: start, then save three levels with a right comparison still open.
  start(store, dev1, 'nd-a');
  const base = store.accountRead(dev1);
  const mid = structuredClone(base.snapshot);
  mid.protection.rounds.push(trayRow('nd-a', attempts(3), {
    snapshot: { phase: 'offer', attempts: attempts(3), current: null, choice: 0, guess: [null, null], inputSide: 0, feedback: null },
  }));
  const savedMid = store.accountWrite(dev1, { operation_id: 'nd-a-mid', revision: base.revision, snapshot: mid });

  // The round finishes after midnight on the day it was booked.
  advance(60 * 60_000);
  const done = structuredClone(mid);
  const row = done.protection.rounds.at(-1);
  delete row.snapshot;
  Object.assign(row, { end_reason: 'completed', summary: { points: 20 } });
  row.trays.attempts = attempts(10);
  recordCompletion(done.rewards, 'nd-a', 20, clock(), game);

  const forgeries = {
    inflated: [snap => {
      snap.protection.rounds.at(-1).summary.points = 21;
      completions(snap).at(-1).points = 21;
    }, 'invalid_settlement'],
    legacyTen: [snap => {
      snap.protection.rounds.at(-1).summary.points = 10;
      completions(snap).at(-1).points = 10;
    }, 'invalid_settlement'],
    unfinished: [snap => {
      snap.protection.rounds.at(-1).trays.attempts = attempts(9);
      snap.protection.rounds.at(-1).summary.points = 18;
      completions(snap).at(-1).points = 18;
    }, 'invalid_settlement'],
    rewritten: [snap => {
      snap.protection.rounds.at(-1).trays.attempts[0].guess = null;
    }, 'round_history_changed'],
    badAttempt: [snap => {
      snap.protection.rounds.at(-1).trays.attempts[9].counts = [25, 20];
    }, 'invalid_settlement'],
  };
  for (const [name, [forge, message]] of Object.entries(forgeries)) {
    const attempt = structuredClone(done);
    forge(attempt);
    assert.throws(() => store.accountWrite(dev1, { operation_id: 'nd-forge-' + name, revision: savedMid.revision, snapshot: attempt }),
      { status: 409, message }, name);
  }
  const settled = store.accountWrite(dev1, { operation_id: 'nd-a-done', revision: savedMid.revision, snapshot: done });
  assert.equal(settled.duplicate, false);
  assert.equal(store.accountWrite(dev2, { operation_id: 'nd-a-done', revision: savedMid.revision, snapshot: done }).duplicate, true);
  const twice = structuredClone(done);
  completions(twice).at(-1).points = 19;
  assert.throws(() => store.accountWrite(dev2, { operation_id: 'nd-a-again', revision: settled.revision, snapshot: twice }),
    { status: 409 });
  const after = store.accountRead(dev2).snapshot;
  assert.deepEqual(completions(after).map(entry => [entry.roundId, entry.points]), [['sudoku:history', 900], ['nd-a', 20]]);
  assert.deepEqual(Object.values(after.rewards.months).flatMap(month => month.redemptions).map(entry => entry.id), ['redeem:history']);

  // Too fast: ten levels need at least their minimum time.
  start(store, dev1, 'nd-fast');
  const fastBase = store.accountRead(dev1);
  const fast = structuredClone(fastBase.snapshot);
  fast.protection.rounds.push(trayRow('nd-fast', attempts(10), { end_reason: 'completed', summary: { points: 20 } }));
  advance(10 * TRAY_MIN_ATTEMPT_MS - 2_000);
  recordCompletion(fast.rewards, 'nd-fast', 20, clock(), game);
  assert.throws(() => store.accountWrite(dev1, { operation_id: 'nd-fast', revision: fastBase.revision, snapshot: fast }),
    { status: 409, message: 'invalid_settlement' });

  // Leaving the page while looking covers the trays early; the level still counts.
  start(store, dev1, 'nd-cover');
  const coverBase = store.accountRead(dev1);
  const cover = structuredClone(coverBase.snapshot);
  cover.protection.rounds.push(trayRow('nd-cover', attempts(1, { exact: false }), { end_reason: 'manual_exit', summary: { points: 1 } }));
  advance(3_000);
  recordCompletion(cover.rewards, 'nd-cover', 1, clock(), game);
  assert.equal(store.accountWrite(dev1, { operation_id: 'nd-cover', revision: coverBase.revision, snapshot: cover }).duplicate, false);

  // A round booked with the old two-minute deadline cannot settle tray points.
  start(store, dev2, 'nd-short', 120_000);
  const shortBase = store.accountRead(dev2);
  const short = structuredClone(shortBase.snapshot);
  short.protection.rounds.push(trayRow('nd-short', attempts(2, { exact: false }), { end_reason: 'manual_exit', summary: { points: 2 } }));
  recordCompletion(short.rewards, 'nd-short', 2, clock(), game);
  assert.throws(() => store.accountWrite(dev2, { operation_id: 'nd-short', revision: shortBase.revision, snapshot: short }),
    { status: 409, message: 'invalid_settlement' });

  // Day 2: a parent pause settles the saved attempts and the open comparison only.
  advance(dayMs);
  start(store, dev2, 'nd-pause');
  const pauseBase = store.accountRead(dev2);
  const pauseMid = structuredClone(pauseBase.snapshot);
  pauseMid.protection.rounds.push(trayRow('nd-pause', attempts(2), {
    snapshot: { phase: 'numbers', attempts: attempts(2), current: null, choice: 0, guess: [3, null], inputSide: 1, feedback: null },
  }));
  const pauseSaved = store.accountWrite(dev2, { operation_id: 'nd-pause-mid', revision: pauseBase.revision, snapshot: pauseMid });
  store.setLimit(parent, profile.id, game, { daily_limit: 3, observation_limit: 1, paused: true });
  advance(60_000);
  // Progress saved during the pause cannot raise what the pause settles.
  const pausedProgress = structuredClone(pauseMid);
  Object.assign(pausedProgress.protection.rounds.at(-1), {
    trays: { ...planTrays(), attempts: attempts(3) },
    snapshot: { phase: 'ready', attempts: attempts(3), current: null, choice: null, guess: [null, null], inputSide: 0, feedback: null },
  });
  assert.throws(() => store.accountWrite(dev2, { operation_id: 'nd-pause-progress', revision: pauseSaved.revision, snapshot: pausedProgress }),
    { status: 409, message: 'game_paused' });
  const paused = points => {
    const snap = structuredClone(pauseMid);
    const last = snap.protection.rounds.at(-1);
    delete last.snapshot;
    // Two exact levels (4 points) were saved; the open level-3 comparison adds one.
    last.trays.attempts = points === 5 ? [...attempts(2), { ...attempts(3)[2], guess: null }] : attempts(3);
    Object.assign(last, { end_reason: 'parent_pause', summary: { points } });
    recordCompletion(snap.rewards, 'nd-pause', points, clock(), game);
    return snap;
  };
  assert.throws(() => store.accountWrite(dev2, { operation_id: 'nd-pause-forge', revision: pauseSaved.revision, snapshot: paused(6) }),
    { status: 409, message: 'game_paused' });
  assert.equal(store.accountWrite(dev2, { operation_id: 'nd-pause', revision: pauseSaved.revision, snapshot: paused(5) }).duplicate, false);
  store.setLimit(parent, profile.id, game, { daily_limit: 3, observation_limit: 1, paused: false });

  // A round left open settles what it earned when its day-long deadline passes.
  const timeoutStart = clock();
  start(store, dev1, 'nd-timeout');
  const timeoutBase = store.accountRead(dev1);
  const timeout = structuredClone(timeoutBase.snapshot);
  timeout.protection.rounds.push(trayRow('nd-timeout', attempts(4, { exact: false }), { end_reason: 'timeout', summary: { points: 4 } }));
  advance(DETECTIVE_ROUND_MS + 5_000);
  recordCompletion(timeout.rewards, 'nd-timeout', 4, timeoutStart + DETECTIVE_ROUND_MS - 1, game);
  assert.equal(store.accountWrite(dev1, { operation_id: 'nd-timeout', revision: timeoutBase.revision, snapshot: timeout }).duplicate, false);

  // A tray booking cannot be settled with the old fixed ten points.
  start(store, dev2, 'nd-legacy-forge');
  const forgeBase = store.accountRead(dev2);
  const legacyForge = structuredClone(forgeBase.snapshot);
  legacyForge.protection.rounds.push({ round_id: 'nd-legacy-forge', game, mode: 'practice', started_shanghai_date: '2026-12-09',
    plan: planDetective({ mode: 'practice', difficulty: 'low' }), item_ids: [], end_reason: 'completed', summary: { points: 10 } });
  recordCompletion(legacyForge.rewards, 'nd-legacy-forge', 10, clock(), game);
  assert.throws(() => store.accountWrite(dev2, { operation_id: 'nd-legacy-forge', revision: forgeBase.revision, snapshot: legacyForge }),
    { status: 409, message: 'invalid_settlement' });

  // A round from the old question bank keeps its fixed ten points.
  start(store, dev1, 'nd-legacy', 120_000);
  const legacyBase = store.accountRead(dev1);
  const legacy = structuredClone(legacyBase.snapshot);
  legacy.protection.rounds.push({ round_id: 'nd-legacy', game, mode: 'practice', started_shanghai_date: '2026-12-08',
    plan: planDetective({ mode: 'practice', difficulty: 'low' }), item_ids: [], end_reason: 'completed', summary: { points: 10 } });
  advance(30_000);
  recordCompletion(legacy.rewards, 'nd-legacy', 10, clock(), game);
  assert.equal(store.accountWrite(dev1, { operation_id: 'nd-legacy', revision: legacyBase.revision, snapshot: legacy }).duplicate, false);
  const final = store.accountRead(dev2).snapshot;
  assert.deepEqual(completions(final).map(entry => [entry.roundId, entry.points]),
    [['sudoku:history', 900], ['nd-a', 20], ['nd-cover', 1], ['nd-pause', 5], ['nd-timeout', 4], ['nd-legacy', 10]]);

  // A device clock slightly ahead may end the round as timed out just before the deadline.
  advance(dayMs);
  const earlyStart = clock();
  start(store, dev1, 'nd-early-timeout');
  const earlyBase = store.accountRead(dev1);
  const early = structuredClone(earlyBase.snapshot);
  early.protection.rounds.push(trayRow('nd-early-timeout', attempts(2, { exact: false }), { end_reason: 'timeout', summary: { points: 2 } }));
  advance(DETECTIVE_ROUND_MS - 3_000);
  recordCompletion(early.rewards, 'nd-early-timeout', 2, earlyStart + DETECTIVE_ROUND_MS - 1, game);
  assert.equal(store.accountWrite(dev1, { operation_id: 'nd-early-timeout', revision: earlyBase.revision, snapshot: early }).duplicate, false);

  // Past the eight-day window the points are refused, but the round can still end at 0 points.
  const staleStart = clock();
  start(store, dev1, 'nd-stale');
  const staleBase = store.accountRead(dev1);
  const staleMid = structuredClone(staleBase.snapshot);
  staleMid.protection.rounds.push(trayRow('nd-stale', attempts(2)));
  const staleSaved = store.accountWrite(dev1, { operation_id: 'nd-stale-mid', revision: staleBase.revision, snapshot: staleMid });
  advance(DETECTIVE_ROUND_MS + 9 * dayMs);
  const stale = points => {
    const snap = structuredClone(staleMid);
    Object.assign(snap.protection.rounds.at(-1), { end_reason: 'timeout', summary: { points } });
    if (points) recordCompletion(snap.rewards, 'nd-stale', points, staleStart + DETECTIVE_ROUND_MS - 1, game);
    return snap;
  };
  assert.throws(() => store.accountWrite(dev1, { operation_id: 'nd-stale-late', revision: staleSaved.revision, snapshot: stale(4) }),
    { status: 409, message: 'settlement_expired' });
  assert.equal(store.accountWrite(dev1, { operation_id: 'nd-stale-zero', revision: staleSaved.revision, snapshot: stale(0) }).duplicate, false);

  // Malformed tray metadata alongside `plan` or on another game is rejected.
  const dual = structuredClone(store.accountRead(dev1).snapshot);
  dual.protection.rounds.at(-1).plan = planDetective({ mode: 'practice', difficulty: 'low' });
  assert.throws(() => store.accountWrite(dev1, { operation_id: 'nd-dual', revision: staleSaved.revision + 1, snapshot: dual }),
    { status: 400, message: 'invalid_play_save' });
});

test('imported in-progress old-bank rounds still settle 10 points, while imported tray rounds cannot', async t => {
  const { store, parent, profile, device, clock } = await setup(t);
  const family = readFamily(null, true);
  const legacyPlan = planDetective({ mode: 'practice', difficulty: 'low' });
  family.protection.rounds.push(
    { round_id: 'nd-imp-legacy', game, mode: 'practice', started_shanghai_date: '2026-12-06',
      started_at: clock() - 20_000, deadline: clock() + 100_000,
      plan: legacyPlan, item_ids: legacyPlan.questions.map(q => q.id), end_reason: null },
    { round_id: 'nd-imp-trays', game, mode: 'practice', started_shanghai_date: '2026-12-06',
      started_at: clock() - 20_000, deadline: clock() + DETECTIVE_ROUND_MS,
      trays: planTrays(), item_ids: [], end_reason: null },
  );
  assert.equal(store.importPlay(parent, profile.id, JSON.parse(exportPlaySave(family))).revision, 1);
  const dev = device();
  const base = store.accountRead(dev);

  const forgeTrayTen = structuredClone(base.snapshot);
  Object.assign(forgeTrayTen.protection.rounds[1], { end_reason: 'completed', summary: { points: 10 } });
  recordCompletion(forgeTrayTen.rewards, 'nd-imp-trays', 10, clock(), game);
  assert.throws(() => store.accountWrite(dev, { operation_id: 'imp-tray-10', revision: base.revision, snapshot: forgeTrayTen }),
    { status: 409, message: 'invalid_settlement' });

  const finishLegacy = structuredClone(base.snapshot);
  Object.assign(finishLegacy.protection.rounds[0], { end_reason: 'completed', summary: { points: 10 } });
  recordCompletion(finishLegacy.rewards, 'nd-imp-legacy', 10, clock(), game);
  assert.equal(store.accountWrite(dev, { operation_id: 'imp-legacy-10', revision: base.revision, snapshot: finishLegacy }).duplicate, false);
});

async function loadAccountSync() {
  const { readFile, writeFile, mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const familyUrl = new URL('../dist/family.js', import.meta.url).href;
  const source = (await readFile(new URL('../private/account-sync.js', import.meta.url), 'utf8'))
    .replace(/(['"])\.?\/play\/family\.js\1/g, JSON.stringify(familyUrl));
  const file = join(await mkdtemp(join(tmpdir(), 'nd-account-sync-')), 'account-sync.mjs');
  await writeFile(file, source);
  return import(file);
}

test('accountSync distinguishes own committed pending from real concurrent writes and never adopts older snapshots', async t => {
  const { createAccountSync } = await loadAccountSync();
  const { store, parent, profile, clock, advance } = await setup(t);
  store.consent(parent, profile.id, { enabled: false });
  const familyHistory = readFamily(null, true);
  setGift(familyHistory.rewards, null, '合成贴纸', 100);
  recordCompletion(familyHistory.rewards, 'sudoku:history', 900, clock() - 3_600_000, 'sudoku');
  assert.equal(redeemGift(familyHistory.rewards, redemptionOffer(monthlyProgress(familyHistory.rewards, clock()),
    familyHistory.rewards.gifts[0]), clock() - 1_800_000, 'redeem:history'), null);
  assert.equal(store.importPlay(parent, profile.id, JSON.parse(exportPlaySave(familyHistory))).revision, 1);
  const grant = store.accountSession(parent, profile.id);
  assert.equal(grant.collect, false, 'production family account runs with collection closed');
  const dev = store.auth(grant.token, 'game');
  const devOther = store.auth(store.accountSession(parent, profile.id).token, 'game');

  const contents = new Map();
  const previousStorage = globalThis.localStorage;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.localStorage = {
    getItem: key => contents.get(key) ?? null,
    setItem: (key, value) => contents.set(key, value),
    removeItem: key => contents.delete(key),
  };
  let chain = Promise.resolve();
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { locks: { request: (_, work) => (chain = chain.then(work, work)) } },
  });
  t.after(() => {
    globalThis.localStorage = previousStorage;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
  });

  start(store, dev, 'nd-20-live');
  advance(30_000);
  const key = 'sync:nd-20';
  let abortInFlightPut = false;
  let releasePut;
  let putStarted = new Promise(resolve => { releasePut = resolve; });
  let resolveGate;
  let putGate = new Promise(resolve => { resolveGate = resolve; });

  const makeSync = handler => createAccountSync({
    key,
    grant,
    request: handler,
    beforeAdopt: async () => {},
    changed: () => {},
  });

  // Initial hydrate (revision 1, with 900 prior balance and redeem:history).
  const tab1 = makeSync(async (path, method = 'GET', body) => {
    if (method === 'GET') return store.accountRead(dev);
    const result = store.accountWrite(dev, body);
    if (abortInFlightPut) {
      abortInFlightPut = false;
      releasePut();
      await putGate;
      throw new TypeError('Failed to fetch');
    }
    return result;
  });
  await tab1.sync();

  // 1. Same operation committed before reload (rev 1 -> 2), HTTP receipt lost while 20-pt settlement is in `draft`.
  const reveal = readFamily(tab1.storage.getItem(), false);
  reveal.protection.rounds.push(trayRow('nd-20-live', attempts(10), {
    snapshot: { version: 'detective-trays-1', roundId: 'nd-20-live', phase: 'reveal', level: 10, points: 20, attempts: attempts(10) },
  }));
  abortInFlightPut = true;
  tab1.storage.setItem(key, JSON.stringify(reveal));
  await putStarted;

  const settled = structuredClone(reveal);
  delete settled.protection.rounds.at(-1).snapshot;
  Object.assign(settled.protection.rounds.at(-1), { end_reason: 'completed', summary: { points: 20 } });
  recordCompletion(settled.rewards, 'nd-20-live', 20, clock(), game);
  tab1.storage.setItem(key, JSON.stringify(settled));
  resolveGate();
  await chain.catch(() => {});

  assert.equal(store.accountRead(dev).revision, 2, 'Edge committed reveal at rev 2 before the browser aborted');
  assert.deepEqual(completions(store.accountRead(dev).snapshot).map(entry => [entry.roundId, entry.points]), [['sudoku:history', 900]]);

  // Reloaded tab replays pending op1 (200 duplicate:true at rev 2), verifies GET rev 2 matches, and commits settlement at rev 3.
  // Also inject one stale GET response (revision 1 < confirmed 2) first to prove older snapshots are never adopted.
  let injectStaleGetOnce = true;
  const staleSnapshot = structuredClone(store.accountRead(dev).snapshot);
  staleSnapshot.protection.rounds = [];
  const tab2Statuses = [];
  const tab2 = makeSync(async (path, method = 'GET', body) => {
    if (method === 'GET') {
      if (injectStaleGetOnce) {
        injectStaleGetOnce = false;
        return { revision: 1, snapshot: staleSnapshot };
      }
      return store.accountRead(dev);
    }
    try {
      const result = store.accountWrite(dev, body);
      tab2Statuses.push({ status: 200, rev: body.revision, result });
      return result;
    } catch (error) {
      tab2Statuses.push({ status: error.status, message: error.message, rev: body.revision });
      throw error;
    }
  });
  assert.equal(await tab2.sync(), true);
  assert.equal(tab2.notice(), undefined, 'no save_conflict banner');
  assert.deepEqual(tab2Statuses.map(item => [item.status, item.rev, item.result?.duplicate]), [[200, 1, true], [200, 2, false]]);
  const afterReload = store.accountRead(dev);
  assert.equal(afterReload.revision, 3);
  assert.deepEqual(completions(afterReload.snapshot).map(entry => [entry.roundId, entry.points]),
    [['sudoku:history', 900], ['nd-20-live', 20]]);
  assert.equal(monthlyProgress(afterReload.snapshot.rewards, clock()).available, 820, 'prior balance and gift redemption preserved');

  // Idempotency: same snapshot replay returns duplicate:true without double-crediting.
  assert.deepEqual(store.accountWrite(dev, { operation_id: 'same-settled-snapshot', revision: 2, snapshot: afterReload.snapshot }),
    { revision: 3, duplicate: true });

  // 2. Real concurrent modification boundary:
  //    Device A commits opA (rev 3 -> 4) with lost receipt while queuing draftA; meanwhile parent/other device commits rev 5.
  //    On reload, opA returns { revision: 4, duplicate: true } while GET returns rev 5 (another device's tray round).
  //    Device A must NOT blind-stamp rev 5 onto draftA; it sends draftA at rev 4, hits conflict boundary, and keeps rev 5 intact.
  start(store, dev, 'nd-concurrent');
  advance(5_000);
  putStarted = new Promise(resolve => { releasePut = resolve; });
  putGate = new Promise(resolve => { resolveGate = resolve; });
  const tab3 = makeSync(async (path, method = 'GET', body) => {
    if (method === 'GET') return store.accountRead(dev);
    const result = store.accountWrite(dev, body);
    if (abortInFlightPut) {
      abortInFlightPut = false;
      releasePut();
      await putGate;
      throw new TypeError('Failed to fetch');
    }
    return result;
  });
  await tab3.sync();
  const openRound2 = readFamily(tab3.storage.getItem(), false);
  openRound2.protection.rounds.push(trayRow('nd-concurrent', attempts(1)));
  abortInFlightPut = true;
  tab3.storage.setItem(key, JSON.stringify(openRound2));
  await putStarted;

  const draftRound2 = structuredClone(openRound2);
  draftRound2.protection.rounds.at(-1).trays.attempts = attempts(2);
  tab3.storage.setItem(key, JSON.stringify(draftRound2));
  // Concurrent server update (rev 4 -> 5) from another session / parent before reload completes:
  start(store, devOther, 'nd-other-device');
  const otherSnap = structuredClone(store.accountRead(devOther).snapshot);
  otherSnap.protection.rounds.push(trayRow('nd-other-device', attempts(1)));
  assert.equal(store.accountWrite(devOther, { operation_id: 'other-device-write', revision: 4, snapshot: otherSnap }).revision, 5);
  resolveGate();
  await chain.catch(() => {});

  const conflictStatuses = [];
  const tab4 = makeSync(async (path, method = 'GET', body) => {
    if (method === 'GET') return store.accountRead(dev);
    try {
      const result = store.accountWrite(dev, body);
      conflictStatuses.push({ status: 200, rev: body.revision, result });
      return result;
    } catch (error) {
      conflictStatuses.push({ status: error.status, message: error.message, rev: body.revision });
      throw error;
    }
  });
  assert.equal(await tab4.sync(), false, 'divergent concurrent write triggers conflict boundary instead of overwriting rev 5');
  assert.deepEqual(conflictStatuses.map(item => [item.status, item.rev]), [[200, 3], [409, 4]]);
  const preserved = store.accountRead(dev);
  assert.equal(preserved.revision, 5);
  assert.ok(preserved.snapshot.protection.rounds.some(row => row.round_id === 'nd-other-device'), 'other device round at rev 5 preserved');
});
