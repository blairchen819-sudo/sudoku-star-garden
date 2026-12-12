import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newGame, newRound, SAVE_KEY } from '../dist/progress.js';
import { puzzleFor } from '../dist/puzzles.js';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = process.env.SUDOKU_URL || 'http://127.0.0.1:8765/';
const output = resolve(dirname(fileURLToPath(import.meta.url)), '../output/playwright/board-ux');
const key = 'sudoku-star-garden-v6';
const browser = await webkit.launch({ headless: true });
const problems = [];
const requests = new Set();
const capturing = new WeakSet();
await mkdir(output, { recursive: true });

const devices = {
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  ipad: { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
};

async function context(device, seed) {
  const created = await browser.newContext({ ...devices[device], locale: 'zh-CN', reducedMotion: 'reduce' });
  if (seed) await created.addInitScript(({ key, value }) => {
    if (!localStorage.length) localStorage.setItem(key, value);
  }, seed);
  return created;
}

async function page(created, hash = '') {
  const tab = await created.newPage();
  tab.setDefaultTimeout(6000);
  tab.on('pageerror', error => problems.push(error.message));
  tab.on('console', message => {
    if (message.type() !== 'error') return;
    // WebKit blocks the inline stylesheet Playwright injects for screenshots.
    if (capturing.has(tab) && message.text().startsWith('Refused to apply a stylesheet because its hash,')) return;
    problems.push(message.text());
  });
  const capture = tab.screenshot.bind(tab);
  tab.screenshot = async options => {
    capturing.add(tab);
    try { return await capture(options); } finally { capturing.delete(tab); }
  };
  tab.on('request', request => requests.add(new URL(request.url()).pathname));
  await tab.goto(url + hash);
  return tab;
}

const save = tab => tab.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
const sudokuRows = async tab => (await save(tab)).protection.rounds.filter(row => row.game === 'sudoku');
const completions = state => Object.values(state.rewards.months).flatMap(month => month.completions);
const cell = (tab, index) => tab.locator(`#board [data-index="${index}"]`);
const digit = (tab, value) => tab.locator('#keypad button').getByText(String(value), { exact: true });
const tap = locator => locator.tap();

async function currentPuzzle(tab) {
  return tab.evaluate(async key => {
    const { loadLibrary } = await import('./library.js');
    const { puzzleForRound } = await import('./progress.js');
    const state = JSON.parse(localStorage.getItem(key));
    await loadLibrary(state.level);
    const round = state.rounds[state.level];
    const { clues, solution } = puzzleForRound(state.level, round);
    return { level: state.level, id: round.id, clues, solution };
  }, key);
}

async function boardReady(tab) {
  await tab.locator('#board[data-puzzle-id]:visible').waitFor();
  assert.equal(await tab.locator('#sudoku-start').count(), 0, 'no separate start button');
  assert.equal(await tab.locator('#sudoku-blocked').isVisible(), false, 'no blocked notice');
  assert.equal(await tab.locator('#board').evaluate(node => node.inert || node.classList.contains('locked')), false);
  return currentPuzzle(tab);
}

async function waitValue(tab, level, index, value) {
  await tab.waitForFunction(({ key, level, index, value }) =>
    JSON.parse(localStorage.getItem(key)).rounds[level].values[index] === value, { key, level, index, value });
}

async function colors(tab) {
  return tab.evaluate(() => {
    const color = node => node && getComputedStyle(node).backgroundColor;
    const cells = [...document.querySelectorAll('#board .cell:not(.conflict)')];
    return {
      fixed: color(cells.find(node => node.classList.contains('fixed'))),
      filled: color(cells.find(node => node.classList.contains('filled'))),
      empty: color(cells.find(node => !node.classList.contains('fixed') && !node.classList.contains('filled'))),
    };
  });
}

async function assertStates(tab, puzzle) {
  const states = await tab.locator('#board .cell').evaluateAll(nodes => nodes.map(node => ({
    fixed: node.classList.contains('fixed'), filled: node.classList.contains('filled'),
    noted: node.classList.contains('noted'), text: node.textContent, label: node.getAttribute('aria-label'),
  })));
  const { rounds, level } = await save(tab);
  const round = rounds[level];
  states.forEach((state, index) => {
    const given = Boolean(puzzle.clues[index]);
    assert.equal(state.fixed, given, `cell ${index} given`);
    assert.equal(state.filled, !given && Boolean(round.values[index]), `cell ${index} filled`);
    assert.equal(state.noted, !given && !round.values[index] && Boolean(round.marks[index]), `cell ${index} noted`);
    if (state.filled) assert.match(state.label, /我填的/);
    if (!given && !round.values[index] && !round.marks[index]) assert.match(state.label, /空格$/);
  });
}

const evidence = {};
try {
  // iPad portrait touch: lobby → immediate board → three sizes → replace → limit → completion.
  const ipad = await context('ipad');
  const tab = await page(ipad);
  assert.equal(await tab.locator('#lobby a:visible').count(), 5);
  await tap(tab.locator('#lobby a[href="#sudoku"]'));
  let puzzle = await boardReady(tab);
  assert.equal(puzzle.level, 'warmup');
  assert.equal((await sudokuRows(tab)).length, 0, 'opening a board does not use a start');
  assert.equal(await tab.locator('#clear').isDisabled(), true, 'empty board has nothing to clear');
  await assertStates(tab, puzzle);

  const blanks = puzzle.clues.flatMap((clue, index) => clue ? [] : [index]);
  await tap(cell(tab, blanks[0]));
  await tap(digit(tab, puzzle.solution[blanks[0]]));
  await waitValue(tab, 'warmup', blanks[0], puzzle.solution[blanks[0]]);
  assert.deepEqual((await sudokuRows(tab)).map(row => row.round_id), [puzzle.id], 'first edit reserves once');
  await tap(tab.locator('#notes'));
  await tap(cell(tab, blanks[1]));
  await tap(digit(tab, 1));
  await tab.waitForFunction(({ key, index }) => JSON.parse(localStorage.getItem(key)).rounds.warmup.marks[index] > 0,
    { key, index: blanks[1] });
  await tap(tab.locator('#notes'));
  await tap(cell(tab, blanks[2]));
  await tap(digit(tab, puzzle.solution[blanks[2]]));
  await waitValue(tab, 'warmup', blanks[2], puzzle.solution[blanks[2]]);
  await assertStates(tab, puzzle);
  const palette = await colors(tab);
  assert.equal(new Set(Object.values(palette)).size, 3, JSON.stringify(palette));
  evidence.palette = palette;
  await tab.screenshot({ path: `${output}/ipad-warmup-states.png` });

  const beforeClear = await save(tab);
  assert.equal(await tab.locator('#clear').isEnabled(), true);
  await tap(tab.locator('#clear'));
  await tab.waitForFunction(key => {
    const round = JSON.parse(localStorage.getItem(key)).rounds.warmup;
    return round.marks.every(mark => !mark) && round.undo.some(entry => entry.batch);
  }, key);
  let afterClear = await save(tab);
  assert.deepEqual(afterClear.rounds.warmup.values, puzzle.clues, 'only givens remain');
  assert.equal(afterClear.rounds.warmup.id, puzzle.id);
  assert.equal(afterClear.score, beforeClear.score);
  assert.deepEqual(afterClear.protection, beforeClear.protection, 'clearing does not touch starts');
  assert.deepEqual(afterClear.queuedRounds, beforeClear.queuedRounds);
  assert.equal(await tab.locator('#clear').isDisabled(), true);
  await tab.locator('#status').getByText(/清空了/).waitFor();
  await assertStates(tab, puzzle);
  await tap(tab.locator('#undo'));
  await tab.waitForFunction(({ key, values }) =>
    JSON.stringify(JSON.parse(localStorage.getItem(key)).rounds.warmup.values) === JSON.stringify(values),
  { key, values: beforeClear.rounds.warmup.values });
  assert.deepEqual((await save(tab)).rounds.warmup.marks, beforeClear.rounds.warmup.marks, 'one undo restores the clear');
  await tap(cell(tab, blanks[2]));
  await tap(tab.locator('#erase'));
  await waitValue(tab, 'warmup', blanks[2], 0);
  assert.equal((await save(tab)).rounds.warmup.values[blanks[0]], puzzle.solution[blanks[0]], 'single erase keeps other cells');
  await assertStates(tab, puzzle);

  await tab.reload();
  await tab.locator('#board[data-puzzle-id]:visible').waitFor();
  assert.equal((await currentPuzzle(tab)).id, puzzle.id);
  await assertStates(tab, puzzle);
  const second = await page(ipad, '#sudoku');
  await boardReady(second);
  await tap(cell(second, blanks[3]));
  await tap(digit(second, puzzle.solution[blanks[3]]));
  await waitValue(second, 'warmup', blanks[3], puzzle.solution[blanks[3]]);
  await second.close();
  assert.equal((await sudokuRows(tab)).length, 1, 'reload and a second tab keep the same start');

  await tap(tab.locator('#new'));
  await tab.locator('#modal[open]').getByText('要换一题吗？').waitFor();
  await tap(tab.locator('#confirm'));
  const replaced = await boardReady(tab);
  assert.notEqual(replaced.id, puzzle.id);
  const replacedBlank = replaced.clues.indexOf(0);
  await tap(cell(tab, replacedBlank));
  await tap(digit(tab, replaced.solution[replacedBlank]));
  await waitValue(tab, 'warmup', replacedBlank, replaced.solution[replacedBlank]);
  let rows = await sudokuRows(tab);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].end_reason, 'replaced');
  evidence.replaceThenFill = { from: puzzle.id, to: replaced.id };

  await tap(tab.locator('#modes button', { hasText: '6×6' }));
  const six = await boardReady(tab);
  assert.equal(six.clues.length, 36);
  const sixBlank = six.clues.indexOf(0);
  await tap(cell(tab, sixBlank));
  await tap(digit(tab, six.solution[sixBlank]));
  await waitValue(tab, six.level, sixBlank, six.solution[sixBlank]);
  await assertStates(tab, six);
  await tab.screenshot({ path: `${output}/ipad-6x6.png` });
  assert.equal((await sudokuRows(tab)).length, 3);

  await tap(tab.locator('#modes button', { hasText: '9×9' }));
  await tab.locator('#board[data-size="9"]:visible').waitFor();
  await tab.locator('#sudoku-blocked:visible').getByText('今天的开局次数已用完。这道题还没开始，暂时不能填。').waitFor();
  assert.equal(await tab.locator('#board').evaluate(node => node.inert && node.classList.contains('locked')), true);
  assert.equal(await tab.locator('#keypad').evaluate(node => node.inert), true);
  assert.equal(await tab.locator('#new').isEnabled(), true, 'can still switch boards');
  assert.match(await tab.locator('#status').innerText(), /今天的开局次数已用完/);
  await tab.screenshot({ path: `${output}/ipad-9x9-limit.png` });
  assert.equal((await sudokuRows(tab)).length, 3);

  await tap(tab.locator('#modes button', { hasText: '6×6' }));
  await boardReady(tab);
  await tap(tab.locator('#modes button', { hasText: '热身' }));
  const resumed = await boardReady(tab);
  assert.equal(resumed.id, replaced.id, 'switching back resumes the started board');
  for (const index of resumed.clues.flatMap((clue, i) => clue ? [] : [i])) {
    if ((await save(tab)).rounds.warmup.values[index]) continue;
    await tap(cell(tab, index));
    await tap(digit(tab, resumed.solution[index]));
  }
  await tab.getByText(/过关啦！获得 10 分/).first().waitFor();
  const won = await save(tab);
  assert.equal(completions(won).filter(entry => entry.roundId === resumed.id).length, 1);
  assert.equal(await tab.locator('#clear').isDisabled(), true, 'completed board cannot be cleared');
  assert.equal(await tab.locator('#board .cell.filled').first().evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(220, 243, 223)');
  await tab.screenshot({ path: `${output}/ipad-warmup-complete.png` });
  await tab.reload();
  await tab.locator('#board[data-puzzle-id]:visible').waitFor();
  await tab.keyboard.press('Backspace');
  const reloaded = await save(tab);
  assert.deepEqual(completions(reloaded), completions(won), 'no repeated settlement');
  assert.equal(reloaded.score, won.score);
  assert.equal((await sudokuRows(tab)).length, 3);
  if (await tab.locator('#sudoku').isHidden()) await tap(tab.locator('#lobby a[href="#sudoku"]'));
  await tab.locator(`#board[data-puzzle-id="${resumed.id}"]:visible`).waitFor();
  const afterReload = await tab.evaluate(() => ({
    tints: [...document.querySelectorAll('#board .cell.filled')].map(node => getComputedStyle(node).backgroundColor),
    victory: document.body.classList.contains('victory'),
    cheering: document.getAnimations().some(animation => animation.animationName === 'cheer'),
    clear: document.getElementById('clear').disabled,
  }));
  assert.ok(afterReload.tints.length > 0 && afterReload.tints.every(tint => tint === 'rgb(220, 243, 223)'), 'completed tint survives reload');
  assert.deepEqual([afterReload.victory, afterReload.cheering, afterReload.clear], [false, false, true], 'reload does not replay the cheer or allow clearing');
  await tab.locator('#modes button', { hasText: '6×6' }).click();
  await tab.locator('#modes button', { hasText: '热身' }).click();
  await tab.locator(`#board[data-puzzle-id="${resumed.id}"]:visible`).waitFor();
  assert.equal(await tab.locator('#board .cell.filled').first().evaluate(node => getComputedStyle(node).backgroundColor),
    'rgb(220, 243, 223)', 'completed tint survives switching tiers');
  assert.equal((await save(tab)).score, won.score);
  await tab.locator('#modes button', { hasText: '6×6' }).click();
  assert.equal(await tab.locator('#board .cell.filled').count() === 0 ||
    await tab.locator('#board .cell.filled').first().evaluate(node => getComputedStyle(node).backgroundColor) !== 'rgb(220, 243, 223)', true,
  'unfinished board does not inherit the completed tint');
  evidence.completion = { id: resumed.id, score: won.score };
  await ipad.close();
  console.log('PASS iPad touch · lobby five entries · board fillable on open and after replace · one start per board across reload/tab/tier switch · limit notice instead of blank board · given/hand/empty colors · clear + single undo · completion settles once');

  // Phone portrait with keyboard on 9×9 and 6×6.
  const phone = await context('phone');
  const small = await page(phone, '#sudoku');
  await boardReady(small);
  for (const label of ['9×9', '6×6']) {
    await tap(small.locator('#modes button', { hasText: label }));
    const board = await boardReady(small);
    const empties = board.clues.flatMap((clue, index) => clue ? [] : [index]);
    await cell(small, empties[0]).focus();
    await small.keyboard.press(String(board.solution[empties[0]]));
    await waitValue(small, board.level, empties[0], board.solution[empties[0]]);
    await small.keyboard.press('ArrowRight');
    const focused = await small.evaluate(() => Number(document.activeElement.dataset.index));
    if (!board.clues[focused]) {
      await small.keyboard.press(String(board.solution[focused]));
      await waitValue(small, board.level, focused, board.solution[focused]);
      await small.keyboard.press('Backspace');
      await waitValue(small, board.level, focused, 0);
    }
    await assertStates(small, board);
    await tap(small.locator('#clear'));
    await waitValue(small, board.level, empties[0], 0);
    await tap(small.locator('#undo'));
    await waitValue(small, board.level, empties[0], board.solution[empties[0]]);
    const layout = await small.evaluate(() => ({
      scroll: document.documentElement.scrollWidth, width: innerWidth,
      tools: [...document.querySelectorAll('.tools button')].map(node => node.scrollWidth <= node.clientWidth + 1),
    }));
    assert.equal(layout.scroll, layout.width, 'no horizontal overflow');
    assert.ok(layout.tools.every(Boolean), 'tool labels fit');
    await small.screenshot({ path: `${output}/phone-${board.clues.length === 81 ? '9x9' : '6x6'}.png`, fullPage: true });
  }
  await phone.close();
  console.log('PASS phone portrait keyboard · 9×9 and 6×6 digits/arrows/backspace · clear + undo · no overflow');

  // Parent pause shows an explanation over a locked board.
  const paused = await context('phone');
  const pausedTab = await page(paused, '#sudoku');
  await boardReady(pausedTab);
  await pausedTab.evaluate(key => {
    const state = JSON.parse(localStorage.getItem(key));
    state.protection.settings.sudoku = { dailyLimit: 3, paused: true };
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await pausedTab.reload();
  await pausedTab.locator('#sudoku-blocked:visible').getByText('这款游戏已由家长暂停。').waitFor();
  assert.equal(await pausedTab.locator('#keypad').evaluate(node => node.inert), true);
  await pausedTab.screenshot({ path: `${output}/phone-paused.png` });
  await paused.close();
  console.log('PASS parent pause · explicit notice and locked controls');

  // A pre-lobby public v5 save keeps its hand entries, colors and undo.
  const legacy = newGame();
  const round = newRound('warmup');
  const { clues, solution } = puzzleFor('warmup');
  const legacyBlank = clues.indexOf(0);
  round.undo.push({ index: legacyBlank, value: 0, marks: 0 });
  round.values[legacyBlank] = solution[legacyBlank];
  legacy.rounds.warmup = round;
  const old = await context('ipad', { key: SAVE_KEY, value: JSON.stringify(legacy) });
  const oldTab = await page(old, '#sudoku');
  const oldPuzzle = await boardReady(oldTab);
  assert.equal(oldPuzzle.id, round.id);
  await assertStates(oldTab, oldPuzzle);
  assert.equal(await cell(oldTab, legacyBlank).evaluate(node => node.classList.contains('filled')), true);
  const migrated = await sudokuRows(oldTab);
  await tap(oldTab.locator('#undo'));
  await waitValue(oldTab, 'warmup', legacyBlank, 0);
  assert.deepEqual(await sudokuRows(oldTab), migrated, 'migrated board does not use a new start');
  await old.close();
  console.log('PASS legacy v5 save · hand entry shown as filled · undo · no extra start');

  assert.deepEqual(problems, []);
  const privatePaths = [...requests].filter(path => /^\/api\/|^\/(play|portal|private-client)([/.]|$)|^\/(family|private)(\/|$)|supabase|\/auth\/v1|\/rest\/v1|\/functions\/v1/i.test(path));
  assert.deepEqual(privatePaths, []);
  console.log('PASS no page errors · no private or Supabase requests');
  console.log(JSON.stringify(evidence));
} finally {
  await browser.close();
}
