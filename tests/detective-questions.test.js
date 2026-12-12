import test from 'node:test';
import assert from 'node:assert/strict';
import { planDetective, createNumberDetective } from '../dist/number-detective.js';
import { detectiveBank } from '../dist/library/detective-questions.js';

test('detective 28-day mixed and single-mode consumption uses semantic items without pool crossover', () => {
  for (const difficulty of ['low', 'high']) {
    for (const { mixed, cross } of [{ mixed: false }, { mixed: true }, { mixed: true, cross: true }]) {
      let seen = [];
      for (let day = 0; day < 28; day++) {
        for (let slot = 0; slot < 3; slot++) {
          const mode = mixed && slot === 0 ? 'observation' : 'practice';
          const level = cross && (day + slot) % 2 ? 'high' : difficulty;
          const plan = planDetective({ difficulty: level, mode, seen });
          assert.ok(plan);
          if (mode === 'observation') assert.equal(plan.questions.length, 3);
          for (const item of plan.questions) seen.push({
            item_id: item.id, round_id: `${day}-${slot}`, mode, difficulty: level,
          });
        }
        seen = JSON.parse(JSON.stringify(seen));
      }
      assert.equal(new Set(seen.map(entry => entry.item_id)).size, seen.length);
    }
    for (const pools of Object.values(detectiveBank(difficulty))) {
      const union = [...pools.practice, ...pools.observation];
      assert.equal(new Set(union.map(item => item.id)).size, union.length);
    }
  }
});

test('detective records structured answers, axis endpoints, practice hint and interruption', () => {
  const difficulty = 'high';
  let seen = [];
  const events = [];
  const results = [];
  for (const [index, value] of [0, 20].entries()) {
    const plan = planDetective({ mode: 'observation', difficulty, seen });
    const game = createNumberDetective(plan, {
      roundId: `detective-${index}`, onEvent: event => events.push(event), onFinish: result => results.push(result),
    });
    assert.equal(game.hint(), null);
    assert.equal(game.choose(game.question.answer), true);
    assert.equal(game.choose(game.question.answer), true);
    assert.equal(game.question.target, value);
    assert.equal(game.choose(-1), null);
    assert.equal(game.choose(21), null);
    assert.equal(game.choose(value), true);
    seen = [...seen, ...plan.questions.map(question => ({ item_id: question.id }))];
  }
  assert.deepEqual(events.filter(event => 'absolute_error' in event).map(event => [event.target, event.actual, event.absolute_error]), [[0, 0, 0], [20, 20, 0]]);
  assert.ok(results.every(result => result.points === 0 && !result.include_in_game_stats));
  const practice = createNumberDetective(planDetective(), { onEvent: event => events.push(event) });
  assert.ok(practice.hint());
  practice.interrupt();
  assert.equal(events.at(-2).outcome, 'interrupted');
  assert.equal(events.at(-2).response, null);
});
