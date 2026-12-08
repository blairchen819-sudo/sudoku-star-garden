import { createSession, shuffled, validateSelection } from './games-common.js';
import { detectiveBank, DETECTIVE_BANK_VERSION, DETECTIVE_SEED, DETECTIVE_TYPES } from './library/detective-questions.js';

export const DETECTIVE_GAME = 'number-detective';

// Normal play: ten tray levels. Observation and rounds started on the old
// question bank keep the question engine below.
export const TRAYS_BANK_VERSION = 'detective-trays-1';
export const TRAYS_CONDITION = 'trays-10';
export const TRAYS_DIFFICULTY = 'trays';
export const TRAY_LEVELS = Object.freeze([
  [2, 6, 2, 4, 6000], [2, 6, 2, 4, 5500], [4, 9, 2, 4, 5000], [4, 9, 2, 4, 4500],
  [7, 13, 2, 3, 4000], [7, 13, 2, 3, 3600], [10, 17, 1, 3, 3200], [10, 17, 1, 3, 2900],
  [14, 20, 1, 2, 2600], [14, 20, 1, 2, 2300],
].map(([min, max, minGap, maxGap, watchMs]) => Object.freeze({ min, max, minGap, maxGap, watchMs })));
export const TRAY_MAX_POINTS = TRAY_LEVELS.length * 2;
export const TRAY_MAX_ATTEMPTS = 300;
export const TRAY_PAD_MAX = 20;
export const TRAY_KINDS = Object.freeze(['circle', 'square', 'triangle']);
// Leaving the page or reloading covers the trays early, so a level can take
// less than its look time; three guarded taps still take longer than this.
export const TRAY_MIN_ATTEMPT_MS = 500;
// A normal round can be continued for a day after its start, including past midnight.
export const DETECTIVE_ROUND_MS = 86_400_000;
export const DETECTIVE_OBSERVATION_MS = 120_000;

export function isTrayPlan(plan) {
  return plan?.bank_version === TRAYS_BANK_VERSION;
}

export function trayPlan(round) {
  return isTrayPlan(round?.trays) ? round.trays : isTrayPlan(round?.plan) ? round.plan : null;
}

export function planTrays() {
  return { mode: 'practice', difficulty: TRAYS_DIFFICULTY, condition: TRAYS_CONDITION,
    bank_version: TRAYS_BANK_VERSION, attempts: [] };
}

export function trayItemId(level, counts) {
  return `trays-l${level}-${counts[0]}x${counts[1]}`;
}

const trayCount = value => Number.isInteger(value) && value >= 1 && value <= TRAY_PAD_MAX;

function validAttempt(attempt, level) {
  const rule = TRAY_LEVELS[level - 1];
  if (!rule || !attempt || typeof attempt !== 'object' || Array.isArray(attempt)) return false;
  const keys = Object.keys(attempt).sort().join();
  if (keys !== 'choice,counts,guess,level' || attempt.level !== level) return false;
  const { counts, choice, guess } = attempt;
  if (!Array.isArray(counts) || counts.length !== 2 ||
      !counts.every(count => Number.isInteger(count) && count >= rule.min && count <= rule.max)) return false;
  const gap = Math.abs(counts[0] - counts[1]);
  if (gap < rule.minGap || gap > rule.maxGap) return false;
  if (choice !== 0 && choice !== 1) return false;
  return guess === null || (Array.isArray(guess) && guess.length === 2 && guess.every(trayCount));
}

const winnerOf = counts => counts[0] > counts[1] ? 0 : 1;

// Points follow only from the finished attempts: one for each level whose
// comparison was right, one more when both exact counts were also right.
export function recomputeTrays(attempts) {
  const invalid = { valid: false, points: 0, base: 0, bonus: 0, level: 1, completed: false, minDurationMs: 0 };
  if (!Array.isArray(attempts) || attempts.length > TRAY_MAX_ATTEMPTS) return invalid;
  let level = 1;
  let bonus = 0;
  let minDurationMs = 0;
  for (const attempt of attempts) {
    if (level > TRAY_LEVELS.length || !validAttempt(attempt, level)) return invalid;
    minDurationMs += TRAY_MIN_ATTEMPT_MS;
    if (attempt.choice !== winnerOf(attempt.counts)) {
      if (attempt.guess !== null) return invalid;
      continue;
    }
    if (attempt.guess && attempt.guess[0] === attempt.counts[0] && attempt.guess[1] === attempt.counts[1]) bonus++;
    level++;
  }
  const base = level - 1;
  return { valid: true, points: base + bonus, base, bonus, level: Math.min(level, TRAY_LEVELS.length),
    completed: level > TRAY_LEVELS.length, minDurationMs };
}

