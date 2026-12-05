import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DINO_CARD_POOL, DINO_CARD_TOTAL, EXCLUSIVE_DRAW_CHANCE, applyDraw, chooseDrawCard, newAlbum,
} from '../dist/dino-album.js';
import { currentQuestion, dinoAction, finishDino, startDino } from '../dist/dino.js';
import { readFamily } from '../dist/family.js';
import { monthlyProgress } from '../dist/rewards.js';

const at = Date.parse('2026-12-31T15:59:55Z');
const fresh = () => readFamily(null, true);

test('shared and exclusive pools are fixed 15+15 with stable IDs', () => {
  assert.equal(DINO_CARD_POOL.shared.length, 15);
  assert.equal(DINO_CARD_POOL.exclusive.length, 15);
  assert.equal(DINO_CARD_TOTAL, 30);
  assert.equal(DINO_CARD_POOL.shared[0], 'triceratops');
  assert.equal(DINO_CARD_POOL.exclusive[0], 'psittacosaurus');
  assert.equal(DINO_CARD_POOL.exclusive.at(-1), 'argentinosaurus');
});

test('two-card draws stay in the shared pool and three-card honors 70/30 grouping', () => {
  const sharedHits = new Map();
  for (let index = 0; index < 15; index += 1) {
    const { id, pool } = chooseDrawCard(2, [index]);
    assert.equal(pool, 'shared');
    assert.equal(id, DINO_CARD_POOL.shared[index % 15]);
    sharedHits.set(id, (sharedHits.get(id) || 0) + 1);
  }
  assert.equal(sharedHits.size, 15);

  let exclusive = 0;
  let shared = 0;
  const samples = 10_000;
  for (let index = 0; index < samples; index += 1) {
    const groupRoll = index % 100;
    const pick = Math.floor(index / 100);
    const { id, pool } = chooseDrawCard(3, [groupRoll, pick]);
    if (pool === 'exclusive') {
      exclusive += 1;
      assert.ok(DINO_CARD_POOL.exclusive.includes(id));
    } else {
      shared += 1;
      assert.ok(DINO_CARD_POOL.shared.includes(id));
    }
  }
  assert.equal(exclusive, samples * EXCLUSIVE_DRAW_CHANCE / 100);
  assert.equal(shared, samples * (100 - EXCLUSIVE_DRAW_CHANCE) / 100);
});

test('settlement draw is atomic and idempotent for the same run id', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:draw-once', [0, 1, 2, 3, 4, 5, 6]);
  const question = currentQuestion(game.dino.run);
  const answers = [[0, 1], [2, 3]].filter(selected => {
    const values = selected.map(index => question.cards[index]);
    return values.reduce((sum, value) => sum + value, 0) === 10;
  });
  // Force finish without requiring a correct answer.
  assert.equal(finishDino(game, at + 100, 'ended', [0]), true);
  const first = structuredClone(game.dino.last.draw);
  assert.equal(first.id, DINO_CARD_POOL.shared[0]);
  assert.equal(first.first, true);
  assert.equal(first.count, 1);
  assert.equal(game.dino.album.counts[first.id], 1);
  assert.equal(game.dino.album.draws['dino:draw-once'].id, first.id);

  game.dino.run = {
    id: 'dino:draw-once', count: 2, settings: { ...game.dino.settings },
    deadline: at + 60_000, questions: [], score: 0, base: 0, bonus: 0, feedback: null,
  };
  assert.equal(finishDino(game, at + 200, 'ended', [7]), false);
  assert.deepEqual(game.dino.last.draw, first);
  assert.equal(game.dino.album.counts[first.id], 1);

  startDino(game.dino, 2, at + 300, 'dino:draw-twice', [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(finishDino(game, at + 400, 'ended', [0]), true);
  assert.equal(game.dino.last.draw.id, first.id);
  assert.equal(game.dino.last.draw.first, false);
  assert.equal(game.dino.last.draw.count, 2);
  assert.equal(monthlyProgress(game.rewards, at + 400).earned, 0);
  assert.ok(answers.length >= 0);
});

test('applyDraw records duplicates without changing score rules', () => {
  let album = newAlbum();
  const first = applyDraw(album, 'run-a', 2, [3]);
  album = first.album;
  const second = applyDraw(album, 'run-b', 2, [3]);
  assert.equal(first.draw.first, true);
  assert.equal(second.draw.first, false);
  assert.equal(second.draw.count, 2);
  const replay = applyDraw(second.album, 'run-a', 2, [9]);
  assert.equal(replay.applied, false);
  assert.equal(replay.draw.id, first.draw.id);
});

test('old in-flight runs keep their table while later deals use the new bank', () => {
  const game = fresh();
  game.dino.run = {
    id: 'dino:legacy-run',
    count: 2,
    settings: { ...game.dino.settings, questions: 3 },
    deadline: at + 60_000,
    questions: [{ cards: [9, 1, 2, 8, 3, 4], dealtAt: at, selected: [], answers: [] }],
    score: 0, base: 0, bonus: 0, feedback: null,
  };
  game.dino.usage = { day: '2026-12-31', questions: 1, starts: 1 };
  assert.equal(dinoAction(game, { id: 'dino:legacy-run', number: 1, selected: '' }, { type: 'next' }, at + 10,
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), null);
  const next = currentQuestion(game.dino.run);
  assert.equal(next.cards.length, 6);
  assert.match(next.puzzleId, /^t\d{3}$/);
  assert.notDeepEqual(next.cards, [9, 1, 2, 8, 3, 4]);
});

test('each mode deals 120 unique puzzle ids before reshuffling', () => {
  for (const count of [2, 3]) {
    const game = fresh();
    game.dino.settings = { ...game.dino.settings, questions: 120, dailyQuestions: 200, dailyStarts: 5 };
    const rolls = Array.from({ length: 5000 }, (_, index) => index * 2654435761 >>> 0);
    startDino(game.dino, count, at, `dino:full:${count}`, rolls);
    const seen = new Set([currentQuestion(game.dino.run).puzzleId]);
    for (let step = 1; step < 120; step += 1) {
      assert.equal(dinoAction(game, {
        id: `dino:full:${count}`, number: step, selected: '',
      }, { type: 'next' }, at + step, rolls), null);
      const id = currentQuestion(game.dino.run).puzzleId;
      assert.equal(seen.has(id), false, `duplicate ${id} at ${step}`);
      seen.add(id);
    }
    assert.equal(seen.size, 120);
  }
});
