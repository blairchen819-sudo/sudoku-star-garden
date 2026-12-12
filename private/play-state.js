import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { exportPlaySave, readFamily } from '../dist/family.js';
import { loadLibrary, loadSavedPuzzle, preloadLibraries, puzzleCatalogReady } from '../dist/library.js';
import { parseSeenSignature } from '../dist/library/egg-routes.js';
import { LEVELS } from '../dist/puzzles.js';
import { puzzleForRound } from '../dist/progress.js';
import { DINO_DAILY_COMPLETE_ROUNDS, DINO_ROUND_POINTS } from '../dist/dino.js';
import {
  PARENT_CREDIT_SOURCE, setGift, setGiftActive, monthKey, weekKey, monthlyProgress, recordParentCredit, redemptionOffer,
  redeemGift, validCreditPoints,
} from '../dist/rewards.js';
import { recomputeInsectLevels, shanghaiDayEnd } from '../dist/games-common.js';
import { DETECTIVE_ROUND_MS, isTrayPlan, recomputeTrays, trayPlan } from '../dist/number-detective.js';
import { dayMs, games, id, isUtc, requireThat, shape, shanghaiDate } from './events.js';

const LEGACY_INSECT_BANK = 'insect-1';
const LEGACY_INSECT_POINTS = 10;
const TRAY_SETTLED_REASONS = ['completed', 'manual_exit', 'timeout', 'parent_pause'];
const LEGACY_DETECTIVE_ROUND_MS = 120_000;
// A device clock ahead by the settlement allowance may end a round as timed
// out just before the server deadline.
const TRAY_CLOCK_SLACK_MS = 5_000;
const traysOf = round => round?.game === 'number-detective' ? trayPlan(round) : null;
const trayRound = round => Boolean(traysOf(round));
// Points already earned when a parent paused: the saved attempts, plus a right
// comparison whose optional count was still open.
function pausedTrayBound(round) {
  const check = recomputeTrays(traysOf(round)?.attempts);
  if (!trayRound(round) || !check.valid) return -1;
  const { phase, choice } = round.snapshot ?? {};
  return check.points + ((phase === 'offer' || phase === 'numbers') && (choice === 0 || choice === 1) ? 1 : 0);
}
import { flow } from './sql-flow.js';

// Node tests need the catalogs before synchronous saves. The Edge function loads
// only the puzzle a write is checking, so a cold login does not parse every bank.
if (typeof Deno === 'undefined' &&
  (await preloadLibraries()).some(result => result.status === 'rejected')) {
  throw new Error('Cannot load play save catalogs');
}

function ensureCatalogs(snapshot) {
  const jobs = [];
  const seen = new Set();
  const add = (level, id) => {
    if (!Object.hasOwn(LEVELS, level) || puzzleCatalogReady(level, id)) return;
    const key = level + ':' + (id ?? '');
    if (seen.has(key)) return;
    seen.add(key);
    jobs.push(loadLibrary(level));
    const saved = id && loadSavedPuzzle(level, id);
    if (saved) jobs.push(saved);
  };
  for (const [level, board] of Object.entries(snapshot?.rounds ?? {})) add(level, board?.id);
  for (const [level, queued] of Object.entries(snapshot?.queuedRounds ?? {})) {
    for (const board of queued ?? []) add(level, board?.id);
  }
  return jobs.length ? Promise.all(jobs) : undefined;
}

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const roundKey = value => typeof value === 'string' && id(value.replaceAll(':', '-'));
export const onlineRoundId = value => 'ui-' + value.replaceAll(':', '-');
const parent = { pin: null, failures: 0, retryAt: 0, attempt: null };
const blank = () => readFamily(null, true);
const ledger = (rewards, key) => Object.values(rewards.months).flatMap(month => month[key]);

function project(raw, importing) {
  try {
    const family = readFamily(JSON.stringify(raw), importing && !raw?.dino);
    const snapshot = JSON.parse(exportPlaySave(family, { includeOnline: !importing })).save;
    snapshot.parent = parent;
    const rounds = snapshot.protection.rounds;
    const ids = new Set();
    for (const row of rounds) {
      const day = row.started_shanghai_date;
      if (!games.includes(row.game) || !roundKey(row.round_id) || ids.has(onlineRoundId(row.round_id)) ||
          (day !== null && !isUtc(day + 'T00:00:00.000Z')) ||
          (row.trays !== undefined && (row.game !== 'number-detective' || row.plan !== undefined ||
            !isTrayPlan(row.trays) || !Array.isArray(row.trays.attempts)))) throw new Error();
      ids.add(onlineRoundId(row.round_id));
      if (importing) row.imported_play = true;
    }
    return snapshot;
  } catch {
    requireThat(false, 'invalid_play_save');
  }
}

function appended(previous, next, key, identity) {
  const prior = new Map(ledger(previous, key).map(entry => [identity(entry), entry]));
  const incoming = new Map();
  const added = [];
  for (const entry of ledger(next, key)) {
    const id = identity(entry);
    requireThat(id && !incoming.has(id), 'duplicate_ledger_entry', 409);
    incoming.set(id, entry);
    if (!prior.has(id)) added.push(entry);
  }
  requireThat([...prior].every(([id, entry]) => equal(entry, incoming.get(id))), 'ledger_history_changed', 409);
  return added;
}

const redemptionKey = entry => entry.id || [entry.giftId, entry.at, entry.cost].join(':');

const isParentCredit = entry => entry?.source === PARENT_CREDIT_SOURCE;

// Parent credits are server-owned like quota settings: a device save that has not
// seen a credit yet keeps it, and no device can add or change one.
function keepParentCredits(prior, snapshot) {
  const incoming = new Map(ledger(snapshot.rewards, 'completions').map(entry => [entry.roundId, entry]));
  let restored = 0;
  for (const entry of ledger(prior.rewards, 'completions').filter(isParentCredit)) {
    const seen = incoming.get(entry.roundId);
    if (seen) {
      requireThat(equal(seen, entry), 'ledger_history_changed', 409);
      continue;
    }
    snapshot.rewards.months[monthKey(entry.at)] ??= { completions: [], redemptions: [] };
    snapshot.rewards.months[monthKey(entry.at)].completions.push(structuredClone(entry));
    restored++;
  }
  const priorIds = new Set(ledger(prior.rewards, 'completions').map(entry => entry.roundId));
  requireThat(ledger(snapshot.rewards, 'completions').every(entry => !isParentCredit(entry) || priorIds.has(entry.roundId)),
    'parent_credit_required', 409);
  return restored;
}

