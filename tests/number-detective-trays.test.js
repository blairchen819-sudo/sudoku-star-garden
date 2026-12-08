import assert from 'node:assert/strict';
import test from 'node:test';
import { readFamily, remainingStarts, reserveStart } from '../dist/family.js';
import {
  TRAY_LEVELS, TRAY_MAX_POINTS, TRAY_MIN_ATTEMPT_MS, createTrayDetective, expiredTrayAttempts, isTrayPlan, planDetective,
  planTrays, recomputeTrays, trayLayout, trayPuzzle, validTraySnapshot,
} from '../dist/number-detective.js';
import { trayCreditable } from '../dist/lobby-host.js';

const at = Date.parse('2026-12-07T04:00:00.000Z');

function seeded(seed = 7) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const winner = counts => counts[0] > counts[1] ? 0 : 1;

function attempt(level, { wrong = false, guess = null } = {}) {
  const { min, minGap } = TRAY_LEVELS[level - 1];
  const counts = [min, min + minGap];
  return { level, counts, choice: wrong ? 0 : 1, guess: guess === 'exact' ? [...counts] : guess };
}

test('tray levels follow the confirmed table and puzzles stay inside each level', () => {
  assert.equal(TRAY_LEVELS.length, 10);
  assert.equal(TRAY_MAX_POINTS, 20);
  assert.deepEqual(TRAY_LEVELS.map(level => level.watchMs), [6000, 5500, 5000, 4500, 4000, 3600, 3200, 2900, 2600, 2300]);
  const random = seeded();
  for (let level = 1; level <= 10; level++) {
    const rule = TRAY_LEVELS[level - 1];
    let previous = null;
    for (let round = 0; round < 40; round++) {
      const puzzle = trayPuzzle(level, previous, random);
      const [left, right] = puzzle.counts;
      const gap = Math.abs(left - right);
      assert.ok(left >= rule.min && left <= rule.max && right >= rule.min && right <= rule.max);
      assert.ok(gap >= rule.minGap && gap <= rule.maxGap);
      assert.deepEqual(puzzle.shapes.map(tray => tray.length), puzzle.counts);
      if (previous) assert.notEqual([...puzzle.counts].sort().join(), [...previous].sort().join());
      previous = puzzle.counts;
    }
  }
  const layout = trayLayout(20, random);
  assert.equal(new Set(layout.map(shape => `${Math.round((shape.x - 10) / 20)}:${Math.round((shape.y - 12.5) / 25)}`)).size, 20);
});

test('points are recomputed only from valid attempts', () => {
  const perfect = Array.from({ length: 10 }, (_, index) => attempt(index + 1, { guess: 'exact' }));
  assert.deepEqual(recomputeTrays(perfect), {
    valid: true, points: 20, base: 10, bonus: 10, level: 10, completed: true,
    minDurationMs: 10 * TRAY_MIN_ATTEMPT_MS,
  });
  const mixed = [attempt(1, { wrong: true }), attempt(1), attempt(2, { guess: [1, 1] }), attempt(3, { guess: 'exact' })];
  assert.deepEqual({ ...recomputeTrays(mixed), minDurationMs: undefined },
    { valid: true, points: 4, base: 3, bonus: 1, level: 4, completed: false, minDurationMs: undefined });
  const invalid = {
    wrongWithGuess: [{ ...attempt(1, { wrong: true }), guess: [2, 4] }],
    skipsLevel: [attempt(2)],
    outOfRange: [{ ...attempt(1), counts: [2, 7] }],
    gapTooSmall: [{ ...attempt(1), counts: [3, 4], choice: 1 }],
    extraKey: [{ ...attempt(1), points: 2 }],
    pastTen: [...perfect, attempt(10)],
    notArray: { length: 1 },
  };
  for (const [name, attempts] of Object.entries(invalid)) assert.equal(recomputeTrays(attempts).valid, false, name);
});

test('a played round: wrong retry, skip, half and full counts, double taps and completion', () => {
  const events = [];
  let finished = null;
  const game = createTrayDetective(planTrays(), {
    roundId: 'tray-play', now: () => at, random: seeded(11),
    onEvent: event => events.push(event), onFinish: summary => { finished = summary; },
  });
  assert.equal(game.phase, 'ready');
  const first = game.startWatch();
  assert.equal(game.startWatch(), null, 'a second start tap is ignored');
  assert.equal(first.watch_ms, 6000);
  assert.equal(game.choose(0), null, 'choosing is closed while the trays are open');
  assert.equal(game.cover(), true);
  const wrong = 1 - winner(first.counts);
  assert.equal(game.choose(wrong), false);
  assert.equal(game.choose(1 - wrong), null, 'a double tap after answering is ignored');
  assert.equal(game.points, 0);
  assert.equal(game.next(), true);
  assert.equal(game.level, 1, 'a wrong comparison retries the same level');

  for (let level = 1; level <= 10; level++) {
    const puzzle = game.startWatch();
    assert.equal(puzzle.level, level);
    game.cover();
    assert.equal(game.choose(winner(puzzle.counts)), true);
    assert.equal(game.choose(winner(puzzle.counts)), null);
    if (level === 1) {
      assert.equal(game.skipBonus(), true);
    } else {
      game.beginNumbers();
      assert.equal(game.submitNumbers(), null, 'both counts are needed');
      const [left, right] = puzzle.counts;
      game.setGuess(left);
      game.setGuess(level === 2 ? right + 1 : right);
      assert.equal(game.submitNumbers(), level === 2 ? 1 : 2);
      assert.equal(game.submitNumbers(), null, 'a double submit is ignored');
    }
    game.next();
  }
  assert.equal(game.ended, true);
  assert.equal(finished.end_reason, 'completed');
  assert.equal(finished.points, 18);
  assert.equal(finished.base, 10);
  assert.equal(finished.bonus, 8);
  assert.deepEqual(recomputeTrays(finished.attempts).points, 18);
  const presented = events.filter(event => event.event_type === 'item_presented');
  assert.equal(presented.length, 11);
  assert.ok(presented.every(event => event.question_type === 'tray_compare' && event.hint === 'not_applicable'));
  assert.equal(events.filter(event => event.question_type === 'tray_count' && event.event_type === 'answer').length, 9);
  assert.equal(events.at(-1).event_type, 'round_end');
});

