import assert from 'node:assert/strict';
import { once } from 'node:events';
import { privateApi } from '../private/client.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { privateServer } from '../private/server.js';
import { openStore } from '../private/store.js';

// Synthetic private store only: first-edit start, queued taps, late replies and clear events.
const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.env.BOARD_UX_BROWSER || 'webkit';
const day = '2026-12-05';
const now = Date.parse(day + 'T04:00:00Z');
const store = openStore(':memory:', () => now);
seedSynthetic(store, now);
const server = privateServer(store).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const api = privateApi({ base });
const parent = privateApi({ base, token: (await api('/login', 'POST', roles[0])).token });
const profile = '/profiles/' + (await parent('/profiles'))[0].id;
const browser = await playwright[engine].launch({ headless: true });
const errors = [];

try {
  // Route interception needs requests outside the private offline worker.
  const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true, serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install({ time: new Date(now) });
  const byId = id => page.locator('#' + id);
  const button = name => page.getByRole('button', { name, exact: true });
  const flush = () => page.waitForFunction(() =>
    document.querySelector('#private-status')?.textContent.includes('流水已同步') &&
    !Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:')));
  const save = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem(globalThis.syntheticGame.savePrefix + 'sudoku-star-garden-v6')));
  const sudokuRows = async () => (await save()).protection.rounds.filter(row => row.game === 'sudoku');
  const events = async () => (await parent(profile + '/events?from=' + day + '&to=' + day)).events
    .filter(row => row.game === 'sudoku');
  const puzzle = () => page.evaluate(async () => {
    const { loadLibrary } = await import('/play/library.js');
    const { puzzleForRound } = await import('/play/progress.js');
    const state = JSON.parse(localStorage.getItem(globalThis.syntheticGame.savePrefix + 'sudoku-star-garden-v6'));
    await loadLibrary(state.level);
    const round = state.rounds[state.level];
    return { level: state.level, id: round.id, ...puzzleForRound(state.level, round) };
  });
  let release;
  let held = 0;
  await context.route('**/api/game/rounds', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    held++;
    await new Promise(resolve => { release = resolve; });
    await route.continue();
  });
  const waitHeld = async count => {
    for (let tries = 0; held < count; tries++) {
      assert.ok(tries < 200, 'start request reached the server');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const releaseStart = async count => {
    await waitHeld(count);
    release();
  };

  await page.goto(base);
  await page.locator('[name=username]').fill(roles[0].username);
  await page.locator('[name=password]').fill(roles[0].password);
  await button('登录').click();
  await byId('profile').waitFor();
  await button('同意采集').click();
  await button('发游戏会话并进入大厅').click();
  await flush();
  await page.locator('#lobby a[href="#sudoku"]').click();
  await page.locator('#board[data-puzzle-id]:visible').waitFor();
  assert.equal(await page.locator('#sudoku-start').count(), 0);
  assert.equal(await byId('sudoku-blocked').isVisible(), false);
  assert.equal((await sudokuRows()).length, 0);

  // Taps made while the server start is pending all land on their own cells.
  const first = await puzzle();
  const blanks = first.clues.flatMap((clue, index) => clue ? [] : [index]);
  await page.locator(`#board [data-index="${blanks[0]}"]`).tap();
  await page.locator('#keypad button').getByText(String(first.solution[blanks[0]]), { exact: true }).tap();
  await page.locator(`#board [data-index="${blanks[1]}"]`).tap();
  await page.locator('#keypad button').getByText(String(first.solution[blanks[1]]), { exact: true }).tap();
  await releaseStart(1);
  await page.waitForFunction(({ prefix, a, b }) => {
    const round = JSON.parse(localStorage.getItem(globalThis.syntheticGame.savePrefix + prefix)).rounds.warmup;
    return round.values[a.index] === a.value && round.values[b.index] === b.value;
  }, { prefix: 'sudoku-star-garden-v6', a: { index: blanks[0], value: first.solution[blanks[0]] },
    b: { index: blanks[1], value: first.solution[blanks[1]] } });
  assert.deepEqual((await sudokuRows()).map(row => row.round_id), [first.id]);
  assert.equal(held, 1);
  console.log(`PASS ${engine} private · board shown without start button · two taps during the pending start both land · one server start`);

  // A reply that arrives after switching boards is not applied to the new board.
  await page.locator('#modes button', { hasText: '6×6' }).click();
  const six = await puzzle();
  const sixBlank = six.clues.indexOf(0);
  await page.locator(`#board [data-index="${sixBlank}"]`).tap();
  await page.locator('#keypad button').getByText(String(six.solution[sixBlank]), { exact: true }).tap();
  await waitHeld(2);
  await page.locator('#modes button', { hasText: '9×9' }).click();
  const nine = await puzzle();
  await page.locator(`#board[data-puzzle-id="${nine.id}"]:visible`).waitFor();
  release();
  await page.waitForTimeout(500);
  let state = await save();
  assert.deepEqual((await sudokuRows()).map(row => row.round_id), [first.id], 'late reply does not record a start locally');
  assert.deepEqual(state.rounds[nine.level].values, nine.clues, '9×9 board untouched');
  assert.equal(state.rounds[six.level].values[sixBlank], 0, 'stale tap is not applied');
  assert.equal(await byId('board').evaluate(node => node.inert), false);

  await page.locator('#modes button', { hasText: '6×6' }).click();
  await page.locator(`#board[data-puzzle-id="${six.id}"]:visible`).waitFor();
  await page.locator(`#board [data-index="${sixBlank}"]`).tap();
  await page.locator('#keypad button').getByText(String(six.solution[sixBlank]), { exact: true }).tap();
  await releaseStart(3);
  await page.waitForFunction(({ prefix, level, index, value }) =>
    JSON.parse(localStorage.getItem(globalThis.syntheticGame.savePrefix + prefix)).rounds[level].values[index] === value,
  { prefix: 'sudoku-star-garden-v6', level: six.level, index: sixBlank, value: six.solution[sixBlank] });
  assert.deepEqual((await sudokuRows()).map(row => row.round_id), [first.id, six.id]);
  assert.equal(await page.evaluate(() => globalThis.syntheticGame.quota('sudoku').available), 1, 'server counted two starts');
  console.log(`PASS ${engine} private · reply after switching boards is not applied to the new board · returning resumes the same server round once`);

  // Clearing emits erase events through the existing private event contract.
  await page.locator('#modes button', { hasText: '热身' }).click();
  await page.locator(`#board[data-puzzle-id="${first.id}"]:visible`).waitFor();
  await byId('clear').tap();
  await page.waitForFunction(({ prefix, a }) =>
    JSON.parse(localStorage.getItem(globalThis.syntheticGame.savePrefix + prefix)).rounds.warmup.values[a] === 0,
  { prefix: 'sudoku-star-garden-v6', a: blanks[0] });
  await byId('undo').tap();
  await page.waitForFunction(({ prefix, a, value }) =>
    JSON.parse(localStorage.getItem(globalThis.syntheticGame.savePrefix + prefix)).rounds.warmup.values[a] === value,
  { prefix: 'sudoku-star-garden-v6', a: blanks[0], value: first.solution[blanks[0]] });
  await flush();
  const rows = await events();
  const firstRows = rows.filter(row => row.item_id === first.id);
  const erased = firstRows.filter(row => row.event_type === 'erase').map(row => row.details.cell).sort((x, y) => x - y);
  assert.deepEqual(erased, [blanks[0], blanks[1]].sort((x, y) => x - y));
  assert.equal(firstRows.filter(row => row.event_type === 'undo').length, 1);
  assert.equal(rows.filter(row => row.event_type === 'start').length, 2);
  assert.deepEqual((await sudokuRows()).map(row => row.round_id), [first.id, six.id]);
  console.log(`PASS ${engine} private · clear emits one erase per cleared cell and one undo restores both · no extra start`);

  // Leaving sudoku while the start is pending records nothing locally; coming back resumes that server round.
  await page.locator('#modes button', { hasText: '9×9' }).click();
  await page.locator(`#board[data-puzzle-id="${nine.id}"]:visible`).waitFor();
  const nineBlank = nine.clues.indexOf(0);
  await page.locator(`#board [data-index="${nineBlank}"]`).tap();
  await page.locator('#keypad button').getByText(String(nine.solution[nineBlank]), { exact: true }).tap();
  await waitHeld(4);
  await byId('choose-lobby').click();
  await page.locator('#sudoku').waitFor({ state: 'hidden' });
  release();
  await page.waitForTimeout(500);
  state = await save();
  assert.deepEqual((await sudokuRows()).map(row => row.round_id), [first.id, six.id], 'no local start after leaving');
  assert.deepEqual(state.rounds[nine.level].values, nine.clues, 'nothing written after leaving');
  await flush();
  assert.equal((await events()).some(row => row.item_id === nine.id && row.event_type === 'present'), false);

  await page.locator('#lobby a[href="#sudoku"]').click();
  await page.locator(`#board[data-puzzle-id="${nine.id}"]:visible`).waitFor();
  await page.locator(`#board [data-index="${nineBlank}"]`).tap();
  await page.locator('#keypad button').getByText(String(nine.solution[nineBlank]), { exact: true }).tap();
  await releaseStart(5);
  await page.waitForFunction(({ prefix, level, index, value }) =>
    JSON.parse(localStorage.getItem(globalThis.syntheticGame.savePrefix + prefix)).rounds[level].values[index] === value,
  { prefix: 'sudoku-star-garden-v6', level: nine.level, index: nineBlank, value: nine.solution[nineBlank] });
  assert.deepEqual((await sudokuRows()).map(row => row.round_id), [first.id, six.id, nine.id]);
  assert.equal(await page.evaluate(() => globalThis.syntheticGame.quota('sudoku').available), 0, 'one server start for 9×9');
  await flush();
  assert.equal((await events()).filter(row => row.event_type === 'start').length, 3);
  console.log(`PASS ${engine} private · leaving during a pending start records nothing locally · returning resumes that round without another start`);
  assert.deepEqual(errors, []);
  await context.close();
} finally {
  await browser.close();
  server.close();
}