function mergeEggOntoPrior(prior, incoming) {
  const priorCompletions = new Map(ledger(prior.rewards, 'completions').map(entry => [entry.roundId, entry]));
  const priorRedemptions = new Map(ledger(prior.rewards, 'redemptions').map(entry => [redemptionKey(entry), entry]));
  const newEggCompletions = [];
  for (const entry of ledger(incoming.rewards, 'completions')) {
    if (entry.source !== 'egg-delivery') {
      if (!equal(priorCompletions.get(entry.roundId), entry)) return null;
      continue;
    }
    if (priorCompletions.has(entry.roundId)) {
      requireThat(equal(priorCompletions.get(entry.roundId), entry), 'ledger_history_changed', 409);
    } else {
      newEggCompletions.push(entry);
    }
  }
  for (const entry of ledger(incoming.rewards, 'redemptions')) {
    if (!equal(priorRedemptions.get(redemptionKey(entry)), entry)) return null;
  }
  const priorRounds = new Map(prior.protection.rounds.map(row => [row.round_id, row]));
  // Egg-only rebase keeps the server's newer non-egg progress. A stale device
  // board or tray snapshot must not block today's egg settlement.
  for (const [level, board] of Object.entries(incoming.rounds ?? {})) {
    if (!board) continue;
    const priorBoard = prior.rounds?.[level];
    if (priorBoard?.id === board.id) continue;
    if (!priorRounds.has(board.id)) {
      const clues = puzzleForRound(level, board)?.clues;
      const untouched = clues && !board.completed && board.marks.every(mark => !mark) &&
        board.values.every((value, idx) => !value || (value === clues[idx] && Boolean(clues[idx])));
      if (!untouched) return null;
    }
  }
  for (const [key, draw] of Object.entries(incoming.dino?.album?.draws ?? {})) {
    if (!equal(prior.dino?.album?.draws?.[key], draw)) return null;
  }
  if (incoming.dino?.run) {
    const sameRun = equal(incoming.dino.run, prior.dino?.run);
    const finishedOnPrior = Boolean(priorRounds.get(incoming.dino.run.id)?.end_reason);
    if (!sameRun && !finishedOnPrior) return null;
  }
  for (const row of incoming.protection.rounds) {
    if (row.game === 'egg-delivery') continue;
    const prev = priorRounds.get(row.round_id);
    if (!prev) return null;
    if (row.end_reason && prev.end_reason && prev.end_reason !== row.end_reason) return null;
    // Stale open-round snapshots from the offline device are ignored; prior wins.
  }

  const incomingEggRounds = incoming.protection.rounds.filter(row => row.game === 'egg-delivery' && row.mode !== 'observation');
  const settledId = incoming.egg?.last?.roundId ?? null;
  const snapSettled = settledId ? incomingEggRounds.find(row => row.round_id === settledId && row.end_reason) : null;
  const prevSettled = settledId ? priorRounds.get(settledId) : null;
  if (snapSettled && prevSettled?.end_reason) {
    requireThat(prevSettled.end_reason === snapSettled.end_reason &&
      equal(prevSettled.summary, snapSettled.summary), 'round_already_ended', 409);
  }
  const hasNewSettlement = Boolean(snapSettled && !prevSettled?.end_reason);
  // Zero-point replay after a parent reset ends a new round while egg.last stays on the first award.
  const replaySettled = incomingEggRounds.find(row => row.end_reason && !priorRounds.get(row.round_id)?.end_reason &&
    row.summary?.replay && row.summary?.points === 0 &&
    incoming.egg?.last?.day === row.started_shanghai_date);
  const hasReplaySettlement = Boolean(replaySettled);
  const activeId = incoming.egg?.daily && !incoming.egg.daily.settled ? incoming.egg.daily.roundId : null;
  const snapActive = activeId ? incomingEggRounds.find(row => row.round_id === activeId && !row.end_reason) : null;
  const prevActive = activeId ? priorRounds.get(activeId) : null;
  const hasNewActive = Boolean(snapActive && !prevActive?.end_reason &&
    (!prior.egg?.daily || (prior.egg.daily.roundId === activeId && !prior.egg.daily.settled &&
      !equal(prior.egg.daily, incoming.egg.daily))));
  if (!hasNewSettlement && !hasNewActive && !hasReplaySettlement) return null;
  if (newEggCompletions.length > 1 ||
      (newEggCompletions.length === 1 && (!hasNewSettlement || newEggCompletions[0].roundId !== settledId))) {
    return null;
  }
  for (const row of incomingEggRounds) {
    if ((hasNewSettlement && row.round_id === settledId) || (hasNewActive && row.round_id === activeId) ||
        (hasReplaySettlement && row.round_id === replaySettled.round_id)) continue;
    const prev = priorRounds.get(row.round_id);
    if (!prev || (row.end_reason && prev.end_reason !== row.end_reason)) return null;
  }

  const merged = structuredClone(prior);
  merged.egg ??= structuredClone(incoming.egg);
  merged.egg.taught = Boolean(prior.egg?.taught || incoming.egg?.taught);
  merged.egg.seen ??= {};
  for (const [len, list] of Object.entries(incoming.egg?.seen ?? {})) {
    merged.egg.seen[len] = [...new Set([...(merged.egg.seen[len] ?? []), ...list])];
  }
  const upsertRound = nextRow => {
    const idx = merged.protection.rounds.findIndex(row => row.round_id === nextRow.round_id);
    if (idx >= 0) merged.protection.rounds[idx] = structuredClone(nextRow);
    else merged.protection.rounds.push(structuredClone(nextRow));
  };
  if (hasNewSettlement) {
    upsertRound(snapSettled);
    if (merged.egg.daily?.roundId === settledId) {
      merged.egg.daily = incoming.egg.daily?.roundId === settledId ? structuredClone(incoming.egg.daily) : null;
    }
    requireThat(merged.egg.last?.day !== incoming.egg.last.day || merged.egg.last?.roundId === settledId, 'daily_limit', 409);
    if (!merged.egg.last || incoming.egg.last.day > merged.egg.last.day) {
      merged.egg.last = structuredClone(incoming.egg.last);
    }
    if (newEggCompletions.length === 1) {
      const entry = structuredClone(newEggCompletions[0]);
      const month = monthKey(entry.at);
      merged.rewards.months[month] ??= { completions: [], redemptions: [] };
      merged.rewards.months[month].completions.push(entry);
    }
  }
  if (hasReplaySettlement) {
    upsertRound(replaySettled);
    // Replay leaves egg.last on the first award; drop settled daily so v24 can still read the save.
    merged.egg.daily = null;
  }
  if (hasNewActive) {
    upsertRound(snapActive);
    merged.egg.daily = structuredClone(incoming.egg.daily);
  }
  return {
    snapshot: merged,
    settledLast: hasNewSettlement ? structuredClone(incoming.egg.last) : null,
  };
}