// Up to 20 objects sit on a 5 × 4 grid with a small offset, so object size
// never changes with the count and the layout does not hint at the larger tray.
export function trayLayout(count, random = Math.random) {
  const cells = Array.from({ length: 20 }, (_, cell) => cell);
  for (let index = cells.length - 1; index > 0; index--) {
    const draw = Math.floor(random() * (index + 1));
    [cells[index], cells[draw]] = [cells[draw], cells[index]];
  }
  const offset = Math.floor(random() * TRAY_KINDS.length);
  const round = value => Math.round(value * 10) / 10;
  return cells.slice(0, count).map((cell, index) => ({
    x: round(10 + (cell % 5) * 20 + (random() - 0.5) * 5),
    y: round(12.5 + Math.floor(cell / 5) * 25 + (random() - 0.5) * 6),
    turn: Math.round((random() - 0.5) * 42),
    kind: TRAY_KINDS[(offset + index) % TRAY_KINDS.length],
  }));
}

export function trayPuzzle(level, previous = null, random = Math.random) {
  const rule = TRAY_LEVELS[level - 1];
  if (!rule) throw new RangeError('Unknown tray level');
  const last = previous ? [Math.min(...previous), Math.max(...previous)].join() : null;
  const pairs = [];
  for (let low = rule.min; low <= rule.max; low++) {
    for (let gap = rule.minGap; gap <= rule.maxGap && low + gap <= rule.max; gap++) {
      if ([low, low + gap].join() !== last) pairs.push([low, low + gap]);
    }
  }
  const counts = [...pairs[Math.floor(random() * pairs.length)]];
  if (random() < 0.5) counts.reverse();
  return { level, counts, watch_ms: rule.watchMs, shapes: counts.map(count => trayLayout(count, random)) };
}

const PHASES = ['ready', 'watch', 'compare', 'offer', 'numbers', 'reveal', 'done'];

function validShapes(shapes, counts) {
  return Array.isArray(shapes) && shapes.length === 2 && shapes.every((tray, side) =>
    Array.isArray(tray) && tray.length === counts[side] && tray.every(shape => shape &&
      Number.isFinite(shape.x) && Number.isFinite(shape.y) && Number.isFinite(shape.turn) && TRAY_KINDS.includes(shape.kind)));
}

// A saved tray round can resume only from a consistent state.
export function validTraySnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || !PHASES.includes(snapshot.phase) || snapshot.phase === 'done') return false;
  const check = recomputeTrays(snapshot.attempts);
  if (!check.valid) return false;
  const { phase, current, choice, guess, inputSide } = snapshot;
  if (!(inputSide === 0 || inputSide === 1) || !Array.isArray(guess) || guess.length !== 2 ||
      !guess.every(value => value === null || trayCount(value))) return false;
  if (phase === 'ready') return current === null && choice === null && !check.completed;
  const rule = TRAY_LEVELS[current?.level - 1];
  if (!rule || current.watch_ms !== rule.watchMs ||
      !validAttempt({ level: current.level, counts: current.counts, choice: 0, guess: null }, current.level) ||
      !validShapes(current.shapes, current.counts)) return false;
  if (phase !== 'reveal') {
    if (check.completed || current.level !== check.level) return false;
    return phase === 'watch' || phase === 'compare' ? choice === null : choice === winnerOf(current.counts);
  }
  // Reveal shows the attempt that was just finished.
  const last = snapshot.attempts.at(-1);
  const { feedback } = snapshot;
  const right = last?.choice === winnerOf(current.counts);
  const exact = last?.guess ? last.guess.filter((value, side) => value === current.counts[side]).length : null;
  return choice === null && Boolean(last) && last.level === current.level && last.counts.join() === current.counts.join() &&
    Boolean(feedback) && feedback.winner === winnerOf(current.counts) && feedback.chosen === last.choice &&
    feedback.correct === right && feedback.exact === (right ? exact : null);
}

// A tray round whose deadline passed keeps the points already earned,
// including a right comparison whose optional count was still open.
export function expiredTrayAttempts(round) {
  const snapshot = validTraySnapshot(round.snapshot) ? round.snapshot : null;
  const attempts = structuredClone(snapshot?.attempts ?? trayPlan(round)?.attempts ?? []);
  if (snapshot?.phase === 'offer' || snapshot?.phase === 'numbers') {
    attempts.push({ level: snapshot.current.level, counts: [...snapshot.current.counts], choice: snapshot.choice, guess: null });
  }
  return recomputeTrays(attempts).valid ? attempts : [];
}

