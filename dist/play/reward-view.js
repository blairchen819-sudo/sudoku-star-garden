import {
  NAME_LIMIT, beijingDay, monthKey, monthlyProgress, redeemGift, redemptionOffer, setGift, setGiftActive, weekKey,
} from './rewards.js';

import { GAME_NAMES, beginPinAttempt, pinDigest, validPin, verifyPinAttempt } from './family.js';
import {
  DINO_DAILY_COMPLETE_ROUNDS, DINO_FIELDS, DINO_LIMITS, DINO_QUESTIONS_PER_ROUND, DINO_RULE_COPY,
  normalizeSettings, validSettings,
} from './dino.js';

const get = (id) => document.getElementById(id);

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, action, primary = false) {
  const node = element('button', label, primary ? 'primary' : '');
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function field(form, label, type, value, max) {
  const wrapper = element('label', label);
  const input = element('input');
  input.type = type;
  input.required = true;
  input.value = value;
  if (type === 'number') {
    input.min = '1';
    input.step = '1';
    input.inputMode = 'numeric';
  } else if (max !== undefined) input.maxLength = max;
  wrapper.append(input);
  form.append(wrapper);
  return input;
}

function monthLabel(month) {
  const [year, number] = month.split('-');
  return `${year} 年 ${Number(number)} 月`;
}

export function setupRewards({ getFamily, synchronize, canRedeem, update, localId, account, redeem = update }) {
  const dialog = get('reward-dialog');
  const content = get('reward-content');
  const title = get('reward-title');
  const message = get('reward-message');
  let shownMonth;
  let shownWeek;
  let settingsSession;
  const getRewards = () => getFamily().rewards;

  function draw(next, heading, notice) {
    if (next !== 'settings' && next !== 'editor') settingsSession = undefined;
    dialog.dataset.view = next;
    title.textContent = heading;
    message.textContent = notice || '';
    content.replaceChildren();
  }

  function open(show) {
    synchronize();
    show();
    dialog.showModal();
  }

  const settingsAllowed = (session, family = getFamily()) =>
    dialog.open && Boolean(session) && session === settingsSession && session.salt === family.parent.pin?.salt;

  function summary(progress) {
    const box = element('div', '', 'month-summary');
    const meter = element('progress');
    meter.setAttribute('aria-label', '本月挑战解锁进度');
    meter.max = progress.goal;
    meter.value = Math.min(progress.earned, progress.goal);
    const unlock = progress.unlocked ? '礼物已解锁' : `再得 ${progress.goal - progress.earned} 分解锁礼物`;
    box.append(element('p', `${monthLabel(progress.month)} · 北京时间`),
      element('p', `本月累计 ${progress.earned} / ${progress.goal} 分`), meter,
      element('p', unlock), element('p', `可兑换余额 ${progress.available} 分`));
    content.append(box);
    shownMonth = progress.month;
    shownWeek = progress.week;
  }

  function history(rewards, currentMonth) {
    content.append(element('h3', '积分流水'));
    if (!rewards.months[currentMonth]) content.append(element('p', '本月还没有积分记录。'));
    for (const [month, record] of Object.entries(rewards.months).sort(([a], [b]) => b.localeCompare(a))) {
      const entries = [
        ...[...record.redemptions].reverse().map(({ at, name, cost }) => ({
          at, name: `兑换 · ${name}`, change: `−${cost} 分（使用 ${cost} 分）`,
        })),
        ...[...record.completions].reverse().map(({ at, points, source }) => ({
          at, name: GAME_NAMES[source === 'dino' ? 'dino-ten' : source] ?? GAME_NAMES.sudoku, change: `+${points} 分`,
        })),
      ].sort((a, b) => b.at - a.at);
      if (!entries.length) continue;
      const group = element('details');
      group.open = month === currentMonth;
      group.append(element('summary', monthLabel(month)));
      const list = element('ul', '', 'reward-list');
      const more = button('再看 30 条', appendEntries);
      let shown = 0;
      function appendEntries() {
        for (const { name, change, at } of entries.slice(shown, shown + 30)) {
          const item = element('li');
          item.append(element('strong', name), element('small', `${beijingDay(at)} · ${change}`));
          list.append(item);
        }
        shown += 30;
        more.hidden = shown >= entries.length;
      }
      group.append(list, more);
      appendEntries();
      content.append(group);
    }
  }

  function challenge() {
    const rewards = getRewards();
    const progress = monthlyProgress(rewards);
    draw('challenge', '每月挑战');
    summary(progress);
    const actions = element('div', '', 'reward-actions');
    actions.append(button('查看礼物', () => gifts()), button('家长设置', () => settingsGate(challenge)));
    content.append(actions);
    history(rewards, progress.month);
  }

  function gifts(notice) {
    const rewards = getRewards();
    const progress = monthlyProgress(rewards);
    draw('gifts', '礼物', notice);
    summary(progress);
    content.append(element('p', '同一份礼物每周可兑换一次，每周一 00:00（北京时间）开启新一周。', 'reward-rule'));
    const active = rewards.gifts.filter(gift => gift.active);
    if (!active.length) content.append(element('p', '还没有可兑换的礼物，可以请家长先设置。'));
    const list = element('ul', '', 'reward-list');
    for (const gift of active) {
      const item = element('li');
      item.dataset.giftId = gift.id;
      item.append(element('strong', gift.name), element('span', `${gift.cost} 分`));
      const action = button('兑换', () => confirmation(redemptionOffer(progress, gift)));
      action.setAttribute('aria-label', `兑换 ${gift.name}`);
      const reasons = [];
      const redeemed = progress.redeemedGiftIds.has(gift.id);
      if (redeemed) reasons.push('本周已兑换，下周一可以再兑换');
      else {
        if (!progress.unlocked) reasons.push(`再得 ${progress.goal - progress.earned} 分解锁`);
        if (progress.available < gift.cost) reasons.push(`余额还差 ${gift.cost - progress.available} 分`);
        if (!canRedeem()) reasons.push('这台浏览器暂时无法安全兑换');
      }
      action.disabled = reasons.length > 0;
      const actions = element('div', '', 'reward-actions');
      const status = element('small', reasons.join(' · ') || '本周可兑换', 'reward-eligibility');
      status.id = `reward-eligibility-${gift.id}`;
      status.dataset.state = redeemed ? 'redeemed' : reasons.length ? 'locked' : 'eligible';
      action.setAttribute('aria-describedby', status.id);
      actions.append(action, status);
      item.append(actions);
      list.append(item);
    }
    if (active.length) content.append(list);
    const actions = element('div', '', 'reward-actions');
    actions.append(button('家长设置', () => settingsGate(gifts)));
    content.append(actions);
    history(rewards, progress.month);
  }

  function confirmation(offer) {
    draw('confirmation', '确认兑换');
    content.append(element('p', `用 ${offer.cost} 分兑换「${offer.name}」？兑换后可以请家长兑现。`));
    const actions = element('div', '', 'reward-actions');
    const confirm = button('确认兑换', async () => {
      confirm.disabled = true;
      cancel.disabled = true;
      const isCurrent = () => dialog.open && confirm.isConnected;
      const id = `redeem:${localId()}`;
      const result = await redeem(family => isCurrent()
        ? redeemGift(family.rewards, offer, Date.now(), id) : '兑换确认已关闭。');
      if (isCurrent()) gifts(result || `已兑换「${offer.name}」！`);
    }, true);
    const cancel = button('返回礼物', () => gifts());
    actions.append(cancel, confirm);
    content.append(actions);
    cancel.focus();
  }

  function settingsGate(back, notice) {
    if (account) {
      location.assign('/parent/');
      return;
    }
    const pin = getFamily().parent.pin;
    const creating = !pin;
    draw('settings-gate', creating ? '家长首次设置 PIN' : '家长设置', notice);
    if (creating) content.append(element('p', '请家长先在这台设备上设置 6–12 位数字 PIN。设置和记录只存本机。浏览器开发者权限或清除站点数据可以绕过本机家长锁。'));
    const form = element('form', '', 'reward-form');
    const password = field(form, '家长 PIN', 'password', '', 12);
    const repeat = creating ? field(form, '再输一次 PIN', 'password', '', 12) : null;
    for (const input of [password, repeat].filter(Boolean)) {
      input.inputMode = 'numeric';
      input.autocomplete = 'off';
    }
    const submit = element('button', creating ? '建立 PIN' : '解锁设置', 'primary');
    const actions = element('div', '', 'reward-actions');
    actions.append(button('返回', () => back()), submit);
    form.append(actions);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const isCurrent = () => dialog.open && form.isConnected;
      if (!isCurrent() || submit.disabled) return;
      const value = password.value;
      const matching = !repeat || repeat.value === value;
      password.value = '';
      if (repeat) repeat.value = '';
      if (creating && (!validPin(value) || !matching)) {
        message.textContent = '请输入 6–12 位数字，两次输入需要相同。';
        password.focus();
        return;
      }
      submit.disabled = true;
      message.textContent = '';
      try {
        if (creating) {
          const salt = localId();
          const digest = await pinDigest(value, salt);
          const error = await update(family => {
            if (!isCurrent()) return '设置已关闭。';
            if (family.parent.pin) return '另一个页面已经建立 PIN，请验证后进入。';
            family.parent.pin = { salt, digest };
            return null;
          });
          if (isCurrent()) {
            if (error && !getFamily().parent.pin) message.textContent = error;
            else settingsGate(back, error || 'PIN 已建立。请再输入一次来解锁。');
          }
          return;
        }
        const attempt = localId();
        let error = await update((family, at) => {
          if (!isCurrent()) return '设置已关闭。';
          return beginPinAttempt(family.parent, attempt, at);
        });
        if (!error && isCurrent()) {
          const digest = await pinDigest(value, pin.salt);
          error = await update(family => {
            if (!isCurrent()) return '设置已关闭。';
            return verifyPinAttempt(family.parent, attempt, digest);
          });
        }
        if (!isCurrent()) return;
        if (error) {
          message.textContent = error;
          password.focus();
        } else {
          settingsSession = { salt: pin.salt };
          settings(settingsSession);
        }
      } catch {
        if (isCurrent()) message.textContent = '当前页面无法验证 PIN，请用正式网址或本机测试地址打开。';
      } finally {
        submit.disabled = false;
      }
    });
    content.append(form);
    password.focus();
  }

  function dinoSettings(session) {
    const form = element('form', '', 'reward-form');
    const rules = element('p', '');
    rules.append(
      document.createTextNode(`${DINO_RULE_COPY.questions}；${DINO_RULE_COPY.rounds}。`),
      document.createElement('br'),
      document.createTextNode('固定规则不能用旧档里的低题数或低局数绕过。家长只能改每局时长。'),
    );
    form.append(rules);
    const controls = Object.entries(DINO_FIELDS).map(([key, label]) => {
      const input = field(form, label, 'number', getFamily().dino.settings[key]);
      [input.min, input.max] = DINO_LIMITS[key];
      return [key, input];
    });
    const submit = element('button', '保存恐龙设置', 'primary');
    form.append(submit);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const isCurrent = family => form.isConnected && settingsAllowed(session, family);
      if (!isCurrent() || submit.disabled) return;
      const settings = Object.fromEntries(controls.map(([key, input]) => [key, input.valueAsNumber]));
      submit.disabled = true;
      const error = await update(family => {
        if (!isCurrent(family)) return '家长设置已锁定。';
        if (!validSettings(settings)) return '请检查每项设置的数字范围。';
        family.dino.settings = normalizeSettings(settings);
        return null;
      });
      if (isCurrent()) {
        message.textContent = error || '恐龙设置已保存。';
        dialog.scrollTop = 0;
        submit.disabled = false;
      }
    });
    return form;
  }

  function settings(session, notice) {
    if (!settingsAllowed(session)) return;
    const rewards = getRewards();
    draw('settings', '家长设置', notice);
    content.append(element('h3', '恐龙凑十'),
      element('p', `每局时长从下一局开始生效。完整局固定 ${DINO_QUESTIONS_PER_ROUND} 题，每天最多 ${DINO_DAILY_COMPLETE_ROUNDS} 局。`),
      dinoSettings(session), element('h3', '礼物管理'));
    const list = element('ul', '', 'reward-list');
    for (const gift of rewards.gifts) {
      const item = element('li');
      item.append(element('strong', gift.name), element('small', `${gift.cost} 分${gift.active ? '' : ' · 已下架'}`));
      const actions = element('div', '', 'reward-actions');
      const toggle = button(gift.active ? '下架' : '上架', async () => {
        toggle.disabled = true;
        const isCurrent = family => settingsAllowed(session, family) && toggle.isConnected;
        const result = await update(family => {
          if (!isCurrent(family)) return '礼物设置已锁定。';
          const latest = family.rewards;
          const current = latest.gifts[gift.id - 1];
          if (!current || current.revision !== gift.revision) return '礼物已更新，请重新选择。';
          setGiftActive(latest, gift.id, !gift.active);
          return null;
        });
        if (isCurrent()) settings(session, result || (gift.active ? '礼物已下架。' : '礼物已上架。'));
      });
      actions.append(button('编辑', () => editor(session, gift)), toggle);
      item.append(actions);
      list.append(item);
    }
    const actions = element('div', '', 'reward-actions');
    actions.append(button('新增礼物', () => editor(session), true), button('返回礼物', () => gifts()));
    content.append(list, actions);
  }

  function editor(session, gift) {
    if (!settingsAllowed(session)) return;
    draw('editor', gift ? '编辑礼物' : '新增礼物');
    const form = element('form', '', 'reward-form');
    const name = field(form, '礼物名称', 'text', gift?.name ?? '', NAME_LIMIT);
    const cost = field(form, '兑换所需积分', 'number', gift?.cost ?? '');
    const actions = element('div', '', 'reward-actions');
    const submit = element('button', '保存礼物', 'primary');
    actions.append(button('返回设置', () => settings(session)), submit);
    form.append(actions);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const isCurrent = family => settingsAllowed(session, family) && form.isConnected;
      if (!isCurrent() || submit.disabled) return;
      const giftName = name.value;
      const points = cost.valueAsNumber;
      submit.disabled = true;
      const result = await update(family => {
        if (!isCurrent(family)) return '礼物设置已锁定。';
        const { rewards } = family;
        if (gift) {
          const current = rewards.gifts[gift.id - 1];
          if (!current || current.revision !== gift.revision) return '礼物已更新，请返回设置重新选择。';
        }
        return setGift(rewards, gift?.id ?? null, giftName, points) ? null : '请输入礼物名称和大于零的整数积分。';
      });
      if (!isCurrent()) return;
      if (!result) settings(session, '礼物已保存。');
      else {
        message.textContent = result;
        submit.disabled = false;
      }
    });
    content.append(form);
    name.focus();
  }

  get('monthly').addEventListener('click', () => open(challenge));
  get('gifts').addEventListener('click', () => open(gifts));
  function lockSettings() {
    settingsSession = undefined;
    // Clear protected views and any password field on dismissal.
    content.replaceChildren();
  }

  function dismiss() {
    lockSettings();
    if (dialog.open) dialog.close();
  }

  get('reward-close').addEventListener('click', dismiss);
  dialog.addEventListener('cancel', lockSettings);
  dialog.addEventListener('close', () => {
    if (!dialog.open) lockSettings();
  });
  window.addEventListener('pagehide', dismiss);

  function refresh(calendarOnly = false) {
    if (!dialog.open) return;
    const { view } = dialog.dataset;
    if (view !== 'challenge' && view !== 'gifts') return;
    if (calendarOnly) {
      const at = Date.now();
      if (shownMonth === monthKey(at) && shownWeek === weekKey(at)) return;
    }
    if (view === 'challenge') challenge();
    else gifts();
  }
  window.addEventListener('focus', () => refresh(true));
  window.setInterval(() => refresh(true), 30_000);
  return { refresh, dismiss };
}
