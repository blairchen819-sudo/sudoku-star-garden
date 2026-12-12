import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import {
  allowance, currentQuestion, dinoAction, DINO_DEFAULTS,
  settleExpired, startDino,
} from '../dist/dino.js';
import { readFamily } from '../dist/family.js';
import { DINO_TWO_EXT_BANK } from '../dist/library/dino-two-ext.js';
import { DINO_THREE_EXT_BANK } from '../dist/library/dino-three-ext.js';
import { DINO_TWO_OBSERVE_BANK } from '../dist/library/dino-two-observe.js';
import { DINO_THREE_OBSERVE_BANK } from '../dist/library/dino-three-observe.js';
import { buildPools, cardKey, difficulty, enumerate, ORIGINAL, pickObservation, VERSION } from './dino-supply-pools.mjs';

export const EXTENSION = { 2: DINO_TWO_EXT_BANK, 3: DINO_THREE_EXT_BANK };
export const RESERVE = { 2: DINO_TWO_OBSERVE_BANK, 3: DINO_THREE_OBSERVE_BANK };
const DAYS = 28;
const EXTREME = 3 * 10 * DAYS;
const firstDay = Date.parse('2026-12-05T01:00:00Z');

// The first two distinct value combinations, which clear a normal question.
function answerIndexes(cards, mode) {
  const found = new Map();
  for (let mask = 1; mask < 1 << cards.length && found.size < 2; mask += 1) {
    const indexes = cards.map((_, index) => index).filter(index => mask & (1 << index));
    if (indexes.length === mode && indexes.reduce((sum, index) => sum + cards[index], 0) === 10) {
      const key = indexes.map(index => cards[index]).sort((a, b) => a - b).join('+');
      if (!found.has(key)) found.set(key, indexes);
    }
  }
  assert.equal(found.size, 2, 'Dealt item needs two distinct answers');
  return [...found.values()];
}

export function measureCurrent(mode) {
  const game = readFamily(null, true);
  const rolls = Array(10000).fill(1);
  const seen = new Set();
  let firstRepeatAt = null;
  let exposure = 0;
  for (let day = 0; day < DAYS; day += 1) {
    const now = firstDay + day * 86_400_000;
    assert.equal(allowance(game.dino, now).completes, DINO_DEFAULTS.dailyStarts);
    for (let round = 0; round < DINO_DEFAULTS.dailyStarts; round += 1) {
      const id = `audit-${day}-${round}`;
      assert.equal(startDino(game.dino, mode, now, id, rolls), null);
      for (let number = 1; number <= DINO_DEFAULTS.questions; number += 1) {
        const question = currentQuestion(game.dino.run);
        const key = cardKey(question.cards);
        exposure += 1;
        if (seen.has(key)) firstRepeatAt ??= exposure;
        seen.add(key);
        for (const answer of answerIndexes(question.cards, mode)) {
          for (const index of answer) {
            assert.equal(dinoAction(game, { id, number }, { type: 'pick', index }, now, rolls), null);
          }
          const expected = { id, number, selected: question.selected.join(',') };
          assert.equal(dinoAction(game, expected, { type: 'submit' }, now, rolls), null);
        }
      }
      assert.equal(game.dino.last.reason, 'completed');
      assert.equal(game.dino.last.issued, DINO_DEFAULTS.questions);
    }
    const otherMode = mode === 2 ? 3 : 2;
    assert.ok(startDino(game.dino, otherMode, now, 'over-cap', rolls), 'quota is shared');
  }
  return { exposure, unique: seen.size, firstRepeatAt, seen };
}

export function measureUnsettled(mode) {
  const game = readFamily(null, true);
  const rolls = Array(10000).fill(1);
  const seen = new Set();
  for (let index = 0; index < 122; index += 1) {
    const id = `unsettled-${index}`;
    assert.equal(startDino(game.dino, mode, firstDay, id, rolls), null);
    seen.add(cardKey(currentQuestion(game.dino.run).cards));
    if (index === 0) {
      assert.ok(settleExpired(game, game.dino.run.deadline, false, rolls));
      assert.equal(game.dino.last.reason, 'time');
    } else {
      assert.equal(dinoAction(game, { id, number: 1 }, { type: 'finish' }, firstDay, rolls), null);
      assert.equal(game.dino.last.reason, 'ended');
    }
  }
  const { usage, completes } = allowance(game.dino, firstDay);
  return { deals: usage.questions, unique: seen.size, completed: usage.completes, completesLeft: completes };
}

export function audit() {
  const pools = buildPools();
  const runs = { 2: measureCurrent(2), 3: measureCurrent(3) };
  const seenKeys = new Set([...runs[2].seen, ...runs[3].seen]);
  const practiceKeys = new Set([2, 3].flatMap(mode =>
    [...ORIGINAL[mode], ...EXTENSION[mode]].map(row => cardKey(row.cards))));
  return {
    version: VERSION,
    days: DAYS,
    defaults: DINO_DEFAULTS,
    extremeCompletedRunExposure: EXTREME,
    relaxedCardCountTheory: [7, 8].map(cards => ({
      cards, two: [...enumerate(2, cards)].length, three: [...enumerate(3, cards)].length,
    })),
    modes: [2, 3].map(mode => {
      const { theory, remaining } = pools[mode];
      const { seen, ...current } = runs[mode];
      const practiceCapacity = ORIGINAL[mode].length + EXTENSION[mode].length;
      const observations = [];
      for (const row of RESERVE[mode]) {
        const profile = difficulty(row.cards, mode);
        const reference = ORIGINAL[mode].find(entry => difficulty(entry.cards, mode) === profile);
        const pick = pickObservation({ mode, reference: reference.cards, pool: RESERVE[mode], seenKeys, practiceKeys });
        assert.equal(pick.status, 'selected');
        assert.equal(difficulty(pick.item.cards, mode), profile);
        assert.ok(!practiceKeys.has(pick.exposureKey) && !seenKeys.has(pick.exposureKey));
        seenKeys.add(pick.exposureKey);
        observations.push({ reference: reference.id, profile, id: pick.item.id, key: pick.exposureKey });
      }
      for (const row of RESERVE[mode]) {
        assert.equal(pickObservation({
          mode, reference: [...row.cards].reverse(), pool: RESERVE[mode], seenKeys, practiceKeys,
        }).status, 'exhausted');
      }
      return {
        mode, original: ORIGINAL[mode].length, theory: theory.length, remaining: remaining.length,
        extension: EXTENSION[mode].length, reserve: RESERVE[mode].length, practiceCapacity,
        gapWithoutReserve: EXTREME - theory.length,
        gapWithReserve: EXTREME - practiceCapacity,
        current, unsettled: measureUnsettled(mode), observations,
      };
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(audit(), null, 2));
}
