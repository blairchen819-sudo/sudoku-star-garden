import { createSession, shanghaiDate, shuffled, validateSelection } from './games-common.js';
import {
  DIRECTIONS,
  EGG_BANK_VERSION,
  EGG_LAYOUTS,
  EGG_MEMORY_BANK_VERSION,
  EGG_OBSERVATION_CONDITION,
  EGG_OBSERVATION_DIFFICULTY,
  directionBetween,
  eggBank,
  isWalkable,
  nextDailyRoute,
  observationSessions,
  parseSeenSignature,
  previewDurationMs,
  routeSignature,
  routeStats,
} from './library/egg-routes.js';
import { recordCompletion } from './rewards.js';

export const EGG_GAME = 'egg-delivery';
export const EGG_PREVIEW_MS = 6000;
export const OBSERVATION_TRIAL_COUNT = 3;
export const OBSERVATION_ROUND_MS = 180_000;
export const EGG_WALK_LIMIT_MS = 120_000;
export { EGG_MEMORY_BANK_VERSION, EGG_OBSERVATION_CONDITION, EGG_OBSERVATION_DIFFICULTY };

// --- Legacy v1 API retained only for in-flight egg-1 rounds ---
export function planEgg({ mode = 'practice', difficulty = 'low', seen = [], date, cohort = 0 } = {}) {
  validateSelection(mode, difficulty);
  const bank = eggBank(difficulty);
  const base = { mode, difficulty, bank_version: EGG_BANK_VERSION };
  const exposure = new Set(seen.map(entry => entry.item_id));
  if (mode === 'practice') {
    const route = bank.practice.find(item => !exposure.has(item.id));
    return route ? { ...base, route, condition: 'practice-visible' } : null;
  }
  if (!date) throw new TypeError('Observation requires a Shanghai date');
  for (const [index, pair] of bank.pairs.entries()) {
    const [first, second] = pair.routes;
    if (exposure.has(second.id)) continue;
    const prior = seen.find(entry => entry.item_id === first.id);
    if (prior && prior.started_shanghai_date >= date) return null;
    const order = prior ? 2 : 1;
    const startsHidden = (index + (cohort === 1 ? 1 : 0)) % 2 === 1;
    const firstCondition = startsHidden ? 'preview-hidden' : 'visible';
    const condition = prior
      ? (prior.condition === 'visible' ? 'preview-hidden' : 'visible')
      : firstCondition;
    return { ...base, condition, route: order === 1 ? first : second, pair_id: pair.id, presentation_order: order };
  }
  return null;
}

export function createEggDelivery(plan, options = {}) {
  const { route, mode, condition, pair_id, presentation_order } = plan;
  const session = createSession(EGG_GAME, plan, options);
  const now = options.monotonicNow ?? options.now ?? (() => performance.now());
  let { step, errors, reviews, hints, phase, readyAt } = options.snapshot ?? {
    step: 0, errors: 0, reviews: 0, hints: 0,
    phase: condition === 'preview-hidden' ? 'preview' : 'walking',
    readyAt: now() + EGG_PREVIEW_MS,
  };
  const identity = { item_id: route.id, pair_id, presentation_order };
  const emit = (event, fields) => session.emit(event, { ...identity, ...fields });
  if (!options.snapshot) emit('item_presented', {
    route: route.cells, expected_steps: route.steps, route_length: route.length,
    turns: route.turns, branches: route.branches, preview_ms: phase === 'preview' ? EGG_PREVIEW_MS : null,
    hint: mode === 'practice' ? 'available' : 'not_applicable',
  });
  if (!options.snapshot && phase === 'preview') emit('preview_started');
  function finish(reason) {
    if (phase === 'ended') return;
    const interrupted_phase = phase;
    phase = 'ended';
    session.finish(reason, {
      ...identity, correct_steps: step, order_errors: errors, reviews, hints,
      ...(reason === 'completed' ? {} : { interrupted_phase, next_step: step + 1 }),
    });
  }
  return {
    snapshot: () => ({ step, errors, reviews, hints, phase, readyAt }),
    get previewRemaining() { return Math.max(0, readyAt - now()); },
    get phase() { return phase; },
    get position() { return route.cells[step]; },
    hidePreview() {
      if (phase !== 'preview' || now() < readyAt) return false;
      phase = 'walking';
      emit('preview_hidden');
      return true;
    },
    move(direction) {
      if (phase !== 'walking' || !Object.hasOwn(DIRECTIONS, direction)) return null;
      const expected = route.steps[step];
      const correct = direction === expected;
      emit('step', { step: step + 1, expected, response: direction, outcome: correct ? 'correct' : 'order_error' });
      if (!correct) errors++;
      if (correct && ++step === route.length) finish('completed');
      return correct;
    },
    review() {
      if (mode !== 'practice' || phase !== 'walking') return false;
      reviews++;
      emit('route_review', { step: step + 1, hint: 'route_recheck' });
      return true;
    },
    hint() {
      if (mode !== 'practice' || phase !== 'walking') return null;
      hints++;
      emit('hint', { step: step + 1, hint: 'next_direction' });
      return route.steps[step];
    },
    interrupt: (reason = 'manual_exit') => finish(reason),
  };
}