export function createTrayDetective(plan, options = {}) {
  const random = options.random ?? Math.random;
  const session = createSession(DETECTIVE_GAME, plan, options);
  const restored = options.snapshot && validTraySnapshot(options.snapshot) ? structuredClone(options.snapshot) : null;
  let phase = restored?.phase ?? 'ready';
  let attempts = restored?.attempts ?? [];
  let current = restored?.current ?? null;
  let choice = restored?.choice ?? null;
  let guess = restored?.guess ?? [null, null];
  let inputSide = restored?.inputSide ?? 0;
  let feedback = restored?.feedback ?? null;
  let ended = false;
  // A reload never extends the time to look: a round saved while the trays
  // were open resumes with both trays covered.
  if (phase === 'watch') phase = 'compare';

  const status = () => recomputeTrays(attempts);
  const pendingBase = () => (phase === 'offer' || phase === 'numbers') && choice !== null ? 1 : 0;
  const order = () => attempts.length + 1;
  const fields = extra => ({
    item_id: trayItemId(current.level, current.counts), question_type: 'tray_compare',
    presentation_order: order(), level: current.level, counts: [...current.counts], watch_ms: current.watch_ms, ...extra,
  });
  function settle(final) {
    attempts.push({ level: current.level, counts: [...current.counts], choice: final.choice, guess: final.guess });
  }
  function finish(reason) {
    ended = true;
    const check = status();
    session.finish(reason, {
      points: check.points, base: check.base, bonus: check.bonus, passed: check.base,
      attempts: structuredClone(attempts), answered: attempts.length,
    });
  }

  return {
    get phase() { return ended ? 'done' : phase; },
    get ended() { return ended; },
    get level() { return current?.level ?? status().level; },
    get points() { return status().points + pendingBase(); },
    get attempts() { return structuredClone(attempts); },
    get current() { return current && structuredClone(current); },
    get choice() { return choice; },
    get guess() { return [...guess]; },
    get inputSide() { return inputSide; },
    get feedback() { return feedback && structuredClone(feedback); },
    snapshot: () => ended ? null : structuredClone({ phase, attempts, current, choice, guess, inputSide, feedback }),
    startWatch() {
      if (ended || phase !== 'ready') return null;
      const level = status().level;
      const previous = attempts.findLast(attempt => attempt.level === level)?.counts ?? null;
      current = trayPuzzle(level, previous, random);
      choice = null;
      guess = [null, null];
      inputSide = 0;
      feedback = null;
      phase = 'watch';
      session.emit('item_presented', fields({ hint: 'not_applicable' }));
      return structuredClone(current);
    },
    cover() {
      if (ended || phase !== 'watch') return false;
      phase = 'compare';
      session.emit('preview_hidden', fields());
      return true;
    },
    choose(side) {
      if (ended || phase !== 'compare' || (side !== 0 && side !== 1)) return null;
      const winner = winnerOf(current.counts);
      const correct = side === winner;
      session.emit('answer', fields({ response: side, outcome: correct ? 'correct' : 'incorrect' }));
      if (correct) {
        choice = side;
        phase = 'offer';
      } else {
        settle({ choice: side, guess: null });
        feedback = { winner, correct: false, chosen: side, exact: null };
        phase = 'reveal';
      }
      return correct;
    },
    beginNumbers() {
      if (ended || phase !== 'offer') return false;
      phase = 'numbers';
      inputSide = 0;
      return true;
    },
    selectSide(side) {
      if (ended || phase !== 'numbers' || (side !== 0 && side !== 1)) return false;
      inputSide = side;
      return true;
    },
    setGuess(value) {
      if (ended || phase !== 'numbers' || !trayCount(value)) return false;
      guess[inputSide] = value;
      if (inputSide === 0 && guess[1] === null) inputSide = 1;
      return true;
    },
    submitNumbers() {
      if (ended || phase !== 'numbers' || guess.includes(null)) return null;
      const exact = guess.filter((value, side) => value === current.counts[side]).length;
      session.emit('answer', fields({ question_type: 'tray_count', guess: [...guess], exact,
        outcome: exact === 2 ? 'correct' : 'incorrect' }));
      settle({ choice, guess: [...guess] });
      feedback = { winner: choice, correct: true, chosen: choice, exact };
      choice = null;
      phase = 'reveal';
      return exact;
    },
    skipBonus() {
      if (ended || (phase !== 'offer' && phase !== 'numbers')) return false;
      settle({ choice, guess: null });
      feedback = { winner: choice, correct: true, chosen: choice, exact: null };
      choice = null;
      phase = 'reveal';
      return true;
    },
    next() {
      if (ended || phase !== 'reveal') return false;
      if (status().completed) {
        finish('completed');
        return true;
      }
      phase = 'ready';
      current = null;
      feedback = null;
      guess = [null, null];
      inputSide = 0;
      return true;
    },
    // Ending early keeps every point already earned, including a right
    // comparison whose optional count was not answered yet.
    interrupt(reason = 'manual_exit') {
      if (ended) return false;
      if (phase === 'watch' || phase === 'compare') {
        session.emit('item_interrupted', fields({ response: null, outcome: 'interrupted' }));
      } else if (pendingBase()) {
        settle({ choice, guess: null });
      }
      finish(reason);
      return true;
    },
  };
}

