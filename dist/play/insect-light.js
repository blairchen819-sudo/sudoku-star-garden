import { createSession, insectLevelRules, recomputeInsectLevels, shanghaiDayEndForDate } from './games-common.js';
import {
  INSECT_BANK_VERSION,
  insectSignature,
  nextUnseenInsectSequence,
} from './library/insect-sequences.js';
import { recordCompletion } from './rewards.js';

// Rounds saved by the previous bank keep their original completion award.
const LEGACY_COMPLETION_POINTS = 10;

export const INSECT_GAME = 'insect-light';
export { INSECT_BANK_VERSION, insectLevelRules, insectSignature, recomputeInsectLevels };

export function insectPassThreshold(greenCount) {
  return Math.ceil((greenCount * 8) / 9);
}

export function planInsect({
  mode = 'practice',
  level = 1,
  difficulty,
  seen = [],
  random,
  fallbackSeed = null,
} = {}) {
  const normalizedMode = mode === 'observation' ? 'observation' : 'practice';
  const tier = normalizedMode === 'observation'
    ? 1
    : (Number.isInteger(level) && level >= 1 ? level : difficulty === 'high' ? 4 : 1);
  const rules = insectLevelRules(tier, normalizedMode);
  const sequence = nextUnseenInsectSequence({
    mode: normalizedMode,
    level: tier,
    seen,
    random,
    fallbackSeed,
  });
  if (!sequence) return null;
  return {
    mode: normalizedMode,
    difficulty: normalizedMode === 'observation' ? 'fixed' : 'daily',
    level: tier,
    passed: 0,
    sequence,
    condition: normalizedMode === 'observation' ? 'observation-fixed-1800' : `daily-level-${tier}`,
    bank_version: INSECT_BANK_VERSION,
    trials: rules.trials,
    go: rules.go,
    stop: rules.stop,
    window_ms: rules.window_ms,
    gap_ms: rules.gap_ms,
  };
}

export function insectSettledAt(row, at) {
  const dayEnd = row?.started_shanghai_date ? shanghaiDayEndForDate(row.started_shanghai_date) : Infinity;
  const ceiling = Math.min(at, (row?.deadline ?? Infinity) - 1, dayEnd - 1);
  return Number.isFinite(row?.started_at) ? Math.max(row.started_at, ceiling) : ceiling;
}

// One scored challenge per Shanghai day. A parent reset reopens play, not this reward.
export function insectScoredToday(family, row) {
  // Previous-rule rounds (insect-1) keep their several-a-day settlements.
  if (row?.plan?.bank_version === 'insect-1') return null;
  return (family.protection?.rounds ?? []).find(other => other.game === INSECT_GAME && other.round_id !== row?.round_id &&
    other.mode !== 'observation' && other.started_shanghai_date === row?.started_shanghai_date &&
    (other.summary?.points ?? 0) > 0) ?? null;
}

export function settleExpiredInsect(family, at, { excludeRoundId = null, onEvent = null } = {}) {
  let changed = false;
  for (const row of family.protection?.rounds ?? []) {
    if (row.game !== INSECT_GAME || row.end_reason || !row.deadline || at < row.deadline) continue;
    if (row.mode === 'observation') continue;
    if (excludeRoundId && row.round_id === excludeRoundId) continue;
    changed = true;
    const recordedLevels = row.snapshot?.levels?.length ? row.snapshot.levels : row.plan?.levels;
    const recomputed = Array.isArray(recordedLevels) && recordedLevels.length
      ? recomputeInsectLevels(recordedLevels)
      : null;
    const passed = recomputed?.valid ? recomputed.passed : 0;
    if (onEvent && row.plan?.sequence) {
      const session = createInsectLight(row.plan, {
        roundId: row.round_id,
        now: () => at,
        snapshot: row.snapshot,
        onEvent,
      });
      session.interrupt('timeout');
    }
    delete row.snapshot;
    if (row.plan) {
      row.plan.passed = passed;
      if (Array.isArray(recordedLevels) && recordedLevels.length) {
        row.plan.levels = structuredClone(recordedLevels);
      }
    }
    const settledAt = insectSettledAt(row, at);
    const points = insectScoredToday(family, row) ? 0 : passed;
    row.end_reason = 'timeout';
    row.summary = { points };
    if (points > 0) recordCompletion(family.rewards, row.round_id, points, settledAt, INSECT_GAME);
  }
  return changed;
}