export function playState({ get, run, clock, limits, profileFor, setLimit, commitSudoku }) {
  function rowFor(profile) {
    return get('SELECT revision, snapshot, import_hash FROM play_state WHERE profile_id = ?', profile);
  }
  const read = flow(function* (profile) {
    const row = yield rowFor(profile);
    const snapshot = row ? JSON.parse(row.snapshot) : blank();
    const quota = yield limits(profile);
    snapshot.protection.settings = Object.fromEntries(Object.entries(quota.games).map(([game, state]) =>
      [game, { dailyLimit: state.daily_limit, paused: state.paused }]));
    return { revision: row?.revision ?? 0, snapshot };
  });

  const write = flow(function* (profile, body, session) {
    shape(body, {
      operation_id: id, revision: value => Number.isSafeInteger(value) && value >= 0,
      snapshot: value => Boolean(value && typeof value === 'object'),
    });
    requireThat(Object.keys(body).length === 3);
    let snapshot = project(body.snapshot, false);
    const signature = hash(body);
    const receipt = yield get('SELECT request_hash, revision FROM play_operations WHERE profile_id = ? AND operation_id = ?',
      profile, body.operation_id);
    if (receipt) {
      requireThat(receipt.request_hash === signature, 'operation_conflict', 409);
      // A retried credit-only rebase reports it again, so queued saves continue from this revision.
      const base = receipt.revision - 2;
      const credits = base > body.revision && (yield onlyCreditsSince(profile, body.revision, base)) ? base - body.revision : 0;
      return { revision: receipt.revision, duplicate: true, ...(credits ? { credits } : {}) };
    }
    const row = yield rowFor(profile);
    const revision = row?.revision ?? 0;
    const prior = row ? JSON.parse(row.snapshot) : blank();
    snapshot.protection.settings = prior.protection.settings;
    yield ensureCatalogs(snapshot);
    // A device that has not read a credit gets a revision gap, so it reloads the save.
    const restoredCredits = keepParentCredits(prior, snapshot);
    let rebasedEggLast = null;
    let mergedOntoPrior = false;
    if (body.revision !== revision) {
      if (equal(prior, snapshot)) {
        yield run('INSERT INTO play_operations VALUES (?, ?, ?, ?)', profile, body.operation_id, signature, revision);
        return { revision, duplicate: true };
      }
      requireThat(body.revision < revision, 'save_conflict', 409);
      // Full replace only when the gap is pure parent credits. Device credit-rebases in
      // between must merge, or a later stale tab would wipe the earlier device's write.
      if (!(yield onlyParentCreditsSince(profile, body.revision, revision))) {
        const merged = mergeOfflineOntoPrior(prior, snapshot);
        requireThat(merged, 'save_conflict', 409);
        snapshot = merged.snapshot;
        rebasedEggLast = merged.settledLast;
        mergedOntoPrior = true;
      }
    }
    requireThat(equal(prior.rewards.gifts, snapshot.rewards.gifts) &&
      equal(prior.dino.settings, snapshot.dino.settings), 'parent_settings_required', 403);

    const priorRounds = new Map(prior.protection.rounds.map(round => [round.round_id, round]));
    const nextRounds = new Map(snapshot.protection.rounds.map(round => [round.round_id, round]));
    for (const round of nextRounds.values()) {
      const prev = priorRounds.get(round.round_id);
      let trusted = yield get('SELECT * FROM play_rounds WHERE profile_id = ? AND round_id = ?', profile, onlineRoundId(round.round_id));
      if (!trusted && !prev && round.game === 'sudoku' && commitSudoku) {
        trusted = yield commitSudoku(session, round, prior, snapshot);
      }
      requireThat(trusted?.game === round.game && Boolean(trusted.imported) === Boolean(round.imported_play),
        'unreserved_play_round', 409);
      requireThat(!prev?.end_reason || prev.end_reason === round.end_reason, 'round_already_ended', 409);
      round.started_shanghai_date = trusted.day;
      if (trusted.started_at_utc) round.started_at = Date.parse(trusted.started_at_utc);
      if (trusted.deadline_utc) round.deadline = Date.parse(trusted.deadline_utc);
      // While paused, the level record saved before the pause bounds the settlement.
      if (round.game === 'insect-light' && round.mode !== 'observation' &&
        !equal(round.plan?.levels ?? [], prev?.plan?.levels ?? [])) {
        requireThat(!(yield limits(profile)).games['insect-light'].paused, 'game_paused', 409);
      }
      // Tray attempts only grow, on the bank the round started with.
      if (prev && (trayRound(prev) || trayRound(round))) {
        const before = traysOf(prev)?.attempts;
        const after = traysOf(round)?.attempts;
        requireThat(trayRound(prev) && trayRound(round) && Boolean(prev.trays) === Boolean(round.trays) &&
          Array.isArray(before) && Array.isArray(after) &&
          after.length >= before.length && before.every((attempt, index) => equal(attempt, after[index])),
        'round_history_changed', 409);
      }
      // While paused, a tray round cannot earn more than it had saved before.
      if (trayRound(round) && !prev?.end_reason && !equal(round, prev) &&
        (yield limits(profile)).games['number-detective'].paused) {
        requireThat(pausedTrayBound(round) <= Math.max(0, pausedTrayBound(prev)), 'game_paused', 409);
      }
    }
    requireThat([...priorRounds.keys()].every(id => nextRounds.has(id)), 'round_history_changed', 409);
    if (snapshot.dino.run) requireThat(nextRounds.get(snapshot.dino.run.id)?.game === 'dino-ten', 'unreserved_play_round', 409);

    const priorEgg = prior.egg ?? null;
    const nextEgg = snapshot.egg ?? null;
    if (priorEgg) {
      requireThat(nextEgg && (!priorEgg.taught || nextEgg.taught), 'round_history_changed', 409);
      for (const [len, list] of Object.entries(priorEgg.seen ?? {})) {
        const nextSet = new Set(nextEgg.seen?.[len] ?? []);
        requireThat(list.every(sig => nextSet.has(sig)), 'round_history_changed', 409);
      }
      if (priorEgg.last) {
        requireThat(nextEgg.last && nextEgg.last.day >= priorEgg.last.day, 'ledger_history_changed', 409);
        if (nextEgg.last.day === priorEgg.last.day) {
          requireThat(equal(priorEgg.last, nextEgg.last), 'ledger_history_changed', 409);
        }
      }
      if (priorEgg.daily && nextEgg.daily && priorEgg.daily.roundId === nextEgg.daily.roundId) {
        requireThat(nextEgg.daily.day === priorEgg.daily.day &&
          nextEgg.daily.bestPassed >= priorEgg.daily.bestPassed &&
          (priorEgg.daily.presented ?? []).every((sig, idx) => nextEgg.daily.presented?.[idx] === sig) &&
          (priorEgg.daily.cleared ?? []).every((walk, idx) => equal(walk, nextEgg.daily.cleared?.[idx])) &&
          (!priorEgg.daily.settled || (nextEgg.daily.settled && nextEgg.daily.outcomePoints === priorEgg.daily.outcomePoints)),
        'round_history_changed', 409);
      }
    }
    const checkedLast = rebasedEggLast ?? (nextEgg?.last && !equal(priorEgg?.last, nextEgg.last) ? nextEgg.last : null);
    if (checkedLast) {
      const lastRound = nextRounds.get(checkedLast.roundId);
      const count = checkedLast.bestPassed === 0 ? 0 : checkedLast.bestPassed - 2;
      requireThat(lastRound?.game === 'egg-delivery' && lastRound.mode !== 'observation' &&
        lastRound.started_shanghai_date === checkedLast.day &&
        Array.isArray(checkedLast.presented) && checkedLast.presented.length >= count && checkedLast.presented.length <= count + 1 &&
        Array.isArray(checkedLast.cleared) && checkedLast.cleared.length === count &&
        checkedLast.cleared.every((walk, idx) => equal(walk, parseSeenSignature(checkedLast.presented?.[idx])?.cells)),
      'invalid_settlement', 409);
      const priorDaily = priorEgg?.daily?.roundId === checkedLast.roundId ? priorEgg.daily.presented ?? [] : [];
      checkedLast.presented.forEach((sig, index) => {
        const key = String(index + 3);
        requireThat(nextEgg.seen?.[key]?.includes(sig) &&
          (!priorEgg?.seen?.[key]?.includes(sig) || priorDaily[index] === sig), 'invalid_settlement', 409);
      });
      if (priorEgg?.daily?.roundId === checkedLast.roundId) {
        requireThat(priorDaily.every((sig, idx) => checkedLast.presented[idx] === sig) &&
          (priorEgg.daily.cleared ?? []).every((walk, idx) => equal(walk, checkedLast.cleared[idx])),
        'round_history_changed', 409);
      }
    }
    if (nextEgg?.daily && !nextEgg.daily.settled) {
      const dailyRound = nextRounds.get(nextEgg.daily.roundId);
      requireThat(dailyRound?.game === 'egg-delivery' && dailyRound.mode !== 'observation' &&
        !dailyRound.imported_play && dailyRound.started_shanghai_date === nextEgg.daily.day, 'unreserved_play_round', 409);
      const priorDaily = priorEgg?.daily?.roundId === nextEgg.daily.roundId ? priorEgg.daily.presented ?? [] : [];
      nextEgg.daily.presented.forEach((sig, index) => {
        const key = String(index + 3);
        requireThat(nextEgg.seen?.[key]?.includes(sig) &&
          (!priorEgg?.seen?.[key]?.includes(sig) || priorDaily[index] === sig), 'invalid_settlement', 409);
      });
      const clearedCount = nextEgg.daily.bestPassed === 0 ? 0 : nextEgg.daily.bestPassed - 2;
      requireThat(Array.isArray(nextEgg.daily.cleared) && nextEgg.daily.cleared.length === clearedCount &&
        nextEgg.daily.cleared.every((walk, idx) => equal(walk, parseSeenSignature(nextEgg.daily.presented[idx])?.cells)),
      'invalid_settlement', 409);
    }

    const earned = appended(prior.rewards, snapshot.rewards, 'completions', entry => entry.roundId);
    const spent = appended(prior.rewards, snapshot.rewards, 'redemptions', redemptionKey);
    const beforeAlbum = prior.dino.album;
    const afterAlbum = snapshot.dino.album;
    const newDraws = Object.entries(afterAlbum.draws).filter(([key]) => !Object.hasOwn(beforeAlbum.draws, key));
    requireThat(Object.entries(beforeAlbum.draws).every(([key, draw]) => equal(afterAlbum.draws[key], draw)),
      'album_history_changed', 409);
    const counted = { ...beforeAlbum.counts };
    for (const [key, draw] of newDraws) {
      const round = nextRounds.get(key);
      const last = snapshot.dino.last;
      requireThat(round?.game === 'dino-ten' && round.end_reason === 'completed' && !priorRounds.get(key)?.end_reason &&
        last?.id === key && last.completed === 10 && last.reason === 'completed' && equal(last.draw, draw) &&
        earned.some(entry => entry.roundId === key), 'invalid_dino_draw', 409);
      const accepted = clock();
      const quota = yield limits(profile);
      requireThat(!quota.games['dino-ten'].paused && (!round.deadline || accepted <= round.deadline), 'settlement_expired', 409);
      const day = shanghaiDate(new Date(accepted).toISOString());
      const resetAt = quota.shanghai_date === day && quota.games['dino-ten'].reset_at
        ? Date.parse(quota.games['dino-ten'].reset_at) : -Infinity;
      const completedToday = prior.protection.rounds.filter(row => row.game === 'dino-ten' &&
        row.end_reason === 'completed' && row.started_shanghai_date === day && (row.started_at ?? -Infinity) >= resetAt).length;
      requireThat(completedToday < DINO_DAILY_COMPLETE_ROUNDS, 'daily_limit', 409);
      counted[draw.id] = (counted[draw.id] ?? 0) + 1;
      requireThat(draw.count === counted[draw.id] && draw.first === (draw.count === 1), 'invalid_dino_draw', 409);
    }
    requireThat(equal(afterAlbum.counts, counted), 'album_history_changed', 409);
    let sudokuPoints = 0;
    // One scored insect challenge per day, also across rounds sent together after a reset.
    const scoredInsectDays = new Set();
    const settledEggDays = new Set([
      ...prior.protection.rounds
        .filter(row => row.game === 'egg-delivery' && row.mode !== 'observation' &&
          row.end_reason === 'completed' && row.started_shanghai_date)
        .map(row => row.started_shanghai_date),
      ...ledger(prior.rewards, 'completions')
        .filter(entry => entry.source === 'egg-delivery')
        .map(entry => shanghaiDate(new Date(entry.at).toISOString())),
    ]);
    for (const entry of earned) {
      const round = nextRounds.get(entry.roundId);
      const { game } = round ?? {};
      const trays = trayRound(round);
      if (game === 'insect-light' || trays) {
        requireThat(TRAY_SETTLED_REASONS.includes(round?.end_reason), 'round_not_completed', 409);
      } else {
        requireThat(round?.end_reason === 'completed', 'round_not_completed', 409);
      }
      const acceptance = clock();
      const quota = yield limits(profile);
      if (game === 'egg-delivery') {
        const legacyEgg = priorRounds.has(entry.roundId) && round.plan?.bank_version === 'egg-1';
        if (legacyEgg) {
          requireThat(!quota.games[game].paused, 'game_paused', 409);
          requireThat(monthKey(entry.at) === monthKey(acceptance) && entry.at <= acceptance + 5000 &&
            (!round.deadline || acceptance <= round.deadline), 'settlement_expired', 409);
          requireThat(entry.source === game && entry.points === 10 && round.summary?.points === 10, 'invalid_settlement', 409);
        } else {
          const trusted = yield get('SELECT * FROM play_rounds WHERE profile_id = ? AND round_id = ?', profile, onlineRoundId(entry.roundId));
          const acceptanceDay = shanghaiDate(new Date(acceptance).toISOString());
          // A challenge settled offline is booked on its trusted start day when
          // the device returns within the offline queue window.
          const late = Boolean(trusted) && acceptanceDay > trusted.day;
          if (!late) requireThat(!quota.games[game].paused, 'game_paused', 409);
          requireThat(trusted && !round.imported_play && round.mode !== 'observation' &&
            !priorRounds.get(entry.roundId)?.end_reason, 'invalid_settlement', 409);
          requireThat(entry.at <= acceptance + 5000 &&
            (!trusted.started_at_utc || entry.at >= Date.parse(trusted.started_at_utc) - 1000) &&
            shanghaiDate(new Date(entry.at).toISOString()) === trusted.day &&
            acceptance < Date.parse(trusted.day + 'T00:00:00+08:00') + 8 * dayMs, 'settlement_expired', 409);
          const eggLast = rebasedEggLast?.roundId === entry.roundId ? rebasedEggLast : snapshot.egg?.last;
          const best = eggLast?.bestPassed;
          requireThat(entry.source === game && eggLast?.roundId === entry.roundId && eggLast.day === trusted.day &&
            Number.isInteger(best) && best >= 3 && entry.points === best && eggLast.points === best &&
            round.summary?.points === best && round.summary?.bestPassed === best &&
            Array.isArray(eggLast.passedLengths) && eggLast.passedLengths.length === best - 2 &&
            eggLast.passedLengths.every((len, idx) => len === idx + 3), 'invalid_settlement', 409);
          // Each passed level is bound to a route first shown in this challenge
          // and its recorded full cell walk.
          const presented = eggLast.presented;
          const cleared = eggLast.cleared;
          requireThat(Array.isArray(presented) && presented.length >= best - 2 && presented.length <= best - 1 &&
            Array.isArray(cleared) && cleared.length === best - 2, 'invalid_settlement', 409);
          const priorDaily = priorEgg?.daily?.roundId === entry.roundId ? priorEgg.daily.presented ?? [] : [];
          presented.forEach((sig, index) => {
            const key = String(index + 3);
            requireThat(snapshot.egg.seen?.[key]?.includes(sig) &&
              (!priorEgg?.seen?.[key]?.includes(sig) || priorDaily[index] === sig), 'invalid_settlement', 409);
            if (index < cleared.length) {
              requireThat(equal(cleared[index], parseSeenSignature(sig)?.cells), 'invalid_settlement', 409);
            }
          });
          if (priorEgg?.daily?.roundId === entry.roundId) {
            requireThat(priorDaily.every((sig, idx) => presented[idx] === sig) &&
              (priorEgg.daily.cleared ?? []).every((walk, idx) => equal(walk, cleared[idx])),
              'round_history_changed', 409);
          }
          requireThat(!settledEggDays.has(trusted.day), 'daily_limit', 409);
          settledEggDays.add(trusted.day);
        }
        continue;
      }
      if (trays && (round.end_reason === 'timeout' || round.end_reason === 'parent_pause')) {
        if (round.end_reason === 'parent_pause') {
          requireThat(pausedTrayBound(priorRounds.get(entry.roundId)) >= entry.points, 'game_paused', 409);
        }
      } else if (game === 'insect-light' && (round.end_reason === 'timeout' || round.end_reason === 'parent_pause')) {
        if (round.end_reason === 'parent_pause') {
          const before = priorRounds.get(entry.roundId)?.plan;
          const verified = recomputeInsectLevels(before?.levels);
          requireThat(verified.valid && verified.passed >= entry.points, 'game_paused', 409);
        }
      } else {
        requireThat(!quota.games[game].paused, 'game_paused', 409);
      }
      // The previous server set the deadline from the client duration; this
      // one always uses the Shanghai day end. Only rounds it reserved, or
      // rounds a parent imported, keep the previous completion rules.
      const legacyInsect = game === 'insect-light' && round.plan?.bank_version === LEGACY_INSECT_BANK &&
        (Boolean(round.imported_play) || (Number.isFinite(round.started_at) && Number.isFinite(round.deadline) &&
          round.deadline !== shanghaiDayEnd(round.started_at)));
      if (trays) {
        // A tray round may continue past midnight until its deadline, and a
        // device that was offline settles it within the offline queue window.
        requireThat(entry.at <= acceptance + 5000 && Number.isFinite(round.started_at) && Number.isFinite(round.deadline) &&
          entry.at >= round.started_at - 1000 && entry.at < round.deadline &&
          (round.end_reason !== 'timeout' || acceptance >= round.deadline - TRAY_CLOCK_SLACK_MS) &&
          acceptance < round.deadline + 8 * dayMs, 'settlement_expired', 409);
      } else if (game === 'insect-light' && !legacyInsect) {
        const settledDay = shanghaiDate(new Date(entry.at).toISOString());
        requireThat(settledDay === round.started_shanghai_date && entry.at <= acceptance + 5000 &&
          (!round.started_at || entry.at >= round.started_at) &&
          (round.end_reason !== 'timeout' || !round.deadline || acceptance >= round.deadline),
        'settlement_expired', 409);
      } else {
        requireThat(monthKey(entry.at) === monthKey(acceptance) && entry.at <= acceptance + 5000 &&
          (!round.deadline || acceptance <= round.deadline), 'settlement_expired', 409);
      }
      if (game === 'sudoku') {
        const level = Object.keys(LEVELS).find(key => snapshot.rounds[key]?.id === entry.roundId);
        const board = snapshot.rounds[level];
        requireThat(board && entry.source === 'sudoku', 'invalid_settlement', 409);
        const solution = puzzleForRound(level, board)?.solution;
        requireThat(solution?.every((value, index) => value === board.values[index]) &&
          board.award === entry.points && board.award === LEVELS[level].points - (level === 'warmup' ? board.hints * 3 : 0),
        'invalid_settlement', 409);
        sudokuPoints += entry.points;
      } else if (game === 'dino-ten') {
        const last = snapshot.dino.last;
        // A settlement is one whole normal round ended in this write: ten cleared
        // questions, its own new card draw and a single fixed-amount entry.
        requireThat(entry.source === 'dino' && last?.id === entry.roundId && last.reason === 'completed' &&
          last.issued === 10 && last.completed === 10 && last.variant !== 'observation' &&
          !priorRounds.get(entry.roundId)?.end_reason && newDraws.some(([key]) => key === entry.roundId) &&
          last.score === entry.points && entry.points === DINO_ROUND_POINTS &&
          last.base + last.bonus === entry.points && last.credited === true, 'invalid_settlement', 409);
      } else if (trays) {
        // Points follow only from the recorded attempts of a round this server
        // reserved for tray play, and every attempt needs a minimum time.
        const check = recomputeTrays(traysOf(round).attempts);
        const earliest = round.started_at + check.minDurationMs;
        requireThat(entry.source === game && round.mode !== 'observation' && !round.imported_play &&
          !priorRounds.get(entry.roundId)?.end_reason && round.deadline - round.started_at === DETECTIVE_ROUND_MS &&
          check.valid && check.points >= 1 && (round.end_reason !== 'completed' || check.completed) &&
          round.summary?.points === check.points && entry.points === check.points &&
          acceptance >= earliest && entry.at + 5000 >= earliest && earliest <= round.deadline,
        'invalid_settlement', 409);
      } else if (game === 'insect-light') {
        const startedAt = round.started_at;
        const fresh = entry.source === 'insect-light' && round.mode !== 'observation' &&
          !priorRounds.get(entry.roundId)?.end_reason;
        const firstToday = fresh &&
          !prior.protection.rounds.some(row => row.game === 'insect-light' && row.round_id !== entry.roundId &&
            row.mode !== 'observation' && row.started_shanghai_date === round.started_shanghai_date &&
            (row.summary?.points ?? 0) > 0);
        if (legacyInsect) {
          // The previous server allowed several completed rounds a day.
          requireThat(fresh && round.end_reason === 'completed' && entry.points === LEGACY_INSECT_POINTS &&
            round.summary?.points === LEGACY_INSECT_POINTS, 'invalid_settlement', 409);
        } else {
          const check = recomputeInsectLevels(round.plan?.levels, round.item_ids ?? []);
          // The recorded levels must fit between the server start and the deadline.
          const earliest = Number.isFinite(startedAt) ? startedAt + check.minDurationMs : -Infinity;
          requireThat(firstToday && check.valid && check.passed >= 1 && round.plan?.passed === check.passed &&
            round.summary?.points === check.passed && entry.points === check.passed &&
            acceptance >= earliest && entry.at + 5000 >= earliest &&
            (!Number.isFinite(round.deadline) || earliest <= round.deadline),
          'invalid_settlement', 409);
          requireThat(!scoredInsectDays.has(round.started_shanghai_date), 'invalid_settlement', 409);
          scoredInsectDays.add(round.started_shanghai_date);
        }
      } else {
        // Only a question round reserved by the previous client (two minutes),
        // or imported in flight on the old bank, keeps the fixed 10 points.
        requireThat(entry.source === game && entry.points === 10 && round.summary?.points === 10 &&
          (game !== 'number-detective' || (round.mode !== 'observation' && !priorRounds.get(entry.roundId)?.end_reason &&
            (round.imported_play
              ? priorRounds.get(entry.roundId)?.plan?.bank_version === 'detective-1'
              : round.deadline - round.started_at === LEGACY_DETECTIVE_ROUND_MS))),
        'invalid_settlement', 409);
      }
    }
    requireThat(snapshot.score === prior.score + sudokuPoints, 'invalid_score', 409);
    const rewards = structuredClone(snapshot.rewards);
    const additions = new Set(spent.map(redemptionKey));
    for (const record of Object.values(rewards.months)) record.redemptions = record.redemptions.filter(entry => !additions.has(redemptionKey(entry)));
    for (const entry of spent.sort((a, b) => a.at - b.at)) {
      const now = clock();
      const progress = monthlyProgress(rewards, entry.at);
      const gift = rewards.gifts[entry.giftId - 1];
      requireThat(gift && entry.id && gift.cost === entry.cost && gift.name === entry.name &&
        monthKey(now) === progress.month && weekKey(now) === progress.week && entry.at <= now + 5000 &&
        !redeemGift(rewards, redemptionOffer(progress, gift), entry.at, entry.id), 'redemption_rejected', 409);
    }
    const creditRebase = Boolean(restoredCredits && !mergedOntoPrior);
    const next = revision + (creditRebase ? 2 : 1);
    yield run(`INSERT INTO play_state VALUES (?, ?, ?, NULL) ON CONFLICT(profile_id) DO UPDATE
      SET revision = excluded.revision, snapshot = excluded.snapshot`, profile, next, JSON.stringify(snapshot));
    yield run('INSERT INTO play_operations VALUES (?, ?, ?, ?)', profile, body.operation_id, signature, next);
    // Old tabs that keep a stale revision after a credit rebase can still walk
    // forward: each credit-only write records the jump for onlyCreditsSince.
    if (creditRebase) {
      yield run('INSERT INTO play_credit_rebases VALUES (?, ?, ?)', profile, next, body.revision);
    }
    // Report restored credits even on merge rebases so unrefreshed tabs advance.
    return { revision: next, duplicate: false, ...(restoredCredits ? { credits: restoredCredits } : {}) };
  });

  // Pure parent credits only — used to decide a full-snapshot replace.
  const onlyParentCreditsSince = flow(function* (profile, base, current) {
    let at = current;
    while (at > base) {
      const credit = yield get('SELECT revision_before FROM parent_credits WHERE profile_id = ? AND revision_after = ?', profile, at);
      if (!credit) return false;
      at = credit.revision_before;
    }
    return at === base;
  });

  // Receipt retries still walk credit-only rebases so old tabs learn the jump size.
  const onlyCreditsSince = flow(function* (profile, base, current) {
    let at = current;
    while (at > base) {
      const credit = yield get('SELECT revision_before FROM parent_credits WHERE profile_id = ? AND revision_after = ?', profile, at);
      if (credit) { at = credit.revision_before; continue; }
      const rebase = yield get('SELECT revision_before FROM play_credit_rebases WHERE profile_id = ? AND revision_after = ?', profile, at);
      if (!rebase) return false;
      at = rebase.revision_before;
    }
    return at === base;
  });

  function boardProgress(board) {
    if (!board) return -1;
    const filled = (board.values ?? []).filter(Boolean).length;
    const marks = (board.marks ?? []).filter(mark => mark).length;
    return filled * 1000 + marks + (board.completed ? 1_000_000 : 0);
  }

  function boardBehind(older, newer) {
    if (!older) return true;
    if (!newer || older.id !== newer.id) return false;
    if (!(older.values ?? []).every((value, index) => !value || value === newer.values[index])) return false;
    // Pencil marks on empty cells must not be dropped by a "fast-forward".
    return (older.marks ?? []).every((mark, index) => !mark || newer.values?.[index] || mark === newer.marks?.[index]);
  }

  function mergeSudokuBoards(priorBoard, incomingBoard) {
    if (!incomingBoard) return priorBoard ? structuredClone(priorBoard) : null;
    if (!priorBoard) return structuredClone(incomingBoard);
    if (priorBoard.id !== incomingBoard.id) {
      return structuredClone(boardProgress(incomingBoard) > boardProgress(priorBoard) ? incomingBoard : priorBoard);
    }
    if (equal(priorBoard, incomingBoard)) return structuredClone(priorBoard);
    // Fast-forward only; concurrent fills on the same puzzle still conflict.
    if (boardBehind(priorBoard, incomingBoard)) return structuredClone(incomingBoard);
    if (boardBehind(incomingBoard, priorBoard)) return structuredClone(priorBoard);
    return null;
  }

  function queueBoardIds(snapshot, level) {
    const ids = new Set();
    const active = snapshot.rounds?.[level];
    if (active?.id) ids.add(active.id);
    for (const board of snapshot.queuedRounds?.[level] ?? []) {
      if (board?.id) ids.add(board.id);
    }
    return ids;
  }

  function appendQueuedBoard(target, level, board) {
    if (!board?.id) return false;
    const known = queueBoardIds(target, level);
    if (known.has(board.id)) return false;
    target.queuedRounds ??= {};
    (target.queuedRounds[level] ??= []).push(structuredClone(board));
    return true;
  }

  // Trusted reservation clocks are rewritten on every account write; drafts may
  // still carry the client's local started_at (often 1ms off the saved row).
  function sudokuOpenWithoutTrustedClocks(row) {
    const { started_at, started_shanghai_date, deadline, ...rest } = row;
    return rest;
  }

  // Merge additive offline progress onto the newer server save: egg, insect-style
  // completions already validated later, and sudoku boards from either device.
  function mergeOfflineOntoPrior(prior, incoming) {
    const eggMerged = mergeEggOntoPrior(prior, incoming);
    if (eggMerged) {
      const withBoards = eggMerged.snapshot;
      // Egg rebase keeps the server's boards; stale incoming boards are ignored.
      withBoards.clockFloor = Math.max(prior.clockFloor ?? 0, incoming.clockFloor ?? 0);
      withBoards.wallFloor = Math.max(prior.wallFloor ?? 0, incoming.wallFloor ?? 0);
      return { snapshot: withBoards, settledLast: eggMerged.settledLast };
    }
    // Additive offline play (insect / detective / sudoku fills): keep prior progress and
    // fold in new completions, ended rounds, and board digits. Settlement rules still run.
    const priorCompletions = new Map(ledger(prior.rewards, 'completions').map(entry => [entry.roundId, entry]));
    const added = [];
    for (const entry of ledger(incoming.rewards, 'completions')) {
      const seen = priorCompletions.get(entry.roundId);
      if (seen) {
        if (!equal(seen, entry)) return null;
      } else if (entry.source === PARENT_CREDIT_SOURCE) {
        return null;
      } else {
        added.push(entry);
      }
    }
    for (const [id, entry] of priorCompletions) {
      const match = ledger(incoming.rewards, 'completions').find(item => item.roundId === id);
      // Missing prior earnings stay on the server snapshot; only conflicting copies fail.
      if (match && !equal(match, entry)) return null;
    }
    for (const entry of ledger(prior.rewards, 'redemptions')) {
      const match = ledger(incoming.rewards, 'redemptions').find(item => redemptionKey(item) === redemptionKey(entry));
      if (match && !equal(match, entry)) return null;
    }
    const newRedemptions = ledger(incoming.rewards, 'redemptions').filter(entry =>
      !ledger(prior.rewards, 'redemptions').some(item => redemptionKey(item) === redemptionKey(entry)));
    const priorRounds = new Map(prior.protection.rounds.map(row => [row.round_id, row]));
    const incomingRounds = new Map(incoming.protection.rounds.map(row => [row.round_id, row]));
    for (const [id, prev] of priorRounds) {
      const row = incomingRounds.get(id);
      if (!row) continue; // Keep server-only rounds the offline device has not read yet.
      if (prev.end_reason && row.end_reason && prev.end_reason !== row.end_reason) return null;
      if (prev.end_reason && !row.end_reason) return null;
    }
    const clockFloor = Math.max(prior.clockFloor ?? 0, incoming.clockFloor ?? 0);
    const wallFloor = Math.max(prior.wallFloor ?? 0, incoming.wallFloor ?? 0);
    const boardChanges = {};
    const queuedAdds = {};
    let boardActivity = false;
    for (const [level, board] of Object.entries(incoming.rounds ?? {})) {
      if (!board) continue;
      const priorBoard = prior.rounds?.[level];
      if (!priorBoard) {
        boardChanges[level] = structuredClone(board);
        boardActivity = true;
        continue;
      }
      if (priorBoard.id === board.id) {
        const nextBoard = mergeSudokuBoards(priorBoard, board);
        if (nextBoard === null) return null;
        if (!equal(nextBoard, priorBoard)) {
          boardChanges[level] = nextBoard;
          boardActivity = true;
        }
        continue;
      }
      // Different puzzles on the same tier: keep both (higher progress stays active).
      boardActivity = true;
      const preferIncoming = boardProgress(board) > boardProgress(priorBoard);
      const active = structuredClone(preferIncoming ? board : priorBoard);
      const other = structuredClone(preferIncoming ? priorBoard : board);
      if (!equal(active, priorBoard)) boardChanges[level] = active;
      (queuedAdds[level] ??= []).push(other);
      for (const queued of incoming.queuedRounds?.[level] ?? []) {
        if (queued?.id && queued.id !== active.id && queued.id !== other.id) {
          (queuedAdds[level] ??= []).push(structuredClone(queued));
        }
      }
    }
    const boardIdOn = (snapshot, id) => {
      for (const level of new Set([
        ...Object.keys(snapshot.rounds ?? {}),
        ...Object.keys(snapshot.queuedRounds ?? {}),
      ])) {
        if (queueBoardIds(snapshot, level).has(id)) return true;
      }
      return false;
    };
    // A normal first tap may persist the open reservation before any digit is
    // stored. Two devices that each open a different size from the same revision
    // therefore send protection-only sudoku rows with unchanged board bytes.
    const newSudokuOpens = incoming.protection.rounds.filter(row =>
      row.game === 'sudoku' && !row.end_reason && !priorRounds.has(row.round_id) &&
      (boardIdOn(incoming, row.round_id) || boardIdOn(prior, row.round_id)));
    if (!added.length && !newRedemptions.length && !Object.keys(boardChanges).length && !boardActivity &&
        !newSudokuOpens.length &&
        clockFloor === (prior.clockFloor ?? 0) && wallFloor === (prior.wallFloor ?? 0)) {
      // No additive offline progress — refuse a stale full snapshot that omits server work.
      return null;
    }
    const merged = structuredClone(prior);
    merged.clockFloor = clockFloor;
    merged.wallFloor = wallFloor;
    merged.rounds = { ...structuredClone(prior.rounds ?? {}), ...boardChanges };
    merged.queuedRounds = structuredClone(prior.queuedRounds ?? {});
    for (const [level, boards] of Object.entries(queuedAdds)) {
      for (const board of boards) appendQueuedBoard(merged, level, board);
    }
    merged.score = Math.max(prior.score ?? 0, incoming.score ?? 0);
    const keptBoardIds = new Set();
    for (const level of new Set([
      ...Object.keys(merged.rounds ?? {}),
      ...Object.keys(merged.queuedRounds ?? {}),
    ])) {
      for (const id of queueBoardIds(merged, level)) keptBoardIds.add(id);
    }
    for (const row of incoming.protection.rounds) {
      const prev = priorRounds.get(row.round_id);
      if (!prev) {
        const settledNew = added.some(entry => entry.roundId === row.round_id);
        const sudokuOpen = row.game === 'sudoku' && !row.end_reason &&
          (keptBoardIds.has(row.round_id) || boardIdOn(incoming, row.round_id));
        // Settlements need a ledger row; open sudoku boards may arrive without one.
        if (!settledNew && !sudokuOpen) return null;
        merged.protection.rounds.push(structuredClone(row));
      } else if (!prev.end_reason && row.end_reason) {
        const idx = merged.protection.rounds.findIndex(item => item.round_id === row.round_id);
        merged.protection.rounds[idx] = structuredClone(row);
      } else if (!prev.end_reason && !equal(row, prev)) {
        // Account writes correct sudoku open-row clocks from the claimed play
        // round (started_at / day / deadline). A follow-up digit draft still
        // carries the client's local open row; if that is the only mismatch,
        // keep the server copy and merge board bytes separately. Other open
        // games and divergent sudoku open fields still conflict.
        if (row.game === 'sudoku' && prev.game === 'sudoku' &&
            equal(sudokuOpenWithoutTrustedClocks(row), sudokuOpenWithoutTrustedClocks(prev))) {
          continue;
        }
        return null;
      }
    }
    for (const entry of added) {
      const month = monthKey(entry.at);
      merged.rewards.months[month] ??= { completions: [], redemptions: [] };
      merged.rewards.months[month].completions.push(structuredClone(entry));
    }
    for (const entry of newRedemptions) {
      const month = monthKey(entry.at);
      merged.rewards.months[month] ??= { completions: [], redemptions: [] };
      merged.rewards.months[month].redemptions.push(structuredClone(entry));
    }
    if (incoming.egg) {
      merged.egg ??= structuredClone(incoming.egg);
      merged.egg.taught = Boolean(prior.egg?.taught || incoming.egg?.taught);
      merged.egg.seen ??= {};
      for (const [len, list] of Object.entries(incoming.egg.seen ?? {})) {
        merged.egg.seen[len] = [...new Set([...(merged.egg.seen[len] ?? []), ...list])];
      }
    }
    return { snapshot: merged, settledLast: null };
  }

  const credit = flow(function* (session, profile, body) {
    shape(body, { credit_id: id, points: validCreditPoints });
    requireThat(Object.keys(body).length === 2 && body.credit_id && body.points, 'invalid_points');
    const signature = hash(body);
    const receipt = row => ({
      credit_id: row.credit_id, points: row.points, at: Date.parse(row.credited_at_utc), month: row.month,
      available_before: row.available_before, available_after: row.available_after, revision: row.revision_after,
    });
    const prior = yield get('SELECT * FROM parent_credits WHERE profile_id = ? AND credit_id = ?', profile, body.credit_id);
    if (prior) {
      requireThat(prior.request_hash === signature, 'operation_conflict', 409);
      return { ...receipt(prior), duplicate: true };
    }
    const row = yield rowFor(profile);
    // An empty profile stays open for the one-time old save import.
    requireThat(row, 'play_state_missing', 409);
    const snapshot = JSON.parse(row.snapshot);
    const at = clock();
    const before = monthlyProgress(snapshot.rewards, at).available;
    requireThat(recordParentCredit(snapshot.rewards, body.credit_id, body.points, at), 'operation_conflict', 409);
    const saved = {
      credit_id: body.credit_id, points: body.points, credited_at_utc: new Date(at).toISOString(), month: monthKey(at),
      available_before: before, available_after: monthlyProgress(snapshot.rewards, at).available,
      revision_after: row.revision + 1,
    };
    yield run('UPDATE play_state SET revision = ?, snapshot = ? WHERE profile_id = ?', saved.revision_after, JSON.stringify(snapshot), profile);
    yield run('INSERT INTO parent_credits VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', profile, body.credit_id, signature, body.points,
      saved.credited_at_utc, saved.month, saved.available_before, saved.available_after, row.revision, saved.revision_after);
    return { ...receipt(saved), duplicate: false };
  });

  const importSave = flow(function* (session, profile, body) {
    yield profileFor(session, profile);
    const raw = body?.format === 'star-sudoku-play-save-v1' ? body.save : body;
    requireThat(raw && Number.isInteger(raw.version), 'invalid_play_save');
    const snapshot = project(raw, true);
    const signature = hash(snapshot);
    const previous = yield rowFor(profile);
    if (previous?.import_hash === signature) return { revision: previous.revision, duplicate: true };
    requireThat(!previous && !(yield get('SELECT 1 FROM play_rounds WHERE profile_id = ? LIMIT 1', profile)),
      'profile_save_exists', 409);
    for (const round of snapshot.protection.rounds) {
      yield run('INSERT INTO play_rounds VALUES (?, ?, ?, ?, NULL, NULL, 1)', profile, onlineRoundId(round.round_id),
        round.game, round.started_shanghai_date);
    }
    for (const game of games) {
      const setting = snapshot.protection.settings[game];
      if (!setting) continue;
      requireThat(Number.isInteger(setting.dailyLimit) && setting.dailyLimit >= 0 && setting.dailyLimit <= 100 &&
        typeof setting.paused === 'boolean', 'invalid_play_save');
      yield setLimit(session, profile, game, {
        daily_limit: setting.dailyLimit, observation_limit: Math.min(1, setting.dailyLimit), paused: setting.paused,
      });
    }
    yield run('INSERT INTO play_state VALUES (?, 1, ?, ?)', profile, JSON.stringify(snapshot), signature);
    return { revision: 1, duplicate: false };
  });

  const settings = flow(function* (session, profile, body) {
    yield profileFor(session, profile);
    shape(body, {
      seconds: value => Number.isInteger(value) && value >= 10 && value <= 600,
      gift_id: value => value === null || (Number.isInteger(value) && value > 0),
      name: value => typeof value === 'string',
      cost: value => Number.isSafeInteger(value) && value > 0,
      active: value => typeof value === 'boolean',
    });
    const row = yield rowFor(profile);
    const snapshot = row ? JSON.parse(row.snapshot) : blank();
    if (body.seconds !== undefined) {
      requireThat(Object.keys(body).length === 1);
      snapshot.dino.settings.seconds = body.seconds;
    } else if (body.active !== undefined) {
      requireThat(Object.keys(body).length === 2 && setGiftActive(snapshot.rewards, body.gift_id, body.active));
    } else {
      requireThat(Object.keys(body).length === 3 &&
        (body.gift_id === null || snapshot.rewards.gifts[body.gift_id - 1] !== undefined));
      requireThat(setGift(snapshot.rewards, body.gift_id, body.name, body.cost));
    }
    yield run(`INSERT INTO play_state VALUES (?, ?, ?, NULL) ON CONFLICT(profile_id) DO UPDATE
      SET revision = excluded.revision, snapshot = excluded.snapshot`, profile, (row?.revision ?? 0) + 1, JSON.stringify(snapshot));
    return yield read(profile);
  });
  return { read, write, importSave, settings, credit };
}
