import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EGG_MEMORY_BANK_VERSION,
  EGG_OBSERVATION_CONDITION,
  EGG_OBSERVATION_DIFFICULTY,
  EGG_WALK_LIMIT_MS,
  OBSERVATION_ROUND_MS,
  createEggDelivery,
  createEggObservation,
  planEgg,
  planEggObservation,
  eggDailyTimeoutAt,
  expireEggDaily,
  normalizeEggState,
  rollEggDaily,
  settleEggDaily,
  startEggLevel,
  syncEggPreview,
  toggleEggPause,
  walkEggStep,
} from '../dist/egg-delivery.js';
import {
  TEACHING_ROUTE,
  nextDailyRoute,
  observationSessions,
  previewDurationMs,
} from '../dist/library/egg-routes.js';
import { allowance, shanghaiDate } from '../dist/games-common.js';
import { exportPlaySave, readFamily, serializeFamily } from '../dist/family.js';
import { monthlyProgress } from '../dist/rewards.js';

test('egg-routes yields >= 32 distinct 3-step observation sessions and 32 distinct daily direction sequences without replacement', () => {
  const sessions = observationSessions();
  assert.ok(sessions.length >= 32);
  const allObsSigs = new Set();
  for (const session of sessions) {
    assert.equal(session.routes.length, 3);
    const dirs = new Set();
    const starts = new Set();
    for (const route of session.routes) {
      assert.equal(route.length, 3);
      assert.equal(route.turns, 2);
      assert.notEqual(route.signature, TEACHING_ROUTE.signature);
      assert.ok(!allObsSigs.has(route.signature));
      allObsSigs.add(route.signature);
      dirs.add(route.dirs);
      starts.add(route.cells[0]);
    }
    assert.equal(dirs.size, 3);
    assert.equal(starts.size, 3);
  }

  // First 32 daily 3-step routes cover 32 distinct direction sequences with turns.
  const seen3 = [];
  const dirSequences = new Set();
  for (let i = 0; i < 32; i++) {
    const route = nextDailyRoute(3, seen3);
    assert.ok(route);
    assert.ok(route.turns >= 1);
    assert.equal(route.layout, '5x5-open');
    assert.equal(dirSequences.has(route.dirs), false);
    dirSequences.add(route.dirs);
    seen3.push(route.signature);
  }
  assert.equal(dirSequences.size, 32);

  // Continues past 32 without pure translations or repeating recent 31 directions.
  const route33 = nextDailyRoute(3, seen3);
  assert.ok(route33);
  assert.ok(!seen3.includes(route33.signature));
});

test('long routes allow revisits, preview duration scales after 6 steps, and exhaustion returns null', () => {
  assert.equal(previewDurationMs(3), 6000);
  assert.equal(previewDurationMs(6), 6000);
  assert.equal(previewDurationMs(7), 7000);
  assert.equal(previewDurationMs(10), 10000);
  assert.equal(previewDurationMs(12), 12000);

  const route10 = nextDailyRoute(10, []);
  const route12 = nextDailyRoute(12, []);
  assert.equal(route10.cells.length, 11);
  assert.equal(route12.cells.length, 13);

  // Exhaustion with single-layout toy candidate returns null cleanly.
  const tiny = {
    '5x5-open': [TEACHING_ROUTE],
  };
  assert.equal(nextDailyRoute(3, [TEACHING_ROUTE.signature], {
    candidatesByLayout: tiny,
    layouts: ['5x5-open'],
  }), null);
});

