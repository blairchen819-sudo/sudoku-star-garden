import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sudokuEvidence, sudokuObservationCompletion } from '../private/account-evidence.js';

function evidenceFixture(t) {
  const globals = {
    window: new EventTarget(),
    document: Object.assign(new EventTarget(), { hasFocus: () => false, body: {} }),
    MutationObserver: class { observe() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const emitted = [];
  const game = {
    emit: (id, event) => {
      emitted.push({ id, ...event });
      return 'event-' + emitted.length;
    },
    canResume: () => true,
  };
  return { emitted, open: () => sudokuEvidence(game, () => false) };
}

for (const [name, first, checked, independent] of [
  ['known check', true, true, false],
  ['known start without a check', true, false, true],
  ['resumed without known start or check', false, false, undefined],
]) {
  test('ordinary sudoku completion records independence for ' + name, t => {
    const { emitted, open } = evidenceFixture(t);
    const trace = open();
    const round = { id: 'warmup:1', values: [2], undo: [{ value: 0, marks: 0 }] };
    trace.move(round, 'edit', [0], { first });
    if (checked) trace.check(round, false);
    trace.end(round, 'completed');

    const end = emitted.at(-1);
    assert.equal(end.event_type, 'end');
    assert.equal(end.end_reason, 'completed');
    assert.deepEqual(end.details, {
      board: 'warmup-1', ...(independent !== undefined && { independent }),
    });
    assert.deepEqual(emitted.slice(1, -1).map(row => row.feedback),
      checked ? [{ status: 'shown', timing: 'after', type: 'correctness' }] : []);
  });
}

for (const [originalType, revisionType, digit, previous] of [
  ['note_add', 'note_remove', 2, { value: 0, marks: 2 }],
  ['edit', 'edit', 3, { value: 2, marks: 0 }],
]) {
  test(revisionType + ' after reopening records a missing reference', t => {
    const { emitted, open } = evidenceFixture(t);
    const round = { id: 'warmup:1', values: [previous.value], undo: [{ value: 0, marks: 0 }] };
    open().move(round, originalType, [0], { digit: 2, first: true });
    round.undo.push(previous);
    if (revisionType === 'edit') round.values[0] = digit;
    open().move(round, revisionType, [0], { digit });

    assert.equal(emitted[0].event_type, originalType);
    assert.equal(emitted[1].event_type, revisionType);
    assert.equal(emitted[1].outcome, 'missing');
    assert.deepEqual(emitted[1].details, { cell: 0, digit });
  });
}

test('sudoku observation completion records no check feedback', () => {
  const values = [1, 2, 3, 4];
  const observed = sudokuObservationCompletion(values, 'board-id', true, 120);
  assert.deepEqual(observed, {
    outcome: 'correct', response: { values },
    details: { board: 'board-id', independent: true },
    feedback: { status: 'none' }, active_ms: 120,
  });
  const resumed = sudokuObservationCompletion(values, 'board-id', false, undefined);
  assert.deepEqual(resumed, {
    outcome: 'correct', response: { values },
    details: { board: 'board-id' }, feedback: { status: 'none' },
  });
});