// --- New 5x5 Egg Memory State Machine (egg-memory-v1) ---

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const LENGTH_KEY_PATTERN = /^([3-9]|[1-9]\d+)$/;
const OBS_ID_PATTERN = /^egg-obs-\d{2,}$/;

export function shanghaiDayEnd(day) {
  return Date.parse(`${day}T00:00:00+08:00`) + 86_400_000;
}

export function newEggState() {
  return {
    version: 1,
    taught: false,
    seen: {},
    obsSeen: [],
    daily: null,
    last: null,
  };
}

const validPassedLengths = (list, bestPassed) => Array.isArray(list) &&
  list.length === (bestPassed === 0 ? 0 : bestPassed - 2) &&
  list.every((value, index) => value === index + 3);

// One route signature per level shown in this challenge, starting at 3 steps.
const validPresented = list => Array.isArray(list) &&
  list.every((sig, index) => parseSeenSignature(sig)?.length === index + 3) && new Set(list).size === list.length;

// Per-level completed walks matching each passed presented route in order.
const validCleared = (cleared, presented, bestPassed) => {
  const count = bestPassed === 0 ? 0 : bestPassed - 2;
  if (!Array.isArray(cleared) || cleared.length !== count) return false;
  for (let i = 0; i < count; i++) {
    const parsed = parseSeenSignature(presented?.[i]);
    const walk = cleared[i];
    if (!parsed || !Array.isArray(walk) || walk.length !== parsed.cells.length) return false;
    if (!walk.every((cell, idx) => cell === parsed.cells[idx])) return false;
  }
  return true;
};