test('daily challenge awards bestPassed on 10-step failure (9 pts), 0 on first-level failure, and enforces 1/day', () => {
  const family = readFamily(null, true);
  let t = Date.parse('2026-12-05T02:00:00Z'); // 10:00 Shanghai
  assert.equal(allowance(family.protection.rounds, {
    game: 'egg-delivery', mode: 'practice', date: shanghaiDate(t),
  }), 1);

  family.protection.rounds.push({
    game: 'egg-delivery', mode: 'practice', round_id: 'day1', started_shanghai_date: '2026-12-05', end_reason: null,
  });
  assert.equal(allowance(family.protection.rounds, {
    game: 'egg-delivery', mode: 'practice', date: '2026-12-05',
  }), 0);
  assert.equal(allowance(family.protection.rounds, {
    game: 'egg-delivery', mode: 'observation', date: '2026-12-05',
  }), 1);

  for (let len = 3; len <= 9; len++) {
    const start = startEggLevel(family, t, { roundId: 'day1', length: len });
    assert.ok(start.route);
    t += previewDurationMs(len);
    assert.equal(syncEggPreview(family, t), true);
    for (let i = 1; i < start.route.cells.length; i++) {
      const res = walkEggStep(family, start.route.cells[i], t += 500);
      if (i < start.route.cells.length - 1) assert.equal(res.phase, 'walk');
      else {
        assert.equal(res.phase, 'passed');
        assert.equal(res.bestPassed, len);
      }
    }
  }

  // Step 10 starts, walks 1 wrong step, must still let child finish all 10 steps before settling at 9!
  const start10 = startEggLevel(family, t, { length: 10 });
  assert.ok(start10.route);
  t += previewDurationMs(10);
  assert.equal(syncEggPreview(family, t), true);
  const wrongCell = [start10.route.cells[0] + 1, start10.route.cells[0] - 1, start10.route.cells[0] + 5, start10.route.cells[0] - 5]
    .find(c => c >= 0 && c < 25 && Math.abs((c % 5) - (start10.route.cells[0] % 5)) + Math.abs(Math.floor(c / 5) - Math.floor(start10.route.cells[0] / 5)) === 1 && c !== start10.route.cells[1]);
  assert.equal(walkEggStep(family, wrongCell, t += 300).phase, 'walk');
  // Walk back and forth legally for remaining 9 steps -> settles only on step 10!
  let cur = wrongCell;
  for (let step = 2; step <= 10; step++) {
    const next = cur === wrongCell ? start10.route.cells[0] : wrongCell;
    cur = next;
    const res = walkEggStep(family, next, t += 300);
    if (step < 10) assert.equal(res.phase, 'walk');
    else {
      assert.equal(res.phase, 'done');
      assert.equal(res.points, 9);
    }
  }
  assert.equal(family.egg.last.points, 9);
  assert.equal(monthlyProgress(family.rewards, t).earned, 9);
  assert.deepEqual(startEggLevel(family, t, { roundId: 'day1-retry', length: 3 }), { error: 'already_settled' });

  // Next day first-level failure -> 0 points and NO reward ledger entry.
  const day2 = Date.parse('2026-12-06T02:00:00Z');
  assert.equal(rollEggDaily(family, day2), true);
  family.protection.rounds.push({
    game: 'egg-delivery', mode: 'practice', round_id: 'day2', started_shanghai_date: '2026-12-06', end_reason: null,
  });
  const startDay2 = startEggLevel(family, day2, { roundId: 'day2', length: 3 });
  t = day2 + 6000;
  syncEggPreview(family, t);
  const bad = [startDay2.route.cells[0] + 1, startDay2.route.cells[0] - 1, startDay2.route.cells[0] + 5, startDay2.route.cells[0] - 5]
    .find(c => c >= 0 && c < 25 && Math.abs((c % 5) - (startDay2.route.cells[0] % 5)) + Math.abs(Math.floor(c / 5) - Math.floor(startDay2.route.cells[0] / 5)) === 1 && c !== startDay2.route.cells[1]);
  cur = startDay2.route.cells[0];
  for (let s = 1; s <= 3; s++) {
    cur = s === 1 ? bad : (cur === bad ? startDay2.route.cells[0] : bad);
    const out = walkEggStep(family, cur, t += 200);
    if (s === 3) {
      assert.equal(out.phase, 'done');
      assert.equal(out.points, 0);
    }
  }
  assert.equal(family.egg.last.points, 0);
  assert.equal(monthlyProgress(family.rewards, t).earned, 9);
});

