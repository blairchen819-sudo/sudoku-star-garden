import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../private/store.js';

function fixture(t) {
  let now = Date.parse('2026-12-05T15:55:00Z');
  const store = openStore(':memory:', () => now);
  t.after(() => store.db.close());
  const { profile } = store.createFamily('synthetic', 'test-password');
  const parent = store.auth(store.login({ username: 'synthetic', password: 'test-password' }).token, 'parent');
  store.consent(parent, profile, { enabled: true });
  const authorize = () => store.auth(store.gameSession(parent, profile).token, 'game');
  return { store, parent, profile, authorize, nextDay: () => { now += 600000; } };
}

test('private quotas count the legacy ordinary alias and apply a shared limit across grants', t => {
  const { store, parent, profile, authorize, nextDay } = fixture(t);
  const [a, b] = [authorize(), authorize()];
  store.setLimit(parent, profile, 'number-detective', { daily_limit: 2, observation_limit: 1, paused: false });
  const start = (session, round_id, mode) => store.start(session, { round_id, game: 'number-detective', mode });
  const first = start(a, 'first', 'practice');
  assert.equal(first.mode, 'play');
  assert.equal(first.remaining.total, 1);
  assert.equal(start(b, 'first', 'play').remaining.total, 1);
  assert.equal(start(b, 'second', 'observation').remaining.total, 0);
  assert.throws(() => start(a, 'third', 'play'), /daily_limit/);
  nextDay();
  assert.equal(store.gameLimits(b).games['number-detective'].remaining.total, 2);
  store.setLimit(parent, profile, 'number-detective', { daily_limit: 2, observation_limit: 1, paused: true });
  assert.throws(() => start(b, 'third', 'play'), /game_paused/);
  assert.equal(store.attach(b, 'first').resumed, true);
});

test('egg and Sudoku allocations are stable across grants, and missing evidence stays explicit', t => {
  const { store, parent, profile, authorize, nextDay } = fixture(t);
  const a = authorize();
  const egg = { round_id: 'egg-1', game: 'egg-delivery', mode: 'observation', difficulty: 'step-3' };
  const sudoku = { round_id: 'sudoku-1', game: 'sudoku', mode: 'observation', difficulty: 'warmup' };
  const first = store.start(a, egg);
  const board = store.start(a, sudoku);
  const b = authorize();
  assert.deepEqual(store.attach(b, egg.round_id).plan, first.plan);
  assert.deepEqual(store.attach(b, sudoku.round_id).plan, board.plan);
  nextDay();
  const second = store.start(b, { ...egg, round_id: 'egg-2' });
  assert.equal(first.plan.difficulty, 'step-3');
  assert.equal(first.plan.condition, second.plan.condition);
  assert.notEqual(first.plan.item_id, second.plan.item_id);
  const firstIds = new Set(first.plan.routes.map(route => route.id));
  assert.ok(second.plan.routes.every(route => !firstIds.has(route.id)));
  assert.notEqual(store.start(b, { ...sudoku, round_id: 'sudoku-2' }).plan.item_id, board.plan.item_id);
  const comparison = store.query(parent, profile, new URLSearchParams(
    'from=2026-12-05&to=2026-12-06&game=egg-delivery&difficulty=step-3&mode=observation'));
  assert.deepEqual(comparison.assignments.map(row => row.evidence_state), ['missing_presentation', 'missing_presentation']);
  assert.deepEqual(comparison.events, []);
});

test('dino claims reject already-seen face signatures atomically and preserve quota on a rejected start', t => {
  const { store, parent, profile, authorize } = fixture(t);
  store.setLimit(parent, profile, 'dino-ten', { daily_limit: 4, observation_limit: 3, paused: false });
  const [a, b] = [authorize(), authorize()];
  const first = { round_id: 'dino-1', game: 'dino-ten', mode: 'observation', signature: '1+2+3+4+5+6+7' };
  store.start(a, first);
  assert.throws(() => store.start(b, { ...first, round_id: 'dino-2' }), /observation_seen/);
  assert.equal(store.gameLimits(b).games['dino-ten'].remaining.observation, 2);
  const signature = '1+2+3+4+5+6+8';
  assert.deepEqual(store.claimDino(a, first.round_id, { signature }), { assigned: true });
  assert.deepEqual(store.dinoSeen(b), [first.signature, signature]);
});
