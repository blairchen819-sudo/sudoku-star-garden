import { button, gameFrame, shanghaiDate } from './games-common.js';
import {
  EGG_GAME,
  EGG_MEMORY_BANK_VERSION,
  OBSERVATION_ROUND_MS,
  createEggDelivery,
  createEggObservation,
  eggDailyTimeoutAt,
  anchorEggDaily,
  eggTrustedNow,
  needsEggAnchor,
  setEggDevice,
  expireEggDaily,
  planEggObservation,
  rollEggDaily,
  settleEggDaily,
  startEggLevel,
  syncEggPreview,
  toggleEggPause,
  walkEggStep,
} from './egg-delivery.js';
import {
  BOARD_SIZE,
  EGG_CELL_COUNT,
  EGG_GRID_SIZE,
  EGG_LANDMARKS,
  EGG_TERRAIN_NAMES,
  TEACHING_ROUTE,
  directionBetween,
  isWalkable,
  offsetCell,
  previewDurationMs,
} from './library/egg-routes.js';
import { gameSetting, localId, remainingStarts, reserveStart } from './family.js';

const get = id => document.getElementById(id);

const PARENT_PAUSED_NOTICE = '这款游戏已由家长暂停。';
const CLOCK_WAIT_NOTICE = '这台设备要先联网核对时间，核对好就能接着玩。';
const CLOCK_RETRY_MS = 10_000;

function assetImage(name, className) {
  const image = new Image();
  image.src = `./media/egg/${name}.svg`;
  image.alt = '';
  image.className = className;
  image.draggable = false;
  return image;
}

function positionLabel(cell) {
  return `第 ${Math.floor(cell / EGG_GRID_SIZE) + 1} 排第 ${cell % EGG_GRID_SIZE + 1} 格`;
}

const EGG_DEVICE_KEY = 'egg-delivery-device';

