import { DAILY_LIMIT, shanghaiDate } from './games-common.js';
import { GAME_NAMES, beginPinAttempt, gameSetting, localId, pinDigest, remainingStarts,
  reserveStart, validPin, verifyPinAttempt } from './family.js';
import { planEgg } from './egg-delivery.js';
import { planInsect } from './insect-light.js';
import { planDetective } from './number-detective.js';
import { mountEggDelivery } from './egg-delivery-view.js';
import { mountInsectLight } from './insect-light-view.js';
import { mountNumberDetective } from './number-detective-view.js';
import { recordCompletion } from './rewards.js';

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
  const activeKey = (privateGame?.savePrefix ?? "") + "star-garden-active-round";

  function quota(game) {
    return gameSetting(getFamily(), game).paused ? '家长已暂停'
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
      const error = startMessage(getFamily(), route, now(), mode.value);
      const remaining = remainingStarts(getFamily(), route, now(), mode.value);
      const label = error || `当前模式今日剩余 ${remaining} 次开局。`;
      if (newQuota.textContent !== label) newQuota.textContent = label;
      form.querySelector('button').disabled = Boolean(current || error);
    }
    if (current?.controller && (gameSetting(getFamily(), route).paused || now() >= current.deadline)) {
      const active = current;
      const reason = gameSetting(getFamily(), route).paused ? 'parent_pause' : 'timeout';
      active.controller.interrupt(reason);
      if (current === active && active.deadline === Infinity) leave(reason);
    }
  }

  function leave(reason) {
    if (current) {
      current.controller?.interrupt(reason);
      current = undefined;
    }
    revision++;
    play.replaceChildren();
  }

  function navigate() {
    const hash = location.hash.slice(1);
    const next = hash === 'dino' || hash === 'sudoku' || Object.hasOwn(newGames, hash) ? hash : 'lobby';
    if (next !== route) {
      dismiss();
      if (route === 'dino') void exitDino();
      if (route === 'sudoku') void suspendSudoku();
      leave('manual_exit');
      notice.textContent = '';
      route = next;
    }
    get('lobby').hidden = route !== 'lobby';
    get('sudoku').hidden = route !== 'sudoku';
    get('dino').hidden = route !== 'dino';
    get('new-game').hidden = !Object.hasOwn(newGames, route);
    get('choose-lobby').hidden = route === 'lobby';
    for (const id of ['sudoku-total', 'collection', 'library']) get(id).hidden = route !== 'sudoku';
    if (Object.hasOwn(newGames, route)) get('new-game-title').textContent = GAME_NAMES[route];
    refresh();
  }

  get('choose-lobby').addEventListener('click', () => { location.hash = 'lobby'; });
  window.addEventListener('hashchange', navigate);
  window.addEventListener('pagehide', () => leave('page_hidden'));
  window.addEventListener('storage', refresh);
  window.setInterval(refresh, 250);
  mode.addEventListener('change', refresh);
  document.querySelectorAll('.lobby-games a').forEach(link => link.addEventListener('click', event => {
    if (!event.metaKey && !event.ctrlKey) requestAnimationFrame(() => get('choose-lobby').focus());
  }));

  function start(game, selection, token, roundId, preview = false) {
    return update((family, at, rollback) => {
      if (token !== revision || document.hidden) return '已离开这款游戏。';
      if (rollback) return '设备时间往回调了，请家长核对时间。';
      const error = startMessage(family, game, at, selection.mode);
      if (error) return error;
      const seen = family.protection.rounds.filter(row => row.game === game).flatMap(row =>
        (row.item_ids ?? []).map(item_id => ({ ...row, item_id })));
      const plan = newGames[game].plan({ ...selection, seen, date: shanghaiDate(at) });
      if (!plan) return '这一档的题目暂时用完了。';
      const deadline = at + NEW_ROUND_MS;
      if (preview) return { plan };
      reserveStart(family, game, selection.mode, at, roundId, {
        difficulty: selection.difficulty, condition: plan.condition, plan,
        item_ids: newGames[game].items(plan), deadline, events: [],
      });
      return { plan, roundId, deadline };
    }, { checkpoint: !preview });
  }

  function persist(roundId, apply) {
    return update((family, at) => {
      const round = family.protection.rounds.find(row => row.round_id === roundId);
      if (round) apply(round, family, at);
      return null;
    });
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (current || !Object.hasOwn(newGames, route)) return;
    const game = route;
    const token = ++revision;
    const roundId = localId();
    const selection = { mode: mode.value, difficulty: get('new-game-difficulty').value };
    const active = current = { deadline: Infinity };
    notice.textContent = '';
    refresh();
    play.replaceChildren();
    const options = {
      roundId,
      now,
      onEvent(event) {
        privateGame?.renderer(roundId, event);
        void persist(roundId, round => {
          if (!round.events.some(row => row.event_id === event.event_id)) round.events.push(event);
          if (event.event_type === 'round_end') round.end_reason = event.end_reason;
        });
      },
      onFinish(summary) {
        const points = summary.award_eligible ? PRACTICE_COMPLETION_POINTS : 0;
        void persist(roundId, (round, family, at) => {
          if (round.summary) return;
          if (points) recordCompletion(family.rewards, roundId, points, at, game);
          round.summary = { ...summary, points };
        }).then(error => {
          if (token === revision && (error || points)) {
            play.querySelector('[role="status"]').textContent = error || `本局完成，获得 ${points} 分。`;
          }
        });
        if (token === revision) {
          current = undefined;
          refresh();
        }
      },
    };
    const tryStart = async () => {
      if (privateGame) {
        const preview = await start(game, selection, token, roundId, true);
        const error = typeof preview === 'string' ? preview : await privateGame.reserve(roundId, game, {
          plan: preview.plan, item: newGames[game].items(preview.plan)[0], duration: NEW_ROUND_MS,
        });
        if (error) {
          if (token === revision) notice.textContent = error;
          return null;
        }
      }
      const result = await start(game, selection, token, roundId);
      if (privateGame && typeof result === 'string') privateGame.interrupt(roundId, 'page_hidden');
      if (typeof result === 'string') {
        if (token === revision) notice.textContent = result;
        return null;
      }
      active.deadline = result.deadline;
      try { sessionStorage.setItem(activeKey, roundId); }
      catch { /* The saved reservation still protects the daily allowance. */ }
      return result;
    };
    if (game === 'insect-light') {
      active.controller = mountInsectLight(play, tryStart, options);
      // Teaching exit has no formal completion callback.
      play.querySelector('.edu-game > button:last-child')?.addEventListener('click', () => {
        if (active.deadline === Infinity && token === revision) {
          current = undefined;
          revision++;
          refresh();
        }
      });
      return;
    }
    const result = await tryStart();
    if (!result || token !== revision || document.hidden) {
      if (result) {
        privateGame?.interrupt(roundId, 'page_hidden');
        void persist(roundId, round => { round.end_reason ??= 'page_hidden'; });
      }
      if (token === revision) {
        current = undefined;
        form.querySelector('button').disabled = Boolean(startMessage(getFamily(), game, now(), selection.mode));
      }
      return;
    }
    active.controller = newGames[game].mount(play, result.plan, options);
    refresh();
  });

  let interrupted;
  try { interrupted = sessionStorage.getItem(activeKey); }
  catch { /* Recovery is limited to the persisted reservation. */ }
  void update((family, at) => {
    for (const round of family.protection.rounds) {
      if (!round.plan || round.end_reason) continue;
      if (at >= round.deadline) round.end_reason = 'timeout';
      else if (round.round_id === interrupted) round.end_reason = 'reload';
    }
    return null;
  }, { checkpoint: false });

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
