import { createSession, shuffled, validateSelection } from './games-common.js';
import { detectiveBank, DETECTIVE_BANK_VERSION, DETECTIVE_SEED, DETECTIVE_TYPES } from './library/detective-questions.js';

export const DETECTIVE_GAME = 'number-detective';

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
