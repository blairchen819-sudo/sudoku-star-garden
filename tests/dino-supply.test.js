import assert from 'node:assert/strict';
import test from 'node:test';
import { audit, EXTENSION, RESERVE } from '../scripts/dino-supply-audit.mjs';
import { solutions } from '../dist/dino.js';
import { cardKey, enumerate, ORIGINAL, pickObservation } from '../scripts/dino-supply-pools.mjs';

test('V10 and both new banks partition the theoretical supply in each mode', () => {
  for (const [mode, theory, extension] of [[2, 396, 266], [3, 142, 12]]) {
    assert.equal(ORIGINAL[mode].length, 120);
    assert.equal(EXTENSION[mode].length, extension);
    assert.equal(RESERVE[mode].length, 10);
    const combined = [...ORIGINAL[mode], ...EXTENSION[mode], ...RESERVE[mode]];
    const keys = combined.map(row => cardKey(row.cards));
    assert.equal(new Set(keys).size, theory);
    assert.deepEqual([...keys].sort(), [...enumerate(mode)].map(cardKey).sort());
    for (const row of [...EXTENSION[mode], ...RESERVE[mode]]) {
      assert.ok(Object.isFrozen(row) && Object.isFrozen(row.cards));
    }
  }
  const practice = new Set([2, 3].flatMap(mode =>
    [...ORIGINAL[mode], ...EXTENSION[mode]].map(row => cardKey(row.cards))));
  const reserved = [...RESERVE[2], ...RESERVE[3]].map(row => cardKey(row.cards));
  assert.equal(new Set(reserved).size, 20);
  assert.ok(reserved.every(key => !practice.has(key)));
});

test('real V10 deal path and observation selection reproduce the 28-day evidence', () => {
  const result = audit();
  assert.deepEqual(result.defaults, { seconds: 60, questions: 10, dailyQuestions: 30, dailyStarts: 3 });
  assert.equal(result.extremeCompletedRunExposure, 840);
  assert.deepEqual(result.modes.map(mode => mode.gapWithReserve), [454, 708]);
  for (const mode of result.modes) {
    assert.deepEqual(mode.current, { exposure: 840, unique: 120, firstRepeatAt: 121 });
    assert.deepEqual(mode.unsettled, { deals: 122, unique: 120, completed: 0, completesLeft: 3 });
    assert.equal(mode.observations.length, 10);
    assert.equal(new Set(mode.observations.map(row => row.key)).size, 10);
  }
});

test('a historical card permutation is excluded, and a 3-answer reference has no unseen match', () => {
  const [row] = RESERVE[3];
  const options = { mode: 3, reference: row.cards, pool: [row], practiceKeys: new Set() };
  const key = cardKey([...row.cards].reverse());
  assert.equal(pickObservation({ ...options, seenKeys: new Set([key]) }).status, 'exhausted');
  assert.equal(pickObservation({ ...options, seenKeys: new Set(), practiceKeys: new Set([key]) }).status, 'exhausted');
  const threeAnswerReferences = ORIGINAL[3].filter(entry => solutions(entry.cards, 3).size === 3);
  assert.equal(threeAnswerReferences.length, 10);
  for (const reference of threeAnswerReferences) {
    assert.equal(pickObservation({
      ...options, pool: RESERVE[3], seenKeys: new Set(), reference: reference.cards,
    }).status, 'no-matching-profile');
  }
});
