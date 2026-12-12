// Evidence: open-row started_at trusted-time mismatch on first-cell drafts.
// Writes outputs/STAR-SUDOKU-PARENT-1207/review-17c9e8b/sudoku-open-row-diff.log
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { roles, seedSynthetic } from '../private/seed.js';
import { openStore } from '../private/store.js';
import { shanghaiDate } from '../dist/games-common.js';
import { editCell, newRound, puzzleForRound } from '../dist/progress.js';

const outDir = new URL('../outputs/STAR-SUDOKU-PARENT-1207/review-17c9e8b/', import.meta.url);
const log = [];
const note = text => { log.push(text); console.log(text); };

const start = Date.parse('2026-12-07T02:00:00.000Z');
let now = start;
const store = openStore(':memory:', () => now, { accountSync: true });
await seedSynthetic(store, now, { accountSync: true });
const parent = store.auth(store.login(roles[0]).token, 'parent');
const [profile] = store.profiles(parent);
store.consent(parent, profile.id, { enabled: true });
const device = () => store.auth(store.accountSession(parent, profile.id).token, 'game');
const dev1 = device(), dev2 = device();

const boardA = newRound('easy', 0);
const boardB = newRound('easy6', 0);
const seeded = store.accountRead(dev1);
const withBoards = structuredClone(seeded.snapshot);
withBoards.rounds = { ...withBoards.rounds, easy: boardA, easy6: boardB };
store.accountWrite(dev1, { operation_id: 'diff-boards', revision: seeded.revision, snapshot: withBoards });
const base = store.accountRead(dev1);

const startA = store.start(dev1, { round_id: 'ui-' + boardA.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play' });
now += 1; // 1ms later — matches Peter's instrumented gap
const startB = store.start(dev2, { round_id: 'ui-' + boardB.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play' });
const trustedA = Date.parse(startA.started_at_utc);
const trustedB = Date.parse(startB.started_at_utc);
note(`trusted started_at A=${trustedA} B=${trustedB} gap=${trustedB - trustedA}ms`);

const open = (snap, level, board, startedAt) => {
  snap.level = level;
  snap.protection.rounds.push({
    game: 'sudoku', mode: 'practice', round_id: board.id, level,
    started_at: startedAt, started_shanghai_date: shanghaiDate(start), end_reason: null,
  });
};
const aOpen = structuredClone(base.snapshot);
const bOpen = structuredClone(base.snapshot);
// Draft carries client local time; saved row keeps reserved play-round time (+1ms here).
open(aOpen, 'easy', boardA, trustedA + 1);
open(bOpen, 'easy6', boardB, trustedB + 1);
store.accountWrite(dev1, { operation_id: 'diff-open-a', revision: base.revision, snapshot: aOpen });
store.accountWrite(dev2, { operation_id: 'diff-open-b', revision: base.revision, snapshot: bOpen });

const afterOpen = store.accountRead(dev1);
for (const [label, localOpen, boardId] of [
  ['A', aOpen, boardA.id],
  ['B', bOpen, boardB.id],
]) {
  const prev = afterOpen.snapshot.protection.rounds.find(row => row.round_id === boardId);
  const row = localOpen.protection.rounds.find(item => item.round_id === boardId);
  const keys = [...new Set([...Object.keys(prev), ...Object.keys(row)])];
  const diffs = keys.filter(key => JSON.stringify(prev[key]) !== JSON.stringify(row[key]))
    .map(key => ({ key, prev: prev[key], row: row[key], delta: key === 'started_at' ? row[key] - prev[key] : null }));
  note(`${label} prev/row diffs ${JSON.stringify(diffs)}`);
  assert.deepEqual(diffs.map(item => item.key), ['started_at'], `${label} only started_at may differ`);
  assert.equal(diffs[0].delta, 1, `${label} started_at delta must be 1ms`);
}

const fill = (openSnap, level, board, value) => {
  const snap = structuredClone(openSnap);
  const puzzle = puzzleForRound(level, board);
  const blank = puzzle.clues.findIndex(clue => !clue);
  editCell(snap.rounds[level], blank, value);
  snap.clockFloor = (snap.clockFloor ?? 0) + 1;
  return { snap, blank, value };
};
const aFill = fill(aOpen, 'easy', boardA, 7);
const bFill = fill(bOpen, 'easy6', boardB, 3);
const aWrite = store.accountWrite(dev1, {
  operation_id: 'diff-fill-a', revision: base.revision + 1, snapshot: aFill.snap,
});
const bWrite = store.accountWrite(dev2, {
  operation_id: 'diff-fill-b', revision: base.revision, snapshot: bFill.snap,
});
note(`fill A rev=${aWrite.revision} fill B rev=${bWrite.revision}`);

const merged = store.accountRead(dev1).snapshot;
const liveA = merged.rounds.easy?.id === boardA.id ? merged.rounds.easy
  : (merged.queuedRounds?.easy ?? []).find(board => board.id === boardA.id);
const liveB = merged.rounds.easy6?.id === boardB.id ? merged.rounds.easy6
  : (merged.queuedRounds?.easy6 ?? []).find(board => board.id === boardB.id);
note(`server cells A@${aFill.blank}=${liveA.values[aFill.blank]} B@${bFill.blank}=${liveB.values[bFill.blank]}`);
assert.equal(liveA.values[aFill.blank], 7);
assert.equal(liveB.values[bFill.blank], 3);
note('PASS open-row started_at trusted-time path; digits merge; other open fields still constrained');

await mkdir(outDir, { recursive: true });
await writeFile(new URL('sudoku-open-row-diff.log', outDir), log.join('\n') + '\n');
store.close();
