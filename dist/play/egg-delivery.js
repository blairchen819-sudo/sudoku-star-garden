import { createSession, validateSelection } from './games-common.js';
import { eggBank, EGG_BANK_VERSION, DIRECTIONS } from './library/egg-routes.js';

export const EGG_GAME = 'egg-delivery';
export const EGG_PREVIEW_MS = 6000;

export function planEgg({ mode = 'practice', difficulty = 'low', seen = [], date, cohort = 0 } = {}) {
  validateSelection(mode, difficulty);
  const bank = eggBank(difficulty);
  const base = { mode, difficulty, bank_version: EGG_BANK_VERSION };
  const exposure = new Set(seen.map(entry => entry.item_id));
  if (mode === 'practice') {
    const route = bank.practice.find(item => !exposure.has(item.id));
    return route ? { ...base, route, condition: 'practice-visible' } : null;
  }
  if (!date) throw new TypeError('Observation requires a Shanghai date');
  for (const [index, pair] of bank.pairs.entries()) {
    const [first, second] = pair.routes;
    if (exposure.has(second.id)) continue;
    const prior = seen.find(entry => entry.item_id === first.id);
    if (prior && prior.started_shanghai_date >= date) return null;
    const order = prior ? 2 : 1;
    const startsHidden = (index + (cohort === 1 ? 1 : 0)) % 2 === 1;
    const firstCondition = startsHidden ? 'preview-hidden' : 'visible';
    const condition = prior
      ? (prior.condition === 'visible' ? 'preview-hidden' : 'visible')
      : firstCondition;
    return { ...base, condition, route: order === 1 ? first : second, pair_id: pair.id, presentation_order: order };
  }
  return null;
}

export function createEggDelivery(plan, options = {}) {
  const { route, mode, condition, pair_id, presentation_order } = plan;
  const session = createSession(EGG_GAME, plan, options);
  const now = options.monotonicNow ?? options.now ?? (() => performance.now());
  let { step, errors, reviews, hints, phase, readyAt } = options.snapshot ?? {
    step: 0, errors: 0, reviews: 0, hints: 0,
    phase: condition === 'preview-hidden' ? 'preview' : 'walking',
    readyAt: now() + EGG_PREVIEW_MS,
  };
  const identity = { item_id: route.id, pair_id, presentation_order };
  const emit = (event, fields) => session.emit(event, { ...identity, ...fields });
  if (!options.snapshot) emit('item_presented', {
    route: route.cells, expected_steps: route.steps, route_length: route.length,
    turns: route.turns, branches: route.branches, preview_ms: phase === 'preview' ? EGG_PREVIEW_MS : null,
    hint: mode === 'practice' ? 'available' : 'not_applicable',
  });
  if (!options.snapshot && phase === 'preview') emit('preview_started');
  function finish(reason) {
    if (phase === 'ended') return;
    const interrupted_phase = phase;
    phase = 'ended';
    session.finish(reason, {
      ...identity, correct_steps: step, order_errors: errors, reviews, hints,
      ...(reason === 'completed' ? {} : { interrupted_phase, next_step: step + 1 }),
    });
  }
  return {
    snapshot: () => ({ step, errors, reviews, hints, phase, readyAt }),
    get previewRemaining() { return Math.max(0, readyAt - now()); },
    get phase() { return phase; },
    get position() { return route.cells[step]; },
    hidePreview() {
      if (phase !== 'preview' || now() < readyAt) return false;
      phase = 'walking';
      emit('preview_hidden');
      return true;
    },
    move(direction) {
      if (phase !== 'walking' || !Object.hasOwn(DIRECTIONS, direction)) return null;
      const expected = route.steps[step];
      const correct = direction === expected;
      emit('step', { step: step + 1, expected, response: direction, outcome: correct ? 'correct' : 'order_error' });
      if (!correct) errors++;
      if (correct && ++step === route.length) finish('completed');
      return correct;
    },
    review() {
      if (mode !== 'practice' || phase !== 'walking') return false;
      reviews++;
      emit('route_review', { step: step + 1, hint: 'route_recheck' });
      return true;
    },
    hint() {
      if (mode !== 'practice' || phase !== 'walking') return null;
      hints++;
      emit('hint', { step: step + 1, hint: 'next_direction' });
      return route.steps[step];
    },
    interrupt: (reason = 'manual_exit') => finish(reason),
  };
}
