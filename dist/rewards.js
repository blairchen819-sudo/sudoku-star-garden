export const DEFAULT_GOAL = 100;
export const POINT_LIMIT = 999999;
export const NAME_LIMIT = 60;

const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
});
const dateLabel = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric',
});

export function monthKey(now = Date.now()) {
  const parts = beijing.formatToParts(now);
  const year = parts.find(part => part.type === 'year').value;
  const month = parts.find(part => part.type === 'month').value.padStart(2, '0');
  return `${year}-${month}`;
}

export const beijingDay = (time) => dateLabel.format(time);

export function newRewards() {
  return { goal: DEFAULT_GOAL, gifts: [], months: {} };
}

export const validPoints = (points) => Number.isSafeInteger(points) && points > 0 && points <= POINT_LIMIT;
const validName = (name) => typeof name === 'string' && name === name.trim() && name.length > 0 && name.length <= NAME_LIMIT;

export function validRewards(rewards) {
  if (!validPoints(rewards?.goal) || !Array.isArray(rewards.gifts) ||
    !rewards.months || Object.getPrototypeOf(rewards.months) !== Object.prototype) return false;
  return rewards.gifts.every((gift, index) => gift && gift.id === index + 1 &&
    validName(gift.name) && validPoints(gift.cost) && typeof gift.active === 'boolean') &&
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

export function recordCompletion(rewards, roundId, points, at) {
  getMonth(rewards, monthKey(at)).completions.push({ roundId, points, at });
}

export function monthlyProgress(rewards, now = Date.now()) {
  const month = monthKey(now);
  const { completions = [], redemptions = [] } = rewards.months[month] ?? {};
  const earned = completions.reduce((total, entry) => total + entry.points, 0);
  const spent = redemptions.reduce((total, entry) => total + entry.cost, 0);
  return { month, earned, available: earned - spent, goal: rewards.goal, unlocked: earned >= rewards.goal, redemptions };
}

export function setGift(rewards, id, name, cost) {
  name = name.trim();
  if (!validName(name) || !validPoints(cost)) return false;
  if (id === null) {
    rewards.gifts.push({ id: rewards.gifts.length + 1, name, cost, active: true });
  } else {
    const gift = rewards.gifts.find(entry => entry.id === id);
    if (!gift) return false;
    Object.assign(gift, { name, cost });
  }
  return true;
}

function redemptionCount(progress, id) {
  return progress.redemptions.filter(entry => entry.giftId === id).length;
}

export function redemptionOffer(progress, gift) {
  return { month: progress.month, giftId: gift.id, name: gift.name, cost: gift.cost,
    previous: redemptionCount(progress, gift.id) };
}

export function redeemGift(rewards, offer, at = Date.now()) {
  const progress = monthlyProgress(rewards, at);
  const gift = rewards.gifts.find(entry => entry.id === offer.giftId);
  if (progress.month !== offer.month) return '新月份开始啦，请查看本月积分后重新选择礼物。';
  if (!gift?.active || gift.name !== offer.name || gift.cost !== offer.cost) return '礼物有变化，请重新选择。';
  if (redemptionCount(progress, gift.id) !== offer.previous) return '这份礼物已有一笔新兑换，请先看看记录。';
  if (!progress.unlocked) return '先解锁本月挑战，就能兑换礼物。';
  if (progress.available < gift.cost) return '本月可用积分不足。';
  getMonth(rewards, progress.month).redemptions.push({ giftId: gift.id, name: gift.name, cost: gift.cost, at });
  return null;
}
