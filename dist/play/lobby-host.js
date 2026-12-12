import { createSession, DAILY_LIMIT, prepareOfflineGames, resetSince, shanghaiDate, shanghaiDayEnd, shanghaiDayEndForDate } from './games-common.js';
import { GAME_NAMES, beginPinAttempt, exportPlaySave, gameSetting, localId, pinDigest, remainingStarts,
  reserveStart, resetLocalStarts, validPin, verifyPinAttempt } from './family.js';
import { planEgg } from './egg-delivery.js';
import { insectScoredToday, insectSettledAt, insectSignature, planInsect, recomputeInsectLevels, settleExpiredInsect } from './insect-light.js';
import { INSECT_BANK_VERSION } from './library/insect-sequences.js';
import { DETECTIVE_OBSERVATION_MS, DETECTIVE_ROUND_MS, expiredTrayAttempts, isTrayPlan, planDetective, planTrays,
  recomputeTrays, trayPlan, validTraySnapshot } from './number-detective.js';
import { mountEggDelivery, setupEggMemory } from './egg-delivery-view.js';
import { mountInsectLight } from './insect-light-view.js';
import { mountNumberDetective, mountTrayDetective } from './number-detective-view.js';
import { monthlyProgress, PARENT_CREDIT_MAX, recordCompletion, recordParentCredit, validCreditPoints } from './rewards.js';

const get = id => document.getElementById(id);
const newGames = {
  'egg-delivery': { plan: planEgg, mount: mountEggDelivery, items: plan => [plan.route.id] },
  'insect-light': { plan: planInsect, mount: mountInsectLight, items: plan => [plan.sequence.id] },
  'number-detective': { plan: planDetective, mount: mountNumberDetective,
    items: plan => isTrayPlan(plan) ? [] : plan.questions.map(item => item.id) },
};
const NEW_ROUND_MS = 120_000;
// Tray rounds credit what was earned when they end, except after an unsafe resume.
const TRAY_SETTLED_REASONS = new Set(['completed', 'manual_exit', 'timeout', 'parent_pause']);
const OBSERVATION_ROUND_MS = 300_000;
const PRACTICE_COMPLETION_POINTS = 10;
const saveError = '存档暂时无法保存，请稍后再试。';
const UNSCORED_INSECT = '本局完成。今天已有一局计分挑战，这局不再加分。';

const expiredTray = (row, at) => row.game === 'number-detective' && row.mode !== 'observation' && Boolean(trayPlan(row)) &&
  !row.end_reason && Number.isFinite(row.deadline) && at >= row.deadline;
// The family server refuses points for imported rounds and for rounds settled
// eight days after their deadline; such a round ends at 0 points instead, so
// the save is not refused again on every retry. One hour covers clock skew.
const TRAY_SETTLE_WINDOW_MS = 8 * 86_400_000 - 3_600_000;
export const trayCreditable = (row, at, family) => !family ||
  (!row.imported_play && !(Number.isFinite(row.deadline) && at >= row.deadline + TRAY_SETTLE_WINDOW_MS));

// Expired tray rounds are settled from any page, so their points reach the
// monthly ledger while the family server still accepts them.
function settleExpiredTrays(family, at, excludeRoundId = null, online = false) {
  for (const row of family.protection.rounds) {
    if (!expiredTray(row, at) || row.round_id === excludeRoundId) continue;
    const trays = trayPlan(row);
    trays.attempts = expiredTrayAttempts(row);
    delete row.snapshot;
    const points = trayCreditable(row, at, online) ? recomputeTrays(trays.attempts).points : 0;
    row.end_reason = 'timeout';
    row.summary = { points };
    const settledAt = Math.min(at, row.deadline - 1);
    if (points) recordCompletion(family.rewards, row.round_id, points,
      Number.isFinite(row.started_at) ? Math.max(row.started_at, settledAt) : settledAt, 'number-detective');
  }
}

export function startMessage(family, game, now, mode) {
  if (gameSetting(family, game).paused) return '这款游戏已由家长暂停。';
  if (globalThis.syntheticGame?.offline() && !remainingStarts(family, game, now, mode)) return '请联网后开新局。';
  if (!remainingStarts(family, game, now, mode)) return '今天的开局次数已用完。';
  return null;
}

function insectSeenList(family, level, mode) {
  if (mode === 'observation') {
    return family.protection.rounds
      .filter(row => row.game === 'insect-light' && row.mode === 'observation')
      .flatMap(row => (row.item_ids ?? []).map(item_id => ({ item_id })));
  }
  const key = String(level);
  const direct = (family.protection.insectSeen?.[key] ?? []).map(signature => ({ signature }));
  const fromRounds = family.protection.rounds
    .filter(row => row.game === 'insect-light' && row.mode !== 'observation')
    .flatMap(row => {
      const prefix = `insect-l${level}-`;
      const ids = (row.item_ids ?? []).filter(id => id.startsWith(prefix) || (level === 1 && /^insect-[GR]+$/.test(id)));
      return ids.map(item_id => ({ item_id }));
    });
  return [...direct, ...fromRounds];
}

// An old-bank challenge whose deadline is the day end was reserved by the
// current server, which only settles level records: restart it as level 1.
function upgradeLegacyInsect(family, round) {
  if (round.game !== 'insect-light' || round.mode === 'observation' || round.end_reason ||
    !round.plan || round.plan.bank_version === INSECT_BANK_VERSION || !round.started_shanghai_date ||
    round.deadline !== shanghaiDayEndForDate(round.started_shanghai_date)) return;
  const plan = planInsect({ mode: 'practice', level: 1, seen: insectSeenList(family, 1, 'practice') });
  if (!plan) return;
  round.plan = plan;
  round.item_ids = [plan.sequence.id];
  delete round.snapshot;
  recordInsectSeen(family, 1, plan.sequence);
}

function recordInsectSeen(family, level, sequence) {
  const sig = insectSignature(sequence);
  if (!sig) return;
  const key = String(level);
  const seen = (family.protection.insectSeen ??= {});
  const list = (seen[key] ??= []);
  if (!list.includes(sig)) list.push(sig);
}

function finishedInsectToday(family, at) {
  const today = shanghaiDate(at);
  const since = resetSince(gameSetting(family, 'insect-light').resetAt, today);
  const row = family.protection.rounds.findLast(item =>
    item.game === 'insect-light' && item.mode !== 'observation' &&
    item.started_shanghai_date === today && item.end_reason && (item.started_at ?? -Infinity) >= since);
  if (!row) return null;
  const scored = !row.summary?.points && insectScoredToday(family, row);
  if (scored) return { passed: scored.summary.points, note: UNSCORED_INSECT };
  const passed = Number.isInteger(row.summary?.points) ? row.summary.points : (row.plan?.passed ?? 0);
  return { passed, note: row.plan?.note ?? null };
}

