import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INSECT_BANK_VERSION,
  insectLevelRules,
  insectObservationBank,
  shanghaiDayEnd,
  validInsectSignature,
} from '../dist/games-common.js';
import { readFamily, remainingStarts, reserveStart } from '../dist/family.js';
import {
  createInsectLight,
  insectPassThreshold,
  insectSettledAt,
  planInsect,
  recomputeInsectLevels,
  settleExpiredInsect,
} from '../dist/insect-light.js';
import { nextInsectObservationSequence } from '../dist/games-common.js';
import {
  insectBank,
  nextUnseenInsectSequence,
} from '../dist/library/insect-sequences.js';
import { monthlyProgress } from '../dist/rewards.js';

test('level bank covers 64+ distinct non-periodic sequences per level and refills deterministically', () => {
  for (const [level, expectedWindow, expectedTrials, expectedGo] of [
    [1, 1800, 12, 9],
    [2, 1600, 12, 9],
    [3, 1400, 12, 9],
    [4, 1200, 12, 9],
    [5, 1200, 12, 9],
    [6, 1200, 12, 9],
    [7, 1200, 16, 12],
    [8, 1200, 16, 12],
  ]) {
    const bank = insectBank(level);
    const plan = planInsect({ mode: 'practice', level });
    assert.equal(plan.bank_version, INSECT_BANK_VERSION);
    assert.equal(plan.window_ms, expectedWindow);
    assert.equal(plan.gap_ms, 450);
    assert.equal(plan.trials, expectedTrials);
    assert.equal(plan.go, expectedGo);
    assert.equal(bank.practice.length, 64);
    assert.equal(new Set(bank.practice.map(s => s.signature)).size, 64);
    for (const seq of bank.practice) {
      assert.equal(seq.goals.length, expectedTrials);
      assert.equal(seq.goals.filter(g => g === 'go').length, expectedGo);
      assert.ok(validInsectSignature(seq.signature, insectLevelRules(level, 'practice').maxRun));
    }
  }

  // Random without-replacement across 64 days + reproducible refill until full exhaustion (136 valid L1 combinations).
  const seen = new Set();
  const picks = [];
  for (let i = 0; i < 136; i++) {
    const picked = nextUnseenInsectSequence({ level: 1, mode: 'practice', seen });
    assert.ok(picked, `expected sequence #${i + 1}`);
    assert.ok(!seen.has(picked.signature));
    seen.add(picked.signature);
    picks.push(picked.id);
  }
  assert.equal(new Set(picks).size, 136);
  assert.equal(nextUnseenInsectSequence({ level: 1, mode: 'practice', seen }), null);
});

test('observation bank provides 128 disjoint 24-trial (18G/6R) sequences', () => {
  const obs = insectObservationBank();
  assert.equal(obs.length, 128);
  assert.equal(new Set(obs.map(s => s.signature)).size, 128);
  const dailyIds = new Set(insectBank(1).practice.map(s => s.id));
  for (const seq of obs) {
    assert.ok(seq.id.startsWith('insect-obs-'));
    assert.ok(!dailyIds.has(seq.id));
    assert.equal(seq.signature.length, 24);
    assert.equal([...seq.signature].filter(c => c === 'G').length, 18);
    assert.equal([...seq.signature].filter(c => c === 'R').length, 6);
    assert.ok(validInsectSignature(seq.signature, 8));
  }
});

