import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DINO_CARD_POOL, DINO_CARDS, cardVoice,
} from '../dist/dino-album.js';
import {
  DINO_DAILY_COMPLETE_ROUNDS, DINO_QUESTIONS_PER_ROUND, allowance, completedQuestionCount,
  currentQuestion, dinoAction, finishDino, normalizeDino, normalizeSettings, startDino,
} from '../dist/dino.js';
import { readFamily } from '../dist/family.js';
import { monthlyProgress } from '../dist/rewards.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const at = Date.parse('2026-12-05T08:00:00Z');
const fresh = () => readFamily(null, true);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function answerIndexes(cards, count) {
  const found = [];
  function walk(start, picked) {
    if (picked.length === count) {
      if (picked.reduce((sum, index) => sum + cards[index], 0) === 10) found.push([...picked]);
      return;
    }
    for (let index = start; index < cards.length; index += 1) walk(index + 1, [...picked, index]);
  }
  walk(0, []);
  return found;
}

// Two distinct value combinations clear a normal question and deal the next one.
function clearQuestion(game, rolls = [0, 1, 2, 3, 4, 5, 6, 7], now) {
  const run = game.dino.run;
  const question = currentQuestion(run);
  const seen = new Set();
  const picks = answerIndexes(question.cards, run.count).filter(indexes => {
    const key = indexes.map(index => question.cards[index]).sort((a, b) => a - b).join('+');
    return !seen.has(key) && seen.add(key);
  }).slice(0, 2);
  assert.equal(picks.length, 2, 'expected two distinct combinations');
  const number = run.questions.length;
  for (const selected of picks) {
    question.selected = selected;
    assert.equal(
      dinoAction(game, { id: run.id, number, selected: selected.join(',') },
        { type: 'submit' }, now ?? question.dealtAt + 10, rolls),
      null,
    );
  }
}

function completeRound(game, id, count = 2, now = at, rolls) {
  const bag = rolls ? [...rolls] : Array.from({ length: 400 }, (_, index) => index * 3 + 1);
  assert.equal(startDino(game.dino, count, now, id, bag), null);
  for (let step = 0; step < DINO_QUESTIONS_PER_ROUND; step += 1) {
    assert.ok(game.dino.run);
    assert.equal(completedQuestionCount(game.dino.run), step);
    clearQuestion(game, bag);
  }
  assert.equal(game.dino.run, null);
  assert.equal(game.dino.last.reason, 'completed');
  assert.ok(game.dino.last.draw?.id);
}

test('voice files exist for every card id and match the archived in-repo SHA list', () => {
  assert.equal(DINO_CARDS.length, 30);
  const voiceDir = join(root, 'dist/media/dino/voice');
  const archived = JSON.parse(readFileSync(join(root, 'docs/dino-voice-sha256.json'), 'utf8'));
  const byId = Object.fromEntries(archived.tracks.map(track => [track.id, track]));
  assert.equal(archived.tracks.length, 30);
  for (const card of DINO_CARDS) {
    assert.equal(cardVoice(card.id), `media/dino/voice/${card.id}.mp3`);
    const file = join(voiceDir, `${card.id}.mp3`);
    const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
    assert.equal(digest, byId[card.id].sha256, card.id);
  }
});

test('legacy low quotas cannot truncate the fixed ten-by-three rule', () => {
  const normalized = normalizeDino({
    settings: { seconds: 45, questions: 5, dailyQuestions: 5, dailyStarts: 1 },
    usage: { day: '2026-12-05', questions: 5, starts: 1, completes: 0 },
    run: null, last: null, album: { counts: {}, companion: null, draws: {} },
    queues: { 2: null, 3: null },
  });
  assert.deepEqual(normalized.settings, normalizeSettings({ seconds: 45 }));
  assert.equal(normalized.settings.questions, DINO_QUESTIONS_PER_ROUND);
  assert.equal(normalized.settings.dailyStarts, DINO_DAILY_COMPLETE_ROUNDS);
  const room = allowance(normalized, at);
  assert.equal(room.completes, DINO_DAILY_COMPLETE_ROUNDS);
  assert.equal(startDino(normalized, 2, at, 'dino:legacy-quota', [0, 1, 2, 3, 4, 5]), null);
  assert.equal(normalized.run.settings.questions, DINO_QUESTIONS_PER_ROUND);
});

