// These clocks live in the current account page. A resumed document cannot
// reconstruct an earlier presentation or time spent before the reload.
export function activeClock(eligible) {
  let key, started;
  let elapsed = 0;
  let known = false;
  let focused = document.hasFocus();
  let present = true;
  const running = () => present && focused && !document.hidden && navigator.onLine && eligible(key);
  function sync() {
    const at = performance.now();
    if (known && running()) started ??= at;
    else if (started !== undefined) {
      elapsed += at - started;
      started = undefined;
    }
  }
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  window.addEventListener('blur', () => { focused = false; sync(); }, options);
  window.addEventListener('focus', () => { focused = true; sync(); }, options);
  window.addEventListener('pagehide', () => { present = false; sync(); }, options);
  window.addEventListener('pageshow', () => { present = true; focused = document.hasFocus(); sync(); }, options);
  for (const event of ['online', 'offline', 'hashchange', 'family-sync', 'account-availability']) {
    window.addEventListener(event, sync, options);
  }
  document.addEventListener('visibilitychange', sync, options);
  const dialogs = new MutationObserver(sync);
  dialogs.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['open'] });
  return {
    begin(next) {
      if (key !== next) {
        key = next;
        known = true;
        elapsed = 0;
        started = undefined;
      }
      sync();
    },
    read(expected) {
      sync();
      if (key !== expected || !known) return;
      if (started === undefined) {
        // An action outside a measurable interval invalidates that item's clock.
        known = false;
        return;
      }
      const total = Math.round(elapsed + performance.now() - started);
      if (total <= 86_400_000) return total;
    },
    sync,
    clear() { key = started = undefined; known = false; },
    dispose() { listeners.abort(); dialogs.disconnect(); },
  };
}

const sudokuHint = { status: 'not_applicable' };
const checkFeedback = { status: 'shown', timing: 'after', type: 'correctness' };

export function sudokuObservationCompletion(values, board, observedStart, active_ms) {
  return {
    outcome: 'correct', response: { values },
    details: { board, ...(observedStart && { independent: true }) },
    // The dialog shows completion but offers no correctness check.
    feedback: { status: 'none' },
    ...(active_ms !== undefined && { active_ms }),
  };
}

export function sudokuEvidence(game, eligible) {
  const clock = activeClock(eligible);
  let history;
  let paused;
  const send = (id, event) => game.emit(id, {
    item_id: id.replaceAll(':', '-'), hint: sudokuHint, ...event,
  });
  function reset() {
    history = paused = undefined;
    clock.clear();
  }
  function boundary(round, reason) {
    if (!round || round.award || !game.canResume(round.id) || history?.id !== round.id) return;
    if (reason && paused !== round.id) {
      paused = round.id;
      send(round.id, { event_type: 'pause', outcome: 'interrupted', end_reason: reason });
    } else if (!reason && paused === round.id) {
      paused = undefined;
      send(round.id, { event_type: 'resume' });
    }
  }
  return {
    reset, boundary, sync: clock.sync,
    move(round, type, cells, { digit, first = false, previousUndo } = {}) {
      if (history?.id !== round.id) history = { id: round.id, cells: new Map(), undo: [] };
      if (first) {
        history.first = true;
        clock.begin(round.id);
      }
      clock.read(round.id);
      const { undo, cells: refs } = history;
      if (!undo.length) undo.length = previousUndo ?? Math.max(0, round.undo.length - cells.length);
      for (const [offset, cell] of cells.entries()) {
        const prior = refs.get(cell) ?? { candidates: new Map() };
        const old = type === 'undo' ? undo.pop() : undefined;
        const entry = type === 'undo' ? undefined : round.undo.at(-cells.length + offset);
        const candidate = type === 'note_add' || type === 'note_remove';
        const value = digit ?? round.values[cell];
        const revised = type === 'undo' || type === 'note_remove' ||
          (!candidate && Boolean(entry?.value || entry?.marks));
        const reference = type === 'undo' ? old?.id : type === 'note_remove' ? prior.candidates.get(value) : prior.last;
        const id = send(round.id, { event_type: type,
          ...(revised && !reference && { outcome: 'missing' }),
          details: { cell, digit: value, ...(revised && reference && { revision_of: reference }) },
        });
        if (type === 'undo') {
          refs.set(cell, old?.prior ?? { candidates: new Map() });
        } else {
          const candidates = candidate ? new Map(prior.candidates) : new Map();
          if (type === 'note_remove') candidates.delete(value);
          if (id && type === 'note_add') candidates.set(value, id);
          refs.set(cell, { candidates, last: id });
          undo.push({ prior, id });
        }
      }
      if (undo.length > round.undo.length) undo.splice(0, undo.length - round.undo.length);
      for (const event of history.previewChecks ?? []) send(round.id, event);
      delete history.previewChecks;
    },
    check(round, wrong) {
      if (history?.id !== round.id) history = { id: round.id, cells: new Map(), undo: [] };
      history.checked = true;
      clock.read(round.id);
      const event = { event_type: 'feedback', outcome: wrong ? 'incorrect' : 'correct', feedback: checkFeedback };
      if (game.canResume(round.id)) send(round.id, event);
      else history.previewChecks = [{ ...event, occurred_at_utc: new Date().toISOString() }];
    },
    end(round, reason) {
      const known = history?.id === round.id && history;
      const independent = known?.checked ? false : known?.first ? true : undefined;
      const active_ms = clock.read(round.id);
      send(round.id, reason === 'completed'
        ? { event_type: 'end', end_reason: reason, outcome: 'correct',
          response: { values: round.values }, ...(active_ms !== undefined && { active_ms }),
          details: { board: round.id.replaceAll(':', '-'), ...(independent !== undefined && { independent }) } }
        : { event_type: 'end', end_reason: reason, outcome: 'interrupted' });
      if (known) reset();
    },
  };
}

export function dinoAnswer(run, question, values, duplicate, correct) {
  return {
    event_type: 'answer', item_id: question.puzzleId, presentation_order: run.questions.length,
    outcome: correct ? 'correct' : 'incorrect', response: { action: 'select', values },
    feedback: checkFeedback,
    details: { cards: question.cards, card_count: run.count, signature: sorted(question.cards),
      combination: sorted(values), duplicate, independent_combinations: question.answers.length },
  };
}

const sorted = numbers => [...numbers].sort((a, b) => a - b);
export const dinoQuestionKey = (id, order) => id + ':' + order;

export function timeRendererEvent(clock, event) {
  clock.sync();
  const { game, event_type: type, item_id: item, trial } = event;
  const key = trial ?? item;
  if (type === 'trial_presented' || type === 'preview_hidden' ||
      (type === 'item_presented' && !event.preview_ms)) clock.begin(key);
  if (type === 'step' || type === 'answer' || (type === 'trial_result' && (game === 'egg-delivery' || event.effective_opportunity))) {
    const active_ms = clock.read(key);
    if (active_ms !== undefined) {
      // Cue exposure ends at the configured window, even if its callback runs late.
      return { ...event, active_ms: game === 'insect-light' ? Math.min(active_ms, event.response_window_ms) : active_ms };
    }
  }
  return event;
}