test('level 1 passes at >= 8/9 green with 0 red false alarms; level 6 failure scores 5; speed gives no bonus', () => {
  const playRound = (level, { hitsTarget, falseAlarmsTarget, tapDelayMs }) => {
    let clock = 0;
    const events = [];
    let summary = null;
    let plan = planInsect({ mode: 'practice', level });
    const game = createInsectLight(plan, {
      roundId: 'score-check',
      monotonicNow: () => clock,
      onEvent: e => events.push(e),
      onFinish: s => { summary = s; },
    });
    const runOne = activePlan => {
      let greens = 0;
      let reds = 0;
      for (const [i, goal] of activePlan.sequence.goals.entries()) {
        assert.equal(game.present(), goal);
        if (goal === 'go') {
          if (greens < hitsTarget) {
            clock += tapDelayMs;
            assert.equal(game.tap(true), true);
            clock += activePlan.window_ms - tapDelayMs;
          } else {
            clock += activePlan.window_ms;
          }
          greens++;
        } else {
          if (reds < falseAlarmsTarget) {
            clock += tapDelayMs;
            assert.equal(game.tap(true), true);
            clock += activePlan.window_ms - tapDelayMs;
          } else {
            clock += activePlan.window_ms;
          }
          reds++;
        }
        assert.equal(game.closeTrial(), true);
        if (i + 1 < activePlan.sequence.goals.length) clock += activePlan.gap_ms;
      }
    };
    runOne(plan);
    return { game, events, summary };
  };

  // 7/9 hits with 0 false alarms fails L1 -> 0 points.
  const fail7of9 = playRound(1, { hitsTarget: 7, falseAlarmsTarget: 0, tapDelayMs: 250 });
  assert.equal(fail7of9.game.ended, true);
  assert.equal(fail7of9.summary.points, 0);
  assert.equal(fail7of9.summary.award_eligible, false);

  // 9/9 hits with 1 red false alarm fails L1 -> 0 points.
  const failFalseAlarm = playRound(1, { hitsTarget: 9, falseAlarmsTarget: 1, tapDelayMs: 250 });
  assert.equal(failFalseAlarm.game.ended, true);
  assert.equal(failFalseAlarm.summary.points, 0);

  // Pass 5 levels (with 8/9 boundary on L1, slow vs fast) and fail on L6 -> exact 5 points.
  const runMultiLevel = tapDelayMs => {
    let clock = 0;
    let summary = null;
    const plan1 = planInsect({ mode: 'practice', level: 1 });
    const game = createInsectLight(plan1, {
      roundId: 'multi-' + tapDelayMs,
      monotonicNow: () => clock,
      onFinish: s => { summary = s; },
    });
    for (let lvl = 1; lvl <= 6; lvl++) {
      const activePlan = lvl === 1 ? plan1 : planInsect({ mode: 'practice', level: lvl });
      if (lvl > 1) {
        assert.equal(game.phase, 'passed');
        assert.equal(game.beginNextLevel(activePlan), true);
      }
      let g = 0;
      const shouldFail = lvl === 6;
      for (const [i, goal] of activePlan.sequence.goals.entries()) {
        assert.equal(game.present(), goal);
        if (goal === 'go' && (!shouldFail || g < 7) && !(lvl === 1 && g === 8)) {
          clock += tapDelayMs;
          assert.equal(game.tap(true), true);
          clock += activePlan.window_ms - tapDelayMs;
        } else {
          clock += activePlan.window_ms;
        }
        if (goal === 'go') g++;
        assert.equal(game.closeTrial(), true);
        if (i + 1 < activePlan.sequence.goals.length) clock += activePlan.gap_ms;
      }
    }
    const levels = game.snapshot().levels;
    const recomputed = recomputeInsectLevels(levels, levels.map(entry => entry.item_id));
    assert.equal(recomputed.valid, true);
    assert.equal(recomputed.passed, summary.points);
    assert.equal(recomputed.failedLast, true);
    return summary;
  };
  const fastSummary = runMultiLevel(80);
  const slowSummary = runMultiLevel(900);
  assert.equal(fastSummary.points, 5);
  assert.equal(slowSummary.points, 5);
  assert.equal(insectPassThreshold(9), 8);
  assert.equal(insectPassThreshold(12), 11);
});

test('timing loss and interruption exclude invalid trials from denominators and replay the slot', () => {
  let clock = 0;
  const events = [];
  let summary = null;
  const plan = planInsect({ mode: 'observation' });
  const game = createInsectLight(plan, {
    roundId: 'insect-interrupt',
    monotonicNow: () => clock,
    onEvent: e => events.push(e),
    onFinish: s => { summary = s; },
  });

  // Trial 1: frame stall / late close (> 100ms past window) -> invalid_timing, keeps index 0
  assert.equal(game.present(), plan.sequence.goals[0]);
  clock += plan.window_ms + 101;
  assert.equal(game.closeTrial(), true);
  assert.equal(game.attempt, 1);

  // Trial 2 (still index 0): suspended mid-window -> interrupted, keeps index 0
  clock += plan.gap_ms;
  assert.equal(game.present(), plan.sequence.goals[0]);
  clock += 200;
  assert.equal(game.tap(true), true);
  assert.equal(game.suspend('frame_stall'), true);
  assert.equal(game.phase, 'paused');

  // Resume and complete all 24 valid opportunities cleanly
  assert.equal(game.resume(), true);
  for (let i = 0; i < 24; i++) {
    clock += plan.gap_ms;
    const goal = game.present();
    assert.equal(goal, plan.sequence.goals[i]);
    if (goal === 'go') {
      clock += 320;
      assert.equal(game.tap(true), true);
      clock += plan.window_ms - 320;
    } else {
      clock += plan.window_ms;
    }
    assert.equal(game.closeTrial(), true);
  }
  assert.equal(game.ended, true);
  assert.equal(summary.go_opportunities, 18);
  assert.equal(summary.omissions, 0);
  assert.equal(summary.stop_opportunities, 6);
  assert.equal(summary.commissions, 0);
  assert.equal(summary.points, 0);
  const results = events.filter(e => e.event_type === 'trial_result');
  assert.equal(results.length, 26);
  assert.deepEqual(results.slice(0, 2).map(e => [e.outcome, e.effective_opportunity]), [
    ['invalid_timing', false],
    ['interrupted', false],
  ]);
  const goEvents = results.filter(e => e.effective_opportunity && e.target === 'go');
  assert.equal(goEvents.length, 18);
  assert.ok(goEvents.every(e => e.reaction_ms === 320));
});