test('cross-month rollover settles on start day and keeps absolute preview deadline across pause/reload', () => {
  const family = readFamily(null, true);
  let t = Date.parse('2026-11-30T15:50:00Z'); // 2026-11-30 23:50 Shanghai
  family.protection.rounds.push({
    game: 'egg-delivery', mode: 'practice', round_id: 'nov-end', started_shanghai_date: '2026-11-30', end_reason: null,
  });
  const s3 = startEggLevel(family, t, { roundId: 'nov-end', length: 3 });
  assert.equal(s3.previewDeadline, t + 6000);
  toggleEggPause(family, true, t + 2000);
  assert.equal(syncEggPreview(family, t + 5000), false);
  toggleEggPause(family, false, t + 7000); // deadline passed during pause -> immediately walk!
  assert.equal(family.egg.daily.phase, 'walk');

  for (let i = 1; i < s3.route.cells.length; i++) walkEggStep(family, s3.route.cells[i], t + 8000 + i * 100);
  assert.equal(family.egg.daily.bestPassed, 3);

  // User opens next morning in December -> rolls over to November ledger.
  const dec1 = Date.parse('2026-12-01T01:00:00Z');
  assert.equal(rollEggDaily(family, dec1), true);
  assert.equal(family.egg.daily, null);
  assert.equal(family.egg.last.day, '2026-11-30');
  assert.equal(family.egg.last.points, 3);
  assert.equal(monthlyProgress(family.rewards, Date.parse('2026-11-30T15:55:00Z')).earned, 3);
  assert.equal(monthlyProgress(family.rewards, dec1).earned, 0);
});

test('observation plans 32 unseen 3-step x 6s sessions isolated from daily play, and legacy egg-1 keeps working', () => {
  const seen = [];
  const picked = [];
  for (let day = 0; day < 32; day++) {
    const date = shanghaiDate(Date.UTC(2026, 11, day + 1));
    const plan = planEggObservation({ seen, date });
    assert.ok(plan);
    assert.equal(plan.bank_version, EGG_MEMORY_BANK_VERSION);
    assert.equal(plan.difficulty, EGG_OBSERVATION_DIFFICULTY);
    assert.equal(plan.condition, EGG_OBSERVATION_CONDITION);
    assert.equal(plan.routes.length, 3);
    picked.push(plan.item_id);
    seen.push({ item_id: plan.item_id, routes: plan.routes });
  }
  assert.equal(new Set(picked).size, 32);
  assert.equal(planEggObservation({ seen, date: '2027-01-05' }), null);

  let clock = 1000;
  const plan = planEggObservation({ seen: [], date: '2026-12-05' });
  const events = [];
  const obs = createEggObservation(plan, {
    roundId: 'obs-1', now: () => clock, onEvent: e => events.push(e),
  });
  assert.equal(obs.hidePreview(), false);
  clock += 6000;
  assert.equal(obs.hidePreview(), true);
  // Step 1 wrong, steps 2-3 valid -> prefix_correct=0, first_error_step=1
  const r1 = plan.routes[0];
  const wrong = [r1.cells[0] + 1, r1.cells[0] - 1, r1.cells[0] + 5, r1.cells[0] - 5]
    .find(c => c >= 0 && c < 25 && Math.abs((c % 5) - (r1.cells[0] % 5)) + Math.abs(Math.floor(c / 5) - Math.floor(r1.cells[0] / 5)) === 1 && c !== r1.cells[1]);
  obs.walk(wrong);
  obs.walk(r1.cells[0]);
  const res1 = obs.walk(wrong);
  assert.equal(res1.phase, 'trial-result');
  const trialResult = events.findLast(e => e.event_type === 'trial_result');
  assert.equal(trialResult.prefix_correct, 0);
  assert.equal(trialResult.first_error_step, 1);

  // Interrupt on trial 2 preview -> does NOT mark trials 2 & 3 wrong; total_routes=3, valid_routes=1.
  obs.nextTrial();
  obs.interrupt('manual_exit');
  const end = events.at(-1);
  assert.equal(end.event_type, 'round_end');
  assert.equal(end.valid_routes, 1);
  assert.equal(end.total_routes, 3);
  assert.equal(end.points, 0);

  // Legacy egg-1 round still runs during upgrade, and old save readFamily preserves rewards without seen leakage.
  const legacyPlan = planEgg({ date: '2026-12-05', mode: 'observation', cohort: 1 });
  const legacyEvents = [];
  const legacyGame = createEggDelivery(legacyPlan, {
    roundId: 'legacy-egg-1', now: () => 0, monotonicNow: () => 0, onEvent: e => legacyEvents.push(e),
  });
  assert.equal(legacyGame.phase, 'preview');

  const oldRaw = JSON.parse(serializeFamily(readFamily(null, true)));
  delete oldRaw.egg;
  oldRaw.score = 45;
  const upgraded = readFamily(JSON.stringify(oldRaw), false);
  assert.equal(upgraded.score, 45);
  assert.deepEqual(upgraded.egg.seen, {});
  assert.equal(JSON.parse(exportPlaySave(upgraded)).save.egg.obsSeen.length, 0);
});

