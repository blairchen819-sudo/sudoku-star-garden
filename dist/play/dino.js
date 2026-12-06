import { dayKey, recordCompletion } from './rewards.js';
import { applyDraw, newAlbum, normalizeAlbum } from './dino-album.js';
import { DINO_TWO_BANK } from './library/dino-two.js';
import { DINO_THREE_BANK } from './library/dino-three.js';
import { DINO_EXTENDED_BANKS, DINO_OBSERVATION_BANKS, DINO_WIDE_VERSION } from './library/dino-wide.js';

/** Fixed round length: ten completed questions make one settled round. */
export const DINO_QUESTIONS_PER_ROUND = 10;
/** Shanghai natural-day cap on fully settled rounds (both modes combined). */
export const DINO_DAILY_COMPLETE_ROUNDS = 3;
export const DINO_OBSERVATION_QUESTIONS = 4;
/** Normal play: each question has its own hard deadline and needs two distinct combinations. */
export const DINO_QUESTION_SECONDS = 20;
export const DINO_REQUIRED_ANSWERS = 2;
/** Normal play credits a fixed amount once per fully completed round; speed does not count. */
export const DINO_ROUND_POINTS = 5;
const QUESTION_MS = DINO_QUESTION_SECONDS * 1000;

// The stored seconds field is kept so old saves and synced snapshots read back
// unchanged. New rounds never read it: normal play is per question, observation
// keeps its fixed 60-second round. Legacy question/quota fields are rewritten on
// load so residual low ceilings cannot truncate or bypass the fixed 10×3 rule.
export const DINO_DEFAULTS = Object.freeze({
  seconds: 60,
  questions: DINO_QUESTIONS_PER_ROUND,
  dailyQuestions: DINO_QUESTIONS_PER_ROUND * DINO_DAILY_COMPLETE_ROUNDS,
  dailyStarts: DINO_DAILY_COMPLETE_ROUNDS,
});
export const DINO_LIMITS = Object.freeze({ seconds: [10, 600] });
export const DINO_RULE_COPY = Object.freeze({
  timer: `每题 ${DINO_QUESTION_SECONDS} 秒，找出 ${DINO_REQUIRED_ANSWERS} 组不同的凑十组合就自动进下一题`,
  questions: `每局固定完成 ${DINO_QUESTIONS_PER_ROUND} 题才算一局`,
  rounds: `每天最多完整结算 ${DINO_DAILY_COMPLETE_ROUNDS} 局（两档合计）`,
  points: `完整做完一局得 ${DINO_ROUND_POINTS} 分，不按快慢加分`,
});

const BANKS = Object.freeze({ 2: DINO_TWO_BANK, 3: DINO_THREE_BANK });
const VARIANTS = Object.freeze({ classic: BANKS, extended: DINO_EXTENDED_BANKS, observation: DINO_OBSERVATION_BANKS });

export function dinoCapacity(count, variant) {
  return VARIANTS[variant]?.[count]?.length ?? 0;
}

export function dinoRoundLength(run) {
  return run?.variant === 'observation' ? DINO_OBSERVATION_QUESTIONS : DINO_QUESTIONS_PER_ROUND;
}

// Rounds started before the per-question rule have no questionMs. They finish
// under the whole-round deadline and one-answer rule they were dealt with.
export function dinoQuestionTimed(run) {
  return Number.isInteger(run?.questionMs) && run.questionMs > 0;
}

export function requiredAnswers(run) {
  return dinoQuestionTimed(run) ? DINO_REQUIRED_ANSWERS : 1;
}

/** Length of the countdown currently shown: one question, or the whole legacy/observation round. */
export function dinoTimerSpan(run) {
  return dinoQuestionTimed(run) ? run.questionMs : run.settings.seconds * 1000;
}

/** Upper bound of the whole round, used for the account round reservation. */
export function dinoRoundDuration(run) {
  return dinoQuestionTimed(run) ? run.questionMs * dinoRoundLength(run) : run.settings.seconds * 1000;
}

export function newDino() {
  return {
    settings: { ...DINO_DEFAULTS },
    usage: null,
    run: null,
    last: null,
    album: newAlbum(),
    queues: { 2: null, 3: null },
    seenWide: [],
    observationDay: null,
  };
}