test('settleExpiredInsect credits passed levels onto the starting Shanghai day across midnight', () => {
  const at = Date.parse('2026-11-30T15:50:00.000Z'); // 23:50 CST on 2026-11-30
  const deadline = shanghaiDayEnd(at); // 2026-12-01 CST 00:00
  const family = readFamily(null, true);
  const levels = [1, 2, 3].map(level => {
    const { sequence } = planInsect({ mode: 'practice', level });
    return { level, item_id: sequence.id, signature: sequence.signature,
      hits: sequence.goals.filter(goal => goal === 'go').length, false_alarms: 0 };
  });
  const round = reserveStart(family, 'insect-light', 'practice', at, 'insect:cross-month', {
    deadline,
    plan: { ...planInsect({ mode: 'practice', level: 4 }), passed: 3, levels },
  });
  assert.ok(round);
  round.snapshot = { passed: 3, level: 4, phase: 'run', index: 2, levels };
  assert.equal(settleExpiredInsect(family, deadline), true);
  assert.equal(round.end_reason, 'timeout');
  assert.equal(round.summary.points, 3);
  assert.equal(monthlyProgress(family.rewards, at).available, 3);
  assert.equal(monthlyProgress(family.rewards, deadline).available, 0);
  assert.equal(remainingStarts(family, 'insect-light', at, 'practice'), 0);
  assert.equal(remainingStarts(family, 'insect-light', deadline, 'practice'), 1);
});

test('settlement time stays inside the starting day, observation rows survive global settle, legacy rounds resume without points', () => {
  const startedAt = Date.parse('2026-11-30T23:58:00+08:00');
  const row = { started_at: startedAt, started_shanghai_date: '2026-11-30', deadline: shanghaiDayEnd(startedAt) };
  assert.equal(insectSettledAt(row, startedAt + 60_000), startedAt + 60_000);
  assert.equal(insectSettledAt(row, startedAt + 3 * 3600_000), shanghaiDayEnd(startedAt) - 1);
  assert.equal(insectSettledAt({ ...row, deadline: startedAt + 30_000 }, startedAt + 60_000), startedAt + 29_999);

  const observation = planInsect({ mode: 'observation', seenRows: [] });
  const family = {
    rounds: [{ round_id: 'obs-1', game: 'insect-light', mode: 'observation', plan: observation, started_at: startedAt,
      started_shanghai_date: '2026-11-30', deadline: startedAt + 1000,
      snapshot: { phase: 'run', index: 3, nextAt: 0, active: null } }],
    rewards: readFamily(null).rewards,
  };
  settleExpiredInsect(family, startedAt + 5 * 3600_000);
  assert.ok(family.rounds[0].snapshot, 'observation snapshot kept for its own resume path');
  assert.equal(family.rounds[0].end_reason, undefined);

  // A round saved by the previous bank (insect-1: 10 trials, 5 green) resumes and keeps its 10-point completion.
  const goals = ['go', 'stop', 'go', 'stop', 'go', 'stop', 'go', 'stop', 'go', 'stop'];
  const legacy = { mode: 'practice', bank_version: 'insect-1', difficulty: 'low', item_id: 'insect-0101010101',
    window_ms: 1800, gap_ms: 450, sequence: { id: 'insect-0101010101', goals } };
  let clock = 0;
  let summary = null;
  const game = createInsectLight(legacy, { roundId: 'legacy', monotonicNow: () => clock,
    snapshot: { index: 4, nextAt: 0, active: null, totals: { go_opportunities: 2, omissions: 0, stop_opportunities: 2, commissions: 0 } },
    onFinish: s => { summary = s; } });
  for (const goal of goals.slice(4)) {
    assert.equal(game.present(), goal);
    if (goal === 'go') assert.equal(game.tap(true), true);
    clock += 1800;
    assert.equal(game.closeTrial(), true);
    clock += 450;
  }
  assert.equal(game.ended, true);
  assert.equal(summary.points, 10);
});

test('observation sequences keep coming unseen and reproducible after the 128-entry bank', () => {
  const seen = insectObservationBank().map(entry => ({ item_id: entry.id }));
  const first = nextInsectObservationSequence(seen);
  assert.ok(first);
  assert.deepEqual(nextInsectObservationSequence(seen), first);
  assert.equal(first.goals.length, 24);
  assert.equal(first.goals.filter(goal => goal === 'go').length, 18);
  const signatures = new Set(seen.map(row => row.item_id));
  let rows = seen;
  for (let index = 0; index < 40; index++) {
    const next = nextInsectObservationSequence(rows);
    assert.ok(next && !signatures.has(next.id));
    signatures.add(next.id);
    rows = [...rows, { item_id: next.id }];
  }
});