function eggDeviceId() {
  try {
    let id = localStorage.getItem(EGG_DEVICE_KEY);
    if (!/^[a-z0-9-]{8,64}$/.test(id ?? '')) {
      id = crypto.randomUUID();
      localStorage.setItem(EGG_DEVICE_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

export function setupEggMemory({
  getFamily,
  update: writeFamily,
  now,
  privateGame,
  startMessage,
  onQuotaChange,
  onObservationEvent = event => event,
}) {
  const root = get('egg-memory');
  if (!root) return null;
  setEggDevice(eggDeviceId());
  let clockAttempt = null;
  const currentOffset = () => privateGame ? (privateGame.clockOffset?.() ?? null) : 0;
  const update = (change, options) => writeFamily((family, at, rollback) => {
    anchorEggDaily(family, currentOffset());
    return change(family, at, rollback);
  }, options);
  const ui = {
    board: get('egg-board'),
    kicker: get('egg-kicker'),
    title: get('egg-title'),
    hint: get('egg-hint'),
    notice: get('egg-notice'),
    meter: get('egg-meter'),
    steps: get('egg-steps'),
    status: get('egg-status'),
    primary: get('egg-primary'),
    secondary: get('egg-secondary'),
    pause: get('egg-pause'),
    observe: get('egg-observe'),
    quota: get('egg-quota'),
    sheet: get('egg-sheet'),
    sheetTitle: get('egg-sheet-title'),
    sheetCopy: get('egg-sheet-copy'),
    sheetConfirm: get('egg-sheet-confirm'),
    sheetCancel: get('egg-sheet-cancel'),
  };

  if (privateGame?.account && !privateGame.collecting) {
    ui.observe.hidden = true;
    ui.observe.disabled = true;
  }

  let activity = 'daily'; // 'daily' | 'teaching' | 'observation'
  let teaching = null;
  let obsState = null;
  let obsWriter = null;
  let replayIndex = null;
  let localReady = false;
  let lastBeat = -1;
  let lastWalkPreviewRound = null;
  let timer = 0;
  let busy = false;
  let disposed = false;
  let active = false;

  const tiles = [];
  for (let cell = 0; cell < EGG_CELL_COUNT; cell++) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'tile';
    tile.dataset.cell = String(cell);
    tile.addEventListener('click', () => { void handleTileWalk(cell); });
    tile.addEventListener('keydown', event => {
      const dirKey = { ArrowUp: 'up', ArrowRight: 'right', ArrowDown: 'down', ArrowLeft: 'left' }[event.key];
      if (!dirKey) return;
      const layout = currentLayout();
      const neighbor = offsetCell(cell, dirKey, layout);
      if (neighbor >= 0) {
        event.preventDefault();
        moveFocus(neighbor);
      }
    });
    ui.board.append(tile);
    tiles.push(tile);
  }

  function currentLayout() {
    if (activity === 'daily') return getFamily().egg?.daily?.layout ?? '5x5-open';
    return '5x5-open';
  }

  function moveFocus(cell) {
    if (cell < 0 || cell >= tiles.length) return;
    tiles.forEach((tile, index) => { tile.tabIndex = index === cell ? 0 : -1; });
    tiles[cell].focus({ preventScroll: true });
  }

  function focusTitle() {
    if (active && !ui.sheet?.open) ui.title.focus({ preventScroll: true });
  }

  function setStatus(text) {
    ui.status.textContent = text;
  }

  function setNotice(text) {
    ui.notice.textContent = text || '';
    ui.notice.hidden = !text;
  }

  function setAction(buttonNode, label, action) {
    buttonNode.hidden = !label;
    buttonNode.textContent = label ?? '';
    buttonNode.disabled = false;
    buttonNode.onclick = action ?? null;
  }

  function setHeading(kicker, title, hint) {
    ui.kicker.textContent = kicker;
    ui.title.textContent = title;
    ui.hint.textContent = hint;
  }

  function setMeter(label, value) {
    ui.meter.replaceChildren();
    if (!label) return;
    const caption = document.createElement('span');
    const number = document.createElement('strong');
    caption.textContent = label;
    number.textContent = value;
    ui.meter.append(caption, number);
  }

  function setProgress(done, total) {
    ui.steps.replaceChildren();
    if (!total) return;
    const track = document.createElement('progress');
    track.max = total;
    track.value = done;
    track.setAttribute('aria-label', '本关步数');
    ui.steps.append(track, document.createTextNode(`${done} / ${total} 步`));
  }

  function confirmSheet(title, copy, label, action) {
    ui.sheetTitle.textContent = title;
    ui.sheetCopy.textContent = copy;
    setAction(ui.sheetConfirm, label, () => {
      ui.sheet.close();
      void action();
    });
    ui.sheet.showModal();
    ui.sheetCancel.focus();
  }

  ui.sheetCancel.onclick = () => ui.sheet.close();

  function drawBoard(view, phase, beat) {
    const layout = view?.layout ?? '5x5-open';
    const route = view?.route ?? [];
    const path = view?.path ?? [];
    const preview = phase === 'preview' && beat >= 0;
    const replay = phase === 'replay';
    const moving = phase === 'walk' && !view?.paused && !view?.blocked;
    const arrowIndex = replay ? replayIndex : beat;
    const showingRoute = preview || replay;
    const origin = showingRoute ? route[arrowIndex] : moving ? path.at(-1)
      : phase === 'home' ? 12 : -1;
    const nest = showingRoute ? route.at(-1) : -1;
    ui.board.dataset.phase = phase;

    tiles.forEach((tile, cell) => {
      const walkable = isWalkable(cell, layout);
      const canWalk = moving && walkable && Boolean(directionBetween(origin, cell, layout));
      const children = [];
      let label = positionLabel(cell);
      if (!walkable) {
        children.push(assetImage('rocks', 'terrain'));
        label += '，石头障碍，不可走';
      } else if (EGG_LANDMARKS[cell]) {
        children.push(assetImage(EGG_LANDMARKS[cell], 'terrain'));
        label += `，${EGG_TERRAIN_NAMES[EGG_LANDMARKS[cell]]}`;
      }
      tile.toggleAttribute('data-blocked', !walkable);
      tile.toggleAttribute('data-current', cell === origin);
      tile.toggleAttribute('data-beat', showingRoute && cell === origin);
      tile.toggleAttribute('data-neighbor', canWalk);
      tile.setAttribute('aria-disabled', String(!canWalk));
      tile.tabIndex = moving && cell === origin ? 0 : -1;
      if (cell === nest) {
        children.push(assetImage('nest', 'nest'));
        label += '，蛋巢';
      }
      if (cell === origin) {
        children.push(assetImage('dino', 'piece'));
        label += '，小恐龙在这里';
        if (showingRoute && arrowIndex < route.length - 1) {
          const move = directionBetween(cell, route[arrowIndex + 1], layout);
          if (move) {
            const arrow = document.createElement('span');
            arrow.className = 'arrow';
            arrow.textContent = move.glyph;
            arrow.setAttribute('aria-hidden', 'true');
            children.push(arrow);
            label += `，第 ${arrowIndex + 1} 步向${move.name}`;
          }
        }
      }
      tile.setAttribute('aria-label', label);
      tile.replaceChildren(...children);
    });
  }

  async function runSerialized(work) {
    if (busy || disposed) return;
    busy = true;
    try {
      await work();
    } finally {
      busy = false;
      if (active) render();
    }
  }

  let acknowledgedServerDay = null;

  function effectiveToday(at, family = null) {
    const localDay = shanghaiDate(at);
    const remoteDay = privateGame?.serverDay?.();
    if (!acknowledgedServerDay && family?.egg?.last?.day === localDay && remoteDay && remoteDay > localDay) {
      acknowledgedServerDay = remoteDay;
    }
    return acknowledgedServerDay && acknowledgedServerDay > localDay ? acknowledgedServerDay : localDay;
  }

  function currentDailyView(family, at) {
    const daily = family.egg?.daily;
    const playLeft = remainingStarts(family, EGG_GAME, at, 'practice');
    // First settle leaves a settled daily on disk; a remote parent reset restores
    // play quota without clearing it. Ignore that settled shell when a start remains.
    if (daily && daily.day === shanghaiDate(eggTrustedNow(daily, at))) {
      if (daily.settled && playLeft) return null;
      return daily;
    }
    const today = effectiveToday(at, family);
    // After a parent reset, egg.last still holds today's first award while another
    // start is allowed — stay on home so the primary button can open a replay.
    // A live booking (quota already spent on POST /game/rounds) must not fall back
    // to the synthetic "done" shell, or beginDailyChallenge exits without a route.
    const held = readHeldRecord();
    const liveBooking = Boolean(held && typeof held.id === 'string' &&
      (privateGame?.hasReservation?.(held.id) || (!held.confirmed && playLeft)));
    if (family.egg?.last?.day === today && !playLeft && !liveBooking) {
      return {
        phase: 'done',
        length: Math.max(3, family.egg.last.bestPassed || 3),
        bestPassed: family.egg.last.bestPassed,
        route: [],
        path: [],
        layout: '5x5-open',
        paused: false,
        settled: true,
        note: null,
      };
    }
    return null;
  }

  function activeRoundRecord(family, roundId) {
    return family.protection.rounds.find(row => row.game === EGG_GAME && row.round_id === roundId);
  }

  function openObservationRound(family) {
    return family.protection.rounds.findLast(row =>
      row.game === EGG_GAME && row.mode === 'observation' && row.plan?.bank_version === EGG_MEMORY_BANK_VERSION &&
      !row.end_reason && (!privateGame || row.imported_play || privateGame.canResume(row.round_id)));
  }

  function flushObsEvents(roundId, imported, events) {
    if (imported || !privateGame?.canResume(roundId)) return;
    for (const event of events) privateGame.renderer(roundId, onObservationEvent(event));
  }

  async function runObsAction(action, state = obsState) {
    if (!state) return false;
    const current = state;
    const pending = [];
    let imported = false;
    let applied = false;
    const result = await update((family, at) => {
      const round = activeRoundRecord(family, current.roundId);
      if (!round || round.end_reason) return null;
      imported = Boolean(round.imported_play);
      const actionWriter = { pending, writing: round };
      obsWriter = actionWriter;
      try {
        const value = action(family, at, round, current.controller);
        applied = true;
        return value;
      } finally {
        obsWriter = null;
        if (actionWriter.writing && !actionWriter.writing.end_reason) {
          actionWriter.writing.snapshot = current.controller.snapshot();
        } else if (actionWriter.writing) {
          delete actionWriter.writing.snapshot;
        }
      }
    });
    if (typeof result === 'string') {
      // Only persisted transitions may produce events; rebuild from the saved snapshot.
      const round = activeRoundRecord(getFamily(), current.roundId);
      if (obsState === current && round && !round.end_reason) {
        current.controller = buildObsController(current.roundId, round.plan, round.snapshot);
      }
      setNotice(result);
      return false;
    }
    if (applied) flushObsEvents(current.roundId, imported, pending);
    return applied;
  }

  function buildObsController(roundId, plan, snapshot) {
    return createEggObservation(plan, {
      roundId,
      now,
      snapshot,
      onEvent(event) {
        if (!obsWriter) return;
        obsWriter.pending.push(event);
        if (event.event_type === 'round_end' && obsWriter.writing) {
          obsWriter.writing.end_reason = event.end_reason;
          obsWriter.writing.summary = { points: 0 };
        }
      },
      onFinish() {
        if (obsWriter?.writing) obsWriter.writing.summary = { points: 0 };
      },
    });
  }

  function syncObservationObject(at) {
    if (!obsState) return;
    const family = getFamily();
    const round = activeRoundRecord(family, obsState.roundId);
    const parentPaused = gameSetting(family, EGG_GAME).paused;
    if (!round || round.end_reason) {
      obsState = null;
      if (activity === 'observation') activity = 'daily';
      return;
    }
    if (parentPaused || (obsState.deadline && at >= obsState.deadline)) {
      const reason = parentPaused ? 'parent_pause' : 'timeout';
      void finishObservation(reason).then(() => render());
      return;
    }
    if (obsState.controller.phase === 'preview' && at >= obsState.controller.deadline) {
      void runObsAction((_family, _at, _round, ctrl) => {
        if (ctrl.hidePreview()) {
          setStatus('路线已藏好。现在走。');
          moveFocus(ctrl.path[0]);
        }
        return null;
      }).then(() => render());
    }
  }

  async function finishObservation(reason, state = obsState) {
    if (!state) return;
    await runObsAction((_family, _at, round, ctrl) => {
      ctrl.interrupt(reason);
      if (!round.end_reason) round.end_reason = reason;
      round.summary = { points: 0 };
      return null;
    }, state);
  }

  // A start the server has booked but this device could not save is reused by
  // the next tap instead of spending the day's only start again.
  const heldKey = privateGame ? (privateGame.savePrefix ?? '') + 'egg-held-start' : null;
  let heldMemory = null;
  function holdStart(id, day, confirmed = false) {
    const record = id && day
      ? { ...(privateGame?.epoch != null ? { epoch: privateGame.epoch } : {}), id, day, confirmed: Boolean(confirmed) }
      : null;
    heldMemory = record;
    for (const store of [localStorage, sessionStorage]) {
      try {
        if (record) store.setItem(heldKey, JSON.stringify(record));
        else store.removeItem(heldKey);
      } catch { /* Another storage tier or in-memory state keeps the booking reusable. */ }
    }
  }
  function readHeldRecord() {
    for (const store of [localStorage, sessionStorage]) {
      try {
        const parsed = JSON.parse(store.getItem(heldKey) ?? 'null');
        if (parsed) return parsed;
      } catch { /* Fall back to remaining tiers. */ }
    }
    return heldMemory;
  }
  function serverCalendarDay(at, family) {
    const remoteDay = privateGame?.serverDay?.();
    if (remoteDay) return remoteDay;
    const offset = currentOffset();
    if (Number.isFinite(offset)) return shanghaiDate(at + offset);
    return effectiveToday(at, family);
  }
  function heldStart(family) {
    if (!heldKey) return null;
    const held = readHeldRecord();
    if (!held) return null;
    const at = now();
    const localToday = effectiveToday(at, family);
    const serverToday = serverCalendarDay(at, family);
    const epochMatch = privateGame?.epoch == null || held.epoch == null || held.epoch === privateGame.epoch;
    const localHeld = Boolean(typeof held.id === 'string' && privateGame?.hasReservation?.(held.id));
    const targetDay = privateGame?.offline?.() ? localToday : serverToday;
    // An unconfirmed pre-midnight tap whose request reached the server just after
    // midnight still recovers today's single challenge when today's quota is 0.
    const midnightSpan = !localHeld && !held.confirmed && typeof held.day === 'string' &&
      Date.parse(`${serverToday}T00:00:00+08:00`) - Date.parse(`${held.day}T00:00:00+08:00`) === 86_400_000 &&
      !remainingStarts(family, EGG_GAME, at, 'practice');
    const dayUsable = typeof held.day === 'string' && (held.day >= targetDay || midnightSpan);
    const alreadyOpen = family.protection?.rounds?.some(row => row.round_id === held.id);
    const awardSettledToday = family.egg?.last?.day === targetDay;
    // Parent reset reopens today while egg.last still marks the first award; the
    // held / reserved booking is the remaining start, not a duplicate first play.
    const replayReopen = awardSettledToday && !family.egg?.daily &&
      (localHeld || Boolean(privateGame?.hasReservation?.(held.id)) || !held.confirmed);
    const notSettled = (!awardSettledToday &&
      (midnightSpan || family.egg?.last?.day !== held.day)) || replayReopen;
    const usable = epochMatch && typeof held.id === 'string' && dayUsable &&
      !family.egg?.daily && notSettled && !alreadyOpen;
    if (usable) return held.id;
    // A confirmed booking from an earlier server day stays recorded until the
    // start click has checked the parent pause and released it. Clearing it
    // here would let that same click spend today's quota on a new round.
    const confirmedStale = Boolean(held.confirmed) && epochMatch && typeof held.id === 'string' &&
      typeof held.day === 'string' && !privateGame?.offline?.() && held.day < serverToday &&
      privateGame?.hasReservation?.(held.id);
    if (confirmedStale) return null;
    holdStart(null);
    return null;
  }

  async function beginDailyChallenge() {
    await runSerialized(async () => {
      const at = now();
      const rollMsg = await update((family, t) => {
        if (needsEggAnchor(family.egg?.daily)) return CLOCK_WAIT_NOTICE;
        rollEggDaily(family, t);
        return null;
      }, { checkpoint: false });
      if (rollMsg) {
        setNotice(rollMsg);
        return;
      }
      if (privateGame) await privateGame.refreshQuota?.();
      await update((family, t) => {
        // After a parent reset, drop the settled daily so the challenge can reopen.
        if (family.egg?.daily?.settled && remainingStarts(family, EGG_GAME, t, 'practice')) {
          family.egg.daily = null;
        }
        return null;
      }, { checkpoint: false });
      const family = getFamily();
      if (gameSetting(family, EGG_GAME).paused) {
        setNotice(PARENT_PAUSED_NOTICE);
        return;
      }
      const expiredHold = readHeldRecord();
      const expiredEpoch = privateGame?.epoch == null || expiredHold?.epoch == null || expiredHold?.epoch === privateGame.epoch;
      const expiredServerDay = serverCalendarDay(at, family);
      if (expiredHold?.confirmed && expiredEpoch && typeof expiredHold.id === 'string' &&
          typeof expiredHold.day === 'string' && !privateGame.offline?.() && expiredHold.day < expiredServerDay &&
          privateGame.hasReservation?.(expiredHold.id)) {
        privateGame.consumeReservation(expiredHold.id);
        holdStart(null);
        setNotice('已到新的一天，请重新点开始。');
        return;
      }
      const held = heldStart(family);
      const blocked = !held && startMessage(family, EGG_GAME, at, 'practice');
      if (blocked) {
        setNotice(blocked);
        return;
      }
      const roundId = held ?? localId();
      const bookingDay = privateGame?.offline?.() ? effectiveToday(at, family) : serverCalendarDay(at, family);
      // The ID is kept before booking so a lost receipt or a reload before the
      // first save asks the server for the same start again.
      if (privateGame && !held) holdStart(roundId, bookingDay, false);
      // Only skip reserve when an unconsumed start reservation is still held;
      // otherwise re-acquire the reservation idempotently from the server or slot.
      if (privateGame && !(held && privateGame.hasReservation?.(held))) {
        const error = await privateGame.reserve(roundId, EGG_GAME, {
          mode: 'play',
          bankVersion: EGG_MEMORY_BANK_VERSION,
        });
        if (error) {
          // A paused game keeps its booking for when the parent resumes it.
          const refusal = privateGame.startRefusal?.(roundId);
          if (refusal && refusal !== 'game_paused') holdStart(null);
          setNotice(error);
          await privateGame.sync?.();
          return;
        }
      }
      const msg = await update((fam, t, rollback) => {
        if (rollback) return '设备时间往回调了，请家长核对时间。';
        const reservedDay = privateGame?.roundDay?.(roundId);
        const trustedStartAt = privateGame?.roundStartedAt?.(roundId);
        rollEggDaily(fam, Number.isFinite(trustedStartAt) ? trustedStartAt : t);
        // Only an in-progress daily blocks reopen. Settled / synthetic "done" after
        // egg.last must not abort once the server already accepted this booking.
        const existingDaily = currentDailyView(fam, t);
        if (existingDaily && !existingDaily.settled) return null;
        const message = !privateGame && startMessage(fam, EGG_GAME, t, 'practice');
        if (message) return message;
        // The server's booking day wins. A booking on a day that has already
        // ended (locally or on the server) is refused; one on the server's
        // next day is played on it.
        const serverDay = privateGame && !privateGame.offline?.() ? serverCalendarDay(t, fam) : null;
        const bookingExpired = Boolean(reservedDay && (reservedDay < effectiveToday(t, fam) || (serverDay && reservedDay < serverDay)));
        if (!bookingExpired && reservedDay && reservedDay > shanghaiDate(t)) acknowledgedServerDay = reservedDay;
        const startAt = Number.isFinite(trustedStartAt) ? trustedStartAt : t;
        const targetDay = reservedDay ?? shanghaiDate(startAt);
        const replay = fam.egg?.last?.day === targetDay;
        const bookingHeld = Boolean(privateGame?.hasReservation?.(roundId) || heldStart(fam) === roundId ||
          fam.protection.rounds.some(row => row.round_id === roundId && row.game === EGG_GAME && !row.end_reason));
        // Quota is already 0 after a successful POST /game/rounds; a held booking
        // is the proof that this reopen still owns today's remaining start.
        if (!bookingExpired && replay && !remainingStarts(fam, EGG_GAME, t, 'practice') && !bookingHeld) {
          return '今天的挑战已经开始或结束了。';
        }
        if (gameSetting(fam, EGG_GAME).paused) return PARENT_PAUSED_NOTICE;
        if (bookingExpired) {
          privateGame?.consumeReservation?.(roundId);
          return '已到新的一天，请重新点开始。';
        }
        const reserved = reserveStart(fam, EGG_GAME, 'practice', startAt, roundId, {
          plan: { mode: 'play', bank_version: EGG_MEMORY_BANK_VERSION },
        });
        if (!reserved) return '本局未能保留，请重新开始。';
        const outcome = startEggLevel(fam, t, {
          roundId,
          day: reservedDay ?? undefined,
          trustedStartAt: trustedStartAt ?? undefined,
          length: 3,
          replay,
        });
        if (outcome.error) {
          fam.protection.rounds = fam.protection.rounds.filter(row => row.round_id !== roundId);
          privateGame?.restoreReservation?.(roundId);
          return '今天的挑战已经开始或结束了。';
        }
        lastBeat = -1;
        return null;
      });
      if (privateGame) {
        const reservedDay = privateGame.roundDay?.(roundId);
        holdStart(roundId, reservedDay ?? bookingDay, Boolean(reservedDay));
        heldStart(getFamily());
      }
      if (msg) setNotice(msg);
      else {
        localReady = false;
        setNotice('');
        focusTitle();
      }
      onQuotaChange?.();
    });
  }

  async function advanceDailyLevel(nextLength) {
    await runSerialized(async () => {
      let pendingEnd = null;
      const msg = await update((family, t, rollback) => {
        if (rollback) return '设备时间往回调了，请家长核对时间。';
        if (needsEggAnchor(family.egg?.daily)) return CLOCK_WAIT_NOTICE;
        if (rollEggDaily(family, t)) return '已跨到新的一天，昨天已按最高步数结算。';
        if (gameSetting(family, EGG_GAME).paused) return '这款游戏已由家长暂停。';
        const outcome = startEggLevel(family, t, { length: nextLength });
        if (outcome.error) return '当前状态已更新，请重新核对。';
        if (outcome.exhausted && family.egg.daily?.roundId) {
          pendingEnd = {
            roundId: family.egg.daily.roundId,
            imported: Boolean(activeRoundRecord(family, family.egg.daily.roundId)?.imported_play),
            endReason: outcome.settled?.points >= 3 ? 'completed' : 'manual',
          };
        }
        lastBeat = -1;
        return null;
      });
      if (pendingEnd && privateGame && !pendingEnd.imported) {
        privateGame.emit(pendingEnd.roundId, { event_type: 'end', end_reason: pendingEnd.endReason });
      }
      if (msg) setNotice(msg);
      else {
        setNotice('');
        focusTitle();
      }
      onQuotaChange?.();
    });
  }

  async function endDailyChallenge() {
    await runSerialized(async () => {
      let pendingEnd = null;
      const msg = await update((family, t) => {
        if (needsEggAnchor(family.egg?.daily)) return CLOCK_WAIT_NOTICE;
        if (rollEggDaily(family, t)) return null;
        const daily = family.egg?.daily;
        if (!daily || daily.settled) return null;
        const settled = settleEggDaily(family, t, 'manual_end');
        if (settled) {
          pendingEnd = {
            roundId: daily.roundId,
            imported: Boolean(activeRoundRecord(family, daily.roundId)?.imported_play),
            endReason: settled.points >= 3 ? 'completed' : 'manual',
          };
        }
        return null;
      });
      if (pendingEnd && privateGame && !pendingEnd.imported) {
        privateGame.emit(pendingEnd.roundId, { event_type: 'end', end_reason: pendingEnd.endReason });
      }
      if (msg) setNotice(msg);
      render();
      focusTitle();
      onQuotaChange?.();
    });
  }

  let expiring = false;
  async function expireDaily() {
    if (expiring) return false;
    expiring = true;
    let settledNow = false;
    try {
      await runSerialized(async () => {
        let pendingEnd = null;
        await update((family, t) => {
          const daily = family.egg?.daily;
          if (needsEggAnchor(daily)) return null;
          const settled = expireEggDaily(family, t);
          if (settled) {
            pendingEnd = {
              roundId: daily.roundId,
              imported: Boolean(activeRoundRecord(family, daily.roundId)?.imported_play),
              endReason: settled.points >= 3 ? 'completed' : 'timeout',
            };
          }
          return null;
        });
        if (pendingEnd && privateGame && !pendingEnd.imported) {
          privateGame.emit(pendingEnd.roundId, { event_type: 'end', end_reason: pendingEnd.endReason });
        }
        if (pendingEnd) {
          settledNow = true;
          focusTitle();
          onQuotaChange?.();
        }
      });
    } finally {
      expiring = false;
    }
    return settledNow;
  }

  async function setDailyPaused(paused) {
    await runSerialized(async () => {
      let resumedWalkCell = -1;
      await update((family, t) => {
        if (needsEggAnchor(family.egg?.daily)) return null;
        if (rollEggDaily(family, t)) return null;
        toggleEggPause(family, paused, t);
        if (!paused && family.egg?.daily?.phase === 'walk') {
          resumedWalkCell = family.egg.daily.path.at(-1) ?? -1;
        }
        return null;
      });
      if (resumedWalkCell >= 0) moveFocus(resumedWalkCell);
      else focusTitle();
    });
  }

  function startTeaching() {
    activity = 'teaching';
    replayIndex = null;
    teaching = {
      phase: 'ready',
      length: TEACHING_ROUTE.length,
      layout: TEACHING_ROUTE.layout,
      route: [...TEACHING_ROUTE.cells],
      path: [TEACHING_ROUTE.cells[0]],
      deadline: 0,
      paused: false,
    };
    lastBeat = -1;
    setNotice('');
    render();
    focusTitle();
  }

  function startTeachingPreview() {
    if (!teaching) return;
    teaching.phase = 'preview';
    teaching.path = [teaching.route[0]];
    teaching.deadline = now() + previewDurationMs(teaching.length);
    teaching.paused = false;
    lastBeat = -1;
    render();
    focusTitle();
  }

  function finishTeaching() {
    if (teaching) teaching.phase = 'done';
    void update(family => {
      family.egg.taught = true;
      return null;
    });
    render();
    focusTitle();
  }

  function exitTeachingToDaily() {
    teaching = null;
    activity = 'daily';
    replayIndex = null;
    setNotice('');
    render();
    focusTitle();
  }

  async function startObservation() {
    await runSerialized(async () => {
      if (privateGame?.account && !privateGame.collecting) {
        setNotice('需要家长同意行为采集后才能进行观察。');
        return;
      }
      const at = now();
      if (privateGame) await privateGame.refreshQuota?.();
      const family = getFamily();
      const blocked = startMessage(family, EGG_GAME, at, 'observation');
      if (blocked) {
        setNotice(blocked);
        return;
      }
      const roundId = localId();
      let plan;
      if (privateGame) {
        const draftPlan = {
          mode: 'observation',
          bank_version: EGG_MEMORY_BANK_VERSION,
          difficulty: 'step-3',
          condition: 'fixed-3step-6s-no-rewatch',
          item_id: 'egg-obs-01',
        };
        const error = await privateGame.reserve(roundId, EGG_GAME, {
          mode: 'observation',
          difficulty: 'step-3',
          duration: OBSERVATION_ROUND_MS,
          bankVersion: EGG_MEMORY_BANK_VERSION,
          plan: draftPlan,
          item: draftPlan.item_id,
        });
        if (error) {
          setNotice(error);
          return;
        }
        plan = privateGame.roundPlan(roundId);
      } else {
        const seenIds = [
          ...(family.egg?.obsSeen ?? []),
          ...family.protection.rounds.filter(row => row.game === EGG_GAME && row.mode === 'observation')
            .flatMap(row => row.item_ids ?? []),
        ];
        plan = planEggObservation({ seen: seenIds, date: shanghaiDate(at) });
      }
      if (!plan?.routes?.length) {
        setNotice('观察题库已全部使用完。');
        return;
      }
      const pending = [];
      let imported = false;
      const msg = await update((fam, t, rollback) => {
        if (rollback) return '设备时间往回调了，请家长核对时间。';
        const message = !privateGame && startMessage(fam, EGG_GAME, t, 'observation');
        if (message) return message;
        const deadline = privateGame?.deadline(roundId) ?? t + OBSERVATION_ROUND_MS;
        const round = reserveStart(fam, EGG_GAME, 'observation', t, roundId, {
          difficulty: plan.difficulty,
          condition: plan.condition,
          plan,
          item_ids: [plan.item_id, ...plan.routes.map(r => r.id)],
          deadline,
        });
        if (!round) return '本次观察未能开始，请重试。';
        imported = Boolean(round.imported_play);
        if (!privateGame && !fam.egg.obsSeen.includes(plan.item_id)) {
          fam.egg.obsSeen.push(plan.item_id);
        }
        obsState = { roundId, controller: null, deadline, plan, done: false };
        obsWriter = { pending, writing: round };
        try {
          obsState.controller = buildObsController(roundId, plan);
          round.snapshot = obsState.controller.snapshot();
        } finally {
          obsWriter = null;
        }
        activity = 'observation';
        replayIndex = null;
        lastBeat = -1;
        return null;
      });
      if (msg) {
        obsState = null;
        setNotice(msg);
      } else {
        flushObsEvents(roundId, imported, pending);
        setNotice('');
        focusTitle();
      }
      onQuotaChange?.();
    });
  }

  async function handleTileWalk(cell) {
    if (busy || disposed) return;
    if (activity === 'teaching') {
      if (!teaching || teaching.phase !== 'walk' || teaching.paused) return;
      const move = directionBetween(teaching.path.at(-1), cell, teaching.layout);
      if (!move) return;
      teaching.path.push(cell);
      if (teaching.path.length <= teaching.length) {
        render();
        moveFocus(cell);
        setStatus(`已走 ${teaching.path.length - 1} 步。`);
        return;
      }
      const ok = teaching.path.every((sq, i) => sq === teaching.route[i]);
      teaching.note = ok ? '示范路线走对啦！现在可以开始今日挑战了。' : '小恐龙偏离了路线。没关系，可以再试一次或直接开始今日挑战。';
      finishTeaching();
      return;
    }

    if (activity === 'observation') {
      await runSerialized(async () => {
        if (!obsState || obsState.controller.phase !== 'walk' || obsState.controller.paused) return;
        let result = null;
        const saved = await runObsAction((_family, _at, _round, ctrl) => {
          result = ctrl.walk(cell);
          return null;
        });
        if (!saved || !result || !obsState) return;
        if (result.phase === 'walk') {
          moveFocus(cell);
          setStatus(`已走 ${result.walked} 步。`);
        } else if (result.phase === 'ended') {
          obsState.done = true;
          focusTitle();
        } else {
          focusTitle();
        }
        onQuotaChange?.();
      });
      return;
    }

    // Daily challenge walk
    await runSerialized(async () => {
      let movedCell = -1;
      let settledNow = false;
      let passedNow = false;
      let walkedCount = 0;
      let pendingEnd = null;
      const msg = await update((family, t, rollback) => {
        if (rollback) return '设备时间往回调了，请家长核对时间。';
        if (needsEggAnchor(family.egg?.daily)) return CLOCK_WAIT_NOTICE;
        if (gameSetting(family, EGG_GAME).paused) return '这款游戏已由家长暂停。';
        const res = walkEggStep(family, cell, t);
        if (!res) return null;
        if (res.rolled) return '已跨到新的一天，昨天已按最高步数结算。';
        if (res.phase === 'walk') {
          movedCell = cell;
          walkedCount = res.walked;
        } else if (res.phase === 'passed') {
          passedNow = true;
        } else if (res.phase === 'done') {
          settledNow = true;
          const daily = family.egg?.daily;
          if (daily) {
            pendingEnd = {
              roundId: daily.roundId,
              imported: Boolean(activeRoundRecord(family, daily.roundId)?.imported_play),
              endReason: res.points >= 3 ? 'completed' : res.reason === 'timeout' ? 'timeout' : 'manual',
            };
          }
        }
        return null;
      });
      if (pendingEnd && privateGame && !pendingEnd.imported) {
        privateGame.emit(pendingEnd.roundId, { event_type: 'end', end_reason: pendingEnd.endReason });
      }
      if (msg) setNotice(msg);
      if (movedCell >= 0) {
        render();
        moveFocus(movedCell);
        setStatus(`已走 ${walkedCount} 步。`);
      } else if (passedNow || settledNow) {
        render();
        focusTitle();
      }
      if (settledNow) onQuotaChange?.();
    });
  }

  function renderQuota(family, at) {
    const paused = gameSetting(family, EGG_GAME).paused;
    const obsRemaining = remainingStarts(family, EGG_GAME, at, 'observation');
    const playRemaining = remainingStarts(family, EGG_GAME, at, 'practice');
    const today = effectiveToday(at, family);
    const doneToday = family.egg?.last?.day === today || family.egg?.daily?.settled;
    if (paused) {
      ui.quota.textContent = '家长已暂停';
    } else if (privateGame?.offline() && !playRemaining && !doneToday) {
      ui.quota.textContent = '请联网后开新局';
    } else if (doneToday) {
      ui.quota.textContent = `今日挑战已完成 · 可观察 ${obsRemaining} 次`;
    } else {
      ui.quota.textContent = `今日挑战剩余 ${playRemaining} 次`;
    }
  }

  function measureClock(daily, at) {
    if (clockAttempt?.running) return;
    if (clockAttempt?.roundId === daily.roundId && Math.abs(at - clockAttempt.at) < CLOCK_RETRY_MS) return;
    const offset = currentOffset();
    if (!Number.isFinite(offset) && (!privateGame || privateGame.offline?.())) return;
    const attempt = { roundId: daily.roundId, at, running: true };
    clockAttempt = attempt;
    const measured = Number.isFinite(offset) ? Promise.resolve(offset) : privateGame.ensureClockOffset?.();
    void Promise.resolve(measured)
      .then(value => Number.isFinite(value) ? update(() => null) : null)
      .catch(() => null)
      .finally(() => {
        attempt.running = false;
        render();
      });
  }

  function render() {
    if (!active || disposed) return;
    clearTimeout(timer);
    const at = now();
    const family = getFamily();
    const today = effectiveToday(at, family);

    // Drop the settled first-award shell once a parent reset restores a start.
    if (family.egg?.daily?.settled && remainingStarts(family, EGG_GAME, at, 'practice')) {
      void update((f, t) => {
        if (f.egg?.daily?.settled && remainingStarts(f, EGG_GAME, t, 'practice')) f.egg.daily = null;
        return null;
      }, { checkpoint: false }).then(() => render());
      return;
    }

    const picked = family.egg?.daily;
    // A challenge picked up from another device stays on hold, with no route
    // shown and nothing settled, until its times can be moved onto this clock.
    const clockWait = needsEggAnchor(picked);
    if (clockWait) measureClock(picked, at);
    if (!clockWait && picked && picked.day !== shanghaiDate(eggTrustedNow(picked, at))) {
      void update((f, t) => {
        rollEggDaily(f, t);
        return null;
      }).then(() => render());
      return;
    }

    syncObservationObject(at);
    renderQuota(family, at);

    const parentPaused = gameSetting(family, EGG_GAME).paused;
    const hideObserve = Boolean(privateGame?.account && !privateGame.collecting);

    if (activity === 'teaching' && teaching) {
      if (teaching.phase === 'preview' && at >= teaching.deadline) {
        teaching.phase = 'walk';
        teaching.path = [teaching.route[0]];
        setStatus('路线已藏好。现在走。');
        lastWalkPreviewRound = 'teaching';
      }
      const phase = teaching.phase;
      const preview = phase === 'preview';
      const elapsed = preview ? previewDurationMs(teaching.length) - (teaching.deadline - at) : 0;
      const beatLen = preview ? previewDurationMs(teaching.length) / teaching.length : 0;
      const beat = preview && !teaching.paused && !document.hidden
        ? Math.min(teaching.length - 1, Math.floor(Math.max(0, elapsed) / beatLen))
        : -1;
      drawBoard(teaching, phase, beat);
      setProgress(0, 0);
      setMeter();
      setAction(ui.primary);
      setAction(ui.secondary);
      setAction(ui.pause);
      ui.observe.hidden = true;

      if (phase === 'ready') {
        setHeading('练习一下', `${teaching.length} 步示范`, '先看小恐龙怎么走，这次不计入今日挑战和积分。');
        setAction(ui.primary, '开始看路线', startTeachingPreview);
        setAction(ui.secondary, '返回挑战入口', exitTeachingToDaily);
      } else if (preview) {
        setHeading('练习一下', '先记路线', '跟着箭头，一步一步看。');
        setProgress(Math.max(1, beat + 1), teaching.length);
        if (beat >= 0 && lastBeat !== beat) {
          const move = directionBetween(teaching.route[beat], teaching.route[beat + 1], teaching.layout);
          if (move) setStatus(`第 ${beat + 1} 步，向${move.name}。`);
          lastBeat = beat;
        }
        const nextBeatIn = beatLen - elapsed % beatLen;
        timer = setTimeout(render, Math.max(20, Math.min(nextBeatIn + 5, teaching.deadline - at)));
      } else if (phase === 'walk') {
        const walked = teaching.path.length - 1;
        setHeading('练习一下', '现在走', '点小恐龙旁边的一格。需要时可以点提示。');
        setProgress(walked, teaching.length);
        setAction(ui.secondary, '提示一步', () => {
          const idx = teaching.path.length - 1;
          const nextCell = teaching.route[idx + 1];
          const move = nextCell != null ? directionBetween(teaching.path.at(-1), nextCell, teaching.layout) : null;
          setStatus(move ? `提示：下一步向${move.name}。` : '小恐龙偏离了示范路线，继续点相邻格或结束练习。');
          setNotice(move ? `提示：下一步向${move.name}。` : '小恐龙偏离了示范路线，继续点相邻格即可。');
        });
        setAction(ui.pause, '结束练习', exitTeachingToDaily);
        if (lastWalkPreviewRound === 'teaching') {
          lastWalkPreviewRound = null;
          moveFocus(teaching.path[0]);
        }
      } else if (phase === 'done') {
        setHeading('练习一下', '练习完成', teaching.note ?? '这次没有计入今日积分。');
        setAction(ui.primary, '回到今日挑战', exitTeachingToDaily);
      }
      return;
    }

    if (activity === 'observation' && obsState) {
      const ctrl = obsState.controller;
      if (obsState.done || ctrl.phase === 'ended') {
        drawBoard({ layout: '5x5-open', route: [], path: [], paused: false }, 'done', -1);
        setProgress(0, 0);
        setMeter();
        setHeading('家长观察', '观察已完成', '这次观察不计入每日挑战与积分。');
        setAction(ui.primary, '回到今日挑战', () => {
          obsState = null;
          activity = 'daily';
          render();
          focusTitle();
        });
        setAction(ui.secondary);
        setAction(ui.pause);
        ui.observe.hidden = true;
        return;
      }
      const phase = ctrl.phase;
      const preview = phase === 'preview';
      const elapsed = preview ? 6000 - (ctrl.deadline - at) : 0;
      const beatLen = preview ? 6000 / ctrl.route.length : 0;
      const beat = preview && !ctrl.paused && !document.hidden
        ? Math.min(ctrl.route.length - 1, Math.floor(Math.max(0, elapsed) / beatLen))
        : -1;
      const view = {
        layout: ctrl.route.layout ?? '5x5-open',
        route: ctrl.route.cells,
        path: ctrl.path,
        paused: ctrl.paused || parentPaused,
        blocked: parentPaused,
      };
      drawBoard(view, phase, beat);
      setProgress(0, 0);
      setMeter();
      setAction(ui.primary);
      setAction(ui.secondary);
      setAction(ui.pause);
      ui.observe.hidden = true;
      const kicker = `家长观察 · 第 ${ctrl.trial + 1} / 3 条`;
      if (ctrl.paused) {
        setHeading(kicker, '先休息一下', '回来接着走，已经看过的路线不会再播一遍。');
        setAction(ui.primary, '继续', () => {
          void runSerialized(async () => {
            await runObsAction(() => {
              ctrl.setPaused(false);
              if (ctrl.phase === 'preview' && now() >= ctrl.deadline) ctrl.hidePreview();
              return null;
            });
            onObservationEvent({ game: EGG_GAME, event_type: 'sync' });
            if (ctrl.phase === 'walk') moveFocus(ctrl.path.at(-1));
            else focusTitle();
          });
        });
        setAction(ui.secondary, '结束观察', () => confirmSheet(
          '要结束这次观察吗？',
          '已完成的路线会保存记录，未完成部分不会记错，也不计积分。',
          '结束观察',
          () => runSerialized(async () => {
            await finishObservation('manual_exit');
            obsState = null;
            activity = 'daily';
            onQuotaChange?.();
          }),
        ));
      } else if (preview) {
        setHeading(kicker, '先记路线', '跟着箭头，一步一步看。');
        setProgress(Math.max(1, beat + 1), ctrl.route.length);
        setAction(ui.pause, '暂停', () => {
          void runSerialized(async () => {
            await runObsAction(() => {
              ctrl.setPaused(true);
              return null;
            });
            onObservationEvent({ game: EGG_GAME, event_type: 'sync' });
          });
        });
        if (beat >= 0 && lastBeat !== beat) {
          const move = directionBetween(ctrl.route.cells[beat], ctrl.route.cells[beat + 1], view.layout);
          if (move) setStatus(`第 ${beat + 1} 步，向${move.name}。`);
          lastBeat = beat;
        }
        const nextBeatIn = beatLen - elapsed % beatLen;
        timer = setTimeout(render, Math.max(20, Math.min(nextBeatIn + 5, ctrl.deadline - at)));
      } else if (phase === 'walk') {
        const walked = ctrl.path.length - 1;
        setHeading(kicker, '现在走', '点小恐龙旁边的一格。走完再看结果。');
        setProgress(walked, ctrl.route.length);
        setAction(ui.pause, '暂停', () => {
          void runSerialized(async () => {
            await runObsAction(() => {
              ctrl.setPaused(true);
              return null;
            });
            onObservationEvent({ game: EGG_GAME, event_type: 'sync' });
          });
        });
      } else if (phase === 'trial-result') {
        setHeading(kicker, '走完一条啦', '准备好后，再看下一条。');
        setAction(ui.primary, `看第 ${ctrl.trial + 2} 条`, () => {
          void runSerialized(async () => {
            await runObsAction(() => {
              ctrl.nextTrial();
              lastBeat = -1;
              return null;
            });
            focusTitle();
          });
        });
        setAction(ui.secondary, '结束观察', () => confirmSheet(
          '要结束这次观察吗？',
          '未开始路线不记错误，这次观察不计积分。',
          '结束观察',
          () => runSerialized(async () => {
            await finishObservation('manual_exit');
            obsState = null;
            activity = 'daily';
            onQuotaChange?.();
          }),
        ));
      }
      return;
    }

    // Daily mode
    if (clockWait) {
      localReady = false;
      replayIndex = null;
      drawBoard({ layout: picked.layout ?? '5x5-open', route: [], path: [], paused: true, blocked: true }, 'clock', -1);
      setProgress(0, 0);
      setMeter('今天已走对', `${picked.bestPassed} 步`);
      setAction(ui.primary);
      setAction(ui.secondary);
      setAction(ui.pause);
      ui.observe.hidden = true;
      const offline = !privateGame || privateGame.offline?.();
      if (parentPaused) {
        setHeading('今日挑战', '家长已暂停', '目前由家长暂停这款游戏，其他玩法仍可继续。');
      } else {
        setHeading('今日挑战', '先核对时间', offline
          ? '这台设备离线了。联网核对好时间，就能接着玩。'
          : '正在和家庭档案核对时间，好了就能接着玩。');
        if (!offline) {
          setAction(ui.primary, '重新核对', () => {
            clockAttempt = null;
            render();
          });
          if (clockAttempt?.running) ui.primary.disabled = true;
        }
      }
      timer = setTimeout(render, 2000);
      return;
    }

    const daily = currentDailyView(family, at);
    const timeoutAt = eggDailyTimeoutAt(daily);
    if (timeoutAt !== null && at >= timeoutAt && !expiring) {
      void expireDaily().then(settled => { if (settled) render(); });
    }
    if (daily && !daily.settled && daily.phase === 'preview' && at >= daily.previewDeadline) {
      void update((f, t) => {
        if (syncEggPreview(f, t)) {
          lastWalkPreviewRound = `${daily.roundId}:${daily.length}`;
        }
        return null;
      }).then(() => render());
      return;
    }

    if (localReady && !daily) {
      drawBoard({ layout: '5x5-open', route: [], path: [], paused: parentPaused, blocked: parentPaused }, 'ready', -1);
      setProgress(0, 0);
      setMeter('今天已走对', '0 步');
      setAction(ui.primary);
      setAction(ui.secondary);
      setAction(ui.pause);
      ui.observe.hidden = hideObserve;
      if (parentPaused) {
        setHeading('今日挑战', '家长已暂停', '目前由家长暂停这款游戏，其他玩法仍可继续。');
        return;
      }
      setHeading('今日挑战', '3 步出发', '点「开始看路线」后正式开始计时，看清小恐龙每一步往哪儿走。');
      setAction(ui.primary, '开始看路线', beginDailyChallenge);
      setAction(ui.secondary, '返回', () => {
        localReady = false;
        render();
        focusTitle();
      });
      return;
    }

    localReady = false;
    const phase = replayIndex !== null && daily?.route?.length ? 'replay' : daily?.phase ?? 'home';
    const paused = Boolean(daily?.paused);
    const preview = phase === 'preview';
    const duration = preview ? previewDurationMs(daily.length) : 0;
    const elapsed = preview ? duration - (daily.previewDeadline - at) : 0;
    const beatLen = preview ? duration / daily.length : 0;
    const beat = preview && !paused && !document.hidden
      ? Math.min(daily.length - 1, Math.floor(Math.max(0, elapsed) / beatLen))
      : -1;

    drawBoard({
      layout: daily?.layout ?? '5x5-open',
      route: daily?.route ?? [],
      path: daily?.path ?? [],
      paused: paused || parentPaused,
      blocked: parentPaused,
    }, phase, beat);

    setProgress(0, 0);
    setMeter();
    setAction(ui.primary);
    setAction(ui.secondary);
    setAction(ui.pause);

    const obsBlocked = hideObserve || Boolean(startMessage(family, EGG_GAME, at, 'observation'));
    ui.observe.hidden = hideObserve || (phase !== 'home' && phase !== 'done');
    ui.observe.disabled = obsBlocked;

    if (daily && phase !== 'done') {
      setMeter('今天已走对', `${daily.bestPassed} 步`);
    } else if (phase === 'home' && family.egg?.last && family.egg.last.day < today) {
      setMeter('上次结算', `${family.egg.last.points} 分`);
    }

    if (parentPaused && phase !== 'done') {
      setHeading('今日挑战', '家长已暂停', '目前由家长暂停这款游戏，其他玩法仍可继续。');
      return;
    }

    if (paused) {
      setHeading('今日挑战', '先休息一下', '回来接着走，已经看过的路线不会再播一遍。');
      setStatus('');
      setAction(ui.primary, '继续', () => { void setDailyPaused(false); });
      setAction(ui.secondary, '结束今天', () => confirmSheet(
        '要结束今天吗？',
        '已走对的最高步数会换成今天的分数。今天结束后，明天再来。',
        '结束并结算',
        endDailyChallenge,
      ));
      return;
    }

    if (phase === 'home') {
      const blocked = !heldStart(family) && startMessage(family, EGG_GAME, at, 'practice');
      setHeading('每日记忆挑战', '今天送蛋去哪儿？', '每天一次机会，从 3 步开始，看清路线再走一遍。');
      setAction(ui.primary, '今日挑战', () => {
        const message = !heldStart(getFamily()) && startMessage(getFamily(), EGG_GAME, now(), 'practice');
        if (message) {
          setNotice(message);
          return;
        }
        localReady = true;
        setNotice('');
        render();
        focusTitle();
      });
      if (blocked) ui.primary.disabled = true;
      if (!family.egg?.taught) setAction(ui.secondary, '先练习一下', startTeaching);
    } else if (phase === 'preview') {
      setHeading('今日挑战', '先记路线', '跟着箭头，一步一步看。');
      setProgress(Math.max(1, beat + 1), daily.length);
      setAction(ui.pause, '暂停', () => { void setDailyPaused(true); });
      if (beat >= 0 && lastBeat !== beat) {
        const move = directionBetween(daily.route[beat], daily.route[beat + 1], daily.layout);
        if (move) setStatus(`第 ${beat + 1} 步，向${move.name}。`);
        lastBeat = beat;
      }
      const nextBeatIn = beatLen - elapsed % beatLen;
      timer = setTimeout(render, Math.max(20, Math.min(nextBeatIn + 5, daily.previewDeadline - at)));
    } else if (phase === 'walk') {
      const walked = daily.path.length - 1;
      setHeading('今日挑战', '现在走', '点小恐龙旁边的一格。走完再看结果。');
      setProgress(walked, daily.length);
      setAction(ui.pause, '暂停', () => { void setDailyPaused(true); });
      if (lastWalkPreviewRound === `${daily.roundId}:${daily.length}`) {
        lastWalkPreviewRound = null;
        setStatus('路线已藏好。现在走。');
        moveFocus(daily.path[0]);
      }
    } else if (phase === 'passed') {
      setHeading('今日挑战', '送到啦！', `你刚刚走对了 ${daily.length} 步。`);
      setAction(ui.primary, `挑战 ${daily.length + 1} 步`, () => {
        void advanceDailyLevel(daily.length + 1);
      });
      setAction(ui.secondary, '结束今天', () => confirmSheet(
        '要结束今天吗？',
        '已走对的最高步数会换成今天的分数。今天结束后，明天再来。',
        '结束并结算',
        endDailyChallenge,
      ));
      setAction(ui.pause, '稍后继续', () => { void setDailyPaused(true); });
    } else if (phase === 'done') {
      setHeading('今日结算', '今天结束啦', daily?.note ?? '明天会有一条新路线。');
      setMeter('今天获得', `${daily?.bestPassed ?? 0} 分`);
      setAction(ui.primary, '明天再挑战', null);
      ui.primary.disabled = true;
      if (daily?.route?.length) {
        setAction(ui.secondary, '看结果回放', () => {
          replayIndex = 0;
          render();
          focusTitle();
        });
      }
    } else if (phase === 'replay') {
      setHeading('今日挑战', '结果回放', '一步一步看小恐龙原来怎么走。');
      setProgress(Math.min(replayIndex + 1, daily.length), daily.length);
      if (replayIndex < daily.length - 1) {
        setAction(ui.primary, '看下一步', () => {
          replayIndex++;
          render();
          if (ui.primary.hidden) ui.secondary.focus();
        });
      }
      setAction(ui.secondary, '返回结果', () => {
        replayIndex = null;
        render();
        focusTitle();
      });
    }
  }

  ui.observe.onclick = () => confirmSheet(
    '家长观察',
    '使用三条未见的 3 步路线，每条看 6 秒。不计入每日挑战与积分。',
    '进入观察',
    startObservation,
  );

  function recover() {
    const family = getFamily();
    const round = openObservationRound(family);
    if (round && (!obsState || obsState.roundId !== round.round_id)) {
      obsState = {
        roundId: round.round_id,
        controller: buildObsController(round.round_id, round.plan, round.snapshot),
        deadline: round.deadline,
        plan: round.plan,
        done: false,
      };
      activity = 'observation';
    }
    render();
  }

  return {
    activate() {
      active = true;
      localReady = false;
      replayIndex = null;
      recover();
    },
    deactivate() {
      active = false;
      localReady = false;
      clearTimeout(timer);
      if (ui.sheet?.open) ui.sheet.close();
      if (obsState && !obsState.done) {
        const closing = obsState;
        obsState = null;
        void finishObservation('manual_exit', closing);
      }
      if (activity !== 'daily') activity = 'daily';
      teaching = null;
    },
    suspend() {
      clearTimeout(timer);
    },
    isObservationPaused() {
      return Boolean(obsState?.controller?.paused || gameSetting(getFamily(), EGG_GAME).paused);
    },
    refresh() {
      if (active) render();
    },
    recover,
    dispose() {
      disposed = true;
      active = false;
      clearTimeout(timer);
    },
  };
}

// Legacy mountEggDelivery fallback retained only if an in-flight egg-1 round exists during upgrade.
export { mountEggDeliveryLegacy as mountEggDelivery };

const ARROWS = { up: '↑', right: '→', down: '↓', left: '←' };
const LABELS = { up: '向上', right: '向右', down: '向下', left: '向左' };

function mountEggDeliveryLegacy(root, plan, options = {}) {
  let timer;
  const run = options.run ?? (action => action());
  const frame = gameFrame(root, '恐龙送蛋', () => run(() => interrupt('manual_exit')));
  const game = createEggDelivery(plan, {
    ...options,
    onFinish(summary) {
      clearTimeout(timer);
      frame.status.textContent = summary.completed ? '恐龙蛋送到了！' : '这局已结束。';
      frame.exit.disabled = true;
      controls.querySelectorAll('button').forEach(node => { node.disabled = true; });
      options.onFinish?.(summary);
    },
  });
  const board = document.createElement('div');
  board.className = 'edu-egg-board';
  board.setAttribute('role', 'img');
  const card = document.createElement('p');
  card.className = 'edu-egg-card';
  const controls = document.createElement('div');
  controls.className = 'edu-controls';
  const cells = [];
  for (let i = 0; i < BOARD_SIZE ** 2; i++) {
    const cell = document.createElement('span');
    cell.setAttribute('aria-hidden', 'true');
    cells.push(cell);
    board.append(cell);
  }
  function draw() {
    const seen = plan.condition !== 'preview-hidden' || game.phase === 'preview';
    const [x, y] = game.position;
    const [endX, endY] = plan.route.cells.at(-1);
    board.setAttribute('aria-label', `恐龙在第 ${y + 1} 行第 ${x + 1} 列，蛋巢在第 ${endY + 1} 行第 ${endX + 1} 列`);
    for (const cell of cells) {
      cell.textContent = '';
      cell.className = '';
    }
    if (seen) {
      plan.route.cells.slice(0, -1).forEach(([column, row], index) => {
        const cell = cells[row * BOARD_SIZE + column];
        cell.textContent = ARROWS[plan.route.steps[index]];
        cell.className = 'edu-route-cell';
      });
    }
    cells[endY * BOARD_SIZE + endX].textContent = '🪺';
    cells[y * BOARD_SIZE + x].textContent = game.phase === 'ended' && x === endX && y === endY ? '🥚' : '🦕';
    card.textContent = seen
      ? `路线卡：${plan.route.steps.map(step => LABELS[step]).join(' · ')}`
      : '路线卡已收起。';
  }
  function interrupt(reason) { game.interrupt(reason); }
  const moves = Object.keys(ARROWS).map(direction => button(`${ARROWS[direction]} ${LABELS[direction]}`, () => run(() => {
    const result = game.move(direction);
    if (result === null) return;
    draw();
    if (game.phase !== 'ended') frame.status.textContent = result ? '走对一步。' : '这一步的方向不对，再试试。';
  })));
  controls.append(...moves);
  frame.body.append(card, board, controls);
  if (!options.terminalReason) game.hidePreview();
  draw();
  if (game.phase === 'preview') {
    frame.status.textContent = '先看路线卡，收起后再走。';
    moves.forEach(node => { node.disabled = true; });
    const hide = () => run(() => {
      if (!game.hidePreview()) {
        if (game.phase === 'preview') timer = setTimeout(hide, 16);
        return;
      }
      drawsWalking();
    }, { hidden: true });
    timer = setTimeout(hide, game.previewRemaining);
  } else {
    drawsWalking();
  }
  function drawsWalking() {
    frame.status.textContent = plan.condition === 'preview-hidden'
      ? '按刚才记住的路线，把蛋送到巢里。'
      : '按路线卡的顺序，把蛋送到巢里。';
    moves.forEach(node => { node.disabled = false; });
    draw();
  }
  return { interrupt, snapshot: game.snapshot, dispose: () => clearTimeout(timer) };
}