export function validSettings(settings) {
  return Object.entries(DINO_LIMITS).every(([key, [min, max]]) =>
    Number.isInteger(settings?.[key]) && settings[key] >= min && settings[key] <= max);
}

/** Force fixed 10-question / 3-complete-round ceilings; keep only seconds tunable. */
export function normalizeSettings(settings) {
  const seconds = validSettings(settings) ? settings.seconds : DINO_DEFAULTS.seconds;
  return {
    seconds,
    questions: DINO_QUESTIONS_PER_ROUND,
    dailyQuestions: DINO_QUESTIONS_PER_ROUND * DINO_DAILY_COMPLETE_ROUNDS,
    dailyStarts: DINO_DAILY_COMPLETE_ROUNDS,
  };
}

function normalizeUsage(usage, day) {
  if (!usage || usage.day !== day || typeof usage !== 'object') {
    return { day, questions: 0, starts: 0, completes: 0 };
  }
  const completes = Number.isInteger(usage.completes) && usage.completes >= 0
    ? usage.completes
    : 0;
  const starts = Number.isInteger(usage.starts) && usage.starts >= 0 ? usage.starts : 0;
  const questions = Number.isInteger(usage.questions) && usage.questions >= 0 ? usage.questions : 0;
  return { day, questions, starts, completes };
}

