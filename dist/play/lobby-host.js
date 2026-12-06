import { createSession, DAILY_LIMIT, prepareOfflineGames, shanghaiDate } from './games-common.js';
import { GAME_NAMES, beginPinAttempt, exportPlaySave, gameSetting, localId, pinDigest, remainingStarts,
  reserveStart, validPin, verifyPinAttempt } from './family.js';
import { planEgg } from './egg-delivery.js';
import { planInsect } from './insect-light.js';
import { planDetective } from './number-detective.js';
import { mountEggDelivery, setupEggMemory } from './egg-delivery-view.js';
import { mountInsectLight } from './insect-light-view.js';
import { mountNumberDetective } from './number-detective-view.js';
import { recordCompletion } from './rewards.js';

import { activeClock, timeRendererEvent } from './account-evidence.js';

const get = id => document.getElementById(id);
const newGames = {
  'egg-delivery': { plan: planEgg, mount: mountEggDelivery, items: plan => [plan.route.id] },
  'insect-light': { plan: planInsect, mount: mountInsectLight, items: plan => [plan.sequence.id] },
  'number-detective': { plan: planDetective, mount: mountNumberDetective, items: plan => plan.questions.map(item => item.id) },
};
const NEW_ROUND_MS = 120_000;
const PRACTICE_COMPLETION_POINTS = 10;
const saveError = '存档暂时无法保存，请稍后再试。';

export function startMessage(family, game, now, mode) {
  if (gameSetting(family, game).paused) return '这款游戏已由家长暂停。';
  if (globalThis.syntheticGame?.offline() && !remainingStarts(family, game, now, mode)) return '请联网后开新局。';
  if (!remainingStarts(family, game, now, mode)) return '今天的开局次数已用完。';
  return null;
}