export function setupLobby({ getFamily, update, now, dismiss, exitDino, suspendSudoku, syncLegacy, syncSudoku, privateGame,
  openStarAlbum, openDinoAlbum }) {
  const form = get('new-game-options');
  const notice = get('new-game-notice');
  const newQuota = get('new-game-quota');
  const play = get('new-game-play');
  const mode = get('new-game-mode');
  const quotas = [...document.querySelectorAll('[data-quota]')];
  let route;
  let current;
  let revision = 0;
  let settlingExpired = false;
  const owner = localId();
  if (!privateGame) prepareOfflineGames();
  const savedRound = id => getFamily().protection.rounds.find(row => row.round_id === id);
  const legacyEggRound = family => family.protection.rounds.findLast(row =>
    row.game === 'egg-delivery' && row.plan?.bank_version === 'egg-1' && !row.end_reason &&
    (!privateGame || row.imported_play || privateGame.canResume(row.round_id)));
  const useLegacyEgg = () => route === 'egg-delivery' && (current?.game === 'egg-delivery' || Boolean(legacyEggRound(getFamily())));
  let eggActive = false;
  const showEggMemory = () => {
    if (eggActive) return eggMemory?.refresh();
    eggActive = true;
    eggMemory?.activate();
  };
  const eggMemory = setupEggMemory({
    getFamily,
    update,
    now,
    privateGame,
    startMessage,
    onQuotaChange: () => refresh(),
    onObservationEvent: event => event,
  });

  function settleExpiredIfNeeded() {
    const family = getFamily();
    const at = now();
    const resumableOnRoute = route === 'insect-light' || route === 'number-detective'
      ? openRound(family, route)?.round_id : null;
    const hasExpired = family.protection.rounds.some(row =>
      (row.game === 'insect-light' || expiredTray(row, at)) && row.mode !== 'observation' &&
      row.round_id !== current?.id && row.round_id !== resumableOnRoute &&
      !row.end_reason && row.deadline && at >= row.deadline);
    if (!hasExpired || settlingExpired) return;
    settlingExpired = true;
    void update((target, time) => {
      const excludeRoundId = current?.id ?? resumableOnRoute;
      settleExpiredInsect(target, time, { excludeRoundId });
      settleExpiredTrays(target, time, excludeRoundId, Boolean(privateGame));
      return null;
    }).finally(() => {
      settlingExpired = false;
    });
  }

  function quota(game) {
    return gameSetting(getFamily(), game).paused ? '家长已暂停'
      : privateGame?.offline() && !remainingStarts(getFamily(), game, now()) ? '请联网后开新局'
      : `今日剩余 ${remainingStarts(getFamily(), game, now())} 次开局`;
  }

  function refresh() {
    settleExpiredIfNeeded();
    for (const node of quotas) node.textContent = quota(node.dataset.quota);
    const oldGame = route === 'dino' ? 'dino-ten' : route === 'sudoku' ? 'sudoku' : null;
    get('protective-quota').hidden = !oldGame;
    if (oldGame) get('protective-quota').textContent = quota(oldGame);
    if (oldGame === 'sudoku') syncSudoku();
    if (oldGame === 'dino-ten') {
      const blocked = Boolean(startMessage(getFamily(), oldGame, now()));
      for (const id of ['dino-two', 'dino-three']) {
        const control = get(id);
        if (control.inert && !blocked) syncLegacy();
        control.inert = blocked;
        if (blocked) control.disabled = true;
      }
    }
    if (Object.hasOwn(newGames, route)) {
      if (route === 'egg-delivery' && !useLegacyEgg()) {
        get('new-game').hidden = true;
        get('egg-memory').hidden = false;
        showEggMemory();
      } else if (route === 'insect-light') {
        const family = getFamily();
        const at = now();
        const done = finishedInsectToday(family, at);
        const error = startMessage(family, route, at, 'practice');
        const label = gameSetting(family, route).paused ? '这款游戏已由家长暂停。'
          : done ? '今天的挑战已结算，明天再来。'
          : (error || `今日挑战剩余 ${remainingStarts(family, route, at, 'practice')} 次。`);
        if (newQuota.textContent !== label) newQuota.textContent = label;
        if (current && !current.id) current.controller?.setTodayDone?.(done);
      } else if (route === 'number-detective') {
        if (newQuota.textContent) newQuota.textContent = '';
        current?.controller?.refresh?.();
      } else {
        if (route === 'egg-delivery') {
          get('egg-memory').hidden = true;
          get('new-game').hidden = false;
        }
        const error = startMessage(getFamily(), route, now(), mode.value);
        const remaining = remainingStarts(getFamily(), route, now(), mode.value);
        const label = error || `当前模式今日剩余 ${remaining} 次开局。`;
        if (newQuota.textContent !== label) newQuota.textContent = label;
        form.querySelector('button').disabled = Boolean(current || error);
      }
    }
    if (!current?.id || current.writing) return;
    const round = savedRound(current.id);
    if (!round || round.resume_owner !== owner || round.end_reason) {
      if (route === 'insect-light') {
        const done = round?.mode !== 'observation' ? finishedInsectToday(getFamily(), now()) : null;
        if (round?.end_reason && done) {
          current.controller?.dispose();
          current = undefined;
          mountInsectIdle();
          notice.textContent = '这局已在另一个页面结束。';
          return;
        }
      }
      detach();
      notice.textContent = '这局已在另一个页面继续或结束。';
      if (route === 'number-detective') mountDetectiveIdle();
    } else if (gameSetting(getFamily(), route).paused || now() >= round.deadline) {
      void current.run(() => {}, { hidden: true });
    }
  }

  function detach() {
    current?.controller?.dispose();
    current = undefined;
    revision++;
    play.replaceChildren();
  }

  function navigate() {
    const hash = location.hash.slice(1);
    const next = hash === 'dino' || hash === 'sudoku' || Object.hasOwn(newGames, hash) ? hash : 'lobby';
    if (next !== route) {
      dismiss();
      if (route === 'dino' && privateGame) void exitDino();
      if (route === 'sudoku') void suspendSudoku();
      if (route === 'egg-delivery' && eggActive) {
        eggActive = false;
        eggMemory?.deactivate();
      }
      detach();
      notice.textContent = '';
      route = next;
      if (route === 'egg-delivery' && !useLegacyEgg()) {
        showEggMemory();
      } else if (Object.hasOwn(newGames, route)) {
        void recover();
      }
    }
    get('lobby').hidden = route !== 'lobby';
    get('sudoku').hidden = route !== 'sudoku';
    get('dino').hidden = route !== 'dino';
    get('egg-memory').hidden = route !== 'egg-delivery' || useLegacyEgg();
    get('new-game').hidden = !Object.hasOwn(newGames, route) || (route === 'egg-delivery' && !useLegacyEgg());
    get('new-game').dataset.game = Object.hasOwn(newGames, route) ? route : '';
    form.hidden = route === 'insect-light' || route === 'number-detective';
    get('choose-lobby').hidden = route === 'lobby';
    for (const id of ['sudoku-total', 'collection', 'library']) get(id).hidden = route !== 'sudoku';
    // Keep the header star control on lobby and sudoku; lobby also has dedicated album buttons.
    get('star-album-open').hidden = route !== 'sudoku' && route !== 'lobby';
    if (Object.hasOwn(newGames, route)) get('new-game-title').textContent = GAME_NAMES[route];
    refresh();
  }

  const lobbyStar = get('lobby-star-album');
  const lobbyDino = get('lobby-dino-album');
  if (lobbyStar) {
    // Enabled once constellation modules mark #star-album-open ready (or immediately if already ready).
    lobbyStar.disabled = !get('star-album-open')?.hasAttribute('data-ready');
    lobbyStar.addEventListener('click', () => {
      if (typeof openStarAlbum === 'function') openStarAlbum();
      else get('star-album-open')?.click();
    });
  }
  if (lobbyDino) {
    lobbyDino.addEventListener('click', () => {
      if (typeof openDinoAlbum === 'function') openDinoAlbum();
      else get('dino-album-open')?.click();
    });
  }

  get('choose-lobby').addEventListener('click', () => { location.hash = 'lobby'; });
  window.addEventListener('hashchange', navigate);
  window.addEventListener('pagehide', () => {
    detach();
    eggMemory?.suspend();
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    if (route === 'egg-delivery' && !useLegacyEgg()) eggMemory?.recover();
    else if (Object.hasOwn(newGames, route)) void recover();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (route === 'egg-delivery' && !useLegacyEgg()) eggMemory?.refresh();
    else if (!current && Object.hasOwn(newGames, route)) void recover();
    else if (current?.idle && !current.id && openRound(getFamily(), route)) {
      // The tray home shown again picks up a round opened in another tab.
      detach();
      void recover();
    }
  });
  window.addEventListener('storage', refresh);
  window.addEventListener('family-sync', () => {
    refresh();
    if (route === 'egg-delivery' && !useLegacyEgg()) eggMemory?.recover();
    else if (Object.hasOwn(newGames, route)) void recover();
  });
  window.setInterval(refresh, 250);
  mode.addEventListener('change', refresh);
  document.querySelectorAll('.lobby-games a').forEach(link => link.addEventListener('click', event => {
    if (!event.metaKey && !event.ctrlKey) requestAnimationFrame(() => get('choose-lobby').focus());
  }));

  const openRound = (family, game) => game === 'egg-delivery' ? legacyEggRound(family)
    : family.protection.rounds.findLast(row =>
      row.game === game && (row.plan || trayPlan(row)) && !row.end_reason &&
      (!privateGame || row.imported_play || privateGame.canResume(row.round_id)));

  function closeController(active) {
    if (current !== active) return;
    current = undefined;
    refresh();
    if (active.game === 'number-detective') {
      mountDetectiveIdle();
      if (active.finishedNotice) notice.textContent = active.finishedNotice;
    }
  }

  function emitActiveEvent(active, roundId, event) {
    if (!active.writing.imported_play && privateGame?.canResume(roundId)) active.pending.push(event);
    if (event.event_type === 'round_end') active.writing.end_reason = event.end_reason;
  }

  function mount(active, round, terminalReason) {
    const { game, round_id: roundId } = round;
    const plan = trayPlan(round) ?? round.plan;
    active.id = roundId;
    const options = {
      roundId, now, terminalReason,
      snapshot: round.snapshot,
      run: active.run,
      onEvent(event) {
        emitActiveEvent(active, active.id ?? roundId, event);
      },
      onFinish(summary) {
        notice.textContent = '';
        const currentId = active.id ?? roundId;
        const isInsect = game === 'insect-light';
        const unscored = isInsect && insectScoredToday(active.family, active.writing);
        const points = isInsect ? (unscored ? 0 : summary.points ?? 0)
          : (summary.award_eligible ? PRACTICE_COMPLETION_POINTS : 0);
        const settledAt = isInsect
          ? insectSettledAt(active.writing, active.at)
          : summary.end_reason === 'timeout' && active.writing?.deadline
            ? Math.min(active.at, active.writing.deadline - 1)
            : active.at;
        if (points) recordCompletion(active.family.rewards, currentId, points, settledAt, game);
        active.writing.summary = { points };
        if (isInsect && active.writing.plan) {
          active.writing.plan.passed = summary.passed ?? summary.points ?? 0;
          if (Number.isInteger(summary.level)) active.writing.plan.level = summary.level;
          if (Array.isArray(summary.levels)) active.writing.plan.levels = structuredClone(summary.levels);
        }
        const statusNode = play.querySelector('[role="status"]');
        if (points && statusNode) statusNode.textContent = `本局完成，获得 ${points} 分。`;
        else if (unscored && statusNode) statusNode.textContent = UNSCORED_INSECT;
        if (unscored) active.controller?.setTodayDone?.({ passed: unscored.summary.points, note: UNSCORED_INSECT });
        if (game === 'number-detective') {
          active.finishedNotice = summary.mode === 'observation' ? '观察已结束，不计分。'
            : points ? `上一局完成，获得 ${points} 分。` : '上一局已结束。';
        }
      },
    };
    if (game === 'number-detective' && isTrayPlan(plan)) {
      active.controller?.dispose();
      active.controller = mountTrayDetective(play, detectiveHost(active, { plan, roundId, snapshot: round.snapshot, terminalReason }));
      return;
    }
    if (game === 'insect-light') {
      options.trained = Boolean(getFamily().protection.insectTrained);
      options.todayDone = finishedInsectToday(getFamily(), now());
      options.onTrained = () => update(family => {
        family.protection.insectTrained = true;
        return null;
      });
      options.advanceLevel = nextLevel => advanceInsectLevel(active, active.id, nextLevel);
      options.startRound = selectedMode => startInsectFromShell(selectedMode);
    }
    active.controller?.dispose();
    active.controller = newGames[game].mount(play, plan, game === 'insect-light'
      ? { ...options, reservation: { plan, roundId, snapshot: round.snapshot, terminalReason } } : options);
    if (terminalReason && game !== 'insect-light') active.controller.interrupt(terminalReason);
  }

  function transact(active, change) {
    const pending = [];
    return update((family, at, rollback) => {
      if (current !== active) return null;
      active.family = family;
      active.at = at;
      active.pending = pending;
      try {
        return change(family, at, rollback);
      } finally {
        if (active.writing && !active.writing.end_reason) {
          const snapshot = active.controller?.snapshot();
          if (snapshot) {
            active.writing.snapshot = snapshot;
            if (active.writing.game === 'insect-light' && active.writing.plan && Number.isInteger(snapshot.passed)) {
              active.writing.plan.passed = snapshot.passed;
              if (Number.isInteger(snapshot.level) && snapshot.level >= (active.writing.plan.level ?? 1)) {
                active.writing.plan.level = snapshot.level;
              }
              if (Array.isArray(snapshot.levels)) {
                active.writing.plan.levels = structuredClone(snapshot.levels);
              }
            }
            const trays = trayPlan(active.writing);
            if (trays && Array.isArray(snapshot.attempts)) {
              trays.attempts = structuredClone(snapshot.attempts);
            }
          } else if (active.writing) {
            delete active.writing.snapshot;
          }
        }
        if (active.writing?.end_reason) delete active.writing.snapshot;
        active.writing = null;
      }
    }).then(error => {
      if (error) {
        if (current === active) {
          detach();
          notice.textContent = error;
          refresh();
          mountDetectiveIdle();
        }
        return;
      }
      for (const event of pending) privateGame?.renderer(event.round_id, event);
      const ended = active.id && savedRound(active.id);
      if (ended?.end_reason) {
        if (active.game === 'insect-light' || trayPlan(ended)) {
          active.id = null;
          refresh();
        } else {
          closeController(active);
        }
      }
      if (current === active) refresh();
    });
  }

  function setupActive(game) {
    const active = current = { game };
    active.run = (action, { hidden = false } = {}) => transact(active, (family, at, rollback) => {
      const round = family.protection.rounds.find(row => row.round_id === active.id);
      if (!round || round.resume_owner !== owner || round.end_reason) return null;
      active.writing = round;
      const reason = endReason(family, round, at, rollback);
      if (reason) {
        if ((round.game === 'insect-light' || round.game === 'number-detective') && reason === 'parent_pause') {
          active.controller.interrupt('parent_pause');
          notice.textContent = '这款游戏已由家长暂停。';
        } else {
          active.controller.interrupt(reason);
          notice.textContent = reason === 'timeout' ? '本局已超时。' : '本局已中断。';
        }
      }
      else if (hidden || !document.hidden) action();
      return null;
    });
    refresh();
    return active;
  }

  function endReason(family, round, at, rollback) {
    if (at >= round.deadline) return 'timeout';
    if (gameSetting(family, round.game).paused) return 'parent_pause';
    if (rollback) return 'unsafe_resume';
    return null;
  }

  const count = value => Number.isSafeInteger(value) && value >= 0;

  function validSnapshot(round) {
    const { snapshot } = round;
    const plan = trayPlan(round) ?? round.plan;
    if (!snapshot) {
      return (round.game === 'insect-light' && round.mode !== 'observation' && Boolean(plan?.sequence)) ||
        (round.game === 'number-detective' && isTrayPlan(plan) && recomputeTrays(plan.attempts).valid);
    }
    if (round.game === 'number-detective' && isTrayPlan(plan)) return validTraySnapshot(snapshot);
    if (round.game === 'egg-delivery') {
      const { step, errors, reviews, hints, phase, readyAt } = snapshot;
      return [step, errors, reviews, hints].every(count) && step < plan.route?.length &&
        Number.isFinite(readyAt) && (phase === 'walking' ||
          (phase === 'preview' && step === 0 && plan.condition === 'preview-hidden'));
    }
    if (round.game === 'number-detective') {
      const { index, correct, hints, draft } = snapshot;
      return [index, correct, hints, draft].every(count) && correct <= index &&
        index < plan.questions?.length;
    }
    const { index, active, totals, nextAt, phase, level, passed } = snapshot;
    const phaseOk = phase === undefined || ['run', 'paused', 'passed', 'done'].includes(phase);
    const levelOk = level === undefined || (Number.isInteger(level) && level >= 1);
    const passedOk = passed === undefined || count(passed);
    return count(index) && levelOk && passedOk && phaseOk &&
      index <= (plan.sequence?.goals?.length ?? 0) && Number.isFinite(nextAt) &&
      totals && ['go_opportunities', 'omissions', 'stop_opportunities', 'commissions'].every(key => count(totals[key])) &&
      (active === null || (Number.isInteger(active?.trial) && active.trial >= 1 &&
        active.target === plan.sequence.goals[index]));
  }

  function attach(active, round, family, at, rollback) {
    upgradeLegacyInsect(family, round);
    const valid = validSnapshot(round);
    const reason = endReason(family, round, at, rollback)
      ?? (valid ? null : 'unsafe_resume');
    if (round.game !== 'insect-light' && !trayPlan(round)) {
      mode.value = round.plan.mode;
      get('new-game-difficulty').value = round.plan.difficulty;
    }
    round.resume_owner = owner;
    active.writing = round;
    if (!valid) {
      if (round.game === 'insect-light' && reason === 'timeout' && round.mode !== 'observation') {
        settleExpiredInsect(family, at, {
          onEvent: event => {
            if (event.round_id === round.round_id && !round.imported_play && privateGame?.canResume(round.round_id)) {
              active.pending.push(event);
            }
          },
        });
        active.id = round.round_id;
      } else {
        const trays = trayPlan(round);
        const verifiedPassed = round.game === 'insect-light' && round.mode !== 'observation' && reason === 'parent_pause' &&
          !insectScoredToday(family, round)
          ? recomputeInsectLevels(round.plan?.levels).passed
          : trays && TRAY_SETTLED_REASONS.has(reason) && trayCreditable(round, at, Boolean(privateGame))
            ? recomputeTrays(trays.attempts).points : 0;
        const session = createSession(round.game, trays ?? round.plan, {
          roundId: round.round_id, now,
          onEvent: event => { if (!round.imported_play && privateGame?.canResume(round.round_id)) active.pending.push(event); },
          onFinish: () => {
            if (verifiedPassed > 0 && trays) {
              recordCompletion(family.rewards, round.round_id, verifiedPassed,
                reason === 'timeout' ? Math.min(at, round.deadline - 1) : at, round.game);
            } else if (verifiedPassed > 0) {
              recordCompletion(family.rewards, round.round_id, verifiedPassed, insectSettledAt(round, at), 'insect-light');
            }
            round.summary = { points: verifiedPassed };
          },
        });
        session.finish(reason);
        round.end_reason = reason;
        active.id = round.round_id;
      }
    } else {
      mount(active, round, reason);
    }
    notice.textContent = reason
      ? ({ timeout: '上一局已超时。', parent_pause: '这款游戏已由家长暂停。' }[reason] ?? '上一局无法安全恢复，已结束。')
      : round.end_reason ? '上一局最后一个信号已中断。' : '已继续上一局。';
  }

  async function startInsectFromShell(selectedMode = 'practice') {
    if (!current || route !== 'insect-light') return { error: '已离开这款游戏。' };
    const active = current;
    const token = revision;
    const roundId = localId();
    const game = 'insect-light';
    let duration = OBSERVATION_ROUND_MS;

    function choosePlan(family, at, rollback) {
      settleExpiredInsect(family, at, { excludeRoundId: openRound(family, game)?.round_id });
      if (token !== revision || document.hidden) return '已离开这款游戏。';
      if (rollback) return '设备时间往回调了，请家长核对时间。';
      if (selectedMode !== 'observation' && finishedInsectToday(family, at)) return '今天的挑战已经完成，明天再来。';
      const error = startMessage(family, game, at, selectedMode);
      if (error) return error;
      duration = selectedMode === 'observation' ? OBSERVATION_ROUND_MS : Math.max(1000, shanghaiDayEnd(at) - at);
      return planInsect({ mode: selectedMode, level: 1, seen: insectSeenList(family, 1, selectedMode) }) ?? '这一档的题目暂时用完了。';
    }

    let privatePlan;
    if (privateGame) {
      privatePlan = await update(choosePlan, { checkpoint: false });
      const error = typeof privatePlan === 'string' ? privatePlan : await privateGame.reserve(roundId, game, {
        plan: privatePlan, item: privatePlan.sequence.id, duration,
        mode: selectedMode === 'observation' ? 'observation' : 'play',
        difficulty: privatePlan.difficulty,
      });
      if (error) return { error };
    }

    let mountedReservation = null;
    await transact(active, (family, at, rollback) => {
      const existing = openRound(family, game);
      settleExpiredInsect(family, at, { excludeRoundId: existing?.round_id });
      if (document.hidden) return '已离开这款游戏。';
      if (existing) {
        attach(active, existing, family, at, rollback);
        return null;
      }
      const plan = privatePlan ?? choosePlan(family, at, rollback);
      if (typeof plan === 'string') return plan;
      const deadline = privateGame?.deadline(roundId)
        ?? (selectedMode === 'observation' ? at + OBSERVATION_ROUND_MS : shanghaiDayEnd(at));
      const round = reserveStart(family, game, selectedMode, at, roundId, {
        difficulty: plan.difficulty, condition: plan.condition, plan,
        item_ids: [plan.sequence.id], deadline, resume_owner: owner,
      });
      if (!round) return '本局未能保留，请重新开始。';
      if (selectedMode !== 'observation') recordInsectSeen(family, 1, plan.sequence);
      active.id = roundId;
      active.writing = round;
      mountedReservation = { plan, roundId, snapshot: round.snapshot };
      return null;
    });
    if (privateGame && active.id !== roundId) privateGame.interrupt(roundId, 'page_hidden');
    if (!mountedReservation) return { error: notice.textContent || '暂时不能开始，请再试一次。' };
    return mountedReservation;
  }

  async function advanceInsectLevel(active, roundId, nextLevel) {
    let outcome = null;
    await transact(active, (family, at, rollback) => {
      const round = family.protection.rounds.find(row => row.round_id === roundId);
      if (!round || round.resume_owner !== owner || round.end_reason) return null;
      const reason = endReason(family, round, at, rollback);
      if (reason) {
        outcome = { interrupted: reason };
        return null;
      }
      const nextPlan = planInsect({
        mode: 'practice',
        level: nextLevel,
        seen: insectSeenList(family, nextLevel, 'practice'),
      });
      if (!nextPlan) {
        outcome = { exhausted: true };
        return null;
      }
      active.writing = round;
      round.plan = { ...nextPlan, passed: round.plan.passed, levels: structuredClone(round.plan.levels ?? []) };
      round.condition = nextPlan.condition;
      round.item_ids = [...(round.item_ids ?? []), nextPlan.sequence.id];
      recordInsectSeen(family, nextLevel, nextPlan.sequence);
      outcome = { plan: structuredClone(round.plan) };
      return null;
    });
    return outcome ?? { interrupted: 'manual_exit' };
  }

  function detectiveQuota() {
    const game = 'number-detective';
    const family = getFamily();
    const at = now();
    const message = startMessage(family, game, at, 'practice');
    return {
      resumable: Boolean(current?.idle && !current.id && openRound(family, game)),
      remaining: remainingStarts(family, game, at, 'practice'),
      paused: Boolean(gameSetting(family, game).paused),
      exhausted: message === '今天的开局次数已用完。',
      message: message === '今天的开局次数已用完。' ? '今天的局数已经玩完了，明天再来破案吧。' : message,
    };
  }

  function detectiveHost(active, reservation = null) {
    return {
      now,
      run: active.run,
      reservation,
      quota: detectiveQuota,
      observationAvailable: () => Boolean(mode.querySelector('option[value="observation"]')),
      startRound: () => startDetectiveFromShell('practice'),
      startObservation: difficulty => { void startDetectiveFromShell('observation', difficulty); },
      onEvent(event) {
        if (active.writing) emitActiveEvent(active, active.id, event);
      },
      onFinish(summary) {
        const round = active.writing;
        if (!round) return;
        notice.textContent = '';
        const points = TRAY_SETTLED_REASONS.has(summary.end_reason) && trayCreditable(round, active.at, Boolean(privateGame))
          ? summary.points ?? 0 : 0;
        const settledAt = summary.end_reason === 'timeout' && Number.isFinite(round.deadline)
          ? Math.min(active.at, round.deadline - 1) : active.at;
        if (points) recordCompletion(active.family.rewards, active.id, points, settledAt, 'number-detective');
        round.summary = { points };
        const trays = trayPlan(round);
        if (trays) trays.attempts = structuredClone(summary.attempts ?? []);
      },
    };
  }

  function mountDetectiveIdle() {
    if (route !== 'number-detective' || current) return;
    const active = setupActive('number-detective');
    active.idle = true;
    active.controller = mountTrayDetective(play, detectiveHost(active));
  }

  // Practice books one of today's normal rounds for the tray view; observation
  // replaces the view with the question engine until that round ends.
  async function startDetectiveFromShell(selectedMode, difficulty = 'low') {
    if (!current || route !== 'number-detective') return { error: '已离开这款游戏。' };
    const active = current;
    const token = revision;
    const roundId = localId();
    const game = 'number-detective';
    notice.textContent = '';
    const observation = selectedMode === 'observation';
    const duration = observation ? DETECTIVE_OBSERVATION_MS : DETECTIVE_ROUND_MS;
    const refuse = error => {
      if (current === active) notice.textContent = error;
      return { error };
    };

    function choosePlan(family, at, rollback) {
      if (token !== revision || document.hidden) return '已离开这款游戏。';
      if (rollback) return '设备时间往回调了，请家长核对时间。';
      const error = startMessage(family, game, at, selectedMode);
      if (error) return error;
      if (!observation) return planTrays();
      const seen = family.protection.rounds.filter(row => row.game === game).flatMap(row =>
        (row.item_ids ?? []).map(item_id => ({ ...row, item_id })));
      return planDetective({ mode: 'observation', difficulty, seen, date: shanghaiDate(at) }) ?? '这一档的题目暂时用完了。';
    }

    // A round still open in another tab is continued instead of booking a new one.
    const resuming = Boolean(openRound(getFamily(), game));
    let privatePlan;
    if (privateGame && !resuming) {
      privatePlan = await update(choosePlan, { checkpoint: false });
      const error = typeof privatePlan === 'string' ? privatePlan : await privateGame.reserve(roundId, game, {
        plan: privatePlan, item: newGames[game].items(privatePlan)[0] ?? privatePlan.condition, duration,
        mode: observation ? 'observation' : 'play', difficulty: privatePlan.difficulty,
      });
      if (error) return refuse(error);
    }

    let started = null;
    let refusal = null;
    await transact(active, (family, at, rollback) => {
      if (document.hidden) {
        refusal = '已离开这款游戏。';
        return null;
      }
      const existing = openRound(family, game);
      if (existing) {
        attach(active, existing, family, at, rollback);
        return null;
      }
      const plan = privateGame && resuming ? '这一局已在另一个页面结束，请重新开始。' : privatePlan ?? choosePlan(family, at, rollback);
      if (typeof plan === 'string') {
        refusal = plan;
        return null;
      }
      // Tray rounds keep their plan under `trays` without `plan`, so an open v22
      // tab ignores them in openRound/attachSaved while preserving them in saves.
      const round = reserveStart(family, game, selectedMode, at, roundId, {
        difficulty: plan.difficulty, condition: plan.condition,
        ...(observation ? { plan } : { trays: plan }),
        item_ids: newGames[game].items(plan),
        deadline: privateGame?.deadline(roundId) ?? at + duration, resume_owner: owner,
      });
      if (!round) {
        refusal = '本局未能保留，请重新开始。';
        return null;
      }
      active.id = roundId;
      active.writing = round;
      if (observation) mount(active, round);
      else started = { plan, roundId, snapshot: null };
      return null;
    });
    if (privateGame && active.id !== roundId) privateGame.interrupt(roundId, 'page_hidden');
    if (refusal) return refuse(refusal);
    return started ?? {};
  }

  function mountInsectIdle() {
    if (route !== 'insect-light' || current) return;
    const active = setupActive('insect-light');
    active.controller = mountInsectLight(play, {
      trained: Boolean(getFamily().protection.insectTrained),
      todayDone: finishedInsectToday(getFamily(), now()),
      run: active.run,
      now,
      onTrained: () => update(family => {
        family.protection.insectTrained = true;
        return null;
      }),
      startRound: selectedMode => startInsectFromShell(selectedMode),
      advanceLevel: nextLevel => advanceInsectLevel(active, active.id, nextLevel),
      onEvent(event) {
        if (active.writing) emitActiveEvent(active, active.id, event);
      },
      onFinish(summary) {
        notice.textContent = '';
        if (!active.writing) return;
        const unscored = insectScoredToday(active.family, active.writing);
        const points = unscored ? 0 : summary.points ?? 0;
        const settledAt = insectSettledAt(active.writing, active.at);
        if (points) recordCompletion(active.family.rewards, active.id, points, settledAt, 'insect-light');
        active.writing.summary = { points };
        if (active.writing.plan) {
          active.writing.plan.passed = summary.passed ?? summary.points ?? 0;
          if (Number.isInteger(summary.level)) active.writing.plan.level = summary.level;
          if (Array.isArray(summary.levels)) active.writing.plan.levels = structuredClone(summary.levels);
        }
        const statusNode = play.querySelector('[role="status"]');
        if (points && statusNode) statusNode.textContent = `本局完成，获得 ${points} 分。`;
        else if (unscored && statusNode) statusNode.textContent = UNSCORED_INSECT;
        if (unscored) active.controller?.setTodayDone?.({ passed: unscored.summary.points, note: UNSCORED_INSECT });
      },
    });
  }

  async function recover() {
    if (current || document.hidden) return;
    if (route === 'insect-light' && !openRound(getFamily(), 'insect-light')) {
      await update((family, at) => {
        settleExpiredInsect(family, at);
        return null;
      });
      if (!openRound(getFamily(), 'insect-light')) {
        mountInsectIdle();
        return;
      }
    }
    if (!openRound(getFamily(), route)) {
      mountDetectiveIdle();
      return;
    }
    const active = setupActive(route);
    await transact(active, (family, at, rollback) => {
      const round = openRound(family, active.game);
      if (active.game === 'insect-light') {
        settleExpiredInsect(family, at, { excludeRoundId: round?.round_id });
      }
      if (round && !document.hidden) attach(active, round, family, at, rollback);
      return null;
    });
    if (route === 'number-detective' && current === active && !active.controller) {
      // The saved round ended while being picked up; show the tray home again.
      const message = notice.textContent;
      current = undefined;
      mountDetectiveIdle();
      notice.textContent = message;
    } else if (!active.id) {
      if (route === 'insect-light') {
        active.controller?.dispose();
        current = undefined;
        mountInsectIdle();
      } else {
        closeController(active);
      }
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (current || !Object.hasOwn(newGames, route) || route === 'insect-light' || route === 'number-detective') return;
    const game = route;
    const token = ++revision;
    const roundId = localId();
    const selection = { mode: mode.value, difficulty: get('new-game-difficulty').value };
    const active = setupActive(game);
    notice.textContent = '';
    play.replaceChildren();

    function choosePlan(family, at, rollback) {
      if (token !== revision || document.hidden) return '已离开这款游戏。';
      if (rollback) return '设备时间往回调了，请家长核对时间。';
      const error = startMessage(family, game, at, selection.mode);
      if (error) return error;
      const seen = family.protection.rounds.filter(row => row.game === game).flatMap(row =>
        (row.item_ids ?? []).map(item_id => ({ ...row, item_id })));
      return newGames[game].plan({ ...selection, seen, date: shanghaiDate(at) }) ?? '这一档的题目暂时用完了。';
    }

    async function start() {
      let privatePlan;
      if (privateGame) {
        privatePlan = await update(choosePlan, { checkpoint: false });
        const error = typeof privatePlan === 'string' ? privatePlan : await privateGame.reserve(roundId, game, {
          plan: privatePlan, item: newGames[game].items(privatePlan)[0], duration: NEW_ROUND_MS,
        });
        if (error) {
          if (current === active) {
            notice.textContent = error;
            closeController(active);
          }
          return;
        }
      }

      await transact(active, (family, at, rollback) => {
        if (document.hidden) return '已离开这款游戏。';
        const existing = openRound(family, game);
        if (existing) {
          attach(active, existing, family, at, rollback);
          return null;
        }
        const plan = privatePlan ?? choosePlan(family, at, rollback);
        if (typeof plan === 'string') return plan;
        const round = reserveStart(family, game, selection.mode, at, roundId, {
          difficulty: selection.difficulty, condition: plan.condition, plan,
          item_ids: newGames[game].items(plan), deadline: privateGame?.deadline(roundId) ?? at + NEW_ROUND_MS,
          resume_owner: owner,
        });
        if (!round) return '本局未能保留，请重新开始。';
        active.writing = round;
        mount(active, round);
        return null;
      });
      if (privateGame && active.id !== roundId) privateGame.interrupt(roundId, 'page_hidden');
    }

    await start();
  });

  setupLimitSettings({ getFamily, update, refresh: () => { syncLegacy(); refresh(); } });
  navigate();
  return { refresh };
}

