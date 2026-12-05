import { NAME_LIMIT, POINT_LIMIT, beijingDay, monthlyProgress, redeemGift, redemptionOffer, setGift, validPoints } from './rewards.js';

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
    input.max = max;
    input.step = '1';
    input.inputMode = 'numeric';
  } else input.maxLength = max;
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
  let view;
  let shownMonth;

  function draw(next, heading, notice) {
    view = next;
    title.textContent = heading;
    message.textContent = notice || '';
    content.replaceChildren();
  }

  function open(show) {
    synchronize();
    show();
    dialog.showModal();
  }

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
    actions.append(button('查看礼物', () => gifts()), button('礼物设置', settings));
    content.append(actions);
    history(rewards, progress.month);
  }

  function gifts(notice) {
    const rewards = getRewards();
    const progress = monthlyProgress(rewards);
    draw('gifts', '礼物', notice);
    summary(progress);
    const active = rewards.gifts.filter(gift => gift.active);
    if (!active.length) content.append(element('p', '还没有可兑换的礼物，可以请家长先设置。'));
    const list = element('ul', '', 'reward-list');
    for (const gift of active) {
      const item = element('li');
      item.append(element('strong', gift.name), element('span', `${gift.cost} 分`));
      const action = button('兑换', () => confirmation(redemptionOffer(progress, gift)));
      action.setAttribute('aria-label', `兑换 ${gift.name}`);
      const reasons = [];
      if (!progress.unlocked) reasons.push(`再得 ${progress.goal - progress.earned} 分解锁`);
      if (progress.available < gift.cost) reasons.push(`余额还差 ${gift.cost - progress.available} 分`);
      if (!canRedeem()) reasons.push('这台浏览器暂时无法安全兑换');
      action.disabled = reasons.length > 0;
      const actions = element('div', '', 'reward-actions');
      actions.append(action);
      if (reasons.length) actions.append(element('small', reasons.join(' · ')));
      item.append(actions);
      list.append(item);
    }
    if (active.length) content.append(list);
    const actions = element('div', '', 'reward-actions');
    actions.append(button('礼物设置', settings));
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
      const result = await update(rewards => redeemGift(rewards, offer), true);
      gifts(result || `已兑换「${offer.name}」！`);
    }, true);
    const cancel = button('返回礼物', () => gifts());
    actions.append(cancel, confirm);
    content.append(actions);
    cancel.focus();
  }

  function settings() {
    const rewards = getRewards();
    draw('settings', '礼物设置');
    const goalForm = element('form', '', 'reward-form');
    const goal = field(goalForm, '每月解锁目标（分）', 'number', rewards.goal, POINT_LIMIT);
    const saveGoal = element('button', '保存目标');
    goalForm.append(saveGoal);
    goalForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const points = goal.valueAsNumber;
      saveGoal.disabled = true;
      message.textContent = await update(latest => {
        if (!validPoints(points)) return '请输入有效的整数积分。';
        latest.goal = points;
        return null;
      }) || '解锁目标已保存。';
      saveGoal.disabled = false;
    });
    content.append(goalForm);
    const list = element('ul', '', 'reward-list');
    for (const gift of rewards.gifts) {
      const item = element('li');
      item.append(element('strong', gift.name), element('small', `${gift.cost} 分${gift.active ? '' : ' · 已停用'}`));
      const actions = element('div', '', 'reward-actions');
      const toggle = button(gift.active ? '停用' : '启用', async () => {
        toggle.disabled = true;
        const result = await update(latest => {
          const current = latest.gifts[gift.id - 1];
          if (!current || current.active !== gift.active) return '礼物状态已更新。';
          current.active = !gift.active;
          return null;
        });
        settings();
        message.textContent = result || (gift.active ? '礼物已停用。' : '礼物已启用。');
      });
      actions.append(button('编辑', () => editor(gift)), toggle);
      item.append(actions);
      list.append(item);
    }
    const actions = element('div', '', 'reward-actions');
    actions.append(button('新增礼物', () => editor(), true), button('返回礼物', () => gifts()));
    content.append(list, actions);
  }

  function editor(gift) {
    draw('editor', gift ? '编辑礼物' : '新增礼物');
    const form = element('form', '', 'reward-form');
    const name = field(form, '礼物名称', 'text', gift?.name ?? '', NAME_LIMIT);
    const cost = field(form, '兑换所需积分', 'number', gift?.cost ?? '', POINT_LIMIT);
    const actions = element('div', '', 'reward-actions');
    const submit = element('button', '保存礼物', 'primary');
    actions.append(button('返回设置', settings), submit);
    form.append(actions);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      submit.disabled = true;
      const result = await update(rewards => setGift(rewards, gift?.id ?? null, name.value, cost.valueAsNumber) ?
        null : '请输入礼物名称和大于零的整数积分。');
      if (!result) settings();
      message.textContent = result || '礼物已保存。';
      submit.disabled = false;
    });
    content.append(form);
    name.focus();
  }

  get('monthly').addEventListener('click', () => open(challenge));
  get('gifts').addEventListener('click', () => open(gifts));
  get('reward-close').addEventListener('click', () => dialog.close());

  function refresh(monthOnly = false) {
    if (!dialog.open || (monthOnly && monthlyProgress(getRewards()).month === shownMonth)) return;
    if (view === 'challenge') challenge();
    if (view === 'gifts') gifts();
  }
  window.addEventListener('focus', () => refresh(true));
  window.setInterval(() => refresh(true), 30_000);
  return refresh;
}
