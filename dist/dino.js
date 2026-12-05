import { dayKey, recordCompletion } from './rewards.js';
import { applyDraw, newAlbum, normalizeAlbum } from './dino-album.js';
import { DINO_TWO_BANK } from './library/dino-two.js';
import { DINO_THREE_BANK } from './library/dino-three.js';

export const DINO_DEFAULTS = Object.freeze({ seconds: 60, questions: 5, dailyQuestions: 15, dailyStarts: 3 });
export const DINO_LIMITS = Object.freeze({ seconds: [10, 600], questions: [1, 30], dailyQuestions: [0, 100], dailyStarts: [0, 50] });
export const DINO_FIELDS = {
  seconds: '每局秒数', questions: '每局最多发几题', dailyQuestions: '每天最多发几题', dailyStarts: '每天最多开几局',
};

const BANKS = Object.freeze({ 2: DINO_TWO_BANK, 3: DINO_THREE_BANK });

export function newDino() {
  return {
    settings: { ...DINO_DEFAULTS },
    usage: null,
    run: null,
    last: null,
    album: newAlbum(),
    queues: { 2: null, 3: null },
  };
}

export function validSettings(settings) {
  return Object.entries(DINO_LIMITS).every(([key, [min, max]]) =>
    Number.isInteger(settings[key]) && settings[key] >= min && settings[key] <= max);
}

export function normalizeDino(dino) {
  if (!dino || typeof dino !== 'object' || !validSettings(dino.settings)) return null;
  return {
    settings: { ...dino.settings },
    usage: dino.usage ?? null,
    run: dino.run ?? null,
    last: dino.last ?? null,
    album: normalizeAlbum(dino.album),
    queues: {
      2: normalizeQueue(dino.queues?.[2], 2),
      3: normalizeQueue(dino.queues?.[3], 3),
    },
  };
}

function normalizeQueue(queue, count) {
  const bank = BANKS[count];
  if (!queue || !Array.isArray(queue.order) || !Number.isInteger(queue.cursor) || queue.cursor < 0) {
    return null;
  }
  if (queue.order.length !== bank.length) return null;
  const seen = new Set();
  for (const index of queue.order) {
    if (!Number.isInteger(index) || index < 0 || index >= bank.length || seen.has(index)) return null;
    seen.add(index);
  }
  if (seen.size !== bank.length) return null;
  const lastKey = typeof queue.lastKey === 'string' || queue.lastKey === null ? queue.lastKey : null;
  return { order: [...queue.order], cursor: Math.min(queue.cursor, bank.length), lastKey };
}

export function speedBonus(elapsedMs) {
  return Math.max(0, 5 - Math.floor(Math.max(0, elapsedMs) / 2000));
}

const keyOf = values => [...values].sort((a, b) => a - b).join('+');
const sum = values => values.reduce((total, value) => total + value, 0);
const multisetKey = cards => keyOf(cards);

export function solutions(cards, count) {
  const found = new Set();
  function scan(start, picked) {
    if (picked.length === count) {
      if (sum(picked) === 10) found.add(keyOf(picked));
      return;
    }
    for (let index = start; index < cards.length; index += 1) scan(index + 1, [...picked, cards[index]]);
  }
  scan(0, []);
  return found;
}

export function allowance(dino, now) {
  const day = dayKey(now);
  const usage = dino.usage?.day === day ? dino.usage : { day, questions: 0, starts: 0 };
  return {
    day, usage,
    questions: Math.max(0, dino.settings.dailyQuestions - usage.questions),
    starts: Math.max(0, dino.settings.dailyStarts - usage.starts),
  };
}