test('a completed observation closes without interrupting its last trial', () => {
  let clock = 1000;
  const plan = planEggObservation({ seen: [], date: '2026-12-05' });
  const events = [];
  const obs = createEggObservation(plan, { roundId: 'obs-full', now: () => clock, onEvent: e => events.push(e) });
  for (const [index, route] of plan.routes.entries()) {
    if (index) assert.equal(obs.nextTrial(), true);
    clock += 6000;
    assert.equal(obs.hidePreview(), true);
    for (const cell of route.cells.slice(1)) obs.walk(cell);
  }
  assert.equal(obs.phase, 'ended');
  assert.equal(events.filter(e => e.event_type === 'item_interrupted').length, 0);
  assert.equal(events.filter(e => e.event_type === 'trial_result' && e.outcome === 'correct').length, 3);
  const end = events.at(-1);
  assert.equal(end.event_type, 'round_end');
  assert.equal(end.end_reason, 'completed');
  assert.equal(end.valid_routes, 3);
});

test('an unfinished walk past the round limit settles once at the highest passed level', () => {
  const family = readFamily(null, true);
  let t = Date.parse('2026-12-05T02:00:00Z');
  family.protection.rounds.push({
    game: 'egg-delivery', mode: 'practice', round_id: 'slow', started_shanghai_date: '2026-12-05', end_reason: null,
  });
  for (let len = 3; len <= 4; len++) {
    const start = startEggLevel(family, t, { roundId: 'slow', length: len });
    t += previewDurationMs(len);
    syncEggPreview(family, t);
    for (const cell of start.route.cells.slice(1)) walkEggStep(family, cell, t += 400);
  }
  // Waiting between levels is not timed.
  t += 10 * EGG_WALK_LIMIT_MS;
  assert.equal(eggDailyTimeoutAt(family.egg.daily), null);
  const five = startEggLevel(family, t, { length: 5 });
  t += previewDurationMs(5);
  syncEggPreview(family, t);
  walkEggStep(family, five.route.cells[1], t += 1000);
  // A pause freezes the remaining walk time; resuming continues it, not a fresh window.
  const remaining = eggDailyTimeoutAt(family.egg.daily) - (t + 1000);
  assert.ok(remaining > 0 && remaining < EGG_WALK_LIMIT_MS);
  toggleEggPause(family, true, t + 1000);
  assert.equal(expireEggDaily(family, t + 5 * EGG_WALK_LIMIT_MS), null);
  t += 5 * EGG_WALK_LIMIT_MS;
  toggleEggPause(family, false, t);
  assert.equal(eggDailyTimeoutAt(family.egg.daily), t + remaining);
  const late = walkEggStep(family, five.route.cells[2], t + EGG_WALK_LIMIT_MS + 30_000);
  assert.deepEqual(late, { phase: 'done', settled: true, points: 4, bestPassed: 4, reason: 'timeout' });
  assert.equal(family.egg.last.reason, 'timeout');
  assert.equal(family.egg.last.at, t + remaining);
  assert.deepEqual(family.egg.last.presented.map(sig => sig.split(':')[3].length), [3, 4, 5]);
  assert.equal(family.protection.rounds[0].end_reason, 'completed');
  assert.equal(monthlyProgress(family.rewards, t).earned, 4);
  assert.equal(expireEggDaily(family, t + 10 * EGG_WALK_LIMIT_MS), null);
  assert.equal(monthlyProgress(family.rewards, t).earned, 4);
});

test('saved challenges must list the shown route of every level in order', () => {
  const family = readFamily(null, true);
  const t = Date.parse('2026-12-05T02:00:00Z');
  startEggLevel(family, t, { roundId: 'shape', length: 3 });
  const raw = JSON.parse(JSON.stringify(family.egg));
  assert.ok(normalizeEggState(raw));
  assert.equal(normalizeEggState({ ...raw, daily: { ...raw.daily, presented: [] } }), null);
  assert.equal(normalizeEggState({ ...raw, daily: { ...raw.daily, presented: [raw.daily.presented[0], raw.daily.presented[0]] } }), null);
  settleEggDaily(family, t + 1000, 'manual_end');
  const settled = JSON.parse(JSON.stringify(family.egg));
  assert.ok(normalizeEggState(settled));
  assert.equal(normalizeEggState({ ...settled, last: { ...settled.last, presented: ['bogus'] } }), null);
});