export function normalizeEggState(raw) {
  if (raw === undefined || raw === null) return newEggState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.version !== 1 || typeof raw.taught !== 'boolean') return null;
  if (!raw.seen || typeof raw.seen !== 'object' || Array.isArray(raw.seen)) return null;
  const seen = {};
  for (const [key, list] of Object.entries(raw.seen)) {
    if (!LENGTH_KEY_PATTERN.test(key) || !Array.isArray(list)) return null;
    const expectedLen = Number(key);
    const unique = new Set();
    for (const item of list) {
      const parsed = parseSeenSignature(item);
      if (!parsed || parsed.length !== expectedLen || unique.has(item)) return null;
      unique.add(item);
    }
    seen[key] = [...list];
  }
  if (!Array.isArray(raw.obsSeen) || !raw.obsSeen.every(id => typeof id === 'string' && OBS_ID_PATTERN.test(id))) {
    return null;
  }
  let daily = null;
  if (raw.daily !== null && raw.daily !== undefined) {
    const d = raw.daily;
    if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
    if (typeof d.roundId !== 'string' || !d.roundId || !DAY_PATTERN.test(d.day ?? '')) return null;
    if (!['ready', 'preview', 'walk', 'passed', 'done'].includes(d.phase)) return null;
    if (!Number.isSafeInteger(d.length) || d.length < 3) return null;
    if (!Number.isSafeInteger(d.bestPassed) || (d.bestPassed !== 0 && d.bestPassed < 3) || d.bestPassed > d.length) return null;
    if (!validPassedLengths(d.passedLengths, d.bestPassed)) return null;
    if (!Object.hasOwn(EGG_LAYOUTS, d.layout)) return null;
    if (d.route !== null && (!Array.isArray(d.route) || d.route.length !== d.length + 1 || !routeStats(d.route, d.layout))) {
      return null;
    }
    if (!Array.isArray(d.path) || d.path.length > d.length + 1 || !d.path.every(cell => isWalkable(cell, d.layout))) {
      return null;
    }
    if (d.previewStartAt !== null && !Number.isFinite(d.previewStartAt)) return null;
    if (d.previewDeadline !== null && !Number.isFinite(d.previewDeadline)) return null;
    if (typeof d.paused !== 'boolean' || !Number.isFinite(d.lastProgressAt) || typeof d.settled !== 'boolean') return null;
    const walkDeadline = d.walkDeadline ?? null;
    const pausedWalkRemainingMs = d.pausedWalkRemainingMs ?? null;
    const localStartedAt = d.localStartedAt ?? null;
    const trustedStartedAt = d.trustedStartedAt ?? null;
    const anchorDevice = d.anchorDevice ?? null;
    if (anchorDevice !== null && (typeof anchorDevice !== 'string' || !/^[a-z0-9-]{8,64}$/.test(anchorDevice))) return null;
    if (walkDeadline !== null && !Number.isFinite(walkDeadline)) return null;
    if (pausedWalkRemainingMs !== null && (!Number.isFinite(pausedWalkRemainingMs) || pausedWalkRemainingMs < 0)) return null;
    if (localStartedAt !== null && !Number.isFinite(localStartedAt)) return null;
    if (trustedStartedAt !== null && !Number.isFinite(trustedStartedAt)) return null;
    if (d.settlementReason !== null && typeof d.settlementReason !== 'string') return null;
    const replay = Boolean(d.replay);
    if (!Number.isSafeInteger(d.outcomePoints) || d.outcomePoints < 0 ||
        (d.settled
          ? (replay ? d.outcomePoints !== 0 : d.outcomePoints !== d.bestPassed)
          : d.outcomePoints !== 0)) return null;
    if (d.note !== null && typeof d.note !== 'string') return null;
    if (!validPresented(d.presented) || d.presented.length !== (d.route ? d.length - 2 : 0) ||
        (d.route && d.presented.at(-1) !== routeSignature(d.route, d.layout))) return null;
    if (!validCleared(d.cleared, d.presented, d.bestPassed)) return null;
    daily = {
      roundId: d.roundId,
      day: d.day,
      phase: d.phase,
      length: d.length,
      bestPassed: d.bestPassed,
      passedLengths: [...d.passedLengths],
      layout: d.layout,
      route: d.route ? [...d.route] : null,
      path: [...d.path],
      localStartedAt,
      trustedStartedAt,
      anchorDevice,
      previewStartAt: d.previewStartAt,
      previewDeadline: d.previewDeadline,
      walkDeadline,
      pausedWalkRemainingMs,
      paused: d.paused,
      lastProgressAt: d.lastProgressAt,
      settled: d.settled,
      settlementReason: d.settlementReason,
      outcomePoints: d.outcomePoints,
      note: d.note,
      presented: [...d.presented],
      cleared: d.cleared.map(walk => [...walk]),
      ...(replay ? { replay: true } : {}),
    };
  }
  let last = null;
  if (raw.last !== null && raw.last !== undefined) {
    const l = raw.last;
    if (!l || typeof l !== 'object' || Array.isArray(l)) return null;
    if (typeof l.roundId !== 'string' || !l.roundId || !DAY_PATTERN.test(l.day ?? '')) return null;
    if (!Number.isSafeInteger(l.bestPassed) || (l.bestPassed !== 0 && l.bestPassed < 3)) return null;
    if (!validPassedLengths(l.passedLengths, l.bestPassed)) return null;
    if (l.points !== l.bestPassed || typeof l.reason !== 'string' || !Number.isFinite(l.at)) return null;
    if (!validPresented(l.presented) || l.presented.length < l.passedLengths.length ||
        l.presented.length > l.passedLengths.length + 1) return null;
    if (!validCleared(l.cleared, l.presented, l.bestPassed)) return null;
    last = {
      roundId: l.roundId,
      day: l.day,
      bestPassed: l.bestPassed,
      passedLengths: [...l.passedLengths],
      points: l.points,
      reason: l.reason,
      at: l.at,
      presented: [...l.presented],
      cleared: l.cleared.map(walk => [...walk]),
    };
  }
  return {
    version: 1,
    taught: raw.taught,
    seen,
    obsSeen: [...new Set(raw.obsSeen)],
    daily,
    last,
  };
}

