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

function clearOnce(game, rolls = [0, 1, 2, 3, 4, 5, 6, 7]) {
  const run = game.dino.run;
  const question = currentQuestion(run);
  const selected = answerIndexes(question.cards, run.count)[0];
  assert.ok(selected, 'expected a solvable selection');
  question.selected = selected;
  assert.equal(
    dinoAction(game, { id: run.id, number: run.questions.length, selected: selected.join(',') },
      { type: 'submit' }, at + run.questions.length * 10, rolls),
    null,
  );
}

function completeRound(game, id, count = 2, now = at, rolls) {
  const bag = rolls ? [...rolls] : Array.from({ length: 400 }, (_, index) => index * 3 + 1);
  assert.equal(startDino(game.dino, count, now, id, bag), null);
  for (let step = 0; step < DINO_QUESTIONS_PER_ROUND; step += 1) {
    if (!game.dino.run) break;
    clearOnce(game, bag);
    if (!game.dino.run) break;
    if (completedQuestionCount(game.dino.run) < DINO_QUESTIONS_PER_ROUND) {
      assert.equal(dinoAction(game, {
        id: game.dino.run.id,
        number: game.dino.run.questions.length,
        selected: '',
      }, { type: 'next' }, now + 1000 + step, bag), null);
    }
  }
  assert.equal(game.dino.run, null);
  assert.equal(game.dino.last.reason, 'completed');
  assert.ok(game.dino.last.draw?.id);
}

test('voice files exist for every card id and match the staging manifest when present', () => {
  assert.equal(DINO_CARDS.length, 30);
  const voiceDir = join(root, 'dist/media/dino/voice');
  for (const card of DINO_CARDS) {
    assert.equal(cardVoice(card.id), `media/dino/voice/${card.id}.mp3`);
    const file = join(voiceDir, `${card.id}.mp3`);
    const bytes = readFileSync(file);
    assert.ok(bytes.length > 1000, card.id);
  }
  const manifestPath = join(root, 'outputs/恐龙凑十-英文配音/卡片英文音频/manifest.json');
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const byId = Object.fromEntries(manifest.tracks.map(track => [track.id, track]));
    assert.equal(manifest.tracks.length, 30);
    for (const card of DINO_CARDS) {
      const digest = createHash('sha256').update(readFileSync(join(voiceDir, `${card.id}.mp3`))).digest('hex');
      assert.equal(digest, byId[card.id].sha256, card.id);
    }
    const approved = createHash('sha256')
      .update(readFileSync(join(root, 'outputs/恐龙凑十-英文配音/三角龙-英文配音-千问云合成.mp3')))
      .digest('hex');
    assert.equal(byId.triceratops.sha256, approved);
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    throw error;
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

test('incomplete end and timeout keep score but never draw or consume a complete slot', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:incomplete', [0, 1, 2, 3, 4, 5, 6]);
  clearOnce(game);
  assert.equal(finishDino(game, at + 500, 'ended', [0]), true);
  assert.equal(game.dino.last.draw, null);
  assert.equal(game.dino.last.reason, 'ended');
  assert.equal(game.dino.last.completed, 1);
  assert.equal(allowance(game.dino, at + 500).completes, 3);
  assert.ok(monthlyProgress(game.rewards, at + 500).earned > 0);

  startDino(game.dino, 2, at + 600, 'dino:timeout', [1, 2, 3, 4, 5, 6, 7]);
  const deadline = game.dino.run.deadline;
  clearOnce(game);
  assert.equal(finishDino(game, deadline, 'time', [1]), true);
  assert.equal(game.dino.last.draw, null);
  assert.equal(game.dino.last.reason, 'time');
  assert.equal(allowance(game.dino, deadline).completes, 3);
});

test('skipping an unfinished question is rejected', () => {
  const game = fresh();
  startDino(game.dino, 2, at, 'dino:no-skip', [0, 1, 2, 3, 4, 5]);
  assert.match(dinoAction(game, { id: 'dino:no-skip', number: 1, selected: '' }, { type: 'next' }, at), /还没凑出 10/);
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
