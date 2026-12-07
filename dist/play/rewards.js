export const MONTHLY_GOAL = 800;
export const NAME_LIMIT = 60;

const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
const dateLabel = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric',
});

const beijingDate = (time) => Object.fromEntries(beijing.formatToParts(time).map(({ type, value }) => [type, value]));

export function dayKey(now = Date.now()) {
  const { year, month, day } = beijingDate(now);
  return `${year}-${month}-${day}`;
}

export function monthKey(now = Date.now()) {
  const { year, month } = beijingDate(now);
  return `${year}-${month}`;
}

export function weekKey(now = Date.now()) {
  const { year, month, day } = beijingDate(now);
  // Use a UTC date for civil calendar arithmetic on the Beijing date.
  const monday = new Date(0);
  monday.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return monday.getTime();
}

export const beijingDay = (time) => dateLabel.format(time);

export function newRewards() {
  return { gifts: [], months: {} };
}

export const validPoints = (points) => Number.isSafeInteger(points) && points > 0;
const validName = (name) => typeof name === 'string' && name === name.trim() && name.length > 0 && name.length <= NAME_LIMIT;

export function validRewards(rewards) {
  if (!Array.isArray(rewards?.gifts) ||
    !rewards.months || Object.getPrototypeOf(rewards.months) !== Object.prototype) return false;
  return rewards.gifts.every((gift, index) => gift && gift.id === index + 1 &&
    validName(gift.name) && validPoints(gift.cost) && typeof gift.active === 'boolean' &&
    (!Object.hasOwn(gift, 'revision') || validPoints(gift.revision))) &&
    Object.entries(rewards.months).every(([month, record]) => {
      const validTime = (time) => Number.isSafeInteger(time) && time >= 0 &&
        time <= 8640000000000000 && monthKey(time) === month;
      return record && Array.isArray(record.completions) && Array.isArray(record.redemptions) &&
        record.completions.every(entry => entry && typeof entry.roundId === 'string' &&
          validPoints(entry.points) && validTime(entry.at)) &&
        record.redemptions.every(entry => entry && rewards.gifts[entry.giftId - 1]?.id === entry.giftId &&
          validName(entry.name) && validPoints(entry.cost) && validTime(entry.at));
    });
}

function getMonth(rewards, month) {
  return rewards.months[month] ??= { completions: [], redemptions: [] };
}

export function recordCompletion(rewards, roundId, points, at, source = 'sudoku') {
  const id = `earn:${roundId}`;
  if (Object.values(rewards.months).some(record => record.completions.some(entry => entry.roundId === roundId))) return false;
  getMonth(rewards, monthKey(at)).completions.push({ id, source, roundId, points, at });
  return true;
}

// A parent adds spendable points with its own ledger source. It never changes the
// Sudoku score, wins, stickers or any game's completion record.
export const PARENT_CREDIT_SOURCE = 'parent';
export const PARENT_CREDIT_MAX = 10000;
export const parentCreditRound = id => 'parent-credit:' + id;
export const validCreditPoints = points => validPoints(points) && points <= PARENT_CREDIT_MAX;

export function recordParentCredit(rewards, id, points, at) {
  if (!validCreditPoints(points)) return false;
  return recordCompletion(rewards, parentCreditRound(id), points, at, PARENT_CREDIT_SOURCE);
}

export function monthlyProgress(rewards, now = Date.now()) {
  const month = monthKey(now);
  const { completions = [], redemptions = [] } = rewards.months[month] ?? {};
  const earned = completions.reduce((total, entry) => total + entry.points, 0);
  const spent = redemptions.reduce((total, entry) => total + entry.cost, 0);
  const week = weekKey(now);
  const redeemedGiftIds = new Set();
  for (const record of Object.values(rewards.months)) {
    for (const { giftId, at } of record.redemptions) {
      if (weekKey(at) === week) redeemedGiftIds.add(giftId);
    }
  }
  return {
    month, week, earned, available: earned - spent, goal: MONTHLY_GOAL,
    unlocked: earned >= MONTHLY_GOAL, redemptions, redeemedGiftIds,
  };
}

function reviseGift(gift, changes) {
  Object.assign(gift, changes, { revision: (gift.revision ?? 0) + 1 });
}

export function setGift(rewards, id, name, cost) {
  if (typeof name !== 'string') return false;
  name = name.trim();
  if (!validName(name) || !validPoints(cost)) return false;
  if (id === null) {
    rewards.gifts.push({ id: rewards.gifts.length + 1, name, cost, active: true });
  } else {
    const gift = rewards.gifts.find(entry => entry.id === id);
    if (!gift) return false;
    if (gift.name !== name || gift.cost !== cost) reviseGift(gift, { name, cost });
  }
  return true;
}

export function setGiftActive(rewards, id, active) {
  const gift = rewards.gifts[id - 1];
  if (gift?.id !== id || typeof active !== 'boolean') return false;
  if (gift.active !== active) reviseGift(gift, { active });
  return true;
}

export function redemptionOffer(progress, gift) {
  return { month: progress.month, week: progress.week, giftId: gift.id, name: gift.name, cost: gift.cost,
    revision: gift.revision };
}

export function redeemGift(rewards, offer, at = Date.now(), id) {
  if (id && Object.values(rewards.months).some(record => record.redemptions.some(entry => entry.id === id))) {
    return '这笔兑换已经记录啦。';
  }
  const progress = monthlyProgress(rewards, at);
  const gift = rewards.gifts.find(entry => entry.id === offer.giftId);
  if (progress.month !== offer.month) return '新月份开始啦，请查看本月积分后重新选择礼物。';
  if (progress.week !== offer.week) return '新的一周开始啦，请重新选择礼物。';
  if (!gift?.active || gift.revision !== offer.revision || gift.name !== offer.name || gift.cost !== offer.cost) {
    return '礼物有变化，请重新选择。';
  }
  if (progress.redeemedGiftIds.has(gift.id)) return '本周已兑换，下周一可以再兑换。';
  if (!progress.unlocked) return '本月累计达到 800 分才能兑换礼物。';
  if (progress.available < gift.cost) return '本月可用积分不足。';
  getMonth(rewards, progress.month).redemptions.push({ giftId: gift.id, name: gift.name, cost: gift.cost, at, ...(id ? { id } : {}) });
  return null;
}