export function planEggObservation({ seen = [], date, random } = {}) {
  if (!date) throw new TypeError('Observation requires a Shanghai date');
  const seenSessions = new Set();
  const seenRouteKeys = new Set();
  for (const entry of seen) {
    if (typeof entry === 'string') {
      seenSessions.add(entry);
      seenRouteKeys.add(entry);
    } else if (entry && typeof entry === 'object') {
      if (entry.item_id) seenSessions.add(entry.item_id);
      if (entry.pair_id) seenSessions.add(entry.pair_id);
      if (Array.isArray(entry.routes)) {
        for (const r of entry.routes) {
          if (r?.id) seenRouteKeys.add(r.id);
          if (r?.signature) seenRouteKeys.add(r.signature);
        }
      }
    }
  }
  const available = observationSessions().filter(session =>
    !seenSessions.has(session.id) &&
    session.routes.every(route => !seenRouteKeys.has(route.id) && !seenRouteKeys.has(route.signature)),
  );
  if (!available.length) return null;
  let session;
  if (random) {
    session = available[Math.floor(random() * available.length)];
  } else {
    const seed = Number(date.replaceAll('-', '')) + seenSessions.size * 37;
    session = shuffled(available, seed)[0];
  }
  return {
    mode: 'observation',
    bank_version: EGG_MEMORY_BANK_VERSION,
    difficulty: EGG_OBSERVATION_DIFFICULTY,
    condition: EGG_OBSERVATION_CONDITION,
    item_id: session.id,
    pair_id: session.id,
    presentation_order: 1,
    duration_ms: EGG_PREVIEW_MS,
    routes: session.routes,
  };
}

let eggDevice = null;

// The trusted start anchors only the clock of the device that started the
// challenge; other devices continuing the same save use their own clock.
export function setEggDevice(id) {
  eggDevice = id ?? null;
}

// A device picking up another device's unsettled challenge moves its preview,
// walk and progress times onto its own clock using a measured server offset,
// then becomes the anchor. Without a finite offset, keep waiting rather than
// freezing an unverified zero offset.
export function needsEggAnchor(daily) {
  return Boolean(daily && !daily.settled && (daily.anchorDevice ?? null) !== eggDevice);
}

export function anchorEggDaily(family, offset = null) {
  const daily = family?.egg?.daily;
  if (!needsEggAnchor(daily) || !Number.isFinite(offset)) return false;
  const rounded = Math.round(offset);
  const anchored = Number.isFinite(daily.trustedStartedAt) && Number.isFinite(daily.localStartedAt);
  const delta = Math.round((anchored ? daily.trustedStartedAt - daily.localStartedAt : 0) - rounded);
  for (const key of ['localStartedAt', 'previewStartAt', 'previewDeadline', 'walkDeadline', 'lastProgressAt']) {
    if (Number.isFinite(daily[key])) daily[key] = Math.round(daily[key] + delta);
  }
  if (!anchored && Number.isFinite(daily.localStartedAt)) {
    daily.trustedStartedAt = Math.round(daily.localStartedAt + rounded);
  }
  daily.anchorDevice = eggDevice;
  return true;
}

