import assert from 'node:assert/strict';
import test from 'node:test';
import { solutions } from '../dist/dino.js';
import { DINO_THREE_BANK } from '../dist/library/dino-three.js';
import { DINO_TWO_BANK } from '../dist/library/dino-two.js';
import { buildBanks, verifyBankEntries } from '../scripts/dino-puzzle-bank.mjs';

const multisetKey = (cards) => [...cards].sort((a, b) => a - b).join('+');
const distinctCount = (cards) => new Set(cards).size;

function expectAnswers(cards, count, sizes) {
  assert.equal(cards.length, 6);
  const answers = solutions(cards, count);
  assert.ok(sizes.includes(answers.size), `expected ${sizes.join('|')} answers, got ${answers.size}`);
  for (const key of answers) {
    const parts = key.split('+').map(Number);
    assert.equal(parts.reduce((t, v) => t + v, 0), 10);
  }
  assert.ok(distinctCount(cards) >= 4);
  return answers;
}

test('DINO_TWO_BANK structure and rules', () => {
  verifyBankEntries(DINO_TWO_BANK, 2);
  for (const entry of DINO_TWO_BANK) {
    assert.match(entry.id, /^t\d{3}$/);
    expectAnswers(entry.cards, 2, [2]);
    assert.ok(entry.cards.every((value) => value >= 1 && value <= 9));
    assert.ok(Object.isFrozen(entry) && Object.isFrozen(entry.cards));
  }
  const keys = new Set(DINO_TWO_BANK.map((entry) => multisetKey(entry.cards)));
  assert.equal(keys.size, DINO_TWO_BANK.length);
});

test('DINO_THREE_BANK structure and rules', () => {
  verifyBankEntries(DINO_THREE_BANK, 3);
  for (const entry of DINO_THREE_BANK) {
    assert.match(entry.id, /^h\d{3}$/);
    expectAnswers(entry.cards, 3, [2, 3]);
    assert.ok(entry.cards.every((value) => value >= 1 && value <= 8));
    assert.ok(Object.isFrozen(entry) && Object.isFrozen(entry.cards));
  }
  const keys = new Set(DINO_THREE_BANK.map((entry) => multisetKey(entry.cards)));
  assert.equal(keys.size, DINO_THREE_BANK.length);
});

test('frozen banks match seeded regeneration', () => {
  const { two, three } = buildBanks();
  const same = (bank, regen) => bank.every((row, i) => multisetKey(row.cards) === multisetKey(regen[i].cards));
  assert.ok(same(DINO_TWO_BANK, two));
  assert.ok(same(DINO_THREE_BANK, three));
});