test('incomplete end and timeout show session score but never credit, draw, or consume a slot', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:incomplete', [0, 1, 2, 3, 4, 5, 6]);
  clearQuestion(game);
  assert.ok(game.dino.run.score > 0);
  assert.equal(finishDino(game, at + 500, 'ended', [0]), true);
  assert.equal(game.dino.last.draw, null);
  assert.equal(game.dino.last.reason, 'ended');
  assert.equal(game.dino.last.completed, 1);
  assert.equal(game.dino.last.credited, false);
  assert.ok(game.dino.last.score > 0);
  assert.equal(allowance(game.dino, at + 500).completes, 3);
  assert.equal(monthlyProgress(game.rewards, at + 500).earned, 0);

  startDino(game.dino, 2, at + 600, 'dino:timeout', [1, 2, 3, 4, 5, 6, 7]);
  clearQuestion(game);
  const deadline = game.dino.run.deadline;
  assert.equal(finishDino(game, deadline, 'time', [1]), true);
  assert.equal(game.dino.last.draw, null);
  assert.equal(game.dino.last.reason, 'time');
  assert.equal(game.dino.last.credited, false);
  assert.equal(allowance(game.dino, deadline).completes, 3);
  assert.equal(monthlyProgress(game.rewards, deadline).earned, 0);
});

test('skipping an unfinished question is rejected', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:no-skip', [0, 1, 2, 3, 4, 5]);
  assert.match(dinoAction(game, { id: 'dino:no-skip', number: 1, selected: '' }, { type: 'next' }, at), /自动进下一题/);
  assert.equal(game.dino.run.questions.length, 1);
});

test('the tenth completed question settles once, draws once, and blocks a fourth round', () => {
  const game = fresh();
  completeRound(game, 'dino:round-1', 2, at);
  assert.equal(allowance(game.dino, at).completes, 2);
  const firstDraw = game.dino.last.draw.id;

  // Replay the same settled run id cannot mint another card.
  game.dino.run = {
    id: 'dino:round-1', count: 2, settings: normalizeSettings(game.dino.settings),
    deadline: at + 60_000, questions: [], score: 0, base: 0, bonus: 0, feedback: null,
  };
  assert.equal(finishDino(game, at + 10, 'completed', [9]), false);
  assert.equal(game.dino.last.draw.id, firstDraw);
  assert.equal(game.dino.album.counts[firstDraw], 1);

  completeRound(game, 'dino:round-2', 3, at + 20_000, [70, 0, ...Array.from({ length: 200 }, (_, i) => i + 3)]);
  assert.ok(DINO_CARD_POOL.exclusive.includes(game.dino.last.draw.id)
    || DINO_CARD_POOL.shared.includes(game.dino.last.draw.id));
  completeRound(game, 'dino:round-3', 2, at + 40_000);
  assert.equal(allowance(game.dino, at + 40_000).completes, 0);
  assert.match(startDino(game.dino, 2, at + 41_000, 'dino:round-4', [0, 1, 2, 3, 4, 5]), /三局已经完成/);
});

test('Shanghai day rollover restores three complete slots', () => {
  const game = fresh();
  const late = Date.parse('2026-12-05T15:59:00Z');
  completeRound(game, 'dino:day-a', 2, late);
  completeRound(game, 'dino:day-b', 2, late + 1000);
  completeRound(game, 'dino:day-c', 2, late + 2000);
  assert.equal(allowance(game.dino, late + 2000).completes, 0);
  const nextDay = Date.parse('2026-12-05T16:00:00Z');
  assert.equal(allowance(game.dino, nextDay).completes, 3);
  assert.equal(startDino(game.dino, 2, nextDay, 'dino:day-next', [0, 1, 2, 3, 4, 5]), null);
});