export function planDetective({ mode = 'practice', difficulty = 'low', seen = [] } = {}) {
  validateSelection(mode, difficulty);
  const bank = detectiveBank(difficulty);
  const exposure = new Set(seen.map(entry => entry.item_id));
  const types = mode === 'observation' ? DETECTIVE_TYPES : DETECTIVE_TYPES.filter(type => {
    // An axis is presented once every three practice rounds (also after an interruption).
    const previous = seen.filter(entry => entry.difficulty === difficulty && entry.mode === mode);
    const rounds = new Set(previous.map(entry => entry.round_id)).size;
    return type !== 'number-line' || rounds % 3 === 0;
  });
  const questions = types.map(type => bank[type][mode].find(item => !exposure.has(item.id)));
  return questions.every(Boolean) ? {
    mode, difficulty, questions: questions.map(item => item.options ? {
      ...item, options: shuffled(item.options, DETECTIVE_SEED + item.id.length + item.options[0] * 11 + item.options[2] * 7),
    } : item),
    condition: `${mode}-${difficulty}-fixed`, bank_version: DETECTIVE_BANK_VERSION,
  } : null;
}

export function createNumberDetective(plan, options = {}) {
  const session = createSession(DETECTIVE_GAME, plan, options);
  let { index, correct, hints, draft = 0 } = options.snapshot ?? { index: 0, correct: 0, hints: 0 };
  let ended = false;
  const current = () => ended ? null : plan.questions[index];
  const fieldset = question => {
    const { id, type, ...display } = question;
    return { item_id: id, question_type: type, presentation_order: index + 1, ...display };
  };
  function present() {
    session.emit('item_presented', {
      ...fieldset(current()), hint: plan.mode === 'practice' ? 'available' : 'not_applicable',
    });
  }
  if (!options.snapshot) present();
  return {
    snapshot: () => ({ index, correct, hints, draft }),
    get draft() { return draft; },
    setDraft(value) { draft = value; },
    get question() { return current(); },
    choose(value) {
      const question = current();
      if (!question || !Number.isInteger(value)) return null;
      if (question.options ? !question.options.includes(value) : value < 0 || value > question.range[1]) return null;
      const axis = question.type === 'number-line';
      const isCorrect = value === (axis ? question.target : question.answer);
      session.emit('answer', {
        ...fieldset(question), response: value, outcome: isCorrect ? 'correct' : 'incorrect',
        ...(axis ? { actual: value, absolute_error: Math.abs(value - question.target) } : {}),
      });
      if (isCorrect) correct++;
      draft = 0;
      if (++index === plan.questions.length) {
        ended = true;
        session.finish('completed', { correct, hints, answered: index });
      } else {
        present();
      }
      return isCorrect;
    },
    hint() {
      const question = current();
      if (!question || plan.mode !== 'practice') return null;
      hints++;
      session.emit('hint', { item_id: question.id, presentation_order: index + 1, hint: 'strategy' });
      return {
        quantity: '从左到右数，每个圆只数一次。',
        comparison: '把三个数从小到大排一排。',
        'number-line': '先找附近有数字的刻度，再一格一格地数。',
      }[question.type];
    },
    interrupt(reason = 'manual_exit') {
      if (ended) return;
      session.emit('item_interrupted', { ...fieldset(current()), response: null, outcome: 'interrupted' });
      ended = true;
      session.finish(reason, { correct, hints, answered: index, interrupted_item: plan.questions[index].id });
    },
  };
}
