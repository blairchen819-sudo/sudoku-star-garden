import test from 'node:test';
import assert from 'node:assert/strict';
import { planInsect, createInsectLight } from '../dist/insect-light.js';
import { insectBank, INSECT_SETTINGS } from '../dist/library/insect-sequences.js';

test('distinct insect sequences sustain 84 starts and 28 observations per difficulty', () => {
  for (const difficulty of ['low', 'high']) {
    const { practice, observation } = insectBank(difficulty);
    assert.equal(new Set([...practice, ...observation].map(sequence => sequence.goals.join())).size, 168);
    for (const sequence of [...practice, ...observation]) {
      assert.equal(sequence.goals.length, INSECT_SETTINGS[difficulty].trials);
      assert.equal(sequence.goals.filter(goal => goal === 'go').length, INSECT_SETTINGS[difficulty].go);
    }
    for (const mixed of [false, true]) {
      let seen = [];
      for (let day = 0; day < 28; day++) {
        for (let slot = 0; slot < 3; slot++) {
          const plan = planInsect({ mode: mixed && slot === 0 ? 'observation' : 'practice', difficulty, seen });
          assert.ok(plan);
          seen.push({ item_id: plan.sequence.id });
        }
        seen = JSON.parse(JSON.stringify(seen));
      }
      assert.equal(new Set(seen.map(item => item.item_id)).size, 84);
    }
    assert.equal(planInsect({ mode: 'practice', difficulty, seen: practice.map(item => ({ item_id: item.id })) }), null);
  }
});

test('insect formal opportunities have fixed windows and separate omission and commission', () => {
  for (const difficulty of ['low', 'high']) {
    let clock = 0;
    const events = [];
    let summary;
    const plan = planInsect({ mode: 'observation', difficulty });
    const game = createInsectLight(plan, {
      roundId: 'insect-synthetic', monotonicNow: () => clock,
      onEvent: event => events.push(event), onFinish: result => { summary = result; },
    });
    for (const [index, goal] of plan.sequence.goals.entries()) {
      assert.equal(game.present(), goal);
      assert.equal(game.closeTrial(), false);
      clock += 30;
      if (goal === 'stop' || index % 2) assert.equal(game.tap(false), true);
      clock += plan.window_ms - 30;
      assert.equal(game.tap(), false);
      assert.equal(game.closeTrial(), true);
      assert.equal(game.present(), null);
      clock += plan.gap_ms;
    }
    assert.equal(summary.go_opportunities, plan.go);
    assert.ok(summary.omissions > 0);
    assert.equal(summary.stop_opportunities, plan.trials - plan.go);
    assert.equal(summary.commissions, summary.stop_opportunities);
    assert.equal(summary.points, 0);
    assert.ok(events.filter(event => event.event_type === 'trial_result').every(event => event.reaction_ms === null));
  }
});

test('insect timing loss and interruption keep invalid trials out of denominators', () => {
  let clock = 0;
  const events = [];
  let summary;
  const plan = planInsect();
  const game = createInsectLight(plan, {
    roundId: 'insect-interrupt', monotonicNow: () => clock,
    onEvent: event => events.push(event), onFinish: result => { summary = result; },
  });
  game.present();
  clock += plan.window_ms + 101;
  assert.ok(game.closeTrial());
  clock += plan.gap_ms;
  game.present();
  assert.ok(game.tap());
  game.interrupt('page_hidden');
  assert.deepEqual(events.filter(event => event.event_type === 'trial_result').map(event => event.outcome), ['invalid_timing', 'interrupted']);
  assert.equal(summary.go_opportunities + summary.stop_opportunities, 0);
  assert.equal(summary.unpresented_trials, plan.trials - 2);
  assert.equal(summary.award_eligible, false);
});