function randomUint32() {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

function shuffledIndices(length, rolls) {
  const order = Array.from({ length }, (_, index) => index);
  for (let last = length - 1; last > 0; last -= 1) {
    const roll = rolls?.length ? rolls.shift() >>> 0 : randomUint32();
    const other = roll % (last + 1);
    [order[last], order[other]] = [order[other], order[last]];
  }
  return order;
}

function shuffleCards(cards, rolls) {
  const order = shuffledIndices(cards.length, rolls);
  return order.map(index => cards[index]);
}

function ensureQueue(dino, count, rolls) {
  dino.queues ??= { 2: null, 3: null };
  let queue = normalizeQueue(dino.queues[count], count);
  if (!queue) {
    queue = { order: shuffledIndices(BANKS[count].length, rolls), cursor: 0, lastKey: null };
  }
  dino.queues[count] = queue;
  return queue;
}

function reshuffleQueue(queue, bank, rolls) {
  const previous = queue.lastKey;
  let order = shuffledIndices(bank.length, rolls);
  if (previous && bank.length > 1) {
    const firstKey = multisetKey(bank[order[0]].cards);
    if (firstKey === previous) {
      const swapAt = 1 + ((rolls?.length ? rolls.shift() : randomUint32()) % (bank.length - 1));
      [order[0], order[swapAt]] = [order[swapAt], order[0]];
    }
  }
  queue.order = order;
  queue.cursor = 0;
}

function deal(dino, now, rolls) {
  const { run } = dino;
  const { usage, questions } = allowance(dino, now);
  if (!questions) return false;
  const bank = BANKS[run.count];
  const queue = ensureQueue(dino, run.count, rolls);
  if (queue.cursor >= queue.order.length) reshuffleQueue(queue, bank, rolls);
  const entry = bank[queue.order[queue.cursor]];
  queue.cursor += 1;
  queue.lastKey = multisetKey(entry.cards);
  const cards = shuffleCards([...entry.cards], rolls);
  run.questions.push({
    puzzleId: entry.id,
    cards,
    dealtAt: now,
    selected: [],
    answers: [],
  });
  usage.questions += 1;
  dino.usage = usage;
  return true;
}

export function startDino(dino, count, now, id, rolls) {
  if (dino.run) return '这局还在玩，接着找答案吧。';
  if (!Object.hasOwn(BANKS, count)) return '请选择入门或进阶。';
  const { questions, starts, usage } = allowance(dino, now);
  if (!questions || !starts) return '今天的次数用完啦，明天再来玩吧。';
  dino.album = normalizeAlbum(dino.album);
  const settings = { ...dino.settings };
  dino.run = {
    id, count, settings, deadline: now + settings.seconds * 1000,
    questions: [], score: 0, base: 0, bonus: 0, feedback: null,
  };
  usage.starts += 1;
  dino.usage = usage;
  deal(dino, now, rolls);
  return null;
}

export function currentQuestion(run) {
  return run?.questions.at(-1);
}

export function finishDino(game, at, reason, rolls) {
  const { dino, rewards } = game;
  const run = dino.run;
  if (!run) return false;
  const { id, score, base, bonus, questions, feedback, count } = run;
  // Idempotent: same run already settled keeps the prior draw and score entry.
  if (dino.last?.id === id) {
    dino.run = null;
    return false;
  }
  if (score) recordCompletion(rewards, id, score, at, 'dino');
  dino.album = normalizeAlbum(dino.album);
  const { album, draw } = applyDraw(dino.album, id, count, rolls);
  dino.album = album;
  dino.last = {
    id, score, base, bonus, issued: questions.length, at, reason, feedback,
    count, draw: { id: draw.id, first: draw.first, count: draw.count, pool: draw.pool },
  };
  dino.run = null;
  return true;
}

export function settleExpired(game, now, rollback = false, rolls) {
  const run = game.dino.run;
  if (!run || (!rollback && now < run.deadline)) return false;
  return finishDino(game, run.deadline, 'time', rolls);
}

export function dinoAction(game, expected, action, now, rolls) {
  settleExpired(game, now, false, rolls);
  const { dino } = game;
  const run = dino.run;
  if (!run || run.id !== expected.id || run.questions.length !== expected.number) {
    return dino.last?.id === expected.id && dino.last.reason === 'time'
      ? '时间到啦，这次得 0 分。' : '题目已更新，请看现在这题。';
  }
  const question = currentQuestion(run);
  if (action.type === 'pick') {
    const { index } = action;
    if (!Number.isInteger(index) || index < 0 || index >= question.cards.length) return '请选择桌上的数字牌。';
    if (question.selected.includes(index)) {
      question.selected = question.selected.filter(value => value !== index);
    } else if (question.selected.length < run.count) {
      question.selected.push(index);
    } else return '牌选满啦。再点一下已选的牌，就能换一张。';
    return null;
  }
  if (action.type === 'finish') {
    finishDino(game, now, 'ended', rolls);
    return null;
  }
  if (action.type === 'next') {
    if (run.questions.length === run.settings.questions) finishDino(game, now, 'completed', rolls);
    else if (!deal(dino, now, rolls)) finishDino(game, now, 'quota', rolls);
    else run.feedback = null;
    return null;
  }
  if (question.selected.join(',') !== expected.selected) return '另一个页面换了牌，请检查选好的牌。';
  if (question.selected.length !== run.count) return '还没选够牌，再选一张吧。';
  const values = question.selected.map(index => question.cards[index]);
  const answer = keyOf(values);
  const total = sum(values);
  question.selected = [];
  if (total !== 10) {
    run.feedback = { kind: 'wrong', text: `${values.join(' + ')} = ${total}，还没有凑成 10。这次 0 分。` };
  } else if (question.answers.includes(answer)) {
    run.feedback = { kind: 'repeat', text: '这组数字已经找过啦。换顺序或换同数字的牌，也算同一组。这次 0 分。' };
  } else {
    const bonus = speedBonus(now - question.dealtAt);
    question.answers.push(answer);
    run.score += 10 + bonus;
    run.base += 10;
    run.bonus += bonus;
    const allFound = question.answers.length === solutions(question.cards, run.count).size;
    const details = `答对啦！${values.join(' + ')} = 10。基础 10 分 + 速度 ${bonus} 分 = ${10 + bonus} 分。`;
    run.feedback = { kind: 'correct', text: details + (allFound ? ' 这题的答案找齐啦！' : ' 还能找另一组！') };
    if (allFound && run.questions.length === run.settings.questions) finishDino(game, now, 'completed', rolls);
  }
  return null;
}
