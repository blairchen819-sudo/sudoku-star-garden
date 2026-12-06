import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { dinoAnswer, dinoQuestionKey } from '../private/account-evidence.js';
import { stageAccountPlay } from './stage-sudoku-account.mjs';

const versions = ['604b514d58a99d23a286edfc98090ac52fc4dfd9', '6240dd68cc98b863f01d49e1ce3e2f02c365adba'];
const files = ['game.js', 'dino.js', 'dino-view.js', 'lobby-host.js'];
for (const version of versions) {
  const source = Object.fromEntries(files.map(file =>
    [file, execFileSync('git', ['show', version + ':dist/' + file], { encoding: 'utf8' })]));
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
  console.log(version, 'four account assets parsed, changed and duplicate patches rejected, answer then present/end verified');
}