export function setupLobby({ getFamily, update, now, dismiss, exitDino, suspendSudoku, syncLegacy, syncSudoku, privateGame }) {
  const form = get('new-game-options');
  const notice = get('new-game-notice');
  const newQuota = get('new-game-quota');
  const play = get('new-game-play');
  const mode = get('new-game-mode');
  const quotas = [...document.querySelectorAll('[data-quota]')];
  let route;
  let current;
  let revision = 0;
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
  const eggClock = privateGame && (!privateGame.account || privateGame.collecting) ? activeClock(() =>
    location.hash === '#egg-delivery' && !privateGame.offline() && !privateGame.quota('egg-delivery').paused &&
    !gameSetting(getFamily(), 'egg-delivery').paused && !eggMemory?.isObservationPaused?.()) : null;
  const eggMemory = setupEggMemory({
    getFamily,
    update,
    now,
    privateGame,
    startMessage,
    onQuotaChange: () => refresh(),
    onObservationEvent: event => (eggClock ? timeRendererEvent(eggClock, event) : event),
  });

  function quota(game) {
    return gameSetting(getFamily(), game).paused ? '家长已暂停'
      : privateGame?.offline() && !remainingStarts(getFamily(), game, now()) ? '请联网后开新局'
      : `今日剩余 ${remainingStarts(getFamily(), game, now())} 次开局`;
  }

  function refresh() {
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
      detach();
      notice.textContent = '这局已在另一个页面继续或结束。';
    } else if (gameSetting(getFamily(), route).paused || now() >= round.deadline) {
      void current.run(() => {}, { hidden: true });
    }
  }

  function detach() {
    current?.controller?.dispose();
    current?.clock?.dispose();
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
    get('choose-lobby').hidden = route === 'lobby';
    for (const id of ['sudoku-total', 'collection', 'star-album-open', 'library']) get(id).hidden = route !== 'sudoku';
    if (Object.hasOwn(newGames, route)) get('new-game-title').textContent = GAME_NAMES[route];
    refresh();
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
      row.game === game && row.plan && !row.end_reason && (!privateGame || row.imported_play || privateGame.canResume(row.round_id)));

  function closeController(active) {
    if (current !== active) return;
    active.clock?.dispose();
    current = undefined;
    refresh();
  }

  function mount(active, round, terminalReason) {
    const { game, plan, round_id: roundId } = round;
    active.id = roundId;
    const options = {
      roundId, now, terminalReason,
      snapshot: round.snapshot,
      run: active.run,
      onEvent(event) {
        if (!active.writing.imported_play && privateGame?.canResume(roundId)) {
          active.pending.push(active.clock ? timeRendererEvent(active.clock, event) : event);
        }
        if (event.event_type === 'round_end') active.writing.end_reason = event.end_reason;
      },
      onFinish(summary) {
        notice.textContent = '';
        const points = summary.award_eligible ? PRACTICE_COMPLETION_POINTS : 0;
        if (points) recordCompletion(active.family.rewards, roundId, points, active.at, game);
        active.writing.summary = { points };
        if (points) play.querySelector('[role="status"]').textContent = `本局完成，获得 ${points} 分。`;
      },
    };
    active.controller?.dispose();
    active.controller = newGames[game].mount(play, plan, game === 'insect-light'
      ? { ...options, reservation: { plan, roundId } } : options);
    if (terminalReason) active.controller.interrupt(terminalReason);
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
        }
        return;
      }
      for (const event of pending) privateGame?.renderer(event.round_id, event);
      if (active.id && savedRound(active.id)?.end_reason) closeController(active);
      if (current === active) refresh();
    });
  }

  function setupActive(game) {
    const active = current = { game };
    if (privateGame?.account && privateGame.collecting) active.clock = activeClock(() =>
      location.hash === '#' + game && !privateGame.offline() && !privateGame.quota(game).paused &&
      !gameSetting(getFamily(), game).paused);
    active.run = (action, { hidden = false } = {}) => transact(active, (family, at, rollback) => {
      const round = family.protection.rounds.find(row => row.round_id === active.id);
      if (!round || round.resume_owner !== owner || round.end_reason) return null;
      active.writing = round;
      const reason = endReason(family, round, at, rollback);
      if (reason) {
        active.controller.interrupt(reason);
        notice.textContent = reason === 'timeout' ? '本局已超时。' : '本局已中断。';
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
    const { plan, snapshot } = round;
    if (!snapshot) return false;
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
    const { index, active, totals, nextAt } = snapshot;
    return count(index) && index < plan.sequence?.goals?.length && Number.isFinite(nextAt) &&
      totals && ['go_opportunities', 'omissions', 'stop_opportunities', 'commissions'].every(key => count(totals[key])) &&
      (active === null || (active?.trial === index + 1 &&
        active.target === plan.sequence.goals[index]));
  }

  function attach(active, round, family, at, rollback) {
    const valid = validSnapshot(round);
    const reason = endReason(family, round, at, rollback)
      ?? (valid ? null : 'unsafe_resume');
    mode.value = round.plan.mode;
    get('new-game-difficulty').value = round.plan.difficulty;
    round.resume_owner = owner;
    active.writing = round;
    if (!valid) {
      const session = createSession(round.game, round.plan, {
        roundId: round.round_id, now,
        onEvent: event => { if (!round.imported_play && privateGame?.canResume(round.round_id)) active.pending.push(event); },
        onFinish: () => { round.summary = { points: 0 }; },
      });
      session.finish(reason);
      round.end_reason = reason;
      active.id = round.round_id;
    } else {
      mount(active, round, reason);
    }
    notice.textContent = reason
      ? ({ timeout: '上一局已超时。', parent_pause: '这款游戏已由家长暂停。' }[reason] ?? '上一局无法安全恢复，已结束。')
      : round.end_reason ? '上一局最后一个信号已中断。' : '已继续上一局。';
  }

  async function recover() {
    if (current || document.hidden || !openRound(getFamily(), route)) return;
    const active = setupActive(route);
    await transact(active, (family, at, rollback) => {
      const round = openRound(family, active.game);
      if (round && !document.hidden) attach(active, round, family, at, rollback);
      return null;
    });
    if (!active.id) closeController(active);
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (current || !Object.hasOwn(newGames, route)) return;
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
            if (game !== 'insect-light') closeController(active);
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

    if (game === 'insect-light') {
      active.controller = mountInsectLight(play, start);
      play.querySelector('.edu-game > button:last-child').addEventListener('click', () => {
        if (!active.id && current === active) closeController(active);
      });
    } else {
      await start();
    }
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

  function settings(salt) {
    const form = document.createElement('form');
    form.className = 'reward-form';
    const controls = Object.entries(GAME_NAMES).map(([game, name]) => {
      const value = gameSetting(getFamily(), game);
      const row = document.createElement('div');
      row.className = 'limits-row';
      const number = document.createElement('input');
      Object.assign(number, { type: 'number', min: 1, max: DAILY_LIMIT, step: 1, required: true, value: value.dailyLimit });
      number.setAttribute('aria-label', `${name}每日次数`);
      const pause = document.createElement('input');
      Object.assign(pause, { type: 'checkbox', checked: value.paused });
      pause.setAttribute('aria-label', `暂停${name}`);
      const title = document.createElement('strong');
      title.textContent = name;
      row.append(title, field('每日次数 ', number), field('暂停 ', pause));
      form.append(row);
      return { game, number, pause };
    });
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
      submit.disabled = false;
      refresh();
    });
  }

  get('limits-open').addEventListener('click', () => {
    message.textContent = '';
    gate();
    dialog.showModal();
  });
  dialog.addEventListener('close', () => { if (!dialog.open) content.replaceChildren(); });
  window.addEventListener('pagehide', () => dialog.close());
}
