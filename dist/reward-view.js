import {
  NAME_LIMIT, beijingDay, monthKey, monthlyProgress, redeemGift, redemptionOffer, setGift, setGiftActive, weekKey,
} from './rewards.js';

const SETTINGS_DIGEST = 'a36e7e3674783a4a8162feda69281b9ef02ffd109544aeb87ec2ee3b33c3382a';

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

export function setupRewards({ getRewards, synchronize, canRedeem, update }) {
  const dialog = get('reward-dialog');
  const content = get('reward-content');
  const title = get('reward-title');
  const message = get('reward-message');
  let shownMonth;
  let shownWeek;
  let settingsSession;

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

  const settingsAllowed = (session) => dialog.open && Boolean(session) && session === settingsSession;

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
    content.append(element('h3', '兑换记录'));
    const months = Object.keys(rewards.months).filter(month => rewards.months[month].redemptions.length);
    if (!rewards.months[currentMonth]?.redemptions.length) {
      content.append(element('p', '本月还没有兑换记录。'));
    }
    for (const month of months.sort().reverse()) {
      content.append(element('h4', monthLabel(month)));
      const list = element('ul', '', 'reward-list');
      for (const { name, cost, at } of [...rewards.months[month].redemptions].reverse()) {
        const item = element('li');
        item.append(element('strong', name), element('small', `${beijingDay(at)} · 使用 ${cost} 分`));
        list.append(item);
      }
      content.append(list);
    }
  }

  function challenge() {
    const rewards = getRewards();
    const progress = monthlyProgress(rewards);
    draw('challenge', '每月挑战');
    summary(progress);
    const actions = element('div', '', 'reward-actions');
    actions.append(button('查看礼物', () => gifts()), button('礼物设置', () => settingsGate(challenge)));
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
    actions.append(button('礼物设置', () => settingsGate(gifts)));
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
      const result = await update(rewards => isCurrent() ? redeemGift(rewards, offer) : '兑换确认已关闭。', true);
      if (isCurrent()) gifts(result || `已兑换「${offer.name}」！`);
    }, true);
    const cancel = button('返回礼物', () => gifts());
    actions.append(cancel, confirm);
    content.append(actions);
    cancel.focus();
  }

  function settingsGate(back) {
    draw('settings-gate', '礼物设置');
    const form = element('form', '', 'reward-form');
    form.id = 'reward-settings-gate';
    const password = field(form, '设置密码', 'password', '');
    password.id = 'reward-settings-password';
    password.autocomplete = 'off';
    const submit = element('button', '解锁设置', 'primary');
    const actions = element('div', '', 'reward-actions');
    actions.append(button('返回', () => back()), submit);
    form.append(actions);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!dialog.open || !form.isConnected || submit.disabled) return;
      const input = new TextEncoder().encode(`sudoku-star-garden-gift-settings-v1:${password.value}`);
      password.value = '';
      submit.disabled = true;
      message.textContent = '';
      let result;
      try {
        const hash = await globalThis.crypto.subtle.digest('SHA-256', input);
        result = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      } catch {
        if (dialog.open && form.isConnected) message.textContent = '当前页面无法验证设置密码。';
        return;
      } finally {
        input.fill(0);
        submit.disabled = false;
      }
      if (!dialog.open || !form.isConnected) return;
      if (result !== SETTINGS_DIGEST) {
        message.textContent = '密码不正确，请重试。';
        password.focus();
        return;
      }
      settingsSession = Symbol();
      settings(settingsSession);
    });
    content.append(form);
    password.focus();
  }

  function settings(session, notice) {
    if (!settingsAllowed(session)) return;
    const rewards = getRewards();
    draw('settings', '礼物设置', notice);
    const list = element('ul', '', 'reward-list');
    for (const gift of rewards.gifts) {
      const item = element('li');
      item.append(element('strong', gift.name), element('small', `${gift.cost} 分${gift.active ? '' : ' · 已停用'}`));
      const actions = element('div', '', 'reward-actions');
      const toggle = button(gift.active ? '停用' : '启用', async () => {
        toggle.disabled = true;
        const isCurrent = () => settingsAllowed(session) && toggle.isConnected;
        const result = await update(latest => {
          if (!isCurrent()) return '礼物设置已锁定。';
          const current = latest.gifts[gift.id - 1];
          if (!current || current.revision !== gift.revision) return '礼物已更新，请重新选择。';
          setGiftActive(latest, gift.id, !gift.active);
          return null;
        });
        if (isCurrent()) settings(session, result || (gift.active ? '礼物已停用。' : '礼物已启用。'));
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
      const isCurrent = () => settingsAllowed(session) && form.isConnected;
      if (!isCurrent() || submit.disabled) return;
      const giftName = name.value;
      const points = cost.valueAsNumber;
      submit.disabled = true;
      const result = await update(rewards => {
        if (!isCurrent()) return '礼物设置已锁定。';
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

  get('reward-close').addEventListener('click', () => {
    lockSettings();
    dialog.close();
  });
  dialog.addEventListener('cancel', lockSettings);
  dialog.addEventListener('close', () => {
    if (!dialog.open) lockSettings();
  });
  window.addEventListener('pagehide', () => {
    if (!dialog.open) return;
    lockSettings();
    dialog.close();
  });

  function refresh(calendarOnly = false) {
    if (!dialog.open) return;
    const { view } = dialog.dataset;
    if (view !== 'challenge' && view !== 'gifts') return;
    if (calendarOnly) {
      const now = Date.now();
      if (shownMonth === monthKey(now) && shownWeek === weekKey(now)) return;
    }
    if (view === 'challenge') challenge();
    else gifts();
  }
  window.addEventListener('focus', () => refresh(true));
  window.setInterval(() => refresh(true), 30_000);
  return refresh;
}