export function eggTrustedNow(daily, at) {
  if (daily && (daily.anchorDevice ?? null) === eggDevice &&
      Number.isFinite(daily.trustedStartedAt) && Number.isFinite(daily.localStartedAt)) {
    return Math.round(daily.trustedStartedAt + Math.max(0, at - daily.localStartedAt));
  }
  return Math.round(at);
}

export function settleEggDaily(family, at, reason = 'manual_end') {
  const daily = family?.egg?.daily;
  if (!daily || daily.settled) return null;
  const points = daily.bestPassed;
  const effectiveAt = eggTrustedNow(daily, at);
  const effectiveProgress = eggTrustedNow(daily, daily.lastProgressAt || daily.localStartedAt || at);
  const dayStart = Date.parse(`${daily.day}T00:00:00+08:00`);
  const dayEnd = shanghaiDayEnd(daily.day) - 1;
  const settleAt = reason === 'day_rollover' || shanghaiDate(effectiveAt) !== daily.day
    ? Math.min(Math.max(effectiveProgress || dayStart, dayStart), dayEnd)
    : Math.min(Math.max(effectiveAt, dayStart), dayEnd);
  daily.paused = false;
  daily.walkDeadline = null;
  daily.pausedWalkRemainingMs = null;
  daily.phase = 'done';
  daily.settled = true;
  daily.settlementReason = reason;
  const isReplay = Boolean(daily.replay) ||
    (family.egg.last?.day === daily.day && family.egg.last?.roundId !== daily.roundId);
  // Replay after a parent reset keeps the first award and records 0 points.
  const award = points >= 3 && !isReplay ? points : 0;
  daily.outcomePoints = award;
  if (isReplay) {
    daily.note = daily.note || '本局是重置后的重玩，今天已发过奖，不再加分。';
  } else {
    family.egg.last = {
      roundId: daily.roundId,
      day: daily.day,
      bestPassed: points,
      passedLengths: [...daily.passedLengths],
      points,
      reason,
      at: settleAt,
      presented: [...daily.presented],
      cleared: (daily.cleared ?? []).map(walk => [...walk]),
    };
  }
  const round = family.protection?.rounds?.find(row => row.game === EGG_GAME && row.round_id === daily.roundId);
  if (round && !round.end_reason) {
    round.end_reason = points >= 3 ? 'completed' : (reason === 'first_failure' ? 'failed' : reason);
    round.settlement_reason = reason;
    round.summary = { points: award, bestPassed: points, ...(isReplay ? { replay: true } : {}) };
  }
  if (award) {
    recordCompletion(family.rewards, daily.roundId, award, settleAt, EGG_GAME);
  }
  if (isReplay) {
    // Drop the zero-award settled daily so exact v24 parsers can still read the save.
    family.egg.daily = null;
    return { roundId: daily.roundId, day: daily.day, bestPassed: points, points: award, reason, at: settleAt, replay: true };
  }
  return family.egg.last;
}

// The original 120-second round limit applies to each remembered walk. Pauses
// freeze the remaining time without resetting it, and the wait between levels
// does not count.
export function eggDailyTimeoutAt(daily) {
  if (!daily || daily.settled || daily.paused || !['preview', 'walk'].includes(daily.phase)) return null;
  if (Number.isFinite(daily.walkDeadline)) return daily.walkDeadline;
  return Math.max(daily.lastProgressAt, daily.previewDeadline ?? 0) + EGG_WALK_LIMIT_MS;
}

export function expireEggDaily(family, at) {
  const daily = family?.egg?.daily;
  const deadline = eggDailyTimeoutAt(daily);
  if (deadline === null || at < deadline) return null;
  daily.note = '这一关超过 2 分钟没有走完，已按最高通过步数结算。';
  return settleEggDaily(family, deadline, 'timeout');
}

