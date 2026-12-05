import { createGameQueue, privateApi } from './client.js';

const eventTypes = {
  item_presented: 'present', preview_started: 'preview', preview_hidden: 'hide',
  route_review: 'review', step: 'step', hint: 'hint', trial_presented: 'present',
  trial_result: 'answer', answer: 'answer', item_interrupted: 'answer', round_end: 'end',
};
const outcomes = {
  correct: 'correct', incorrect: 'incorrect', order_error: 'incorrect',
  omission: 'unanswered', commission: 'incorrect', invalid_timing: 'missing', interrupted: 'interrupted',
};
const reasons = {
  completed: 'completed', timeout: 'timeout', manual_exit: 'manual',
  page_hidden: 'hidden', parent_pause: 'manual', reload: 'recovered',
};

export function mapRendererEvent(event, { plan, item }) {
  const observation = plan.mode === 'observation';
  const common = {
    bank_version: plan.bank_version, condition: plan.condition, difficulty: plan.difficulty,
    item_id: event.item_id ?? event.interrupted_item ?? item,
    presentation_order: event.trial ?? event.presentation_order ?? plan.presentation_order ?? 1,
    phase: observation ? 'formal' : 'practice', category: observation ? 'observation' : 'play',
    ...(observation ? { frozen_ref: event.pair_id ?? plan.pair_id ?? item } : {}),
    event_type: eventTypes[event.event_type], occurred_at_utc: event.occurred_at_utc,
    outcome: outcomes[event.outcome], end_reason: reasons[event.end_reason],
    ...(event.hint === 'not_applicable' ? { hint: { status: 'not_applicable' } }
      : event.event_type === 'hint' || event.event_type === 'route_review'
        ? { hint: { status: 'shown', type: 'visual', ...(event.event_type === 'route_review' ? { reviewed: true } : {}) } } : {}),
  };
  const compact = record => Object.fromEntries(Object.entries(record).filter(([, value]) => value != null));
  let details;
  if (event.game === 'egg-delivery') {
    details = { route: common.item_id, route_length: event.route_length, turns: event.turns,
      branches: event.branches, step: event.step, expected_direction: event.expected, direction: event.response,
      sequence_error: event.event_type === 'step' ? event.outcome === 'order_error' : undefined,
      correct_steps: event.correct_steps };
    if (event.response) common.response = { action: 'select', choice: event.response };
  } else if (event.game === 'insect-light') {
    details = { trial: event.trial, target: event.target === 'stop' ? 'no_go' : event.target,
      opportunity: event.effective_opportunity, clicked: event.response == null ? undefined : event.response === 'tap',
      presentation_ms: event.presentation_ms, window_ms: event.response_window_ms, reaction_ms: event.reaction_ms };
    if (event.response) common.response = { action: event.response };
  } else {
    const kinds = { quantity: 'quantity_match', comparison: 'comparison', 'number-line': 'number_line' };
    details = { kind: kinds[event.question_type], min: event.range?.[0], max: event.range?.[1],
      ticks: event.labels, distractors: event.options?.filter(value => value !== event.answer),
      target: event.target ?? event.answer, selection: event.response, absolute_error: event.absolute_error };
    if (event.response != null) common.response = { action: 'select', selection: event.response };
  }
  return { ...compact(common), details: compact(details) };
}

export const grantKey = 'synthetic-game-grant';
export function clearGameGrant(grant) {
  const scope = grant.queue_scope;
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('private-synthetic-v1:' + scope + ':')) localStorage.removeItem(key);
  }
  for (const key of Object.keys(sessionStorage)) {
    if (key === 'synthetic-rounds:' + scope || key.startsWith('synthetic-game:' + scope + ':')) {
      sessionStorage.removeItem(key);
    }
  }
  sessionStorage.removeItem(grantKey);
}

