import { createSession, validateSelection } from './games-common.js';
import { insectBank, INSECT_BANK_VERSION, INSECT_SETTINGS } from './library/insect-sequences.js';

export const INSECT_GAME = 'insect-light';

export function planInsect({ mode = 'practice', difficulty = 'low', seen = [] } = {}) {
  validateSelection(mode, difficulty);
  const exposure = new Set(seen.map(entry => entry.item_id));
  const sequence = insectBank(difficulty)[mode].find(item => !exposure.has(item.id));
  return sequence ? {
    mode, difficulty, sequence, condition: `${mode}-${difficulty}-fixed`,
    bank_version: INSECT_BANK_VERSION, ...INSECT_SETTINGS[difficulty],
  } : null;
}

export function createInsectLight(plan, options = {}) {
  const session = createSession(INSECT_GAME, plan, options);
  const now = options.monotonicNow ?? (() => performance.now());
  const totals = { go_opportunities: 0, omissions: 0, stop_opportunities: 0, commissions: 0 };
  const { sequence, window_ms, gap_ms } = plan;
  const timing = { presentation_ms: window_ms, response_window_ms: window_ms, gap_ms };
  let index = 0;
  let active = null;
  let ended = false;
  let nextAt = -Infinity;
  const emit = (event, fields) => session.emit(event, { item_id: sequence.id, ...fields });
  function finish(reason) {
    ended = true;
    session.finish(reason, {
      item_id: sequence.id, ...totals,
      ...(reason === 'completed' ? {} : {
        interrupted_trial: active ? active.trial : null,
        unpresented_trials: sequence.goals.length - index - Number(Boolean(active)),
      }),
    });
  }
  return {
    get ended() { return ended; },
    present() {
      if (ended || active || now() < nextAt) return null;
      active = { trial: index + 1, target: sequence.goals[index], start: now(), tapped: false, latency: null };
      emit('trial_presented', { trial: active.trial, target: active.target, ...timing });
      return active.target;
    },
    tap(measurable = true) {
      if (!active || active.tapped) return false;
      const elapsed = now() - active.start;
      if (elapsed < 0 || elapsed >= window_ms) return false;
      active.tapped = true;
      active.latency = measurable ? Math.round(elapsed) : null;
      return true;
    },
    closeTrial() {
      if (!active || now() < active.start + window_ms) return false;
      const { trial, target, tapped, latency } = active;
      const go = target === 'go';
      const late = now() - active.start - window_ms > 100;
      const outcome = late ? 'invalid_timing' : go ? (tapped ? 'correct' : 'omission') : (tapped ? 'commission' : 'correct');
      if (!late) {
        if (go) {
          totals.go_opportunities++;
          if (!tapped) totals.omissions++;
        } else {
          totals.stop_opportunities++;
          if (tapped) totals.commissions++;
        }
      }
      emit('trial_result', {
        trial, target, effective_opportunity: !late, ...timing, response: tapped ? 'tap' : 'no_tap',
        outcome, reaction_ms: plan.mode === 'observation' && !late && go && tapped ? latency : null,
      });
      active = null;
      index++;
      nextAt = now() + gap_ms;
      if (index === sequence.goals.length) finish('completed');
      return true;
    },
    interrupt(reason = 'manual_exit') {
      if (ended) return;
      if (active) emit('trial_result', {
        trial: active.trial, target: active.target, ...timing, effective_opportunity: false,
        response: active.tapped ? 'tap' : null, outcome: 'interrupted', reaction_ms: null,
      });
      finish(reason);
      active = null;
    },
  };
}