export function rollEggDaily(family, at) {
  if (!family?.egg) return false;
  const daily = family.egg.daily;
  if (!daily) return false;
  const today = shanghaiDate(eggTrustedNow(daily, at));
  if (daily.day === today) return false;
  if (!daily.settled) expireEggDaily(family, at);
  if (!daily.settled) settleEggDaily(family, at, 'day_rollover');
  family.egg.daily = null;
  return true;
}

export function syncEggPreview(family, at) {
  const daily = family?.egg?.daily;
  if (!daily || daily.settled || daily.phase !== 'preview') return false;
  if (at < daily.previewDeadline) return false;
  daily.phase = 'walk';
  daily.path = [daily.route[0]];
  if (!Number.isFinite(daily.walkDeadline) && !daily.paused) {
    daily.walkDeadline = daily.previewDeadline + EGG_WALK_LIMIT_MS;
  }
  return true;
}

export function startEggLevel(family, at, {
  roundId,
  day,
  trustedStartAt,
  length = 3,
  random,
  excludeSigs,
  candidatesByLayout,
  layouts,
  replay = false,
} = {}) {
  if (!family.egg) family.egg = newEggState();
  rollEggDaily(family, Number.isFinite(trustedStartAt) ? trustedStartAt : at);
  let daily = family.egg.daily;
  if (!daily) {
    const startTime = Number.isFinite(trustedStartAt) ? trustedStartAt : at;
    const today = day ?? shanghaiDate(startTime);
    if (length !== 3 || !roundId) return { error: 'invalid_start' };
    // A parent reset may reopen today's challenge; the first award stays on egg.last.
    if (family.egg.last?.day === today && !replay) return { error: 'already_played_today' };
    daily = family.egg.daily = {
      roundId,
      day: today,
      phase: 'ready',
      length: 3,
      bestPassed: 0,
      passedLengths: [],
      layout: '5x5-open',
      route: null,
      path: [],
      localStartedAt: at,
      trustedStartedAt: Number.isFinite(trustedStartAt) ? trustedStartAt : null,
      anchorDevice: eggDevice,
      previewStartAt: null,
      previewDeadline: null,
      walkDeadline: null,
      pausedWalkRemainingMs: null,
      paused: false,
      lastProgressAt: at,
      settled: false,
      settlementReason: null,
      outcomePoints: 0,
      note: null,
      presented: [],
      cleared: [],
      replay: Boolean(replay),
    };
  } else {
    const today = shanghaiDate(eggTrustedNow(daily, at));
    if (daily.settled || daily.day !== today) return { error: 'already_settled' };
    if (daily.phase === 'ready' && length === 3) {
      // Starting first level from ready state.
    } else if (daily.phase === 'passed' && length === daily.bestPassed + 1) {
      // Advancing to next level.
    } else {
      return { error: 'invalid_phase' };
    }
  }
  const key = String(length);
  const seen = family.egg.seen[key] ?? [];
  const route = nextDailyRoute(length, seen, { random, excludeSigs, candidatesByLayout, layouts });
  if (!route) {
    daily.note = '这一级的路线都走过啦。今天的分数已保留，明天再挑战。';
    const settled = settleEggDaily(family, at, 'exhausted');
    return { exhausted: true, settled };
  }
  // Persist presentation immediately at preview start (never treat aborted previews as unseen).
  family.egg.seen[key] = [...seen, route.signature];
  daily.presented.push(route.signature);
  const duration = previewDurationMs(length);
  daily.length = length;
  daily.layout = route.layout;
  daily.route = [...route.cells];
  daily.path = [route.cells[0]];
  daily.phase = 'preview';
  daily.previewStartAt = at;
  daily.previewDeadline = at + duration;
  daily.walkDeadline = at + duration + EGG_WALK_LIMIT_MS;
  daily.pausedWalkRemainingMs = null;
  daily.paused = false;
  daily.lastProgressAt = at;
  return { route, previewDeadline: daily.previewDeadline, durationMs: duration };
}

