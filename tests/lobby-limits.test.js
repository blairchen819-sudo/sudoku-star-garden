import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDraw } from '../dist/dino-album.js';
import { startDino } from '../dist/dino.js';
import { GAME_NAMES, gameSetting, pinDigest, readFamily, remainingStarts, reserveStart } from '../dist/family.js';
import { editCell, newRound } from '../dist/progress.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';

const beforeMidnight = Date.parse('2026-12-05T15:59:59.999Z');
const midnight = beforeMidnight + 1;

test('daily protection is shared across mode and difficulty, keeps original day and is idempotent', () => {
  const family = readFamily(null, true);
  for (const game of Object.keys(GAME_NAMES)) {
    const observed = reserveStart(family, game, 'observation', beforeMidnight, game + ':o', { difficulty: 'low' });
    assert.ok(observed);
    observed.end_reason = 'manual_exit';
    const onePlay = game === 'egg-delivery' || game === 'insect-light';
    assert.equal(remainingStarts(family, game, beforeMidnight, 'practice'), onePlay ? 1 : 2);
    assert.equal(reserveStart(family, game, 'observation', beforeMidnight, game + ':other'), null);
    reserveStart(family, game, 'practice', beforeMidnight, game + ':1', { difficulty: 'high' });
    if (onePlay) {
      assert.equal(remainingStarts(family, game, beforeMidnight, 'practice'), 0);
      assert.equal(reserveStart(family, game, 'practice', beforeMidnight, game + ':2'), null);
    } else {
      assert.equal(remainingStarts(family, game, beforeMidnight), 1);
      reserveStart(family, game, 'practice', beforeMidnight, game + ':2');
    }
    assert.equal(reserveStart(family, game, 'practice', beforeMidnight, game + ':3'), null);
    assert.equal(reserveStart(family, game, 'observation', midnight, game + ':o'), observed);
    assert.equal(observed.started_shanghai_date, '2026-12-05');
    assert.equal(remainingStarts(family, game, midnight, 'practice'),
      game === 'egg-delivery' || game === 'insect-light' ? 1 : 3);
  }
  family.protection.settings['insect-light'] = { dailyLimit: 1, paused: false };
  reserveStart(family, 'insect-light', 'observation', midnight, 'insect:strict-obs');
  assert.equal(remainingStarts(family, 'insect-light', midnight, 'practice'), 0);
  family.protection.settings['dino-ten'] = { dailyLimit: 2, paused: true };
  assert.equal(remainingStarts(family, 'dino-ten', midnight), 0);
  assert.equal(remainingStarts(family, 'sudoku', midnight), 3);
  assert.equal(gameSetting(readFamily(JSON.stringify(family), false), 'dino-ten').paused, true);
});

test('v6 migration keeps exact rewards, PIN, active progress, queued puzzle, dino queue and cards', async () => {
  const old = readFamily(null, true);
  delete old.protection;
  old.rounds.warmup = newRound('warmup', 1);
  editCell(old.rounds.warmup, old.rounds.warmup.values.indexOf(0), 0, 3);
  old.queuedRounds.warmup = [newRound('warmup', 2)];
  editCell(old.queuedRounds.warmup[0], old.queuedRounds.warmup[0].values.indexOf(0), 0, 6);
  const salt = '11'.repeat(16);
  const digest = await pinDigest('911246', salt);
  old.parent = { pin: { salt, digest }, failures: 2, retryAt: 7, attempt: 'previous' };
  setGift(old.rewards, null, '合成旧礼物', 250);
  recordCompletion(old.rewards, 'dino:historical', 900, beforeMidnight, 'dino');
  const offer = redemptionOffer(monthlyProgress(old.rewards, beforeMidnight), old.rewards.gifts[0]);
  assert.equal(redeemGift(old.rewards, offer, beforeMidnight, 'redeem:historical'), null);
  old.dino.album = applyDraw(old.dino.album, 'historical', 2, [0]).album;
  old.dino.settings.seconds = 105;
  startDino(old.dino, 3, beforeMidnight, 'dino:existing', Array.from({ length: 120 }, (_, i) => i));
  const migrated = readFamily(JSON.stringify(old), false);
  for (const field of ['parent', 'rounds', 'queuedRounds', 'rewards', 'dino']) {
    assert.deepEqual(migrated[field], old[field]);
  }
  assert.equal(monthlyProgress(migrated.rewards, beforeMidnight).available, 650);
  assert.equal(migrated.protection.rounds.filter(row => row.game === 'sudoku' && row.migrated).length, 2);
  assert.equal(remainingStarts(migrated, 'dino-ten', beforeMidnight), 2);
  assert.equal(remainingStarts(migrated, 'dino-ten', midnight), 3);
  assert.equal(migrated.protection.rounds.find(row => row.game === 'dino-ten').round_id, 'dino:existing');
  assert.deepEqual(readFamily(JSON.stringify(migrated), false), migrated);
});
