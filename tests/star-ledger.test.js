import assert from 'node:assert/strict';
import test from 'node:test';
import {
  missingStarScores, reconcileStarIntents, recordStarScore, registerStarIntent, restoreStarScores,
  STAR_LEDGER_KEY, starLedgerProjection, transactStarLedger, updateStarLedger,
} from '../dist/star-ledger.js';
import { combinedStarAlbum, starDrawForRound, STAR_CARD_IDS } from '../dist/star-album.js';
import { awardCompletion, newGame, newRound, puzzleForRound, readSave } from '../dist/progress.js';
import { recordCompletion } from '../dist/rewards.js';

const aries = 'constellation-ari';
const gemini = 'constellation-gem';
const card = { id: aries, first: true, count: 1 };
const noCard = { id: null, first: false, count: 0 };

// A serial store adapter exercises the transaction request and abort callbacks
// under node --test. The browser integrations exercise the real IndexedDB store.
function storage() {
  let state;
  let serial = Promise.resolve();
  const connection = {
    fail: false,
    transaction(storeName, mode) {
      assert.equal(storeName, 'writes');
      assert.equal(mode, 'readwrite');
      let request;
      let next;
      let aborted = false;
      const store = {
        get(key) {
          assert.equal(key, STAR_LEDGER_KEY);
          request = {};
          return request;
        },
        put(value, key) {
          assert.equal(key, STAR_LEDGER_KEY);
          next = structuredClone(value);
        },
      };
      const transaction = {
        objectStore(name) {
          assert.equal(name, storeName);
          return store;
        },
        abort() { aborted = true; },
      };
      serial = serial.then(() => {
        request.result = structuredClone(state);
        request.onsuccess();
        if (aborted || connection.fail) transaction.onabort();
        else {
          if (next) state = next;
          transaction.oncomplete();
        }
      });
      return transaction;
    },
  };
  return connection;
}

function settle(database, ids, makeDraw) {
  return transactStarLedger(database, previous => updateStarLedger(previous, ids, makeDraw));
}

test('simultaneous transactions reuse the first committed result and increment once', async () => {
  const database = storage();
  const [winner, retry, other] = await Promise.all([
    settle(database, ['round-a'], () => card),
    settle(database, ['round-a'], () => assert.fail('duplicate already has a result')),
    settle(database, ['round-b'], () => noCard),
  ]);
  assert.deepEqual(retry.ledger, winner.ledger);
  assert.deepEqual(retry.ledger.draws['round-a'], { ...card, rule: 'v2' });
  assert.equal(retry.applied.size, 0);
  assert.deepEqual(other.ledger.draws['round-b'], { ...noCard, rule: 'v2' });
  assert.deepEqual(other.ledger.counts, { [aries]: 1 });
  assert.deepEqual(starLedgerProjection(other.ledger).last, { ...card, roundId: 'round-a' });
});

test('failed or unavailable transactions do not turn pending into a card', async () => {
  assert.equal(await settle(null, ['round-a'], () => assert.fail('database unavailable')), null);
  const database = storage();
  assert.deepEqual(starLedgerProjection((await settle(database, ['round-a'], null)).ledger), { pending: ['round-a'] });
  database.fail = true;
  assert.equal(await settle(database, [], () => card), null);
  database.fail = false;
  const staged = await settle(database, [], null);
  assert.deepEqual(staged.ledger.pending, ['round-a']);
  assert.deepEqual(staged.ledger.draws, {});
  const retry = await settle(database, [], () => card);
  assert.deepEqual(retry.ledger.draws['round-a'], { ...card, rule: 'v2' });
  assert.deepEqual(retry.ledger.pending, []);
});

test('merge retains the original twelve counts and hides only overlapping v18 draws', async () => {
  const database = storage();
  const { ledger } = await settle(database, ['stale-gemini', 'stale-aries'], id =>
    id === 'stale-gemini' ? noCard : card);
  const before = Object.fromEntries(STAR_CARD_IDS.slice(0, 12).map((id, index) => [id, index + 1]));
  const oldDraw = { id: gemini, first: false, count: before[gemini] + 1 };
  const oldAriesDuplicate = 'constellation-aql';
  const game = {
    constellations: {
      counts: { ...before, [gemini]: before[gemini] + 1, [oldAriesDuplicate]: before[oldAriesDuplicate] + 1 },
      draws: { 'history-gemini': { ...oldDraw, count: before[gemini] }, 'stale-gemini': oldDraw,
        'stale-aries': { id: oldAriesDuplicate, first: false, count: before[oldAriesDuplicate] + 1 } },
    },
    constellationsV2: starLedgerProjection(ledger),
  };
  const snapshot = structuredClone(game);
  assert.deepEqual(combinedStarAlbum(game).counts, { ...before, [aries]: 1 });
  assert.equal(starDrawForRound(game, 'history-gemini').id, gemini);
  assert.deepEqual(starDrawForRound(game, 'stale-gemini'), { id: null });
  assert.equal(starDrawForRound(game, 'stale-aries').id, aries);
  assert.deepEqual(game, snapshot);
});

