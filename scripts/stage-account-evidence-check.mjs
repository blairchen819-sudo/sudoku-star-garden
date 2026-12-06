import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { dinoAnswer, dinoQuestionKey } from '../private/account-evidence.js';
import { stageAccountPlay } from './stage-sudoku-account.mjs';

// The candidate is the working tree's dist/, with two combinations per Dino question.
const versions = ['604b514d58a99d23a286edfc98090ac52fc4dfd9', '6240dd68cc98b863f01d49e1ce3e2f02c365adba',
  'f2e578f3247036ff0ab99d8dc33479204049d958', 'candidate'];
const files = ['game.js', 'dino.js', 'dino-view.js', 'lobby-host.js'];
for (const version of versions) {
  const source = Object.fromEntries(files.map(file =>
    [file, version === 'candidate' ? readFileSync(new URL('../dist/' + file, import.meta.url), 'utf8')
      : execFileSync('git', ['show', version + ':dist/' + file], { encoding: 'utf8' })]));
  const staged = Object.fromEntries(files.map(file => [file, stageAccountPlay(file, source[file])]));
  for (const file of files) {
    assert.notEqual(staged[file], source[file]);
    execFileSync(process.execPath, ['--input-type=module', '--check'], { input: staged[file] });
  }
  assert.throws(() => stageAccountPlay('dino.js', source['dino.js'].replace('active_ms:', 'changed_match:')),
    /Review the account patch against dino.js/);
  assert.throws(() => stageAccountPlay('game.js', source['game.js'] + '\nfunction allowSudoku(round) {}'),
    /Review the account patch against game.js/);

  // The v14 UI advances with Next. Also exercise the same-commit transition
  // so a future auto-deal cannot drop the committed answer in the bridge.
  const start = staged['game.js'].indexOf('let dinoPresented;');
  const end = staged['game.js'].indexOf('const importedDino', start);
  assert.ok(start >= 0 && end > start);
  const emitted = [];
  const trace = runInNewContext(staged['game.js'].slice(start, end) + '\ntracePrivateDino', {
    privateGame: { emit: (_, event) => emitted.push(event) },
    dinoObservationPlan: () => null,
    dinoQuestionKey,
  });
  const first = { puzzleId: 'old-question', cards: [2, 9, 8, 1], answers: ['2+8'] };
  const next = { puzzleId: 'next-question', cards: [4, 6, 5, 3], answers: [] };
  const prior = { id: 'synthetic-dino', count: 2, questions: [first] };
  const submission = { id: prior.id, ms: 320, answer: dinoAnswer(prior, first, [8, 2], false, true) };
  trace({ run: prior }, { run: { ...prior, questions: [first, next] } }, submission);
  assert.deepEqual(emitted.map(row => [row.event_type, row.item_id]), [['answer', first.puzzleId], ['present', next.puzzleId]]);
  assert.deepEqual(emitted[0].details.combination, [2, 8]);
  assert.equal(emitted[0].details.independent_combinations, 1);
  assert.equal(emitted[0].feedback.status, 'shown');
  assert.equal(emitted[0].active_ms, 320);
  emitted.length = 0;
  trace({ run: prior }, { run: null, last: { reason: 'completed' } }, submission);
  assert.deepEqual(emitted.map(row => row.event_type), ['answer', 'end']);
  assert.equal(emitted[1].end_reason, 'completed');
  if (version === 'candidate') {
    // The first combination keeps the question open; the second deals the next one in the same write.
    const opening = { puzzleId: 'two-question', cards: [2, 9, 8, 1, 3, 7], answers: [] };
    const run = { id: 'synthetic-two', count: 2, questions: [opening] };
    const firstPick = { ...opening, answers: ['2+8'] };
    const middle = { ...run, questions: [firstPick] };
    emitted.length = 0;
    trace({ run }, { run: middle }, { id: run.id, answer: dinoAnswer(run, firstPick, [2, 8], false, true) });
    assert.deepEqual(emitted.map(row => row.event_type), ['answer']);
    assert.equal(emitted[0].details.independent_combinations, 1);
    const secondPick = { ...opening, answers: ['2+8', '3+7'] };
    const following = { puzzleId: 'two-next', cards: [4, 6, 5, 5], answers: [] };
    emitted.length = 0;
    trace({ run: middle }, { run: { ...run, questions: [secondPick, following] } },
      { id: run.id, answer: dinoAnswer(middle, secondPick, [7, 3], false, true) });
    assert.deepEqual(emitted.map(row => [row.event_type, row.item_id, row.presentation_order]),
      [['answer', 'two-question', 1], ['present', 'two-next', 2]]);
    assert.equal(emitted[0].details.independent_combinations, 2);
  }
  console.log(version, 'four account assets parsed, changed and duplicate patches rejected, answer then present/end verified');
}
