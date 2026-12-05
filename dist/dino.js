import { dayKey, recordCompletion } from './rewards.js';

export const DINO_DEFAULTS = Object.freeze({ seconds: 60, questions: 5, dailyQuestions: 15, dailyStarts: 3 });
export const DINO_LIMITS = Object.freeze({ seconds: [10, 600], questions: [1, 30], dailyQuestions: [0, 100], dailyStarts: [0, 50] });
export const DINO_FIELDS = {
  seconds: '每局秒数', questions: '每局最多发几题', dailyQuestions: '每天最多发几题', dailyStarts: '每天最多开几局',
};

const decks = {
  2: [
    [1, 4, 6, 9, 3, 3], [2, 5, 8, 5, 3, 2], [7, 1, 3, 4, 9, 2],
    [4, 8, 6, 2, 5, 1], [5, 7, 5, 6, 3, 8], [6, 2, 1, 4, 8, 7],
    [3, 4, 7, 5, 6, 3], [9, 2, 8, 1, 5, 9], [2, 7, 3, 5, 5, 4],
  ],
  3: [
    [1, 2, 7, 3, 6, 2], [2, 2, 6, 3, 5, 4], [1, 4, 5, 2, 7, 1],
    [3, 1, 6, 2, 5, 4], [2, 3, 3, 4, 5, 8], [1, 5, 2, 3, 4, 6],
    [1, 2, 8, 1, 4, 5], [2, 2, 3, 5, 6, 4], [1, 3, 6, 2, 4, 7],
  ],
};

export function newDino() {
  return { settings: { ...DINO_DEFAULTS }, usage: null, run: null, last: null };
}

export function validSettings(settings) {
  return Object.entries(DINO_LIMITS).every(([key, [min, max]]) =>
    Number.isInteger(settings[key]) && settings[key] >= min && settings[key] <= max);
}

export function speedBonus(elapsedMs) {
  return Math.max(0, 5 - Math.floor(Math.max(0, elapsedMs) / 2000));
}

const keyOf = values => [...values].sort((a, b) => a - b).join('+');
const sum = values => values.reduce((total, value) => total + value, 0);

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

function deal(dino, now) {
  const { run } = dino;
  const { usage, questions } = allowance(dino, now);
  if (!questions) return false;
  const table = decks[run.count];
  const cards = table[(run.offset + run.questions.length) % table.length];
  run.questions.push({ cards, dealtAt: now, selected: [], answers: [] });
  usage.questions += 1;
  dino.usage = usage;
  return true;
}

export function startDino(dino, count, now, id, offset) {
  if (dino.run) return '这局还在玩，接着找答案吧。';
  if (!Object.hasOwn(decks, count)) return '请选择入门或进阶。';
  const { questions, starts, usage } = allowance(dino, now);
  if (!questions || !starts) return '今天的次数用完啦，明天再来玩吧。';
  const settings = { ...dino.settings };
  dino.run = {
    id, count, offset, settings, deadline: now + settings.seconds * 1000,
    questions: [], score: 0, base: 0, bonus: 0, feedback: null,
  };
  usage.starts += 1;
  dino.usage = usage;
  deal(dino, now);
  return null;
}

export function currentQuestion(run) {
  return run?.questions.at(-1);
}

export function finishDino(game, at, reason) {
  const { dino, rewards } = game;
  const run = dino.run;
  if (!run) return false;
  const { id, score, base, bonus, questions, feedback } = run;
  if (score) recordCompletion(rewards, id, score, at, 'dino');
  dino.last = { id, score, base, bonus, issued: questions.length, at, reason, feedback };
  dino.run = null;
  return true;
}

export function settleExpired(game, now, rollback = false) {
  const run = game.dino.run;
  if (!run || (!rollback && now < run.deadline)) return false;
  return finishDino(game, run.deadline, 'time');
}

export function dinoAction(game, expected, action, now) {
  settleExpired(game, now);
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
    finishDino(game, now, 'ended');
    return null;
  }
  if (action.type === 'next') {
    if (run.questions.length === run.settings.questions) finishDino(game, now, 'completed');
    else if (!deal(dino, now)) finishDino(game, now, 'quota');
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
    if (allFound && run.questions.length === run.settings.questions) finishDino(game, now, 'completed');
  }
  return null;
}
