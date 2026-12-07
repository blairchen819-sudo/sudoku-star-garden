import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayMs } from '../private/events.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { openStore } from '../private/store.js';
import { insectLevelRules, shanghaiDate, shanghaiDayEnd } from '../dist/games-common.js';

const shanghaiDateOf = ms => shanghaiDate(ms);
import { planInsect } from '../dist/insect-light.js';
import { recordCompletion } from '../dist/rewards.js';

async function setup(t) {
  let now = Date.parse('2026-11-30T15:30:00.000Z'); // 23:30 CST 2026-11-30
  const store = openStore(':memory:', () => now, { accountSync: true });
  t.after(() => store.close());
  await seedSynthetic(store, now, { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const [profile] = store.profiles(parent);
  store.consent(parent, profile.id, { enabled: true });
  const g1 = store.accountSession(parent, profile.id);
  const g2 = store.accountSession(parent, profile.id);
  return {
    store,
    parent,
    profile,
    dev1: store.auth(g1.token, 'game'),
    dev2: store.auth(g2.token, 'game'),
    clock: () => now,
    advance: ms => { now += ms; },
  };
}

test('insect-light server limits, away slots, cross-device observation deduplication and event stream', async t => {
  const { store, parent, profile, dev1, dev2, clock, advance } = await setup(t);
  const limits1 = store.gameLimits(dev1);
  assert.equal(limits1.games['insect-light'].remaining.total, 3);
  assert.equal(limits1.games['insect-light'].remaining.play, 1);
  assert.equal(limits1.games['insect-light'].remaining.observation, 1);

  // 1 play/day enforced while observation remains available.
  store.start(dev1, {
    round_id: 'ui-insect-day1', game: 'insect-light', mode: 'play',
    duration_ms: shanghaiDayEnd(clock()) - clock(),
  });
  const afterPlay = store.gameLimits(dev1);
  assert.equal(afterPlay.games['insect-light'].remaining.play, 0);
  assert.equal(afterPlay.games['insect-light'].remaining.observation, 1);
  assert.throws(
    () => store.start(dev1, { round_id: 'ui-insect-day1-second', game: 'insect-light', mode: 'play' }),
    { status: 409, message: 'daily_limit' },
  );

  // Device 1 gets observation sequence #1 across multi-trial stream; Device 2 next day gets unseen sequence #2.
  const obs1 = store.start(dev1, {
    round_id: 'ui-insect-obs1', game: 'insect-light', mode: 'observation', difficulty: 'normal', duration_ms: 300000,
  });
  assert.ok(obs1.plan.sequence.id.startsWith('insect-obs-'));
  assert.equal(obs1.plan.sequence.goals.length, 24);
  const receipts = store.submit(dev1, [
    {
      round_id: 'ui-insect-obs1', event_id: 'obs1-p1', seq: 1, phase: 'formal', category: 'observation',
      item_id: obs1.plan.item_id, bank_version: obs1.plan.bank_version, difficulty: 'normal',
      condition: obs1.plan.condition, presentation_order: 1, frozen_ref: obs1.plan.item_id,
      occurred_at_utc: new Date(clock()).toISOString(), time_source: 'client',
      event_type: 'present', details: { trial: 1, target: obs1.plan.sequence.goals[0] === 'stop' ? 'no_go' : 'go', presentation_ms: 1800, window_ms: 1800 }, schema_version: 1,
    },
    {
      round_id: 'ui-insect-obs1', event_id: 'obs1-a1', seq: 2, phase: 'formal', category: 'observation',
      item_id: obs1.plan.item_id, bank_version: obs1.plan.bank_version, difficulty: 'normal',
      condition: obs1.plan.condition, presentation_order: 1, frozen_ref: obs1.plan.item_id,
      occurred_at_utc: new Date(clock() + 340).toISOString(), time_source: 'client',
      event_type: 'answer', outcome: 'correct', response: { action: 'tap' },
      details: {
        trial: 1, target: obs1.plan.sequence.goals[0] === 'stop' ? 'no_go' : 'go',
        opportunity: true, clicked: true, presentation_ms: 1800, window_ms: 1800,
        ...(obs1.plan.sequence.goals[0] === 'go' ? { reaction_ms: 340 } : {}),
      },
      schema_version: 1,
    },
    {
      round_id: 'ui-insect-obs1', event_id: 'obs1-p2', seq: 3, phase: 'formal', category: 'observation',
      item_id: obs1.plan.item_id, bank_version: obs1.plan.bank_version, difficulty: 'normal',
      condition: obs1.plan.condition, presentation_order: 2, frozen_ref: obs1.plan.item_id,
      occurred_at_utc: new Date(clock() + 2250).toISOString(), time_source: 'client',
      event_type: 'present', details: { trial: 2, target: obs1.plan.sequence.goals[1] === 'stop' ? 'no_go' : 'go', presentation_ms: 1800, window_ms: 1800 }, schema_version: 1,
    },
  ]);
  assert.equal(receipts.length, 3);

  // Move to 2026-12-01 CST: quota resets, Device 2 gets distinct observation, strict daily_limit = 1 blocks play if observation runs first.
  advance(dayMs);
  const obs2 = store.start(dev2, {
    round_id: 'ui-insect-obs2', game: 'insect-light', mode: 'observation', difficulty: 'normal', duration_ms: 300000,
  });
  assert.notEqual(obs2.plan.sequence.id, obs1.plan.sequence.id);
  store.setLimit(parent, profile.id, 'insect-light', { daily_limit: 1, observation_limit: 1, paused: false });
  const strict = store.gameLimits(dev2);
  assert.equal(strict.games['insect-light'].remaining.play, 0);
  assert.throws(
    () => store.start(dev2, { round_id: 'ui-insect-blocked-strict', game: 'insect-light', mode: 'play' }),
    { status: 409, message: 'daily_limit' },
  );

  // Away slot supports full-day Shanghai duration_ms up to 86400000 (paired device token required).
  advance(dayMs);
  store.setLimit(parent, profile.id, 'insect-light', { daily_limit: 3, observation_limit: 1, paused: false });
  const deviceSecret = 'ab'.repeat(32);
  const paired = store.bindDevice(parent, profile.id, { device_secret: deviceSecret });
  const awayAuth = store.auth(paired.token, 'game');
  const awayRes = store.awaySlots(awayAuth);
  const insectSlot = awayRes.find(s => s.game === 'insect-light');
  assert.ok(insectSlot);
  const redeemed = store.redeemAway(awayAuth, {
    slot_id: insectSlot.slot_id,
    round_id: 'ui-insect-away',
    started_at: new Date(clock()).toISOString(),
    duration_ms: shanghaiDayEnd(clock()) - clock(),
  });
  assert.equal(redeemed.round_id, 'ui-insect-away');

  // Query cross-day observation events via parent API.
  const queried = store.query(parent, profile.id, new URLSearchParams({ from: '2026-11-30', to: '2026-12-01', game: 'insect-light', mode: 'observation' }));
  assert.equal(queried.events.length, 3);
  assert.equal(queried.events[1].details.opportunity, true);
});

// A genuine level record: hits on every green, no red taps (pass) or a chosen miss count.
function levelRecord(level, { misses = 0, falseTaps = 0 } = {}) {
  const { sequence } = planInsect({ mode: 'practice', level });
  const greens = sequence.goals.filter(goal => goal === 'go').length;
  return { level, item_id: sequence.id, signature: sequence.signature, hits: greens - misses, false_alarms: falseTaps };
}

function levelsDuration(count) {
  let total = 0;
  for (let level = 1; level <= count; level++) {
    const rules = insectLevelRules(level, 'practice');
    total += rules.trials * rules.window_ms + (rules.trials - 1) * rules.gap_ms;
  }
  return total;
}

test('insect-light play-state recomputes points from level records, cross-midnight timeout, parent_pause and forgeries', async t => {
  const { store, parent, profile, dev1, dev2, clock, advance } = await setup(t);

  // Day 1 (2026-11-30 CST): pass L1-L5, fail L6 -> 5 points.
  const startAt = clock();
  const started = store.start(dev1, {
    round_id: 'ui-insect-lvl6', game: 'insect-light', mode: 'play', duration_ms: 1,
  });
  // The server sets the challenge deadline to the Shanghai day end, whatever duration the client sent.
  assert.equal(Date.parse(started.deadline_utc), shanghaiDayEnd(startAt));
  const base = store.accountRead(dev1);
  const levels = [1, 2, 3, 4, 5].map(level => levelRecord(level));
  levels.push(levelRecord(6, { misses: 5 }));
  const snap1 = structuredClone(base.snapshot);
  snap1.protection.rounds.push({
    round_id: 'insect-lvl6', game: 'insect-light', mode: 'practice',
    started_shanghai_date: '2026-11-30',
    plan: { ...planInsect({ mode: 'practice', level: 6 }), passed: 5, levels },
    item_ids: levels.map(entry => entry.item_id),
    end_reason: 'completed',
    summary: { points: 5 },
  });
  advance(levelsDuration(6));
  recordCompletion(snap1.rewards, 'insect-lvl6', 5, clock(), 'insect-light');

  const forgeries = {
    // The reviewer's case: points and plan.passed with no per-level record.
    noLevels: snap => { delete snap.protection.rounds[0].plan.levels; },
    inflated: snap => {
      snap.protection.rounds[0].summary.points = 10;
      snap.protection.rounds[0].plan.passed = 10;
      Object.values(snap.rewards.months).flatMap(month => month.completions)[0].points = 10;
    },
    claimFailedLevel: snap => {
      snap.protection.rounds[0].plan.levels[5] = levelRecord(6, { misses: 5, falseTaps: 0 });
      snap.protection.rounds[0].plan.levels[2] = levelRecord(3, { falseTaps: 1 });
    },
    wrongSignature: snap => { snap.protection.rounds[0].plan.levels[0].signature = 'G'.repeat(12); },
    mismatchedItems: snap => { snap.protection.rounds[0].item_ids = snap.protection.rounds[0].item_ids.slice(0, 2); },
    missingItems: snap => { delete snap.protection.rounds[0].item_ids; },
    tooManyHits: snap => { snap.protection.rounds[0].plan.levels[5].hits = 99; },
    legacyClaim: snap => {
      const row = snap.protection.rounds[0];
      row.plan.bank_version = 'insect-1';
      row.summary.points = 10;
      Object.values(snap.rewards.months).flatMap(month => month.completions)[0].points = 10;
    },
  };
  for (const [name, forge] of Object.entries(forgeries)) {
    const attempt = structuredClone(snap1);
    forge(attempt);
    assert.throws(
      () => store.accountWrite(dev1, { operation_id: 'op-forge-' + name, revision: base.revision, snapshot: attempt }),
      { status: 409, message: 'invalid_settlement' }, name,
    );
  }

  // Retrying the same start request is idempotent even though the server set its own deadline.
  assert.equal(store.start(dev1, { round_id: 'ui-insect-lvl6', game: 'insect-light', mode: 'play', duration_ms: 1 }).resumed, true);

  // Valid settlement (5 points) and idempotent replay on device 2.
  const ok = store.accountWrite(dev1, { operation_id: 'op-lvl6-ok', revision: base.revision, snapshot: snap1 });
  assert.equal(ok.duplicate, false);
  assert.equal(store.accountWrite(dev2, { operation_id: 'op-lvl6-ok', revision: base.revision, snapshot: snap1 }).duplicate, true);

  // A record that is valid but impossibly fast is refused.
  advance(dayMs);
  const fastStart = clock();
  store.start(dev1, { round_id: 'ui-insect-fast', game: 'insect-light', mode: 'play', duration_ms: 1 });
  const fastBase = store.accountRead(dev1);
  const fast = structuredClone(fastBase.snapshot);
  const fastLevels = [levelRecord(1), levelRecord(2, { misses: 9 })];
  fast.protection.rounds.push({
    round_id: 'insect-fast', game: 'insect-light', mode: 'practice', started_shanghai_date: '2026-12-01',
    plan: { ...planInsect({ mode: 'practice', level: 2 }), passed: 1, levels: fastLevels },
    item_ids: fastLevels.map(entry => entry.item_id), end_reason: 'completed', summary: { points: 1 },
  });
  advance(1000);
  recordCompletion(fast.rewards, 'insect-fast', 1, clock(), 'insect-light');
  assert.throws(
    () => store.accountWrite(dev1, { operation_id: 'op-fast', revision: fastBase.revision, snapshot: fast }),
    { status: 409, message: 'invalid_settlement' },
  );
  assert.ok(fastStart);

  // Cross-midnight timeout: 3 passed levels at 23:59:59.999 of the starting day, accepted after midnight.
  advance(dayMs);
  const day3Start = clock();
  const day3Deadline = shanghaiDayEnd(day3Start);
  store.start(dev1, { round_id: 'ui-insect-day3', game: 'insect-light', mode: 'play', duration_ms: 1 });
  const s3Before = store.accountRead(dev1);
  const inProgress = structuredClone(s3Before.snapshot);
  const day3Levels = [1, 2, 3].map(level => levelRecord(level));
  inProgress.protection.rounds.push({
    round_id: 'insect-day3', game: 'insect-light', mode: 'practice', started_shanghai_date: '2026-12-02',
    plan: { ...planInsect({ mode: 'practice', level: 4 }), passed: 3, levels: day3Levels },
    item_ids: [...day3Levels.map(entry => entry.item_id), planInsect({ mode: 'practice', level: 4 }).sequence.id],
    snapshot: { phase: 'run', level: 4, passed: 3, levels: day3Levels, index: 0, nextAt: 0, active: null,
      totals: { go_opportunities: 0, omissions: 0, stop_opportunities: 0, commissions: 0 } },
  });
  const savedMid = store.accountWrite(dev1, { operation_id: 'op-day3-mid', revision: s3Before.revision, snapshot: inProgress });
  advance(day3Deadline - clock() + 80);
  const settledTimeout = structuredClone(inProgress);
  delete settledTimeout.protection.rounds.at(-1).snapshot;
  settledTimeout.protection.rounds.at(-1).end_reason = 'timeout';
  settledTimeout.protection.rounds.at(-1).summary = { points: 3 };
  recordCompletion(settledTimeout.rewards, 'insect-day3', 3, day3Deadline - 1, 'insect-light');
  assert.equal(store.accountWrite(dev1, { operation_id: 'op-day3-timeout', revision: savedMid.revision,
    snapshot: settledTimeout }).duplicate, false);

  // Parent pause on day 4: the verified pre-pause record (2 levels) settles; an inflated claim is refused.
  const day4Start = clock();
  store.start(dev2, { round_id: 'ui-insect-day4', game: 'insect-light', mode: 'play', duration_ms: 1 });
  const s4Before = store.accountRead(dev2);
  const d4Progress = structuredClone(s4Before.snapshot);
  const day4Levels = [1, 2].map(level => levelRecord(level));
  d4Progress.protection.rounds.push({
    round_id: 'insect-day4', game: 'insect-light', mode: 'practice', started_shanghai_date: '2026-12-03',
    plan: { ...planInsect({ mode: 'practice', level: 3 }), passed: 2, levels: day4Levels },
    item_ids: [...day4Levels.map(entry => entry.item_id), planInsect({ mode: 'practice', level: 3 }).sequence.id],
    snapshot: { phase: 'run', level: 3, passed: 2, levels: day4Levels, index: 0, nextAt: 0, active: null,
      totals: { go_opportunities: 0, omissions: 0, stop_opportunities: 0, commissions: 0 } },
  });
  const savedD4 = store.accountWrite(dev2, { operation_id: 'op-day4-mid', revision: s4Before.revision, snapshot: d4Progress });
  store.setLimit(parent, profile.id, 'insect-light', { daily_limit: 3, observation_limit: 1, paused: true });
  advance(levelsDuration(2));

  // While paused, a progress write cannot add level records.
  const d4More = structuredClone(d4Progress);
  d4More.protection.rounds.at(-1).plan.levels = [...day4Levels, levelRecord(3)];
  assert.throws(
    () => store.accountWrite(dev2, { operation_id: 'op-day4-more', revision: savedD4.revision, snapshot: d4More }),
    { status: 409, message: 'game_paused' },
  );
  // Nor can it rewrite an existing level record.
  const d4Edit = structuredClone(d4Progress);
  d4Edit.protection.rounds.at(-1).plan.levels[1] = levelRecord(2, { misses: 9 });
  assert.throws(
    () => store.accountWrite(dev2, { operation_id: 'op-day4-edit', revision: savedD4.revision, snapshot: d4Edit }),
    { status: 409, message: 'game_paused' },
  );

  const d4Forge = structuredClone(d4Progress);
  const forgedLevels = [...day4Levels, levelRecord(3)];
  delete d4Forge.protection.rounds.at(-1).snapshot;
  Object.assign(d4Forge.protection.rounds.at(-1), { end_reason: 'parent_pause', summary: { points: 3 } });
  Object.assign(d4Forge.protection.rounds.at(-1).plan, { passed: 3, levels: forgedLevels });
  recordCompletion(d4Forge.rewards, 'insect-day4', 3, clock(), 'insect-light');
  assert.throws(
    () => store.accountWrite(dev2, { operation_id: 'op-day4-forge', revision: savedD4.revision, snapshot: d4Forge }),
    { status: 409, message: 'game_paused' },
  );

  const d4Valid = structuredClone(d4Progress);
  delete d4Valid.protection.rounds.at(-1).snapshot;
  Object.assign(d4Valid.protection.rounds.at(-1), { end_reason: 'parent_pause', summary: { points: 2 } });
  recordCompletion(d4Valid.rewards, 'insect-day4', 2, clock(), 'insect-light');
  assert.equal(store.accountWrite(dev2, { operation_id: 'op-day4-pause', revision: savedD4.revision,
    snapshot: d4Valid }).duplicate, false);
  assert.ok(day4Start);
});

test('insect-light observation pool falls back to reproducible unseen sequences after 128 and checks each window', async t => {
  const { store, dev1, clock, advance } = await setup(t);
  const seen = new Set();
  for (let index = 0; index < 130; index++) {
    const started = store.start(dev1, { round_id: 'ui-insect-obs-' + index, game: 'insect-light', mode: 'observation',
      difficulty: 'fixed', duration_ms: 300000 });
    assert.equal(started.plan.sequence.goals.length, 24);
    assert.ok(!seen.has(started.plan.sequence.signature), 'unseen at ' + index);
    seen.add(started.plan.sequence.signature);
    if (index === 129) {
      const { plan } = started;
      const common = { round_id: 'ui-insect-obs-129', phase: 'formal', category: 'observation', item_id: plan.item_id,
        bank_version: plan.bank_version, difficulty: 'fixed', condition: plan.condition, frozen_ref: plan.item_id,
        time_source: 'client', schema_version: 1 };
      const answer = (n, target) => ({ ...common, event_id: 'obs129-a' + n, seq: n, presentation_order: n,
        occurred_at_utc: new Date(clock()).toISOString(), event_type: 'answer', outcome: 'correct',
        response: { action: target === 'go' ? 'tap' : 'no_tap' },
        details: { trial: n, target, opportunity: true, clicked: target === 'go', presentation_ms: 1800, window_ms: 1800 } });
      const present = (n, target) => ({ ...common, event_id: 'obs129-p' + n, seq: 100 + n, presentation_order: n,
        occurred_at_utc: new Date(clock()).toISOString(), event_type: 'present',
        details: { trial: n, target, presentation_ms: 1800, window_ms: 1800 } });
      const first = plan.sequence.goals[0] === 'go' ? 'go' : 'no_go';
      const wrong = first === 'go' ? 'no_go' : 'go';
      assert.throws(() => store.submit(dev1, [present(1, wrong)]), { status: 409, message: 'observation_context_conflict' });
      assert.throws(() => store.submit(dev1, [answer(1, first)]), { status: 409, message: 'observation_context_conflict' });
      const shortWindow = { ...present(1, first), details: { trial: 1, target: first, presentation_ms: 600, window_ms: 600 } };
      assert.throws(() => store.submit(dev1, [shortWindow]), { status: 409, message: 'observation_context_conflict' });
      assert.equal(store.submit(dev1, [present(1, first)])[0].duplicate, false);
      // A second window cannot open while the first is unanswered.
      assert.throws(() => store.submit(dev1, [present(2, first)]), { status: 409, message: 'observation_context_conflict' });
      assert.throws(() => store.submit(dev1, [answer(1, wrong)]), { status: 409, message: 'observation_context_conflict' });
      assert.equal(store.submit(dev1, [answer(1, first)])[0].duplicate, false);
      assert.equal(store.submit(dev1, [answer(1, first)])[0].duplicate, true);
    }
    advance(dayMs);
  }
});

test('insect-light rounds reserved by the previous server keep their 10-point completion; new rounds cannot claim it', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'insect-legacy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'store.db');
  let now = Date.parse('2026-12-01T02:00:00.000Z');
  const store = openStore(file, () => now, { accountSync: true });
  t.after(() => store.close());
  await seedSynthetic(store, now, { accountSync: true });
  const parent = store.auth(store.login(roles[0]).token, 'parent');
  const [profile] = store.profiles(parent);
  const dev = store.auth(store.accountSession(parent, profile.id).token, 'game');

  const legacyPlan = { mode: 'practice', bank_version: 'insect-1', difficulty: 'low', item_id: 'insect-0101010101',
    window_ms: 1800, gap_ms: 450, sequence: { id: 'insect-0101010101', goals: Array(10).fill('go') } };
  const settle = (roundId, operation) => {
    const base = store.accountRead(dev);
    const snap = structuredClone(base.snapshot);
    snap.protection.rounds.push({ round_id: roundId, game: 'insect-light', mode: 'practice',
      started_shanghai_date: '2026-12-01', plan: legacyPlan, item_ids: [legacyPlan.item_id],
      end_reason: 'completed', summary: { points: 10 } });
    now += 60_000;
    recordCompletion(snap.rewards, roundId, 10, now, 'insect-light');
    return () => store.accountWrite(dev, { operation_id: operation, revision: base.revision, snapshot: snap });
  };

  store.start(dev, { round_id: 'ui-insect-new', game: 'insect-light', mode: 'play', duration_ms: 1 });
  assert.throws(settle('insect-new', 'op-new'), { status: 409, message: 'invalid_settlement' });

  // Previous server: deadline = start + client duration.
  const db = new DatabaseSync(file);
  db.prepare('UPDATE play_rounds SET deadline_utc = ? WHERE round_id = ?')
    .run(new Date(now + 600_000).toISOString(), 'ui-insect-new');
  db.close();
  assert.equal(settle('insect-new', 'op-old')().duplicate, false);

  // The previous server allowed several completed rounds a day; a second one reserved there keeps 10 points.
  const dbSame = new DatabaseSync(file);
  dbSame.prepare(`INSERT INTO play_rounds SELECT profile_id, 'ui-insect-old1b', game, day, started_at_utc, deadline_utc, imported
    FROM play_rounds WHERE round_id = 'ui-insect-new'`).run();
  dbSame.close();
  assert.equal(settle('insect-old1b', 'op-old1b')().duplicate, false);

  // An old round started at 23:59 and finished inside its 120-second deadline after midnight keeps the old time rule.
  now = Date.parse('2026-12-02T15:59:00.000Z');
  store.start(dev, { round_id: 'ui-insect-old2', game: 'insect-light', mode: 'play', duration_ms: 1 });
  const db2 = new DatabaseSync(file);
  db2.prepare('UPDATE play_rounds SET deadline_utc = ? WHERE round_id = ?')
    .run(new Date(now + 120_000).toISOString(), 'ui-insect-old2');
  db2.close();
  assert.equal(settle('insect-old2', 'op-old2')().duplicate, false);

  // Levels must fit before the deadline: a challenge started at 23:59:55 cannot score level 1 after midnight.
  const lateRound = (roundId, startIso, levels, passed) => {
    now = Date.parse(startIso);
    store.start(dev, { round_id: 'ui-' + roundId, game: 'insect-light', mode: 'play', duration_ms: 1 });
    const base = store.accountRead(dev);
    const snap = structuredClone(base.snapshot);
    const dayEnd = shanghaiDayEnd(now);
    snap.protection.rounds.push({ round_id: roundId, game: 'insect-light', mode: 'practice',
      started_shanghai_date: shanghaiDateOf(now),
      plan: { ...planInsect({ mode: 'practice', level: levels.length + 1 }), passed, levels },
      item_ids: [...levels.map(entry => entry.item_id), planInsect({ mode: 'practice', level: levels.length + 1 }).sequence.id],
      end_reason: 'timeout', summary: { points: passed } });
    recordCompletion(snap.rewards, roundId, passed, dayEnd - 1, 'insect-light');
    now = dayEnd + 30_000;
    return () => store.accountWrite(dev, { operation_id: 'op-' + roundId, revision: base.revision, snapshot: snap });
  };
  assert.throws(lateRound('insect-late', '2026-12-03T15:59:55.000Z', [levelRecord(1)], 1),
    { status: 409, message: 'invalid_settlement' });
  // Started at 23:59:00, level 1 (26.55 s) finished before midnight; the timeout after midnight keeps 1 point.
  assert.equal(lateRound('insect-early', '2026-12-04T15:59:00.000Z', [levelRecord(1)], 1)().duplicate, false);
});
