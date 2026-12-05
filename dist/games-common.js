export const DAILY_LIMIT = 3;
export const OBSERVATION_LIMIT = 1;
export const MODES = Object.freeze(['practice', 'observation']);
export const DIFFICULTIES = Object.freeze(['low', 'high']);

export function validateSelection(mode, difficulty) {
  if (!MODES.includes(mode) || !DIFFICULTIES.includes(difficulty)) {
    throw new RangeError('Unknown game mode or difficulty');
  }
}

export function shanghaiDate(time = Date.now()) {
  return new Date(time + 8 * 3600000).toISOString().slice(0, 10);
}

export function allowance(rounds, { game, mode, date, dailyLimit = DAILY_LIMIT, paused = false }) {
  const today = rounds.filter(round => round.game === game && round.started_shanghai_date === date);
  const total = Math.max(0, dailyLimit - today.length);
  const observation = Math.max(0, OBSERVATION_LIMIT - today.filter(round => round.mode === 'observation').length);
  return paused ? 0 : mode === 'observation' ? Math.min(total, observation) : total;
}

// Stable order for the versioned bank. The host persists reservations before presenting a round.
export function shuffled(items, seed) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const index = seed % (i + 1);
    [copy[i], copy[index]] = [copy[index], copy[i]];
  }
  return copy;
}

export function createSession(game, plan, {
  roundId = globalThis.crypto.randomUUID(),
  onEvent,
  onFinish,
  now = Date.now,
} = {}) {
  let seq = 0;
  let terminal = false;
  function emit(event_type, fields = {}) {
    const time = now();
    onEvent?.({
      schema_version: 1, game, round_id: roundId, event_id: `${roundId}-${++seq}`, seq,
      mode: plan.mode, phase: 'formal', difficulty: plan.difficulty,
      condition: plan.condition, bank_version: plan.bank_version,
      occurred_at_utc: new Date(time).toISOString(), shanghai_date: shanghaiDate(time),
      event_type, ...fields,
    });
  }
  return {
    emit,
    finish(end_reason, fields = {}) {
      if (terminal) return false;
      terminal = true;
      const completed = end_reason === 'completed';
      const summary = {
        game, round_id: roundId, mode: plan.mode, difficulty: plan.difficulty,
        condition: plan.condition, bank_version: plan.bank_version, end_reason, completed,
        award_eligible: completed && plan.mode === 'practice',
        include_in_game_stats: completed && plan.mode === 'practice',
        ...fields,
      };
      if (plan.mode === 'observation') summary.points = 0;
      emit('round_end', { end_reason, outcome: completed ? 'completed' : 'interrupted', ...fields });
      onFinish?.(summary);
      return true;
    },
  };
}

export function button(label, action) {
  const node = document.createElement('button');
  node.type = 'button';
  node.textContent = label;
  node.addEventListener('click', action);
  return node;
}

export function gameFrame(root, title, onExit) {
  const section = document.createElement('section');
  section.className = 'edu-game';
  const heading = document.createElement('h2');
  heading.textContent = title;
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const body = document.createElement('div');
  const exit = button('结束本局', onExit);
  section.append(heading, status, body, exit);
  root.replaceChildren(section);
  return { status, body, exit };
}