export function walkEggStep(family, cell, at) {
  if (!family?.egg) return null;
  if (rollEggDaily(family, at)) return { rolled: true };
  const expired = expireEggDaily(family, at);
  if (expired) return { phase: 'done', settled: true, points: expired.points, bestPassed: expired.bestPassed, reason: 'timeout' };
  syncEggPreview(family, at);
  const daily = family.egg.daily;
  if (!daily || daily.settled || daily.paused || daily.phase !== 'walk') return null;
  const move = directionBetween(daily.path.at(-1), cell, daily.layout);
  if (!move) return null;
  daily.path.push(cell);
  daily.lastProgressAt = at;
  if (daily.path.length <= daily.length) {
    return { phase: 'walk', walked: daily.path.length - 1, total: daily.length, move };
  }
  const correct = daily.path.every((square, index) => square === daily.route[index]);
  if (correct) {
    daily.bestPassed = daily.length;
    daily.passedLengths.push(daily.length);
    daily.cleared.push([...daily.path]);
    daily.walkDeadline = null;
    daily.pausedWalkRemainingMs = null;
    daily.phase = 'passed';
    return { phase: 'passed', bestPassed: daily.bestPassed, nextLength: daily.length + 1 };
  }
  const settled = settleEggDaily(family, at, 'first_failure');
  return { phase: 'done', settled: true, points: settled.points, bestPassed: settled.bestPassed, reason: 'first_failure' };
}

export function toggleEggPause(family, paused, at) {
  const daily = family?.egg?.daily;
  if (!daily || daily.settled || expireEggDaily(family, at)) return false;
  const wantPaused = Boolean(paused);
  if (wantPaused && !daily.paused) {
    const deadline = eggDailyTimeoutAt(daily);
    if (deadline !== null) {
      const walkStart = daily.phase === 'preview' ? Math.max(at, daily.previewDeadline ?? at) : at;
      daily.pausedWalkRemainingMs = Math.max(0, Math.min(EGG_WALK_LIMIT_MS, deadline - walkStart));
      daily.walkDeadline = null;
    }
    daily.paused = true;
    return true;
  }
  if (!wantPaused && daily.paused) {
    daily.paused = false;
    syncEggPreview(family, at);
    if (['preview', 'walk'].includes(daily.phase)) {
      const remaining = Number.isFinite(daily.pausedWalkRemainingMs) ? daily.pausedWalkRemainingMs : EGG_WALK_LIMIT_MS;
      const walkStart = daily.phase === 'preview' ? Math.max(at, daily.previewDeadline ?? at) : at;
      daily.walkDeadline = walkStart + remaining;
      daily.pausedWalkRemainingMs = null;
    }
    return true;
  }
  return true;
}

// --- Observation Session Controller (3 unseen 3-step routes x 6s preview, 0 pts) ---

