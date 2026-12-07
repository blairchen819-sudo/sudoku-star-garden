import assert from 'node:assert/strict';
import test from 'node:test';
import { createEggDelivery, EGG_PREVIEW_MS, planEgg } from '../dist/egg-delivery.js';
import { createInsectLight, planInsect } from '../dist/insect-light.js';
import { createNumberDetective, planDetective } from '../dist/number-detective.js';

function journal() {
  let time = 1_800_000_000_000;
  const events = [];
  return {
    events,
    advance: ms => { time += ms; },
    options: game => ({
      roundId: 'resume',
      now: () => time,
      onEvent: event => events.push(event),
      sequence: events.at(-1)?.seq ?? 0,
      snapshot: game ? JSON.parse(JSON.stringify(game.snapshot())) : undefined,
    }),
  };
}

test('egg preview keeps its original expiry and hidden route across restores', () => {
  const log = journal();
  const prior = planEgg({ mode: 'observation', date: '2026-12-05' });
  const plan = planEgg({ mode: 'observation', date: '2026-12-06', seen: [{
    item_id: prior.route.id, started_shanghai_date: '2026-12-05', condition: prior.condition,
  }] });
  let game = createEggDelivery(plan, log.options());
  log.advance(EGG_PREVIEW_MS - 1);
  game = createEggDelivery(plan, log.options(game));
  assert.equal(game.previewRemaining, 1);
  assert.equal(game.hidePreview(), false);
  log.advance(1);
  assert.equal(game.hidePreview(), true);
  game.move(plan.route.steps[0]);
  game = createEggDelivery(plan, log.options(game));
  assert.equal(game.phase, 'walking');
  assert.equal(game.snapshot().step, 1);
  assert.deepEqual(log.events.map(event => event.event_type), ['item_presented', 'preview_started', 'preview_hidden', 'step']);
});

test('restoring an interrupted insect window keeps recorded taps and continues to valid opportunities', () => {
  const log = journal();
  const plan = planInsect({ mode: 'observation' });
  let game = createInsectLight(plan, log.options());
  game.present();
  game.tap();
  log.advance(plan.window_ms + 300);
  game = createInsectLight(plan, log.options(game));
  game.suspend('page_reentry');
  assert.equal(game.present(), null);
  assert.equal(game.resume(), true);
  log.advance(plan.gap_ms);
  game.present();
  game.tap();
  log.advance(plan.window_ms);
  assert.equal(game.closeTrial(), true);
  const results = log.events.filter(event => event.event_type === 'trial_result');
  assert.deepEqual(results.map(event => [event.trial, event.response, event.effective_opportunity]), [
    [1, 'tap', false], [2, 'tap', true],
  ]);
  const { go_opportunities, stop_opportunities, omissions } = game.snapshot().totals;
  assert.equal(go_opportunities + stop_opportunities, 1);
  assert.equal(omissions, 0);
  assert.deepEqual(log.events.map(event => event.seq), [1, 2, 3, 4]);
});

test('detective restores answers and an unsubmitted draft without inventing an answer', () => {
  const log = journal();
  const plan = planDetective({ mode: 'observation' });
  let game = createNumberDetective(plan, log.options());
  game.choose(plan.questions[0].answer);
  game.choose(plan.questions[1].answer);
  game.setDraft(1);
  game = createNumberDetective(plan, log.options(game));
  assert.equal(game.question.id, plan.questions[2].id);
  assert.equal(game.draft, 1);
  game.interrupt('timeout');
  assert.equal(log.events.filter(event => event.event_type === 'answer').length, 2);
  assert.equal(log.events.filter(event => event.event_type === 'item_presented').length, 3);
  assert.equal(log.events.find(event => event.event_type === 'item_interrupted').response, null);
  assert.equal(log.events.at(-1).answered, 2);
});