async function launch(status) {
  const grant = JSON.parse(sessionStorage.getItem(grantKey) ?? 'null');
  if (!grant) {
    status.textContent = '请从家长私库发游戏会话。';
    return;
  }
  const request = privateApi({ token: grant.token });
  try {
    await request('/game/check', 'POST');
  } catch (error) {
    if ([401, 403].includes(error.status)) {
      createGameQueue({ request, storage: localStorage, scope: grant.queue_scope, expiresAt: grant.expires_at }).discard();
      clearGameGrant(grant);
    }
    status.textContent = '无法确认游戏会话。请联网后刷新，或向家长重新申请。';
    return;
  }

  const queue = createGameQueue({ request, storage: localStorage, scope: grant.queue_scope, expiresAt: grant.expires_at });
  const stateKey = 'synthetic-rounds:' + grant.queue_scope;
  const rounds = new Map(JSON.parse(sessionStorage.getItem(stateKey) ?? '[]'));
  const saveState = () => sessionStorage.setItem(stateKey, JSON.stringify([...rounds]));
  let revoked = false;

  async function flush() {
    try {
      const result = await queue.flush();
      if (result.revoked) {
        revoked = true;
        clearGameGrant(grant);
      }
      status.textContent = revoked ? '会话已失效，请返回家长私库。'
        : queue.pending() ? '私库事件待送' : '私库已连接 · 流水已同步';
    } catch (error) {
      status.textContent = error.status ? '私库同步失败 · ' + error.message : '私库离线 · 事件待送';
    }
  }

  function emit(localId, event) {
    const state = rounds.get(localId);
    if (revoked || !state || state.ended) return;
    const { round } = state;
    const seq = state.seq + 1;
    const envelope = {
      phase: 'formal', category: 'play', bank_version: state.bankVersion,
      occurred_at_utc: new Date().toISOString(), ...event,
      round_id: round.round_id, event_id: round.round_id + '-' + seq, seq, schema_version: 1,
    };
    try {
      queue.enqueue(envelope, round);
      state.seq = seq;
      state.ended = event.event_type === 'end';
      saveState();
      void flush();
    } catch (error) {
      status.textContent = '私库事件未保存 · ' + error.message;
    }
  }

  globalThis.syntheticGame = {
    savePrefix: 'synthetic-game:' + grant.queue_scope + ':',
    async reserve(localId, game, { plan, item, bankVersion, duration } = {}) {
      if (revoked) return '会话已失效，请返回家长私库。';
      if (rounds.has(localId)) return null;
      const ticket = {
        round_id: 'ui-' + localId.replaceAll(':', '-'), game,
        mode: plan?.mode === 'observation' ? 'observation' : 'play',
        ...(duration ? { duration_ms: duration } : {}),
      };
      try {
        const { round_id, mode } = await request('/game/rounds', 'POST', ticket);
        rounds.set(localId, { round: { round_id, game, mode }, seq: 0, bankVersion: plan?.bank_version ?? bankVersion,
          ...(plan ? { plan: { mode: plan.mode, bank_version: plan.bank_version, condition: plan.condition,
            difficulty: plan.difficulty, pair_id: plan.pair_id, presentation_order: plan.presentation_order }, item } : {}) });
        saveState();
        if (plan) {
          const start = mapRendererEvent({ game }, rounds.get(localId));
          emit(localId, { ...start, event_type: 'start' });
        } else {
          emit(localId, { event_type: 'start' });
        }
        return null;
      } catch (error) {
        return error.message === 'daily_limit' ? '私库今天的开局次数已用完。'
          : '私库暂时无法开局，请联网后再试。';
      }
    },
    emit,
    renderer(localId, event) {
      const state = rounds.get(localId);
      if (state) emit(localId, mapRendererEvent(event, state));
    },
    interrupt(localId, reason) {
      const state = rounds.get(localId);
      if (state?.plan) this.renderer(localId, {
        game: state.round.game, event_type: 'round_end', end_reason: reason, outcome: 'interrupted',
      });
    },
  };
  for (const [id, state] of rounds) {
    if (state.plan && !state.ended) globalThis.syntheticGame.interrupt(id, 'reload');
  }
  window.addEventListener('online', flush);
  window.addEventListener('focus', flush);
  setInterval(flush, 5000);
  void flush();
  await import('/play/game.js');
}

const status = globalThis.document?.getElementById('private-status');
if (status) launch(status).catch(error => { status.textContent = '无法进入私库游戏 · ' + error.message; });
