import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../private/store.js';
import { dayMs } from '../private/events.js';

test('away reservations share online quota and settle once on the original Shanghai day', () => {
  let clock = Date.parse('2026-12-05T15:00:00Z');
  const store = openStore(':memory:', () => clock);
  try {
    const { profile } = store.createFamily('synthetic-parent', 'fixture');
    const parent = store.auth(store.login({ username: 'synthetic-parent', password: 'fixture' }).token, 'parent');
    const bind = secret => store.bindDevice(parent, profile, { device_secret: secret.repeat(64) });
    assert.throws(() => bind('a'), { status: 403 });
    store.consent(parent, profile, { enabled: true });
    const limit = daily_limit => store.setLimit(parent, profile, 'sudoku', { daily_limit, observation_limit: 0, paused: false });
    limit(1);
    const a = bind('a');
    assert.deepEqual(bind('a'), a);
    const game = grant => store.auth(grant.token, 'game');
    const slots = store.awaySlots(game(a));
    assert.equal(slots.filter(slot => slot.game === 'sudoku').length, 7);
    assert.equal(store.awaySlots(game(bind('b'))).filter(slot => slot.game === 'sudoku').length, 0);
    assert.throws(() => limit(0), { message: 'away_quota_reserved' });
    assert.throws(() => store.start(game(store.gameSession(parent, profile)), {
      game: 'sudoku', mode: 'play', round_id: 'online',
    }), { message: 'daily_limit' });
    const first = slots.find(slot => slot.game === 'sudoku' && slot.day === '2026-12-05');
    const tomorrow = slots.find(slot => slot.game === 'sudoku' && slot.day === '2026-12-06');
    const start = { slot_id: first.slot_id, round_id: 'ui-away', started_at: new Date(clock).toISOString() };
    assert.throws(() => store.redeemAway(game(a), { ...start, slot_id: tomorrow.slot_id }), { status: 409 });
    clock += 3600001;
    assert.deepEqual(store.redeemAway(game(a), start), { round_id: start.round_id });
    assert.deepEqual(store.redeemAway(game(a), start), { round_id: start.round_id });
    assert.throws(() => store.redeemAway(game(a), { ...start, round_id: 'ui-other' }), { message: 'away_slot_spent' });
    clock = Date.parse(start.started_at) + 7 * dayMs;
    assert.deepEqual(store.redeemAway(game(a), start), { round_id: start.round_id });
    clock++;
    assert.throws(() => store.redeemAway(game(a), start), { status: 409, message: 'away_window_expired' });
    assert.deepEqual(store.db.prepare('SELECT round_id, start_shanghai_date FROM rounds').all().map(row => ({ ...row })),
      [{ round_id: start.round_id, start_shanghai_date: '2026-12-05' }]);
    store.revokeDevice(parent, profile, a.queue_scope);
    assert.throws(() => game(a), { status: 401 });
    assert.throws(() => bind('a'), { message: 'device_revoked' });
  } finally {
    store.db.close();
  }
});
