import assert from 'node:assert/strict';
import test from 'node:test';
import { allowance, currentQuestion, dinoAction, dinoCapacity, dinoObservationEvents,
  dinoObservationPlan, newDino, normalizeDino, solutions, startDino } from '../dist/dino.js';
import { DINO_EXTENDED_BANKS, DINO_OBSERVATION_BANKS } from '../dist/library/dino-wide.js';
import { monthlyProgress, newRewards } from '../dist/rewards.js';
import { cardKey, enumerate, ORIGINAL } from '../scripts/dino-supply-pools.mjs';
import { eventRow } from '../private/events.js';

const at = Date.parse('2026-12-05T15:55:00Z');
const dayMs = 86_400_000;
const gameFixture = () => ({ dino: newDino(), rewards: newRewards() });

function act(game, type, now, index) {
  const run = game.dino.run;
  const expected = { id: run.id, number: run.questions.length, selected: currentQuestion(run).selected.join(',') };
  assert.equal(dinoAction(game, expected, { type, index }, now), null);
}

function answer(game, now) {
  const { count } = game.dino.run;
  const { cards } = currentQuestion(game.dino.run);
  const keys = solutions(cards, count);
  const selected = new Set();
  for (const digit of keys.values().next().value.split('+').map(Number)) {
    const index = cards.findIndex((value, index) => value === digit && !selected.has(index));
    selected.add(index);
    act(game, 'pick', now, index);
  }
  act(game, 'submit', now);
}

for (const [count, width, capacity] of [[2, 7, 1228], [3, 8, 1446]]) {
  test(`wide pick-${count} banks partition all valid ${width}-card hands and freeze observation difficulty`, () => {
    const practice = DINO_EXTENDED_BANKS[count];
    const observation = DINO_OBSERVATION_BANKS[count];
    const combined = [...practice, ...observation].map(row => cardKey(row.cards));
    const observed = new Set(observation.map(row => cardKey(row.cards)));
    assert.deepEqual([...combined].sort(), [...enumerate(count, width)].map(cardKey).sort());
    assert.equal(dinoCapacity(count, 'extended'), capacity);
    assert.equal(dinoCapacity(count, 'classic'), ORIGINAL[count].length);
    assert.equal(observed.size, 112);
    for (const row of observation) {
      assert.equal(row.cards.length, width);
      assert.equal(solutions(row.cards, count).size, 2);
      assert.equal(new Set(row.cards).size, 5);
    }
    for (const row of [...practice, ...ORIGINAL[2], ...ORIGINAL[3]]) {
      assert.ok(!observed.has(cardKey(row.cards)));
    }
  });

  test(`pick-${count} exposes 840 unique extended boards across 28 days of three ten-question rounds`, () => {
    const game = gameFixture();
    const seen = new Set();
    for (let day = 0; day < 28; day += 1) {
      const now = at + day * dayMs;
      game.dino = normalizeDino(JSON.parse(JSON.stringify(game.dino)));
      for (let round = 0; round < 3; round += 1) {
        assert.equal(startDino(game.dino, count, now, `ext-${day}-${round}`, [], 'extended'), null);
        for (let item = 0; item < 10; item += 1) {
          const { cards } = currentQuestion(game.dino.run);
          const key = cardKey(cards);
          assert.equal(cards.length, width);
          assert.ok(!seen.has(key));
          seen.add(key);
          answer(game, now + item * 100);
          if (item < 9) act(game, 'next', now + item * 100);
        }
        assert.equal(game.dino.last.completed, 10);
        assert.ok(game.dino.last.credited && game.dino.last.draw);
      }
      assert.equal(allowance(game.dino, now).completes, 0);
    }
    assert.equal(seen.size, 840);
    assert.deepEqual(game.dino.seenWide, [...seen]);
  });

  test(`pick-${count} supplies 28 equivalent observation rounds and then stops`, () => {
    const game = gameFixture();
    const seen = new Set();
    const difficulty = new Set();
    for (let day = 0; day < 28; day += 1) {
      const now = at + day * dayMs;
      game.dino = normalizeDino(JSON.parse(JSON.stringify(game.dino)));
      const before = structuredClone(game.dino);
      assert.equal(startDino(game.dino, count, now, `obs-${day}`, [], 'observation'), null);
      assert.equal(game.dino.run.deadline - now, 60_000);
      difficulty.add(dinoObservationPlan(game.dino.run).difficulty);
      for (let item = 0; item < 4; item += 1) {
        const { cards } = currentQuestion(game.dino.run);
        const key = cardKey(cards);
        assert.ok(!seen.has(key));
        seen.add(key);
        answer(game, now + item * 100);
        if (item < 3) act(game, 'next', now + item * 100);
      }
      const last = game.dino.last;
      assert.deepEqual([last.completed, last.score, last.credited, last.draw], [4, 0, false, null]);
      assert.equal(monthlyProgress(game.rewards, now).available, 0);
      assert.equal(allowance(game.dino, now).completes, 3);
      assert.match(startDino(game.dino, 5 - count, now, 'blocked', [], 'observation'), /机会已用完/);
      const events = dinoObservationEvents(before, game.dino);
      assert.deepEqual(events.map(row => row.event_type), ['present', 'answer', 'present', 'answer', 'present', 'answer', 'present', 'answer', 'end']);
      for (const [index, event] of events.entries()) {
        const row = eventRow({ ...event, schema_version: 1, round_id: last.id,
          event_id: last.id + '-' + index, seq: index + 1 },
        { game: 'dino-ten', mode: 'observation', profile_id: 'fixture' }, new Date(now).toISOString());
        assert.equal(row.category, 'observation');
        assert.equal(row.phase, 'formal');
        assert.equal(JSON.parse(row.hint).status, 'none');
      }
      assert.deepEqual(dinoObservationEvents(game.dino, game.dino), []);
    }
    assert.equal(difficulty.size, 1);
    assert.equal(seen.size, 112);
    assert.match(startDino(game.dino, count, at + 28 * dayMs, 'empty', [], 'observation'), /未见题不够/);
  });
}

test('even an interrupted first exposure survives reload and cannot return through a new ID or card order', () => {
  const game = gameFixture();
  assert.equal(startDino(game.dino, 2, at, 'abandoned', [], 'observation'), null);
  const key = cardKey([...currentQuestion(game.dino.run).cards].reverse());
  act(game, 'finish', at);
  game.dino = normalizeDino(JSON.parse(JSON.stringify(game.dino)));
  assert.ok(game.dino.seenWide.includes(key));
  assert.equal(startDino(game.dino, 2, at + dayMs, 'another-id', [], 'observation'), null);
  assert.notEqual(cardKey(currentQuestion(game.dino.run).cards), key);
});