export function createInsectLight(plan, options = {}) {
  const currentPlan = structuredClone(plan);
  const session = createSession(INSECT_GAME, currentPlan, options);
  const now = options.monotonicNow ?? options.now ?? (() => performance.now());
  const defaults = {
    phase: 'run',
    level: currentPlan.level ?? 1,
    passed: currentPlan.passed ?? 0,
    index: 0,
    presented: 0,
    attempt: 0,
    interruptions: 0,
    hits: 0,
    falseAlarms: 0,
    levels: structuredClone(currentPlan.levels ?? []),
    active: null,
    nextAt: 0,
    totals: { go_opportunities: 0, omissions: 0, stop_opportunities: 0, commissions: 0 },
  };
  const snapIn = options.snapshot ? structuredClone(options.snapshot) : null;
  let state = { ...defaults, ...(snapIn ?? {}) };
  if (snapIn && snapIn.hits == null && state.totals) {
    state.hits = Math.max(0, state.totals.go_opportunities - state.totals.omissions);
  }
  if (snapIn && snapIn.falseAlarms == null && state.totals) {
    state.falseAlarms = state.totals.commissions;
  }
  if (!Array.isArray(state.levels)) state.levels = structuredClone(currentPlan.levels ?? []);
  if (state.presented == null || state.presented < state.index) state.presented = state.index;
  let ended = false;

  const currentTiming = () => ({
    presentation_ms: currentPlan.window_ms,
    response_window_ms: currentPlan.window_ms,
    gap_ms: currentPlan.gap_ms,
  });

  const emit = (event, fields) => session.emit(event, { item_id: currentPlan.sequence.id, ...fields });

  function finish(reason, interruptedTrial = null) {
    if (ended) return;
    ended = true;
    state.phase = 'done';
    const legacy = !Number.isInteger(currentPlan.level) || currentPlan.bank_version !== INSECT_BANK_VERSION;
    const points = currentPlan.mode === 'observation' ? 0
      : legacy ? (reason === 'completed' ? LEGACY_COMPLETION_POINTS : 0) : state.passed;
    session.finish(reason, {
      item_id: currentPlan.sequence.id,
      level: state.level,
      passed: state.passed,
      levels: structuredClone(state.levels),
      hits: state.hits,
      false_alarms: state.falseAlarms,
      points,
      award_eligible: points > 0,
      include_in_game_stats: currentPlan.mode !== 'observation',
      ...state.totals,
      ...(reason === 'completed' ? {} : {
        interrupted_trial: interruptedTrial,
        unpresented_trials: currentPlan.sequence.goals.length - state.index,
      }),
    });
  }

  function abandonTrial(reason) {
    if (!state.active) return false;
    emit('trial_result', {
      trial: state.active.trial,
      target: state.active.target,
      ...currentTiming(),
      effective_opportunity: false,
      response: state.active.tapped ? 'tap' : null,
      outcome: 'interrupted',
      reaction_ms: null,
      interruption_reason: reason,
    });
    state.active = null;
    state.attempt++;
    state.interruptions++;
    state.nextAt = now() + currentPlan.gap_ms;
    return true;
  }

  return {
    snapshot: () => structuredClone(state),
    get plan() { return structuredClone(currentPlan); },
    get phase() { return state.phase; },
    get level() { return state.level; },
    get passed() { return state.passed; },
    get attempt() { return state.attempt; },
    get waitRemaining() { return Math.max(0, state.nextAt - now()); },
    get ended() { return ended; },
    present(openedAt = null) {
      if (ended || state.phase !== 'run' || state.index >= currentPlan.sequence.goals.length || state.active) return null;
      const t = openedAt ?? now();
      if (openedAt == null && t < state.nextAt) return null;
      state.presented += 1;
      state.active = {
        trial: state.presented,
        target: currentPlan.sequence.goals[state.index],
        start: t,
        tapped: false,
        latency: null,
      };
      emit('trial_presented', { trial: state.active.trial, target: state.active.target, ...currentTiming() });
      return state.active.target;
    },
    tap(measurable = true, eventTime = null) {
      if (!state.active || state.active.tapped || state.phase !== 'run') return false;
      const wall = now();
      const t = eventTime ?? wall;
      const elapsed = t - state.active.start;
      if (elapsed < 0 || elapsed >= currentPlan.window_ms || (eventTime == null && wall >= state.active.start + currentPlan.window_ms)) return false;
      state.active.tapped = true;
      state.active.latency = measurable ? Math.round(elapsed) : null;
      return true;
    },
    closeTrial(closedAt = null) {
      if (!state.active) return false;
      const t = closedAt ?? now();
      if (t < state.active.start + currentPlan.window_ms) return false;
      const { trial, target, tapped, latency } = state.active;
      const go = target === 'go';
      const late = t - state.active.start - currentPlan.window_ms > 100;
      const outcome = late ? 'invalid_timing' : go ? (tapped ? 'correct' : 'omission') : (tapped ? 'commission' : 'correct');
      if (!late) {
        if (go) {
          state.totals.go_opportunities++;
          if (tapped) state.hits++;
          else state.totals.omissions++;
        } else {
          state.totals.stop_opportunities++;
          if (tapped) {
            state.falseAlarms++;
            state.totals.commissions++;
          }
        }
      }
      emit('trial_result', {
        trial,
        target,
        effective_opportunity: !late,
        ...currentTiming(),
        response: tapped ? 'tap' : late ? null : 'no_tap',
        ...(late ? { interruption_reason: 'response_window_expired' } : {}),
        outcome,
        reaction_ms: currentPlan.mode === 'observation' && !late && go && tapped ? latency : null,
      });
      state.active = null;
      state.nextAt = now() + currentPlan.gap_ms;
      if (late) {
        state.attempt++;
        state.interruptions++;
        return true;
      }
      state.index++;
      state.attempt = 0;
      if (state.index === currentPlan.sequence.goals.length) {
        if (currentPlan.mode === 'observation') {
          finish('completed');
        } else {
          const green = currentPlan.sequence.goals.filter(goal => goal === 'go').length;
          const cleared = state.hits >= insectPassThreshold(green) && state.falseAlarms === 0;
          if (!Number.isInteger(currentPlan.level) || currentPlan.bank_version !== INSECT_BANK_VERSION) {
            finish('completed');
            return true;
          }
          state.levels.push({
            level: state.level,
            item_id: currentPlan.sequence.id,
            signature: insectSignature(currentPlan.sequence),
            hits: state.hits,
            false_alarms: state.falseAlarms,
          });
          currentPlan.levels = structuredClone(state.levels);
          if (cleared) {
            state.passed = state.levels.length;
            currentPlan.passed = state.passed;
            state.phase = 'passed';
          } else {
            finish('completed');
          }
        }
      }
      return true;
    },
    beginNextLevel(nextPlan) {
      if (ended || state.phase !== 'passed' || !nextPlan?.sequence) return false;
      const priorLevels = structuredClone(state.levels);
      Object.assign(currentPlan, structuredClone(nextPlan), {
        passed: state.passed,
        levels: priorLevels,
      });
      state.level = currentPlan.level;
      state.index = 0;
      state.attempt = 0;
      state.hits = 0;
      state.falseAlarms = 0;
      state.levels = priorLevels;
      state.active = null;
      state.nextAt = 0;
      state.phase = 'run';
      return true;
    },
    suspend(reason = 'page_hidden') {
      if (ended || state.phase !== 'run') return false;
      abandonTrial(reason);
      state.phase = 'paused';
      return true;
    },
    resume() {
      if (ended || state.phase !== 'paused') return false;
      state.phase = 'run';
      state.nextAt = now();
      return true;
    },
    interrupt(reason = 'manual_exit') {
      if (ended) return false;
      const interruptedTrial = state.active?.trial ?? null;
      abandonTrial(reason);
      finish(reason, interruptedTrial);
      return true;
    },
  };
}
