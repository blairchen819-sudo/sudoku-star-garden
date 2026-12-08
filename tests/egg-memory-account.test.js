import assert from 'node:assert/strict';
import test from 'node:test';
import { readFamily, serializeFamily, exportPlaySave, localId } from '../dist/family.js';
import {
  EGG_MEMORY_BANK_VERSION,
  EGG_OBSERVATION_CONDITION,
  EGG_OBSERVATION_DIFFICULTY,
  anchorEggDaily,
  rollEggDaily,
  setEggDevice,
  settleEggDaily,
  startEggLevel,
  syncEggPreview,
  walkEggStep,
} from '../dist/egg-delivery.js';
import { previewDurationMs } from '../dist/library/egg-routes.js';
import { monthlyProgress } from '../dist/rewards.js';
import { mapRendererEvent } from '../private/game-link.js';
import { openStore } from '../private/store.js';
import { roles, seedSynthetic } from '../private/seed.js';

function createFixture(t, startIso = '2026-11-30T14:00:00.000Z') {
  let now = Date.parse(startIso);
  const store = openStore(':memory:', () => now, { accountSync: true, retentionDays: 14 });
  t.after(() => store.close());
  return {
    store,
    now: () => now,
    setNow: value => { now = value; },
    advance: ms => { now += ms; },
  };
}

function wrongNeighbor(cells, layout = '5x5-open') {
  const start = cells[0];
  return [start + 1, start - 1, start + 5, start - 5].find(c =>
    c >= 0 && c < 25 &&
    Math.abs((c % 5) - (start % 5)) + Math.abs(Math.floor(c / 5) - Math.floor(start / 5)) === 1 &&
    c !== cells[1]);
}