export function createEggObservation(plan, options = {}) {
  const routes = plan.routes ?? [];
  const session = createSession(EGG_GAME, plan, options);
  const now = options.now ?? (() => Date.now());
  const state = options.snapshot ? structuredClone(options.snapshot) : {
    trial: 0,
    phase: 'preview',
    path: [routes[0].cells[0]],
    deadline: now() + EGG_PREVIEW_MS,
    paused: false,
    results: [],
  };
  let ended = state.phase === 'ended';

  const currentRoute = () => routes[state.trial];
  const emitTrial = (eventType, fields = {}) => {
    const route = currentRoute();
    session.emit(eventType, {
      item_id: route.id,
      pair_id: plan.pair_id ?? plan.item_id,
      presentation_order: state.trial + 1,
      trial: state.trial + 1,
      route_length: route.length,
      turns: route.turns,
      branches: route.branches,
      ...fields,
    });
  };

  if (!options.snapshot) {
    const first = currentRoute();
    emitTrial('item_presented', {
      preview_ms: EGG_PREVIEW_MS,
      hint: 'not_applicable',
      route: first.id,
    });
    emitTrial('preview_started');
  }

  function prefixCorrectFor(route, path) {
    let prefix = 0;
    for (let i = 1; i < path.length; i++) {
      if (path[i] === route.cells[i]) prefix++;
      else break;
    }
    return prefix;
  }

  function firstErrorFor(route, path) {
    for (let i = 1; i < path.length; i++) {
      if (path[i] !== route.cells[i]) return i;
    }
    return 0;
  }

  function finish(reason) {
    if (ended) return;
    ended = true;
    const activeTrial = state.phase === 'preview' || state.phase === 'walk';
    if (activeTrial && currentRoute()) {
      const route = currentRoute();
      const prefix = prefixCorrectFor(route, state.path);
      emitTrial('item_interrupted', {
        outcome: 'interrupted',
        correct_steps: prefix,
        prefix_correct: prefix,
      });
    }
    state.phase = 'ended';
    state.paused = false;
    const wholeCorrect = state.results.filter(entry => entry.wholeCorrect).length;
    session.finish(reason, {
      item_id: plan.item_id,
      pair_id: plan.pair_id ?? plan.item_id,
      presentation_order: 1,
      valid_routes: state.results.length,
      total_routes: routes.length,
      correct_steps: wholeCorrect,
      points: 0,
    });
  }

  return {
    snapshot: () => structuredClone(state),
    get phase() { return state.phase; },
    get trial() { return state.trial; },
    get route() { return currentRoute(); },
    get path() { return state.path; },
    get deadline() { return state.deadline; },
    get paused() { return state.paused; },
    get results() { return state.results; },
    setPaused(paused) {
      if (ended) return false;
      state.paused = Boolean(paused);
      return true;
    },
    hidePreview() {
      if (ended || state.phase !== 'preview' || now() < state.deadline) return false;
      const route = currentRoute();
      state.phase = 'walk';
      state.path = [route.cells[0]];
      emitTrial('preview_hidden');
      return true;
    },
    walk(cell) {
      if (ended || state.paused || state.phase !== 'walk') return null;
      const route = currentRoute();
      const move = directionBetween(state.path.at(-1), cell, route.layout ?? '5x5-open');
      if (!move) return null;
      const stepIndex = state.path.length;
      state.path.push(cell);
      const expected = route.steps[stepIndex - 1];
      const prefix = prefixCorrectFor(route, state.path);
      emitTrial('step', {
        step: stepIndex,
        expected_step: stepIndex,
        actual_step: stepIndex,
        expected,
        response: move.id,
        outcome: move.id === expected ? 'correct' : 'incorrect',
        correct_steps: prefix,
        prefix_correct: prefix,
      });
      if (state.path.length <= route.length) {
        return { phase: 'walk', walked: stepIndex, total: route.length };
      }
      const prefixFinal = prefixCorrectFor(route, state.path);
      const firstError = firstErrorFor(route, state.path);
      const wholeCorrect = prefixFinal === route.length;
      state.results.push({
        trial: state.trial + 1,
        id: route.id,
        wholeCorrect,
        prefixCorrect: prefixFinal,
        firstErrorStep: firstError,
      });
      emitTrial('trial_result', {
        outcome: wholeCorrect ? 'correct' : 'incorrect',
        correct_steps: prefixFinal,
        prefix_correct: prefixFinal,
        first_error_step: firstError,
        expected_step: firstError,
      });
      state.phase = 'trial-result';
      if (state.trial < routes.length - 1) return { phase: 'trial-result', trial: state.trial + 1 };
      finish('completed');
      return { phase: 'ended', completed: true };
    },
    nextTrial() {
      if (ended || state.phase !== 'trial-result' || state.trial >= routes.length - 1) return false;
      state.trial += 1;
      const route = currentRoute();
      state.phase = 'preview';
      state.path = [route.cells[0]];
      state.deadline = now() + EGG_PREVIEW_MS;
      state.paused = false;
      emitTrial('item_presented', {
        preview_ms: EGG_PREVIEW_MS,
        hint: 'not_applicable',
        route: route.id,
      });
      emitTrial('preview_started');
      return true;
    },
    interrupt: (reason = 'manual_exit') => finish(reason),
  };
}