test('a reload while looking resumes covered, and ending early keeps the open comparison point', () => {
  const plan = planTrays();
  const game = createTrayDetective(plan, { roundId: 'tray-reload', now: () => at, random: seeded(3) });
  const puzzle = game.startWatch();
  const saved = game.snapshot();
  assert.equal(saved.phase, 'watch');
  assert.equal(validTraySnapshot(saved), true);
  const resumed = createTrayDetective(plan, { roundId: 'tray-reload', now: () => at, snapshot: saved });
  assert.equal(resumed.phase, 'compare', 'a reload does not reopen the trays');
  assert.equal(resumed.choose(winner(puzzle.counts)), true);
  assert.equal(validTraySnapshot(resumed.snapshot()), true);
  let summary = null;
  const restored = createTrayDetective(plan, {
    roundId: 'tray-reload', now: () => at, snapshot: resumed.snapshot(), onFinish: value => { summary = value; },
  });
  assert.equal(restored.phase, 'offer');
  assert.equal(restored.points, 1);
  restored.interrupt('manual_exit');
  assert.equal(summary.points, 1);
  assert.equal(summary.end_reason, 'manual_exit');
  assert.equal(recomputeTrays(summary.attempts).points, 1);

  const tampered = { ...resumed.snapshot(), choice: 1 - winner(puzzle.counts) };
  assert.equal(validTraySnapshot(tampered), false);
  assert.equal(validTraySnapshot({ ...saved, current: { ...saved.current, watch_ms: 60000 } }), false);

  // A saved reveal must describe the attempt it shows.
  const revealing = createTrayDetective(plan, { roundId: 'tray-reveal', now: () => at, snapshot: resumed.snapshot() });
  revealing.beginNumbers();
  revealing.setGuess(puzzle.counts[0]);
  revealing.setGuess(puzzle.counts[1] + 1);
  revealing.submitNumbers();
  const reveal = revealing.snapshot();
  assert.equal(validTraySnapshot(reveal), true);
  assert.equal(validTraySnapshot({ ...reveal, feedback: null }), false);
  assert.equal(validTraySnapshot({ ...reveal, feedback: { ...reveal.feedback, exact: 2 } }), false);

  // A round past its deadline keeps its attempts and the open comparison.
  const round = { trays: { ...plan, attempts: [] }, snapshot: resumed.snapshot() };
  assert.equal(recomputeTrays(expiredTrayAttempts(round)).points, 1);
  assert.deepEqual(expiredTrayAttempts({ trays: round.trays, snapshot: { ...tampered } }), []);
  assert.deepEqual(expiredTrayAttempts({ trays: { ...plan, attempts: reveal.attempts }, snapshot: null }), reveal.attempts);

  // The family server would refuse these points, so the host ends such rounds at 0.
  const deadline = at + 86_400_000;
  assert.equal(trayCreditable({ deadline }, deadline + 7 * 86_400_000, true), true);
  assert.equal(trayCreditable({ deadline }, deadline + 8 * 86_400_000, true), false);
  assert.equal(trayCreditable({ deadline, imported_play: true }, deadline, true), false);
  assert.equal(trayCreditable({ deadline, imported_play: true }, deadline + 9 * 86_400_000, false), true, 'the public save keeps them');
});

test('normal play opens at most three rounds a Beijing day, shared with observation and parent limits', () => {
  const family = readFamily(null, true);
  const game = 'number-detective';
  family.protection.settings[game] = { dailyLimit: 10, paused: false };
  for (let index = 0; index < 3; index++) {
    assert.ok(reserveStart(family, game, 'practice', at, `nd:${index}`, { plan: planTrays() }));
  }
  assert.equal(remainingStarts(family, game, at, 'practice'), 0);
  assert.equal(reserveStart(family, game, 'practice', at, 'nd:4'), null);
  assert.equal(remainingStarts(family, game, at, 'observation'), 1, 'observation keeps its own allowance');
  assert.ok(reserveStart(family, game, 'practice', at, 'nd:1'), 'continuing a booked round does not book again');
  const nextDay = at + 86_400_000;
  assert.equal(remainingStarts(family, game, nextDay, 'practice'), 3);
  family.protection.settings[game] = { dailyLimit: 2, paused: false };
  assert.equal(remainingStarts(family, game, nextDay, 'practice'), 2);
  family.protection.settings[game] = { dailyLimit: 3, paused: true };
  assert.equal(remainingStarts(family, game, nextDay, 'practice'), 0);
  assert.equal(isTrayPlan(planTrays()), true);
  assert.equal(isTrayPlan(planDetective({ mode: 'observation', difficulty: 'low' })), false);
});