test('account egg daily challenge enforces 1/day concurrency, settles 9 on 10-step failure, 0 on first-level failure, and cross-month rollover', async t => {
  const { store, now, setNow } = createFixture(t, '2026-11-30T14:00:00.000Z'); // 22:00 Shanghai Nov 30
  await seedSynthetic(store, now(), { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  store.consent(parent, profile, { enabled: true });

  const deviceA = store.auth(store.accountSession(parent, profile).token, 'game');
  const deviceB = store.auth(store.accountSession(parent, profile).token, 'game');

  // Device A reserves today's 1 daily challenge; concurrent Device B gets 409 daily_limit!
  const localRound = localId();
  const serverRoundId = 'ui-' + localRound.replaceAll(':', '-');
  const resA = store.start(deviceA, { round_id: serverRoundId, game: 'egg-delivery', mode: 'play' });
  assert.equal(resA.remaining.play, 0);
  assert.equal(resA.remaining.observation, 1);
  assert.throws(() => store.start(deviceB, {
    round_id: 'ui-concurrent', game: 'egg-delivery', mode: 'play',
  }), { status: 409, message: 'daily_limit' });

  // Observation remains allowed independently (step-3 only; legacy low/high rejected).
  assert.throws(() => store.start(deviceA, {
    round_id: 'ui-bad-obs', game: 'egg-delivery', mode: 'observation', difficulty: 'low',
  }), { status: 400 });
  const obs = store.start(deviceA, {
    round_id: 'ui-obs-1', game: 'egg-delivery', mode: 'observation', difficulty: EGG_OBSERVATION_DIFFICULTY,
  });
  assert.equal(obs.plan.bank_version, EGG_MEMORY_BANK_VERSION);
  assert.equal(obs.plan.condition, EGG_OBSERVATION_CONDITION);
  assert.equal(obs.plan.routes.length, 3);

  // Submit trial 1 & trial 2 events with mapRendererEvent to prove server event validation.
  const obsEvents = [
    { game: 'egg-delivery', event_type: 'item_presented', item_id: obs.plan.routes[0].id, trial: 1,
      route_length: 3, turns: 2, branches: obs.plan.routes[0].branches, preview_ms: 6000, hint: 'not_applicable' },
    { game: 'egg-delivery', event_type: 'preview_hidden', item_id: obs.plan.routes[0].id, trial: 1,
      route_length: 3, turns: 2, branches: obs.plan.routes[0].branches },
    { game: 'egg-delivery', event_type: 'step', item_id: obs.plan.routes[0].id, trial: 1,
      route_length: 3, turns: 2, branches: obs.plan.routes[0].branches, step: 1, expected_step: 1, actual_step: 1,
      expected: obs.plan.routes[0].steps[0], response: obs.plan.routes[0].steps[0], outcome: 'correct',
      correct_steps: 1, prefix_correct: 1, active_ms: 420 },
    { game: 'egg-delivery', event_type: 'trial_result', item_id: obs.plan.routes[0].id, trial: 1,
      route_length: 3, turns: 2, branches: obs.plan.routes[0].branches, outcome: 'correct',
      correct_steps: 3, prefix_correct: 3, first_error_step: 0, expected_step: 0, active_ms: 1500 },
    { game: 'egg-delivery', event_type: 'round_end', item_id: obs.plan.item_id, trial: 1,
      valid_routes: 1, total_routes: 3, correct_steps: 1, end_reason: 'manual_exit', outcome: 'interrupted' },
  ].map((raw, index) => ({
    ...mapRendererEvent(raw, { plan: obs.plan, item: obs.plan.item_id }),
    round_id: 'ui-obs-1',
    event_id: `obs-ev-${index}`,
    seq: index + 1,
    schema_version: 1,
  }));
  const receipts = store.submit(deviceA, obsEvents);
  assert.equal(receipts.length, obsEvents.length);

  // Progress daily challenge on Nov 30 through 8 steps and pause before midnight!
  let read = store.accountRead(deviceA);
  let family = readFamily(JSON.stringify(read.snapshot), false);
  family.protection.rounds.push({
    game: 'egg-delivery', mode: 'play', round_id: localRound,
    started_shanghai_date: '2026-11-30', started_at: now(), end_reason: null,
    plan: { mode: 'play', bank_version: EGG_MEMORY_BANK_VERSION },
  });
  for (let len = 3; len <= 8; len++) {
    const start = startEggLevel(family, now(), { roundId: localRound, length: len });
    setNow(now() + previewDurationMs(len));
    syncEggPreview(family, now());
    for (let i = 1; i < start.route.cells.length; i++) {
      walkEggStep(family, start.route.cells[i], now() + i * 200);
    }
    setNow(now() + 1000);
  }
  const writeMid = store.accountWrite(deviceA, {
    operation_id: 'op-mid', revision: read.revision, snapshot: JSON.parse(serializeFamily(family)),
  });
  assert.equal(writeMid.duplicate, false);

  // Tamper check: cannot erase seen or forge extra points!
  const tampered = JSON.parse(serializeFamily(family));
  tampered.egg.seen['3'] = [];
  assert.throws(() => store.accountWrite(deviceA, {
    operation_id: 'op-tamper-seen', revision: writeMid.revision, snapshot: tampered,
  }), { status: 409, message: 'round_history_changed' });

  // Cross-month rollover into Dec 1 (2026-12-01 09:00 Shanghai): settles Nov 30 into 2026-11 ledger!
  setNow(Date.parse('2026-12-01T01:00:00.000Z'));
  read = store.accountRead(deviceA);
  family = readFamily(JSON.stringify(read.snapshot), false);
  assert.equal(rollEggDaily(family, now()), true);
  const novSnapshot = JSON.parse(serializeFamily(family));
  const writeNov = store.accountWrite(deviceA, {
    operation_id: 'op-nov-rollover', revision: read.revision, snapshot: novSnapshot,
  });
  assert.equal(writeNov.duplicate, false);
  // Idempotent replay of the exact same operation_id returns duplicate: true with no double credit!
  const replayNov = store.accountWrite(deviceA, {
    operation_id: 'op-nov-rollover', revision: read.revision, snapshot: novSnapshot,
  });
  assert.equal(replayNov.duplicate, true);
  assert.equal(monthlyProgress(store.accountRead(deviceA).snapshot.rewards, Date.parse('2026-11-30T15:00:00.000Z')).earned, 8);
  assert.equal(monthlyProgress(store.accountRead(deviceA).snapshot.rewards, now()).earned, 0);

  // Day 2 (Dec 1): advance 3..9, fail 10 -> settles 9 points into Dec 1 ledger!
  const localDay2 = localId();
  store.start(deviceA, { round_id: 'ui-' + localDay2.replaceAll(':', '-'), game: 'egg-delivery', mode: 'play' });
  read = store.accountRead(deviceA);
  family = readFamily(JSON.stringify(read.snapshot), false);
  family.protection.rounds.push({
    game: 'egg-delivery', mode: 'play', round_id: localDay2,
    started_shanghai_date: '2026-12-01', started_at: now(), end_reason: null,
    plan: { mode: 'play', bank_version: EGG_MEMORY_BANK_VERSION },
  });
  for (let len = 3; len <= 9; len++) {
    const start = startEggLevel(family, now(), { roundId: localDay2, length: len });
    setNow(now() + previewDurationMs(len));
    syncEggPreview(family, now());
    for (let i = 1; i < start.route.cells.length; i++) {
      walkEggStep(family, start.route.cells[i], now() + i * 200);
    }
    setNow(now() + 1000);
  }
  const s10 = startEggLevel(family, now(), { length: 10 });
  setNow(now() + previewDurationMs(10));
  syncEggPreview(family, now());
  const bad = wrongNeighbor(s10.route.cells);
  let cur = s10.route.cells[0];
  for (let step = 1; step <= 10; step++) {
    cur = cur === bad ? s10.route.cells[0] : bad;
    walkEggStep(family, cur, now() + step * 200);
  }
  setNow(now() + 2500);
  const decSnapshot = JSON.parse(serializeFamily(family));
  const writeDec = store.accountWrite(deviceA, {
    operation_id: 'op-dec-9pts', revision: read.revision, snapshot: decSnapshot,
  });
  assert.equal(writeDec.duplicate, false);
  assert.equal(monthlyProgress(store.accountRead(deviceA).snapshot.rewards, now()).earned, 9);

  // Cannot submit a forged second reward on Dec 1!
  const dupDay = localId();
  assert.throws(() => store.start(deviceA, {
    round_id: 'ui-' + dupDay.replaceAll(':', '-'), game: 'egg-delivery', mode: 'play',
  }), { status: 409, message: 'daily_limit' });

  // Day 3 (Dec 2): first-level failure at step 3 -> 0 points!
  setNow(Date.parse('2026-12-02T01:00:00.000Z'));
  const localDay3 = localId();
  store.start(deviceA, { round_id: 'ui-' + localDay3.replaceAll(':', '-'), game: 'egg-delivery', mode: 'play' });
  read = store.accountRead(deviceA);
  family = readFamily(JSON.stringify(read.snapshot), false);
  family.protection.rounds.push({
    game: 'egg-delivery', mode: 'play', round_id: localDay3,
    started_shanghai_date: '2026-12-02', started_at: now(), end_reason: null,
    plan: { mode: 'play', bank_version: EGG_MEMORY_BANK_VERSION },
  });
  const s3 = startEggLevel(family, now(), { roundId: localDay3, length: 3 });
  setNow(now() + 6000);
  syncEggPreview(family, now());
  const bad3 = wrongNeighbor(s3.route.cells);
  cur = s3.route.cells[0];
  for (let step = 1; step <= 3; step++) {
    cur = cur === bad3 ? s3.route.cells[0] : bad3;
    walkEggStep(family, cur, now() + step * 200);
  }
  setNow(now() + 800);
  const writeZero = store.accountWrite(deviceA, {
    operation_id: 'op-dec2-0pts', revision: read.revision, snapshot: JSON.parse(serializeFamily(family)),
  });
  assert.equal(writeZero.duplicate, false);
  assert.equal(monthlyProgress(store.accountRead(deviceA).snapshot.rewards, now()).earned, 9);
  assert.equal(store.accountRead(deviceA).snapshot.egg.last.points, 0);

  // Check exportPlaySave strips obsSeen and observation rows.
  const exported = JSON.parse(exportPlaySave(readFamily(JSON.stringify(store.accountRead(deviceA).snapshot), false), { includeOnline: true }));
  assert.deepEqual(exported.save.egg.obsSeen, []);
  assert.ok(exported.save.protection.rounds.every(r => r.mode !== 'observation'));
});

function playDaily(family, roundId, upTo, clock) {
  for (let len = 3; len <= upTo; len++) {
    const start = startEggLevel(family, clock.now(), { roundId, length: len });
    clock.advance(previewDurationMs(len));
    syncEggPreview(family, clock.now());
    for (let i = 1; i < start.route.cells.length; i++) walkEggStep(family, start.route.cells[i], clock.now() + i * 200);
    clock.advance(1000);
  }
}

function reserveDaily(store, device, family, day, at) {
  const roundId = localId();
  store.start(device, { round_id: 'ui-' + roundId.replaceAll(':', '-'), game: 'egg-delivery', mode: 'play' });
  family.protection.rounds.push({
    game: 'egg-delivery', mode: 'play', round_id: roundId, started_shanghai_date: day, started_at: at, end_reason: null,
    plan: { mode: 'play', bank_version: EGG_MEMORY_BANK_VERSION },
  });
  return roundId;
}

test('an offline challenge ended at month end syncs the next day into its start month exactly once', async t => {
  const clock = createFixture(t, '2026-11-30T14:00:00.000Z');
  const { store, now, setNow } = clock;
  await seedSynthetic(store, now(), { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  store.consent(parent, profile, { enabled: true });
  const device = store.auth(store.accountSession(parent, profile).token, 'game');

  let read = store.accountRead(device);
  const family = readFamily(JSON.stringify(read.snapshot), false);
  const roundId = reserveDaily(store, device, family, '2026-11-30', now());
  playDaily(family, roundId, 6, clock);
  assert.equal(settleEggDaily(family, now(), 'manual_end').points, 6);
  const snapshot = JSON.parse(serializeFamily(family));

  setNow(Date.parse('2026-12-01T02:00:00.000Z'));
  const write = store.accountWrite(device, { operation_id: 'op-late', revision: read.revision, snapshot });
  assert.equal(write.duplicate, false);
  read = store.accountRead(device);
  assert.equal(monthlyProgress(read.snapshot.rewards, Date.parse('2026-11-30T15:00:00.000Z')).earned, 6);
  assert.equal(monthlyProgress(read.snapshot.rewards, now()).earned, 0);
  assert.equal(store.accountWrite(device, { operation_id: 'op-late', revision: 0, snapshot }).duplicate, true);
  assert.equal(monthlyProgress(store.accountRead(device).snapshot.rewards, Date.parse('2026-11-30T15:00:00.000Z')).earned, 6);
});

test('a late offline settlement past the queue window, or one reusing earlier routes, is refused', async t => {
  const clock = createFixture(t, '2026-11-20T02:00:00.000Z');
  const { store, now, setNow } = clock;
  await seedSynthetic(store, now(), { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  store.consent(parent, profile, { enabled: true });
  const device = store.auth(store.accountSession(parent, profile).token, 'game');

  let read = store.accountRead(device);
  let family = readFamily(JSON.stringify(read.snapshot), false);
  const first = reserveDaily(store, device, family, '2026-11-20', now());
  playDaily(family, first, 4, clock);
  settleEggDaily(family, now(), 'manual_end');
  const stale = JSON.parse(serializeFamily(family));
  setNow(Date.parse('2026-11-28T02:00:00.000Z'));
  assert.throws(() => store.accountWrite(device, { operation_id: 'op-stale', revision: read.revision, snapshot: stale }),
    { status: 409, message: 'settlement_expired' });

  // Book day one online, then claim day two points with the routes already shown on day one.
  setNow(Date.parse('2026-11-20T03:00:00.000Z'));
  const booked = store.accountWrite(device, { operation_id: 'op-day1', revision: read.revision, snapshot: stale });
  setNow(Date.parse('2026-11-21T02:00:00.000Z'));
  read = store.accountRead(device);
  assert.equal(read.revision, booked.revision);
  family = readFamily(JSON.stringify(read.snapshot), false);
  const second = reserveDaily(store, device, family, '2026-11-21', now());
  const reused = { presented: family.egg.last.presented, cleared: family.egg.last.cleared };
  playDaily(family, second, 4, clock);
  settleEggDaily(family, now(), 'manual_end');
  const forged = JSON.parse(serializeFamily(family));
  forged.egg.last.presented = [...reused.presented];
  forged.egg.last.cleared = reused.cleared.map(walk => [...walk]);
  // Points without a recorded walk for each passed level are refused too.
  const unwalked = JSON.parse(serializeFamily(family));
  unwalked.egg.last.cleared = [];
  assert.throws(() => store.accountWrite(device, { operation_id: 'op-unwalked', revision: read.revision, snapshot: unwalked }),
    { status: 400, message: 'invalid_play_save' });
  assert.throws(() => store.accountWrite(device, { operation_id: 'op-forged', revision: read.revision, snapshot: forged }),
    { status: 409, message: 'invalid_settlement' });
  const honest = store.accountWrite(device, {
    operation_id: 'op-day2', revision: read.revision, snapshot: JSON.parse(serializeFamily(family)),
  });
  assert.equal(honest.duplicate, false);
});

test('the family staging transform applies to the current bundle and times egg observation events', async () => {
  const { readFile } = await import('node:fs/promises');
  const { stageAccountPlay } = await import('../scripts/stage-sudoku-account.mjs');
  const { playAssets } = await import('../private/play-assets.js');
  for (const file of playAssets.filter(name => name.endsWith('.js'))) {
    stageAccountPlay(file, await readFile(new URL('../dist/' + file, import.meta.url), 'utf8'));
  }
  const lobby = stageAccountPlay('lobby-host.js', await readFile(new URL('../dist/lobby-host.js', import.meta.url), 'utf8'));
  assert.match(lobby, /onObservationEvent: event => \(eggClock \? timeRendererEvent\(eggClock, event\) : event\)/);
  const worker = await readFile(new URL('../dist/games-common.js', import.meta.url), 'utf8');
  assert.match(worker, /`\$\{cachePrefix\}v\$\{cacheGeneration\}(-[a-z0-9-]+)?:\$\{scope\}`/);
});

async function loadAccountSync() {
  const { readFile, writeFile, mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const familyUrl = new URL('../dist/family.js', import.meta.url).href;
  const source = (await readFile(new URL('../private/account-sync.js', import.meta.url), 'utf8'))
    .replace("'/play/family.js'", JSON.stringify(familyUrl));
  const file = join(await mkdtemp(join(tmpdir(), 'account-sync-')), 'account-sync.mjs');
  await writeFile(file, source);
  return import(file);
}

test('adopting the family save keeps this device\'s observation state while collection is granted', async t => {
  const { createAccountSync } = await loadAccountSync();
  const contents = new Map();
  const previousStorage = globalThis.localStorage;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.localStorage = { getItem: key => contents.get(key) ?? null, setItem: (key, value) => contents.set(key, value),
    removeItem: key => contents.delete(key) };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: (_, work) => work() } } });
  t.after(() => {
    globalThis.localStorage = previousStorage;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
  });

  const local = readFamily(null, true);
  local.protection.rounds.push({ game: 'egg-delivery', mode: 'observation', round_id: 'egg-obs-local',
    started_shanghai_date: '2026-12-05', end_reason: 'completed' });
  local.egg.obsSeen = ['egg-obs-07'];
  const remoteFamily = readFamily(null, true);
  remoteFamily.rewards = local.rewards;
  const remote = { revision: 2, snapshot: JSON.parse(exportPlaySave(remoteFamily, { includeOnline: true })).save };
  for (const collect of [true, false]) {
    const key = 'sync-' + collect;
    contents.set(key, JSON.stringify({ epoch: 'e1', revision: 1, local: serializeFamily(local), draft: null, pending: null }));
    const sync = createAccountSync({ key, grant: { epoch: 'e1', collect }, request: async () => remote,
      beforeAdopt: async () => {}, changed: () => {} });
    await sync.sync();
    const adopted = readFamily(sync.storage.getItem(), false);
    assert.equal(adopted.protection.rounds.some(row => row.round_id === 'egg-obs-local'), collect);
    assert.deepEqual(adopted.egg.obsSeen, collect ? ['egg-obs-07'] : []);
    assert.equal(sync.pending(), false);
  }
});

test('staged egg observation timing covers consented device grants as well as consented accounts', async () => {
  const { stageAccountPlay } = await import('../scripts/stage-sudoku-account.mjs');
  const { readFile } = await import('node:fs/promises');
  const staged = stageAccountPlay('lobby-host.js', await readFile(new URL('../dist/lobby-host.js', import.meta.url), 'utf8'));
  assert.match(staged, /const eggClock = privateGame && \(!privateGame\.account \|\| privateGame\.collecting\) \? activeClock/);
});

test('trusted server start time calibrates same-day settlement when the device clock is slow or fast', async t => {
  const clock = createFixture(t, '2026-11-30T14:00:30.000Z');
  const { store, now, setNow, advance } = clock;
  await seedSynthetic(store, now(), { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  store.consent(parent, profile, { enabled: true });
  const device = store.auth(store.accountSession(parent, profile).token, 'game');

  for (const [index, skewMs] of [-30_000, 30_000].entries()) {
    if (index === 1) setNow(Date.parse('2026-12-01T14:00:30.000Z'));
    const read = store.accountRead(device);
    const family = readFamily(JSON.stringify(read.snapshot), false);
    const roundId = localId();
    const started = store.start(device, { round_id: 'ui-' + roundId.replaceAll(':', '-'), game: 'egg-delivery', mode: 'play' });
    const trustedStartAt = Date.parse(started.started_at_utc);
    let deviceNow = now() + skewMs;
    family.protection.rounds.push({
      game: 'egg-delivery', mode: 'play', round_id: roundId,
      started_shanghai_date: started.start_shanghai_date, started_at: trustedStartAt, end_reason: null,
      plan: { mode: 'play', bank_version: EGG_MEMORY_BANK_VERSION },
    });
    const first = startEggLevel(family, deviceNow, {
      roundId, day: started.start_shanghai_date, trustedStartAt, length: 3,
    });
    deviceNow += previewDurationMs(3);
    advance(previewDurationMs(3));
    syncEggPreview(family, deviceNow);
    for (let i = 1; i < first.route.cells.length; i++) walkEggStep(family, first.route.cells[i], deviceNow + i * 200);
    deviceNow += 1000;
    advance(1000);
    assert.equal(settleEggDaily(family, deviceNow, 'manual_end').points, 3);
    const write = store.accountWrite(device, {
      operation_id: 'op-skew-' + index, revision: read.revision, snapshot: JSON.parse(serializeFamily(family)),
    });
    assert.equal(write.duplicate, false);
    assert.equal(monthlyProgress(store.accountRead(device).snapshot.rewards, now()).earned, 3);
  }
});

test('a valid offline egg settlement merges across another device\'s tutorial and next-day updates', async t => {
  const { createAccountSync } = await loadAccountSync();
  const contents = new Map();
  const previousStorage = globalThis.localStorage;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.localStorage = { getItem: key => contents.get(key) ?? null, setItem: (key, value) => contents.set(key, value),
    removeItem: key => contents.delete(key) };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: (_, work) => work() } } });
  t.after(() => {
    globalThis.localStorage = previousStorage;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
  });

  const clock = createFixture(t, '2026-11-30T14:00:00.000Z');
  const { store, now, setNow } = clock;
  await seedSynthetic(store, now(), { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  store.consent(parent, profile, { enabled: true });
  const deviceA = store.auth(store.accountSession(parent, profile).token, 'game');
  const deviceB = store.auth(store.accountSession(parent, profile).token, 'game');

  const syncA = createAccountSync({
    key: 'sync-device-a',
    grant: { epoch: 1, collect: true },
    request: async (path, method = 'GET', body) => {
      if (path !== '/game/play-state') throw new Error('unexpected ' + path);
      return method === 'PUT' ? store.accountWrite(deviceA, body) : store.accountRead(deviceA);
    },
    beforeAdopt: async () => {},
    changed: () => {},
  });
  await syncA.sync();

  // Device A reserves Nov 30, then goes offline and earns 6 points on stale revision 0.
  const familyA = readFamily(syncA.storage.getItem(), false);
  const novRound = reserveDaily(store, deviceA, familyA, '2026-11-30', now());
  playDaily(familyA, novRound, 6, clock);
  assert.equal(settleEggDaily(familyA, now(), 'manual_end').points, 6);
  familyA.egg.obsSeen = ['egg-obs-09'];

  // Meanwhile Device B completes the tutorial on Nov 30, and plays Dec 1 online to 4 points.
  const readB = store.accountRead(deviceB);
  const taughtB = readFamily(JSON.stringify(readB.snapshot), false);
  taughtB.egg.taught = true;
  const rev1 = store.accountWrite(deviceB, {
    operation_id: 'op-b-tutorial', revision: readB.revision, snapshot: JSON.parse(serializeFamily(taughtB)),
  });
  assert.equal(rev1.revision, 1);

  setNow(Date.parse('2026-12-01T02:00:00.000Z'));
  const readB2 = store.accountRead(deviceB);
  const decFamilyB = readFamily(JSON.stringify(readB2.snapshot), false);
  const decRound = reserveDaily(store, deviceB, decFamilyB, '2026-12-01', now());
  playDaily(decFamilyB, decRound, 4, clock);
  assert.equal(settleEggDaily(decFamilyB, now(), 'manual_end').points, 4);
  const rev2 = store.accountWrite(deviceB, {
    operation_id: 'op-b-dec1', revision: readB2.revision, snapshot: JSON.parse(serializeFamily(decFamilyB)),
  });
  assert.equal(rev2.revision, 2);

  // Device A now stages its offline Nov 30 save on stale revision 0 and syncs.
  contents.set('sync-device-a', JSON.stringify({
    epoch: 1, revision: 0, local: serializeFamily(familyA),
    draft: JSON.parse(exportPlaySave(familyA, { includeOnline: true })).save, pending: null,
  }));
  assert.equal(await syncA.sync(), true);
  assert.equal(syncA.notice(), undefined);

  const mergedServer = store.accountRead(deviceA);
  assert.equal(mergedServer.revision, 3);
  assert.equal(mergedServer.snapshot.egg.taught, true);
  assert.equal(mergedServer.snapshot.egg.last.day, '2026-12-01');
  assert.equal(mergedServer.snapshot.egg.last.points, 4);
  assert.equal(monthlyProgress(mergedServer.snapshot.rewards, Date.parse('2026-11-30T15:00:00.000Z')).earned, 6);
  assert.equal(monthlyProgress(mergedServer.snapshot.rewards, now()).earned, 4);

  const adoptedA = readFamily(syncA.storage.getItem(), false);
  assert.equal(adoptedA.egg.taught, true);
  assert.deepEqual(adoptedA.egg.obsSeen, ['egg-obs-09']);
  assert.equal(monthlyProgress(adoptedA.rewards, Date.parse('2026-11-30T15:00:00.000Z')).earned, 6);
  assert.equal(monthlyProgress(adoptedA.rewards, now()).earned, 4);
});

test('already synced presented routes are frozen for the rest of the round', async t => {
  const { nextDailyRoute } = await import('../dist/library/egg-routes.js');
  const clock = createFixture(t, '2026-12-05T02:00:00.000Z');
  const { store, now } = clock;
  await seedSynthetic(store, now(), { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  store.consent(parent, profile, { enabled: true });
  const device = store.auth(store.accountSession(parent, profile).token, 'game');

  let read = store.accountRead(device);
  const family = readFamily(JSON.stringify(read.snapshot), false);
  const roundId = reserveDaily(store, device, family, '2026-12-05', now());
  playDaily(family, roundId, 3, clock);
  const shown4 = startEggLevel(family, now(), { roundId, length: 4 });
  const synced = store.accountWrite(device, {
    operation_id: 'op-shown4', revision: read.revision, snapshot: JSON.parse(serializeFamily(family)),
  });

  // Swapping the unpassed 4-step signature for another unseen 4-step signature is refused,
  // both while unsettled and upon settlement.
  const other4 = nextDailyRoute(4, family.egg.seen['4']);
  assert.ok(other4 && other4.signature !== shown4.route.signature);

  const swappedActive = JSON.parse(serializeFamily(family));
  swappedActive.egg.seen['4'].push(other4.signature);
  swappedActive.egg.daily.route = [...other4.cells];
  swappedActive.egg.daily.path = [other4.cells[0]];
  swappedActive.egg.daily.presented[1] = other4.signature;
  assert.throws(() => store.accountWrite(device, {
    operation_id: 'op-swap-active', revision: synced.revision, snapshot: swappedActive,
  }), { status: 409, message: 'round_history_changed' });

  const swappedSettled = readFamily(JSON.stringify(swappedActive), false);
  settleEggDaily(swappedSettled, now(), 'manual_end');
  assert.throws(() => store.accountWrite(device, {
    operation_id: 'op-swap-settled', revision: synced.revision, snapshot: JSON.parse(serializeFamily(swappedSettled)),
  }), { status: 409, message: 'round_history_changed' });

  settleEggDaily(family, now(), 'manual_end');
  const honest = store.accountWrite(device, {
    operation_id: 'op-honest-settled', revision: synced.revision, snapshot: JSON.parse(serializeFamily(family)),
  });
  assert.equal(honest.duplicate, false);
});

test('another device settles a challenge started on a slow device using its own clock', async t => {
  const clock = createFixture(t, '2026-12-05T02:00:30.000Z');
  const { store, now, advance } = clock;
  await seedSynthetic(store, now(), { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  store.consent(parent, profile, { enabled: true });
  const deviceA = store.auth(store.accountSession(parent, profile).token, 'game');
  const deviceB = store.auth(store.accountSession(parent, profile).token, 'game');
  t.after(() => setEggDevice(null));

  setEggDevice('device-a-slow');
  const readA = store.accountRead(deviceA);
  const familyA = readFamily(JSON.stringify(readA.snapshot), false);
  const roundId = localId();
  const started = store.start(deviceA, { round_id: 'ui-' + roundId.replaceAll(':', '-'), game: 'egg-delivery', mode: 'play' });
  const trustedStartAt = Date.parse(started.started_at_utc);
  let aNow = now() - 30_000;
  familyA.protection.rounds.push({
    game: 'egg-delivery', mode: 'play', round_id: roundId,
    started_shanghai_date: started.start_shanghai_date, started_at: trustedStartAt, end_reason: null,
    plan: { mode: 'play', bank_version: EGG_MEMORY_BANK_VERSION },
  });
  const first = startEggLevel(familyA, aNow, { roundId, day: started.start_shanghai_date, trustedStartAt, length: 3 });
  assert.equal(familyA.egg.daily.anchorDevice, 'device-a-slow');
  aNow += previewDurationMs(3);
  advance(previewDurationMs(3));
  syncEggPreview(familyA, aNow);
  for (let i = 1; i < first.route.cells.length; i++) walkEggStep(familyA, first.route.cells[i], aNow + i * 200);
  advance(2000);
  const synced = store.accountWrite(deviceA, {
    operation_id: 'op-a-level3', revision: readA.revision, snapshot: JSON.parse(serializeFamily(familyA)),
  });

  setEggDevice('device-b-normal');
  const familyB = readFamily(JSON.stringify(store.accountRead(deviceB).snapshot), false);
  advance(1000);
  assert.equal(settleEggDaily(familyB, now(), 'manual_end').points, 3);
  assert.equal(familyB.egg.last.at, now());
  const settled = store.accountWrite(deviceB, {
    operation_id: 'op-b-settle', revision: synced.revision, snapshot: JSON.parse(serializeFamily(familyB)),
  });
  assert.equal(settled.duplicate, false);
  assert.equal(monthlyProgress(store.accountRead(deviceB).snapshot.rewards, now()).earned, 3);
});

test('offline egg points survive another device editing an existing Sudoku board', async t => {
  const { editCell, ensureRound, puzzleForRound } = await import('../dist/progress.js');
  const { createAccountSync } = await loadAccountSync();
  const contents = new Map();
  const previousStorage = globalThis.localStorage;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.localStorage = { getItem: key => contents.get(key) ?? null, setItem: (key, value) => contents.set(key, value),
    removeItem: key => contents.delete(key) };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: (_, work) => work() } } });
  t.after(() => {
    globalThis.localStorage = previousStorage;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
  });

  const clock = createFixture(t, '2026-12-05T02:00:00.000Z');
  const { store, now } = clock;
  await seedSynthetic(store, now(), { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  store.consent(parent, profile, { enabled: true });
  const deviceA = store.auth(store.accountSession(parent, profile).token, 'game');
  const deviceB = store.auth(store.accountSession(parent, profile).token, 'game');

  // Device B opens a Sudoku board with one move, which both devices then hold.
  const readB = store.accountRead(deviceB);
  const level = readB.snapshot.level;
  const board = ensureRound(readB.snapshot, level);
  store.start(deviceB, { round_id: 'ui-' + board.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play' });
  readB.snapshot.protection.rounds.push({ game: 'sudoku', mode: 'play', round_id: board.id, level, started_at: now(),
    started_shanghai_date: '2026-12-05', end_reason: null });
  const puzzle = puzzleForRound(level, board);
  const blanks = puzzle.clues.flatMap((clue, idx) => clue ? [] : [idx]);
  editCell(board, blanks[0], puzzle.solution[blanks[0]]);
  const opened = store.accountWrite(deviceB, { operation_id: 'op-b-open', revision: readB.revision, snapshot: readB.snapshot });

  const syncA = createAccountSync({
    key: 'sync-device-a',
    grant: { epoch: 1, collect: false },
    request: async (path, method = 'GET', body) => {
      if (path !== '/game/play-state') throw new Error('unexpected ' + path);
      return method === 'PUT' ? store.accountWrite(deviceA, body) : store.accountRead(deviceA);
    },
    beforeAdopt: async () => {},
    changed: () => {},
  });
  await syncA.sync();

  // Device A plays offline to 6 points without touching the board.
  const familyA = readFamily(syncA.storage.getItem(), false);
  const roundId = reserveDaily(store, deviceA, familyA, '2026-12-05', now());
  playDaily(familyA, roundId, 6, clock);
  assert.equal(settleEggDaily(familyA, now(), 'manual_end').points, 6);

  // Device B makes a second move on the same board.
  const readB2 = store.accountRead(deviceB);
  const boardB = readB2.snapshot.rounds[level];
  editCell(boardB, blanks[1], puzzle.solution[blanks[1]]);
  const edited = store.accountWrite(deviceB, { operation_id: 'op-b-edit', revision: opened.revision, snapshot: readB2.snapshot });

  const record = JSON.parse(contents.get('sync-device-a'));
  contents.set('sync-device-a', JSON.stringify({ ...record, local: serializeFamily(familyA),
    draft: JSON.parse(exportPlaySave(familyA, { includeOnline: true })).save }));
  assert.equal(await syncA.sync(), true);
  assert.equal(syncA.notice(), undefined);

  const server = store.accountRead(deviceA);
  assert.ok(server.revision > edited.revision);
  assert.deepEqual(server.snapshot.rounds[level].values, boardB.values);
  assert.equal(server.snapshot.egg.last.points, 6);
  assert.equal(monthlyProgress(server.snapshot.rewards, now()).earned, 6);
  const adoptedA = readFamily(syncA.storage.getItem(), false);
  assert.deepEqual(adoptedA.rounds[level].values, boardB.values);
  assert.equal(monthlyProgress(adoptedA.rewards, now()).earned, 6);

  // A device with its own unsent board change is not rebased over the other device.
  const readB3 = store.accountRead(deviceB);
  editCell(readB3.snapshot.rounds[level], blanks[2], puzzle.solution[blanks[2]]);
  store.accountWrite(deviceB, { operation_id: 'op-b-edit-2', revision: readB3.revision, snapshot: readB3.snapshot });
  const changedA = readFamily(syncA.storage.getItem(), false);
  editCell(changedA.rounds[level], blanks[3], puzzle.solution[blanks[3]]);
  const before = JSON.parse(contents.get('sync-device-a'));
  contents.set('sync-device-a', JSON.stringify({ ...before, local: serializeFamily(changedA),
    draft: JSON.parse(exportPlaySave(changedA, { includeOnline: true })).save }));
  assert.equal(await syncA.sync(), false);
  assert.match(syncA.notice(), /其他设备/);
});

for (const lostReceipt of [false, true]) {
  test(`a rebased egg receipt${lostReceipt ? ' replayed after a lost response' : ''} keeps the stale revision on a draft over another device's notes`, async t => {
    const { editCell, ensureRound, puzzleForRound } = await import('../dist/progress.js');
    const { createAccountSync } = await loadAccountSync();
    const contents = new Map();
    const previousStorage = globalThis.localStorage;
    const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    globalThis.localStorage = { getItem: key => contents.get(key) ?? null, setItem: (key, value) => contents.set(key, value),
      removeItem: key => contents.delete(key) };
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: (_, work) => work() } } });
    t.after(() => {
      globalThis.localStorage = previousStorage;
      if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    });

    const clock = createFixture(t, '2026-12-05T02:00:00.000Z');
    const { store, now } = clock;
    await seedSynthetic(store, now(), { accountSync: true });
    const parent = store.auth(store.login(roles[0]).token, 'parent');
    const { id: profile } = store.profiles(parent)[0];
    const deviceA = store.auth(store.accountSession(parent, profile).token, 'game');
    const deviceB = store.auth(store.accountSession(parent, profile).token, 'game');

    const readB = store.accountRead(deviceB);
    const level = readB.snapshot.level;
    const board = ensureRound(readB.snapshot, level);
    store.start(deviceB, { round_id: 'ui-' + board.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play' });
    readB.snapshot.protection.rounds.push({ game: 'sudoku', mode: 'play', round_id: board.id, level, started_at: now(),
      started_shanghai_date: '2026-12-05', end_reason: null });
    const puzzle = puzzleForRound(level, board);
    const blanks = puzzle.clues.flatMap((clue, idx) => clue ? [] : [idx]);
    editCell(board, blanks[0], puzzle.solution[blanks[0]]);
    const opened = store.accountWrite(deviceB, { operation_id: 'op-b-open', revision: readB.revision, snapshot: readB.snapshot });

    const puts = [];
    let onPut = null;
    const syncA = createAccountSync({
      key: 'sync-device-a',
      grant: { epoch: 1, collect: false },
      request: async (path, method = 'GET', body) => {
        if (method !== 'PUT') return store.accountRead(deviceA);
        try {
          const result = store.accountWrite(deviceA, body);
          puts.push([body.revision, 200, result.revision, result.duplicate]);
          if (onPut) {
            const hook = onPut;
            onPut = null;
            await hook();
          }
          return result;
        } catch (error) {
          if (!error.status) throw error;
          puts.push([body.revision, error.status, error.message]);
          throw error;
        }
      },
      beforeAdopt: async () => {},
      changed: () => {},
    });
    await syncA.sync();

    // Device A settles 6 egg points offline without touching the board.
    const familyA = readFamily(syncA.storage.getItem(), false);
    const roundId = reserveDaily(store, deviceA, familyA, '2026-12-05', now());
    playDaily(familyA, roundId, 6, clock);
    assert.equal(settleEggDaily(familyA, now(), 'manual_end').points, 6);

    // Device B writes ordinary pencil notes on the shared board.
    const readB2 = store.accountRead(deviceB);
    editCell(readB2.snapshot.rounds[level], blanks[1], 0, 0b0101);
    const noted = store.accountWrite(deviceB, { operation_id: 'op-b-notes', revision: opened.revision, snapshot: readB2.snapshot });
    const notedBoard = structuredClone(readB2.snapshot.rounds[level]);

    // While the egg operation is in flight, A edits the same board from its older copy.
    onPut = async () => {
      const changedA = readFamily(syncA.storage.getItem(), false);
      editCell(changedA.rounds[level], blanks[2], puzzle.solution[blanks[2]]);
      syncA.storage.setItem('family', serializeFamily(changedA));
      if (lostReceipt) throw new TypeError('Failed to fetch');
    };
    const record = JSON.parse(contents.get('sync-device-a'));
    contents.set('sync-device-a', JSON.stringify({ ...record, local: serializeFamily(familyA),
      draft: JSON.parse(exportPlaySave(familyA, { includeOnline: true })).save }));
    if (lostReceipt) await assert.rejects(syncA.sync(), TypeError);
    assert.equal(await syncA.sync(), false);
    assert.match(syncA.notice(), /其他设备/);

    // The egg settlement is resent over B's notes and lands at noted + 1; A's board draft is still
    // sent from the revision it was built on, so the server refuses it instead of overwriting the notes.
    const merged = noted.revision + 1;
    assert.deepEqual(puts, [
      [opened.revision, 409, 'save_conflict'],
      [opened.revision, 200, merged, false],
      ...(lostReceipt ? [[opened.revision, 200, merged, true]] : []),
      [opened.revision, 409, 'save_conflict'],
    ]);
    const server = store.accountRead(deviceA);
    assert.equal(server.revision, merged);
    assert.deepEqual(server.snapshot.rounds[level].marks, notedBoard.marks);
    assert.deepEqual(server.snapshot.rounds[level].values, notedBoard.values);
    assert.equal(server.snapshot.egg.last.points, 6);
    assert.equal(monthlyProgress(server.snapshot.rewards, now()).earned, 6);
    const adoptedA = readFamily(syncA.storage.getItem(), false);
    assert.deepEqual(adoptedA.rounds[level].marks, notedBoard.marks);
  });
}

test('a slow device taking over moves the preview and settlement onto the server clock', async t => {
  const clock = createFixture(t, '2026-12-05T02:00:00.000Z');
  const { store, now, advance } = clock;
  await seedSynthetic(store, now(), { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  store.consent(parent, profile, { enabled: true });
  const deviceA = store.auth(store.accountSession(parent, profile).token, 'game');
  const deviceB = store.auth(store.accountSession(parent, profile).token, 'game');
  t.after(() => setEggDevice(null));

  setEggDevice('device-a-normal');
  const readA = store.accountRead(deviceA);
  const familyA = readFamily(JSON.stringify(readA.snapshot), false);
  const roundId = localId();
  const started = store.start(deviceA, { round_id: 'ui-' + roundId.replaceAll(':', '-'), game: 'egg-delivery', mode: 'play' });
  const trustedStartAt = Date.parse(started.started_at_utc);
  familyA.protection.rounds.push({
    game: 'egg-delivery', mode: 'play', round_id: roundId,
    started_shanghai_date: started.start_shanghai_date, started_at: trustedStartAt, end_reason: null,
    plan: { mode: 'play', bank_version: EGG_MEMORY_BANK_VERSION },
  });
  const first = startEggLevel(familyA, now(), { roundId, day: started.start_shanghai_date, trustedStartAt, length: 3 });
  advance(previewDurationMs(3));
  syncEggPreview(familyA, now());
  for (let i = 1; i < first.route.cells.length; i++) walkEggStep(familyA, first.route.cells[i], now() + i * 200);
  advance(1000);
  startEggLevel(familyA, now(), { roundId, length: 4 });
  const previewEnd = familyA.egg.daily.previewDeadline;
  const synced = store.accountWrite(deviceA, {
    operation_id: 'op-a-shown4', revision: readA.revision, snapshot: JSON.parse(serializeFamily(familyA)),
  });

  // Device B runs 30 s slow and picks the challenge up just after the preview ended.
  setEggDevice('device-b-slow');
  advance(previewDurationMs(4) + 100);
  const attached = store.attach(deviceB, 'ui-' + roundId.replaceAll(':', '-'));
  const offset = Date.parse(attached.server_now_utc) - (now() - 30_000);
  assert.equal(offset, 30_000);
  const familyB = readFamily(JSON.stringify(store.accountRead(deviceB).snapshot), false);
  const bNow = () => now() - 30_000;
  assert.equal(anchorEggDaily(familyB, offset), true);
  assert.equal(familyB.egg.daily.anchorDevice, 'device-b-slow');
  assert.equal(familyB.egg.daily.previewDeadline, previewEnd - 30_000);
  assert.equal(syncEggPreview(familyB, bNow()), true);
  assert.equal(anchorEggDaily(familyB, offset), false);

  assert.equal(settleEggDaily(familyB, bNow(), 'manual_end').points, 3);
  assert.equal(familyB.egg.last.at, now());
  const settled = store.accountWrite(deviceB, {
    operation_id: 'op-b-slow-settle', revision: synced.revision, snapshot: JSON.parse(serializeFamily(familyB)),
  });
  assert.equal(settled.duplicate, false);
  assert.equal(monthlyProgress(store.accountRead(deviceB).snapshot.rewards, now()).earned, 3);
});

test('cached-round reload without attach still calibrates slow preview expiry and fast-device settlement via limits/accountRead server_now_utc, and unknown offset is not persisted', async t => {
  const clock = createFixture(t, '2026-12-06T02:00:00.000Z');
  const { store, now, advance } = clock;
  await seedSynthetic(store, now(), { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const { id: profile } = store.profiles(parent)[0];
  store.consent(parent, profile, { enabled: true });
  const deviceA = store.auth(store.accountSession(parent, profile).token, 'game');
  const deviceB = store.auth(store.accountSession(parent, profile).token, 'game');
  t.after(() => setEggDevice(null));

  setEggDevice('device-a-origin');
  const readA = store.accountRead(deviceA);
  const familyA = readFamily(JSON.stringify(readA.snapshot), false);
  const roundId = localId();
  const started = store.start(deviceA, { round_id: 'ui-' + roundId.replaceAll(':', '-'), game: 'egg-delivery', mode: 'play' });
  const trustedStartAt = Date.parse(started.started_at_utc);
  familyA.protection.rounds.push({
    game: 'egg-delivery', mode: 'play', round_id: roundId,
    started_shanghai_date: started.start_shanghai_date, started_at: trustedStartAt, end_reason: null,
    plan: { mode: 'play', bank_version: EGG_MEMORY_BANK_VERSION },
  });
  const first = startEggLevel(familyA, now(), { roundId, day: started.start_shanghai_date, trustedStartAt, length: 3 });
  const syncedA = store.accountWrite(deviceA, {
    operation_id: 'op-a-preview3', revision: readA.revision, snapshot: JSON.parse(serializeFamily(familyA)),
  });

  // Real time advances past the 3-step preview, and Device B reloads with cached round (no attach call).
  advance(previewDurationMs(3) + 200);
  setEggDevice('device-b-reload');
  const readB = store.accountRead(deviceB);
  const limitsB = store.gameLimits(deviceB);
  assert.equal(Date.parse(readB.server_now_utc), now());
  assert.equal(Date.parse(limitsB.server_now_utc), now());

  // Unknown offset must NEVER overwrite anchorDevice with zero offset.
  const unmeasured = readFamily(JSON.stringify(readB.snapshot), false);
  assert.equal(anchorEggDaily(unmeasured, null), false);
  assert.equal(unmeasured.egg.daily.anchorDevice, 'device-a-origin');

  // 30s-slow reload using limits.server_now_utc immediately expires the preview.
  const slowNow = now() - 30_000;
  const slowOffset = Date.parse(limitsB.server_now_utc) - slowNow;
  const slowFamily = readFamily(JSON.stringify(readB.snapshot), false);
  assert.equal(anchorEggDaily(slowFamily, slowOffset), true);
  assert.equal(syncEggPreview(slowFamily, slowNow), true);
  assert.equal(slowFamily.egg.daily.phase, 'walk');

  // 30s-fast reload using limits.server_now_utc walks 3 steps and settles without 409 settlement_expired.
  let fastNow = now() + 30_000;
  const fastOffset = Date.parse(limitsB.server_now_utc) - fastNow;
  assert.equal(fastOffset, -30_000);
  const fastFamily = readFamily(JSON.stringify(readB.snapshot), false);
  assert.equal(anchorEggDaily(fastFamily, fastOffset), true);
  assert.equal(syncEggPreview(fastFamily, fastNow), true);
  for (let i = 1; i < first.route.cells.length; i++) {
    walkEggStep(fastFamily, first.route.cells[i], fastNow + i * 200);
  }
  fastNow += 1000;
  advance(1000);
  assert.equal(settleEggDaily(fastFamily, fastNow, 'manual_end').points, 3);
  assert.equal(fastFamily.egg.last.at, now());
  const settled = store.accountWrite(deviceB, {
    operation_id: 'op-b-fast-reload-settle', revision: syncedA.revision, snapshot: JSON.parse(serializeFamily(fastFamily)),
  });
  assert.equal(settled.duplicate, false);
  assert.equal(monthlyProgress(store.accountRead(deviceB).snapshot.rewards, now()).earned, 3);
});
