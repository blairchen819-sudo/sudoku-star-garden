import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventRow } from '../private/events.js';
import { mapRendererEvent } from '../private/game-link.js';

const occurred_at_utc = '2026-12-05T15:59:00.000Z';
function row(game, event, plan = {}) {
  const round = { game, mode: 'observation', profile_id: 'synthetic' };
  const mapped = mapRendererEvent({ game, occurred_at_utc, ...event }, {
    plan: { mode: 'observation', bank_version: 'test-v1', condition: 'fixed', difficulty: 'low', ...plan },
    item: 'frozen-item',
  });
  return eventRow({ ...mapped, schema_version: 1, event_id: 'event-1', round_id: 'round-1', seq: 1 },
    round, occurred_at_utc);
}

test('private egg mapping preserves whitelisted directions and observation identity', () => {
  const event = row('egg-delivery', {
    event_type: 'step', expected: 'up', response: 'left', outcome: 'order_error', item_id: 'route-1', step: 2,
    arbitrary_text: 'not part of the event contract',
  }, { pair_id: 'pair-1', presentation_order: 2 });
  assert.equal(event.frozen_ref, 'pair-1');
  assert.equal(event.presentation_order, 2);
  assert.equal(event.outcome, 'incorrect');
  assert.deepEqual(JSON.parse(event.details), {
    direction: 'left', expected_direction: 'up', route: 'route-1', sequence_error: true, step: 2,
  });
  assert.throws(() => row('egg-delivery', { event_type: 'step', response: 'unknown' }), /invalid_field/);
});

test('private insect mapping separates an observed tap from an interrupted trial', () => {
  const base = { event_type: 'trial_result', trial: 3, response: 'tap', presentation_ms: 1200,
    response_window_ms: 1200 };
  const tapped = row('insect-light', { ...base, target: 'go', outcome: 'correct',
    effective_opportunity: true, reaction_ms: 200 });
  assert.equal(tapped.presentation_order, 3);
  assert.deepEqual(JSON.parse(tapped.details), { clicked: true, opportunity: true, presentation_ms: 1200,
    reaction_ms: 200, target: 'go', trial: 3, window_ms: 1200 });
  const interrupted = row('insect-light', { ...base, target: 'stop', outcome: 'interrupted',
    effective_opportunity: false, reaction_ms: null });
  assert.equal(JSON.parse(interrupted.details).opportunity, false);
  assert.equal(JSON.parse(interrupted.details).target, 'no_go');
  assert.equal(Object.hasOwn(JSON.parse(interrupted.details), 'reaction_ms'), false);
});

test('private detective mapping keeps the versioned number-line prompt and reload termination', () => {
  const answer = row('number-detective', { event_type: 'answer', question_type: 'number-line',
    range: [0, 20], labels: [0, 10, 20], target: 15, response: 14, absolute_error: 1, outcome: 'incorrect' });
  assert.deepEqual(JSON.parse(answer.details), { kind: 'number_line', min: 0, max: 20, selection: 14,
    target: 15, absolute_error: 1, ticks: [0, 10, 20] });
  const end = row('number-detective', { event_type: 'round_end', outcome: 'interrupted', end_reason: 'reload' });
  assert.equal(end.event_type, 'end');
  assert.equal(end.end_reason, 'recovered');
  assert.equal(end.outcome, 'interrupted');
});