test('recovering an intent requires a saved award and gives corroborated v18 draws priority', async () => {
  const database = storage();
  const won = { roundId: 'won', level: 'warmup', points: 10, at: 123 };
  const unsaved = { ...won, roundId: 'unsaved' };
  await transactStarLedger(database, prior => registerStarIntent(prior, won));
  const { ledger } = await transactStarLedger(database, prior => registerStarIntent(prior, unsaved));
  assert.deepEqual(ledger.intents, { won, unsaved });
  assert.deepEqual(ledger.pending, []);
  const archived = reconcileStarIntents(ledger, id => id === 'won', () => true);
  assert.deepEqual(archived.pending, ['won']);
  assert.deepEqual(archived.intents, {});
  const legacy = { id: gemini, first: true, count: 1, rule: 'legacy' };
  const resolved = updateStarLedger(archived, [], () => legacy);
  assert.deepEqual(resolved.ledger.counts, {});
  assert.deepEqual(resolved.ledger.draws, { won: legacy });
  assert.deepEqual(combinedStarAlbum({ constellationsV2: starLedgerProjection(resolved.ledger) }).counts, { [gemini]: 1 });
});

test('score receipts keep eligibility after the local score is overwritten', async () => {
  const database = storage();
  const { ledger } = await transactStarLedger(database, previous => {
    const accepted = registerStarIntent(previous, { roundId: 'scored' }).ledger;
    const rejected = registerStarIntent(accepted, { roundId: 'unsaved' }).ledger;
    return recordStarScore(rejected, { roundId: 'scored', scoreAfter: 10, at: 1 });
  });
  const reconciled = reconcileStarIntents(ledger, () => false, () => true);
  assert.deepEqual(reconciled.pending, ['scored']);
  assert.deepEqual(reconciled.receipts, {});
  assert.deepEqual(reconciled.intents, {});
  assert.deepEqual(ledger.receipts.scored, { roundId: 'scored', scoreAfter: 10, at: 1 });
});

test('a durable score receipt restores only its completion, including hard-win credit and a queued copy', async () => {
  const initial = newGame();
  const level = 'hard';
  const round = initial.rounds[level] = newRound(level);
  const roundId = round.id;
  const at = 1700000000000;
  const played = structuredClone(initial);
  played.rounds[level].values = [...puzzleForRound(level, round).solution];
  assert.ok(awardCompletion(played, level, played.rounds[level].values, at));
  const receipt = { roundId, level, award: played.score, hardWins: 1, scoreAfter: played.score,
    at, identity: 'same-save', round: played.rounds[level] };
  const database = storage();
  const scored = await transactStarLedger(database, prior => recordStarScore(prior, receipt));
  const pending = reconcileStarIntents(scored.ledger, () => false, () => true);
  const { ledger } = updateStarLedger(pending, [], () => noCard);
  assert.deepEqual(ledger.receipts, {});
  assert.deepEqual(ledger.scoreReceipts[roundId], receipt);
  const untouched = structuredClone(initial);
  assert.deepEqual(missingStarScores(ledger, untouched, 'new-save'), []);
  recordCompletion(untouched.rewards, roundId, receipt.award, at);
  assert.deepEqual(missingStarScores(ledger, untouched, 'same-save'), []);

  const queued = structuredClone(initial);
  const newer = queued.rounds[level] = newRound(level, 1);
  newer.marks[newer.values.indexOf(0)] = 3;
  queued.queuedRounds[level] = [round, newRound(level, 2)];
  for (const family of [initial, queued]) {
    restoreStarScores(family, missingStarScores(ledger, family, 'same-save'));
    assert.deepEqual(missingStarScores(ledger, family, 'same-save'), []);
    assert.equal(family.score, receipt.award);
    assert.equal(family.wins, 1);
    assert.equal(family.hardWins, 1);
    assert.deepEqual(family.completed, [roundId]);
    assert.deepEqual(family.rewards, played.rewards);
    assert.doesNotThrow(() => readSave(JSON.stringify(family)));
  }
  assert.deepEqual(initial.rounds[level], receipt.round);
  assert.deepEqual(queued.rounds[level], newer);
  assert.deepEqual(queued.queuedRounds[level], [newRound(level, 2)]);
});

test('an old verified witness restores exactly one card and yields to a v2 ruling', () => {
  const old = { id: gemini, first: true, count: 1, at: 1 };
  const witnesses = { old };
  const overwritten = combinedStarAlbum({}, witnesses);
  assert.deepEqual(overwritten.counts, { [gemini]: 1 });
  assert.deepEqual(overwritten.last, { ...old, roundId: 'old' });
  const saved = { constellations: { counts: { [gemini]: 1 }, draws: { old } } };
  assert.deepEqual(combinedStarAlbum(saved, witnesses).counts, { [gemini]: 1 });
  saved.constellationsV2 = { draws: { old: { id: null } } };
  assert.deepEqual(combinedStarAlbum(saved, witnesses).counts, {});
  assert.equal(combinedStarAlbum(saved, witnesses).last, null);
  saved.constellationsV2.draws.old = card;
  assert.deepEqual(combinedStarAlbum(saved, witnesses).counts, { [aries]: 1 });
});

test('confirmed scoring times sort ahead of untimed history and break ties by round ID', () => {
  const before = { draws: {}, counts: {}, last: null, pending: [], intents: {
    'a-intent': { at: 200 },
  }, receipts: {
    'z-receipt': { at: 200 },
  } };
  const pending = reconcileStarIntents(before, () => true, () => false);
  const { ledger } = updateStarLedger(pending, ['zz-untimed'], id =>
    id === 'z-receipt' ? card : { ...card, id: gemini });
  const projection = starLedgerProjection(ledger);
  assert.equal(projection.draws['z-receipt'].at, 200);
  assert.equal(projection.draws['a-intent'].at, 200);
  assert.equal(projection.draws['zz-untimed'].at, undefined);
  assert.deepEqual(ledger.pendingTimes, {});
  const draw = combinedStarAlbum({ constellationsV2: projection }, { older: { ...card, at: 100 } }).last;
  assert.equal(draw.roundId, 'z-receipt');
  assert.equal(draw.at, 200);
});