function setupLimitSettings({ getFamily, update, refresh }) {
  const dialog = get('limits-dialog');
  const content = get('limits-content');
  const message = get('limits-message');
  const field = (label, input) => {
    const node = document.createElement('label');
    node.append(label, input);
    return node;
  };
  function submitButton(label) {
    const node = document.createElement("button");
    node.textContent = label;
    node.type = 'submit';
    return node;
  }
  function gate() {
    const account = Boolean(globalThis.syntheticGame?.account);
    if (account) {
      const existing = globalThis.syntheticGame.parentGrant?.();
      if (existing) {
        void settings('parent-digit');
        return;
      }
      const form = document.createElement('form');
      form.className = 'reward-form';
      const input = document.createElement('input');
      Object.assign(input, { type: 'password', inputMode: 'numeric', maxLength: 6, minLength: 6, required: true, autocomplete: 'one-time-code' });
      const submit = submitButton('解锁家长设置');
      form.append(field('家长数字口令 ', input), submit);
      content.replaceChildren(form);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (submit.disabled) return;
        const value = input.value;
        input.value = '';
        if (!/^[0-9]{6}$/.test(value)) {
          message.textContent = '请输入 6 位数字家长口令。';
          return;
        }
        const current = () => dialog.open && form.isConnected;
        submit.disabled = true;
        try {
          await globalThis.syntheticGame.openParentGate(value);
          if (!current()) return;
          message.textContent = '';
          await settings('parent-digit');
        } catch (error) {
          if (!current()) return;
          message.textContent = error.message === 'parent_incorrect' ? '家长口令不正确，请再试一次。'
            : error.message === 'parent_locked' || Number.isSafeInteger(error.retryAfter)
              ? '试错次数太多，请稍后再试。'
              : error.message === 'parent_code_unavailable' ? '家长口令尚未设置，请联系运维。'
                : '暂时无法确认家长口令，请稍后再试。';
        } finally {
          submit.disabled = false;
        }
      });
      return;
    }
    const pin = getFamily().parent.pin;
    const form = document.createElement('form');
    const password = () => {
      const input = document.createElement('input');
      Object.assign(input, { type: 'password', inputMode: 'numeric', maxLength: 12, required: true });
      return input;
    };
    const input = password();
    const repeat = pin ? null : password();
    const submit = submitButton(pin ? '解锁限额设置' : '建立 PIN');
    form.className = 'reward-form';
    form.append(field('家长 PIN ', input));
    if (repeat) form.append(field('再输一次 PIN ', repeat));
    form.append(submit);
    const download = document.createElement('button');
    download.type = 'button';
    download.textContent = '导出普通玩法存档';
    download.onclick = () => {
      const url = URL.createObjectURL(new Blob([exportPlaySave(getFamily())], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'star-sudoku-play-save.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    form.append(download);
    content.replaceChildren(form);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled) return;
      const value = input.value;
      const matches = !repeat || repeat.value === value;
      input.value = '';
      if (repeat) repeat.value = '';
      if (!validPin(value) || !matches) {
        message.textContent = '请输入 6–12 位数字，两次输入需要相同。';
        return;
      }
      const current = () => dialog.open && form.isConnected;
      submit.disabled = true;
      try {
        const salt = pin?.salt ?? localId();
        const attempt = localId();
        let error = pin ? await update((family, at) => current()
          ? beginPinAttempt(family.parent, attempt, at) : '设置已关闭。') : null;
        if (!error && current()) {
          const digest = await pinDigest(value, salt);
          error = await update(family => {
            if (!current()) return '设置已关闭。';
            if (pin) return verifyPinAttempt(family.parent, attempt, digest);
            if (family.parent.pin) return '另一个页面已建立 PIN，请重新打开设置。';
            family.parent.pin = { salt, digest };
            return null;
          });
        }
        if (!current()) return;
        message.textContent = error || '';
        if (!error && pin) settings(salt);
        if (!error && !pin) {
          message.textContent = 'PIN 已建立，请再次输入以解锁。';
          gate();
        }
      } catch {
        if (current()) message.textContent = saveError;
      } finally {
        submit.disabled = false;
      }
    });
  }

  async function settings(salt) {
    const digitParent = salt === 'parent-digit';
    const account = Boolean(globalThis.syntheticGame?.account);
    const form = document.createElement('form');
    form.className = 'reward-form';
    let serverLimits = null;
    if (digitParent) {
      try {
        serverLimits = await globalThis.syntheticGame.parentRequest('/limits');
      } catch {
        globalThis.syntheticGame.clearParentGrant?.();
        message.textContent = '家长会话已失效，请重新输入口令。';
        gate();
        return;
      }
    }
    const controls = Object.entries(GAME_NAMES).map(([game, name]) => {
      const local = gameSetting(getFamily(), game);
      const remote = serverLimits?.games?.[game];
      const row = document.createElement('div');
      row.className = 'limits-row';
      const number = document.createElement('input');
      Object.assign(number, {
        type: 'number', min: digitParent ? 0 : 1, max: digitParent ? 100 : DAILY_LIMIT, step: 1, required: true,
        value: remote ? remote.daily_limit : local.dailyLimit,
      });
      number.setAttribute('aria-label', `${name}每日次数`);
      const pause = document.createElement('input');
      Object.assign(pause, { type: 'checkbox', checked: remote ? remote.paused : local.paused });
      pause.setAttribute('aria-label', `暂停${name}`);
      const observe = digitParent ? document.createElement('input') : null;
      if (observe) {
        Object.assign(observe, {
          type: 'number', min: 0, max: 100, step: 1, required: true, value: remote?.observation_limit ?? 0,
        });
        observe.setAttribute('aria-label', `${name}观察次数`);
      }
      const title = document.createElement('strong');
      title.textContent = name;
      const left = document.createElement('output');
      row.append(title, field('每日次数 ', number));
      if (observe) row.append(field('观察 ', observe));
      row.append(field('暂停 ', pause), left);
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.textContent = '重置今日次数';
      reset.setAttribute('aria-label', `重置${name}今日次数`);
      reset.onclick = () => confirmReset(game, name, number.valueAsNumber);
      row.append(reset);
      form.append(row);
      return { game, number, pause, observe, left };
    });
    const showLeft = () => {
      if (serverLimits) {
        for (const { game, left } of controls) {
          const value = serverLimits.games[game];
          left.textContent = value
            ? ` ${serverLimits.shanghai_date} · 剩余 ${value.remaining.total} 次`
            : '';
        }
        return;
      }
      const family = getFamily();
      const at = Date.now();
      for (const { game, left } of controls) {
        const play = remainingStarts(family, game, at, 'practice');
        left.textContent = ['egg-delivery', 'insect-light'].includes(game)
          ? ` 今日剩余：挑战 ${play} · 观察 ${remainingStarts(family, game, at, 'observation')}`
          : ` 今日剩余 ${play} 次`;
      }
    };
    showLeft();
    const confirmBox = document.createElement('div');
    confirmBox.className = 'limits-confirm';
    confirmBox.setAttribute('role', 'group');
    confirmBox.hidden = true;
    const locked = family => !dialog.open || !form.isConnected ||
      (digitParent ? !globalThis.syntheticGame.parentGrant?.() : family.parent.pin?.salt !== salt);
    function ask(text, label, work) {
      const prompt = document.createElement('p');
      prompt.textContent = text;
      const yes = document.createElement('button');
      yes.type = 'button';
      yes.textContent = label;
      const no = document.createElement('button');
      no.type = 'button';
      no.textContent = '取消';
      no.onclick = () => {
        confirmBox.hidden = true;
        confirmBox.replaceChildren();
        message.textContent = '未修改。';
      };
      yes.onclick = async () => {
        if (yes.disabled) return;
        yes.disabled = no.disabled = true;
        try {
          message.textContent = await work();
        } catch (error) {
          message.textContent = error.message === 'parent_session_required' || error.status === 401 || error.status === 403
            ? '家长会话已失效，请重新输入口令。' : saveError;
          if (error.message === 'parent_session_required' || error.status === 401 || error.status === 403) {
            globalThis.syntheticGame.clearParentGrant?.();
            gate();
            return;
          }
        }
        confirmBox.hidden = true;
        confirmBox.replaceChildren();
        showLeft();
        refresh();
      };
      confirmBox.replaceChildren(prompt, yes, no);
      confirmBox.hidden = false;
      confirmBox.scrollIntoView({ block: 'nearest' });
      yes.focus();
    }
    function confirmReset(game, name, limit) {
      const id = localId();
      const egg = game === 'egg-delivery' ? '可再开一局，今天已发过的奖不会再发；' : '';
      ask(`把「${name}」今天的次数恢复到 ${limit} 次？${egg}积分、成绩和暂停设置不变。`, '确认重置', async () => {
        if (digitParent) {
          const day = serverLimits.shanghai_date;
          const updated = await globalThis.syntheticGame.parentRequest('/limits/' + game + '/reset', 'POST', {
            reset_id: id, day,
          });
          serverLimits = updated;
          showLeft();
          await globalThis.syntheticGame.refreshQuota?.();
          return updated.reset.duplicate ? '这次重置已生效，未重复执行。' : `已重置「${name}」今天的次数。`;
        }
        const error = await update((family, at) => locked(family) ? '家长设置已锁定。' : resetLocalStarts(family, game, at, id));
        return error || `已重置「${name}」今天的次数。`;
      });
    }
    const credit = document.createElement('input');
    Object.assign(credit, { type: 'number', min: 1, max: PARENT_CREDIT_MAX, step: 1, inputMode: 'numeric', placeholder: '例如 5' });
    credit.setAttribute('aria-label', '加积分数');
    const creditButton = document.createElement('button');
    creditButton.type = 'button';
    creditButton.textContent = '给孩子加积分';
    creditButton.onclick = () => {
      const points = credit.valueAsNumber;
      if (!validCreditPoints(points)) {
        message.textContent = `请输入 1–${PARENT_CREDIT_MAX} 的整数积分。`;
        return;
      }
      const before = monthlyProgress(getFamily().rewards, Date.now()).available;
      const id = localId();
      ask(`孩子：可兑换 ${before} + ${points} = ${before + points} 分。确认加分？`, '确认加分', async () => {
        if (digitParent) {
          await globalThis.syntheticGame.parentRequest('/play-credit', 'POST', { credit_id: id, points });
          await globalThis.syntheticGame.sync?.();
          credit.value = '';
          return `已加 ${points} 分。`;
        }
        const error = await update((family, at) => {
          if (locked(family)) return '家长设置已锁定。';
          return recordParentCredit(family.rewards, id, points, at) ? null : '这笔加分已经记录。';
        });
        if (error) return error;
        credit.value = '';
        return `已加 ${points} 分，现在可兑换 ${monthlyProgress(getFamily().rewards, Date.now()).available} 分。`;
      });
    };
    const creditRow = document.createElement('div');
    creditRow.className = 'limits-row';
    const creditTitle = document.createElement('strong');
    creditTitle.textContent = '家长加分';
    creditRow.append(creditTitle, field('积分 ', credit), creditButton);
    form.append(creditRow, confirmBox);
    const submit = submitButton('保存每日限额');
    form.append(submit);
    const download = document.createElement('button');
    download.type = 'button';
    download.textContent = '导出普通玩法存档';
    download.onclick = () => {
      const url = URL.createObjectURL(new Blob([exportPlaySave(getFamily())], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'star-sudoku-play-save.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    form.append(download);
    content.replaceChildren(form);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        if (digitParent) {
          for (const { game, number, pause, observe } of controls) {
            serverLimits = await globalThis.syntheticGame.parentRequest('/limits/' + game, 'PUT', {
              daily_limit: number.valueAsNumber,
              observation_limit: observe.valueAsNumber,
              paused: pause.checked,
            });
          }
          await globalThis.syntheticGame.refreshQuota?.();
          if (form.isConnected) message.textContent = '每日限额已保存。';
        } else {
          const values = controls.map(({ game, number, pause }) => [game, {
            dailyLimit: number.valueAsNumber, paused: pause.checked,
          }]);
          const error = await update(family => {
            if (!dialog.open || !form.isConnected || family.parent.pin?.salt !== salt) return '家长设置已锁定。';
            if (values.some(([, value]) => !Number.isInteger(value.dailyLimit) ||
              value.dailyLimit < 1 || value.dailyLimit > DAILY_LIMIT)) return '每日次数请输入 1–3。';
            family.protection.settings = Object.fromEntries(values);
            return null;
          });
          if (form.isConnected) message.textContent = error || '每日限额已保存。';
        }
      } catch (error) {
        if (form.isConnected) {
          message.textContent = error.message === 'parent_session_required' || error.status === 401 || error.status === 403
            ? '家长会话已失效，请重新输入口令。' : saveError;
        }
        if (error.message === 'parent_session_required' || error.status === 401 || error.status === 403) {
          globalThis.syntheticGame.clearParentGrant?.();
          gate();
          return;
        }
      }
      submit.disabled = false;
      showLeft();
      refresh();
    });
    void account;
  }

  get('limits-open').addEventListener('click', () => {
    message.textContent = '';
    gate();
    dialog.showModal();
  });
  dialog.addEventListener('close', () => { if (!dialog.open) content.replaceChildren(); });
  window.addEventListener('pagehide', () => dialog.close());
}