export function normalizeDino(dino) {
  if (!dino || typeof dino !== 'object') return null;
  // Accept saves whose legacy settings alone would have failed the old multi-field validator.
  if (!validSettings(dino.settings) && !(dino.settings && Number.isInteger(dino.settings.seconds))) {
    return null;
  }
  return {
    settings: normalizeSettings(dino.settings),
    usage: dino.usage ?? null,
    run: dino.run ?? null,
    last: dino.last ?? null,
    album: normalizeAlbum(dino.album),
    seenWide: Array.isArray(dino.seenWide) ? [...new Set(dino.seenWide.filter(key => typeof key === 'string'))] : [],
    observationDay: dino.observationDay ?? null,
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

const keyOf = values => [...values].sort((a, b) => a - b).join('+');
const sum = values => values.reduce((total, value) => total + value, 0);
const multisetKey = cards => keyOf(cards);

export function dinoObservationPlan(run) {
  if (run?.variant !== 'observation') return undefined;
  const first = run.questions[0];
  return {
    mode: 'observation',
    bank_version: DINO_WIDE_VERSION,
    condition: 'free-choice-no-hints',
    difficulty: `pick-${run.count}-from-${first.cards.length}-two-solutions-five-values`,
    pair_id: first.puzzleId,
    item: first.puzzleId,
    presentation_order: 1,
  };
}

function observationEvent(run, question, now, fields) {
  if (run.variant !== 'observation') return;
  const plan = dinoObservationPlan(run);
  const { cards } = question;
  run.observationEvents.push({
    phase: 'formal', category: 'observation', bank_version: plan.bank_version,
    condition: plan.condition, difficulty: plan.difficulty,
    item_id: question.puzzleId, frozen_ref: question.puzzleId,
    presentation_order: run.questions.length, occurred_at_utc: new Date(now).toISOString(),
    hint: { status: 'none' },
    ...fields,
    details: {
      cards, card_count: run.count, signature: [...cards].sort((a, b) => a - b),
      independent_combinations: question.answers.length, ...fields.details,
    },
  });
}

// Relay only the committed suffix after the host saves a transition.
export function dinoObservationEvents(before, after) {
  const current = after.run ?? after.last;
  if (current?.variant !== 'observation') return [];
  const earlier = before.run ?? before.last;
  const offset = earlier?.id === current.id ? earlier.observationEvents?.length ?? 0 : 0;
  const events = current.observationEvents?.slice(offset) ?? [];
  if (offset === 0 && after.run && events[0]?.event_type === 'present') {
    // First deal was staged before private reservation. Timestamp presentation
    // at the bridge on delivery, once the committed cards can actually appear.
    const { occurred_at_utc, ...present } = events[0];
    return [present, ...events.slice(1)];
  }
  return events;
}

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

export function questionCompleted(question, run) {
  return (question?.answers?.length ?? 0) >= requiredAnswers(run);
}

export function completedQuestionCount(run) {
  return run?.questions?.filter(question => questionCompleted(question, run)).length ?? 0;
}

export function allowance(dino, now) {
  const day = dayKey(now);
  const usage = normalizeUsage(dino.usage, day);
  const completesLeft = Math.max(0, DINO_DAILY_COMPLETE_ROUNDS - usage.completes);
  return {
    day,
    usage,
    // Kept for UI compatibility; daily deal caps no longer gate play.
    questions: completesLeft * DINO_QUESTIONS_PER_ROUND,
    starts: completesLeft,
    completes: completesLeft,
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
  const bank = VARIANTS[run.variant ?? 'classic'][run.count];
  let entry;
  if (!run.variant || run.variant === 'classic') {
    const queue = ensureQueue(dino, run.count, rolls);
    if (queue.cursor >= queue.order.length) reshuffleQueue(queue, bank, rolls);
    entry = bank[queue.order[queue.cursor]];
    queue.cursor += 1;
    queue.lastKey = multisetKey(entry.cards);
  } else {
    dino.seenWide ??= [];
    const seen = new Set(dino.seenWide);
    entry = bank.find(row => !seen.has(multisetKey(row.cards)));
    if (!entry) return false;
    dino.seenWide.push(multisetKey(entry.cards));
  }
  const cards = shuffleCards([...entry.cards], rolls);
  run.questions.push({
    puzzleId: entry.id,
    cards,
    dealtAt: now,
    selected: [],
    answers: [],
  });
  // Every new question restarts the full countdown, capped by the round reservation.
  if (dinoQuestionTimed(run)) run.deadline = Math.min(now + run.questionMs, run.limit);
  observationEvent(run, currentQuestion(run), now, { event_type: 'present' });
  const usage = normalizeUsage(dino.usage, dayKey(now));
  usage.questions += 1;
  dino.usage = usage;
  return true;
}

export function startDino(dino, count, now, id, rolls, variant = 'classic') {
  if (dino.run) return '这局还在玩，接着找答案吧。';
  if (!Object.hasOwn(BANKS, count) || !Object.hasOwn(VARIANTS, variant)) return '请选择玩法和难度。';
  const { completes, usage } = allowance(dino, now);
  if (!completes) return '今天的三局已经完成啦，明天再来玩吧。';
  if (variant === 'observation' && dino.observationDay === usage.day) return '今天的观察机会已用完。';
  if (variant !== 'classic') {
    const seen = new Set(dino.seenWide);
    const remaining = VARIANTS[variant][count].filter(row => !seen.has(multisetKey(row.cards))).length;
    if (remaining < dinoRoundLength({ variant })) return '这一档的未见题不够开启新局。';
  }
  dino.album = normalizeAlbum(dino.album);
  const settings = normalizeSettings(DINO_DEFAULTS);
  const observation = variant === 'observation';
  dino.run = {
    id, count, variant, settings, deadline: now + (observation ? settings.seconds * 1000 : QUESTION_MS),
    ...(observation ? {} : { questionMs: QUESTION_MS, limit: now + QUESTION_MS * DINO_QUESTIONS_PER_ROUND }),
    questions: [], score: 0, base: 0, bonus: 0, feedback: null,
    ...(observation ? { observationEvents: [] } : {}),
  };
  if (variant === 'observation') dino.observationDay = usage.day;
  usage.starts += 1;
  dino.usage = usage;
  deal(dino, now, rolls);
  return null;
}

export function currentQuestion(run) {
  return run?.questions.at(-1);
}

function settleDraw(dino, id, count, reason, rolls) {
  if (reason !== 'completed') return null;
  const { album, draw } = applyDraw(dino.album, id, count, rolls);
  dino.album = album;
  return { id: draw.id, first: draw.first, count: draw.count, pool: draw.pool };
}

export function finishDino(game, at, reason, rolls) {
  const { dino, rewards } = game;
  const run = dino.run;
  if (!run) return false;
  const { id, questions, feedback, count } = run;
  // Idempotent: same run already settled keeps the prior draw and score entry.
  if (dino.last?.id === id) {
    dino.run = null;
    return false;
  }
  // Atomic complete-only ledger: unfinished / timeout keep on-screen feedback but
  // never post redeemable points or spend a daily complete slot. A round resumed
  // from an older build settles at the fixed amount whatever it accrued before.
  const observation = run.variant === 'observation';
  const outcome = reason === 'completed' && completedQuestionCount(run) < dinoRoundLength(run) ? 'ended' : reason;
  const eligible = outcome === 'completed' && !observation;
  // A round another tab already booked is not booked, drawn or counted again here.
  const booked = Object.values(rewards.months).flatMap(month => month.completions).find(entry => entry.roundId === id);
  const credited = eligible && !booked && recordCompletion(rewards, id, DINO_ROUND_POINTS, at, 'dino');
  const score = credited ? DINO_ROUND_POINTS : eligible && booked ? booked.points : 0;
  dino.album = normalizeAlbum(dino.album);
  const draw = credited ? settleDraw(dino, id, count, outcome, rolls)
    : eligible && dino.album.draws[id] ? { ...dino.album.draws[id] } : null;
  if (credited) {
    const usage = normalizeUsage(dino.usage, dayKey(at));
    usage.completes += 1;
    dino.usage = usage;
  }
  observationEvent(run, currentQuestion(run), at, {
    event_type: 'end',
    end_reason: outcome === 'completed' ? 'completed' : outcome === 'time' ? 'timeout' : 'manual',
    ...(outcome === 'completed' ? {} : { outcome: 'interrupted' }),
  });
  dino.last = {
    id, score, base: score, bonus: 0, issued: questions.length, completed: completedQuestionCount(run),
    at, reason: outcome, feedback, count, draw, credited, variant: run.variant ?? 'classic',
    ...(dinoQuestionTimed(run) ? { questionMs: run.questionMs } : {}),
    ...(observation ? { observationEvents: run.observationEvents } : {}),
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
    if (dino.last?.id !== expected.id || dino.last.reason !== 'time') return '题目已更新，请看现在这题。';
    return dinoQuestionTimed(dino.last)
      ? `${dino.last.questionMs / 1000} 秒到了，这题还没找齐两组，这局未完成。` : '时间到啦，这次得 0 分。';
  }
  const timed = dinoQuestionTimed(run);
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
    if (!questionCompleted(question, run)) {
      return timed ? '找出两组不同的凑十组合，就会自动进下一题。' : '这题还没凑出 10。先答对一次，再下一题。';
    }
    if (completedQuestionCount(run) >= dinoRoundLength(run)) {
      finishDino(game, now, 'completed', rolls);
      return null;
    }
    if (!deal(dino, now, rolls)) return '这档的未见题已用完。';
    run.feedback = null;
    return null;
  }
  if (question.selected.join(',') !== expected.selected) return '另一个页面换了牌，请检查选好的牌。';
  if (question.selected.length !== run.count) return '还没选够牌，再选一张吧。';
  if (timed && questionCompleted(question, run)) return '这题已经过关，请看下一题。';
  const values = question.selected.map(index => question.cards[index]);
  const answer = keyOf(values);
  const total = sum(values);
  const duplicate = question.answers.includes(answer);
  question.selected = [];
  if (total !== 10) {
    run.feedback = { kind: 'wrong', text: `${values.join(' + ')} = ${total}，还没有凑成 10。` };
  } else if (duplicate) {
    run.feedback = { kind: 'repeat', text: '这组数字已经找过啦。换顺序或换同数字的牌，也算同一组。' };
  } else {
    question.answers.push(answer);
    const details = `答对啦！${values.join(' + ')} = 10。`;
    let next;
    if (timed) {
      next = questionCompleted(question, run)
        ? ` 第 ${run.questions.length} 题找齐两组，过关！`
        : ` 再找一组不同的，就能进下一题！`;
    } else {
      next = question.answers.length === solutions(question.cards, run.count).size
        ? ' 这题的答案找齐啦！' : ' 还能找另一组！';
    }
    run.feedback = { kind: 'correct', text: details + next };
  }
  observationEvent(run, question, now, {
    event_type: 'answer', outcome: total === 10 && !duplicate ? 'correct' : 'incorrect',
    response: { action: 'select', values }, details: { combination: values, duplicate },
    feedback: { status: 'shown', timing: 'after', type: 'correctness' },
  });
  action.onAnswer?.(run, question, values, duplicate, total === 10 && !duplicate);
  if (total !== 10 || duplicate || !questionCompleted(question, run)) return null;
  if (completedQuestionCount(run) >= dinoRoundLength(run)) {
    finishDino(game, now, 'completed', rolls);
  } else if (timed && !deal(dino, now, rolls)) {
    return '这档的未见题已用完。';
  }
  return null;
}
