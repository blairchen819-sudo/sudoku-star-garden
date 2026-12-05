import test from 'node:test';
import assert from 'node:assert/strict';
import { planEgg, createEggDelivery, EGG_PREVIEW_MS } from '../dist/egg-delivery.js';
import { allowance, shanghaiDate } from '../dist/games-common.js';
import { eggBank } from '../dist/library/egg-routes.js';

test('paired egg routes share endpoints and burden, reverse presentation order and do not repeat in four weeks', () => {
  for (const difficulty of ['low', 'high']) {
    for (const mixed of [false, true]) {
      let seen = [];
      const observations = [];
      for (let day = 0; day < 28; day++) {
        const date = shanghaiDate(Date.UTC(2026, 11, day + 1));
        for (let slot = 0; slot < 3; slot++) {
          const mode = mixed && slot === 0 ? 'observation' : 'practice';
          assert.equal(allowance(seen, { game: 'egg-delivery', mode, date }), slot === 0 && mixed ? 1 : 3 - slot);
          const plan = planEgg({ mode, date, seen, difficulty });
          assert.ok(plan);
          if (mode === 'observation') observations.push(plan);
          seen.push({ item_id: plan.route.id, condition: plan.condition, started_shanghai_date: date, mode, game: 'egg-delivery' });
        }
        // Model a host restoring its authoritative reservations on another device.
        seen = JSON.parse(JSON.stringify(seen));
      }
      assert.equal(new Set(seen.map(entry => entry.item_id)).size, 84);
      for (let i = 0; i < observations.length; i += 2) {
        const [a, b] = observations.slice(i, i + 2);
        assert.equal(a.pair_id, b.pair_id);
        assert.deepEqual([a.presentation_order, b.presentation_order], [1, 2]);
        assert.notEqual(a.condition, b.condition);
        assert.equal(a.condition, i % 4 === 0 ? 'visible' : 'preview-hidden');
        for (const field of ['length', 'turns', 'branches']) assert.equal(a.route[field], b.route[field]);
        assert.deepEqual(a.route.cells[0], b.route.cells[0]);
        assert.deepEqual(a.route.cells.at(-1), b.route.cells.at(-1));
        assert.notDeepEqual(a.route.steps, b.route.steps);
      }
    }
    const { practice, pairs } = eggBank(difficulty);
    assert.equal(new Set([...practice, ...pairs.flatMap(pair => pair.routes)].map(route => route.key)).size, 168);
  }
});

test('hidden egg routes enforce preview, capture error and complete with zero points', () => {
  let time = 0;
  const date = '2026-12-05';
  const plan = planEgg({ date, mode: 'observation', cohort: 1 });
  const events = [];
  const finishes = [];
  const game = createEggDelivery(plan, {
    roundId: 'egg-synthetic', now: () => time, monotonicNow: () => time,
    onEvent: event => events.push(event), onFinish: summary => finishes.push(summary),
  });
  assert.equal(game.move(plan.route.steps[0]), null);
  assert.equal(game.hidePreview(), false);
  time = EGG_PREVIEW_MS;
  assert.equal(game.hidePreview(), true);
  assert.equal(game.review(), false);
  assert.equal(game.hint(), null);
  game.move(plan.route.steps[0] === 'left' ? 'right' : 'left');
  plan.route.steps.forEach(step => assert.equal(game.move(step), true));
  game.interrupt();
  assert.equal(finishes.length, 1);
  assert.equal(finishes[0].correct_steps, 5);
  assert.equal(finishes[0].order_errors, 1);
  assert.equal(finishes[0].points, 0);
  assert.equal(finishes[0].include_in_game_stats, false);
  assert.equal(finishes[0].award_eligible, false);
  assert.deepEqual(events.map(event => event.seq), events.map((_, i) => i + 1));
  assert.equal(planEgg({ mode: 'observation', date, seen: [{
    item_id: plan.route.id, condition: plan.condition, started_shanghai_date: date,
  }] }), null);
});
