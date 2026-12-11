import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { puzzleFor } from '../dist/puzzles.js';
import { LEGACY_SAVE_KEY, V2_SAVE_KEY, V3_SAVE_KEY, V4_SAVE_KEY, newGame, newRound, SAVE_KEY } from '../dist/progress.js';
import { loadLibrary, catalogPuzzle, LIBRARY_TOTALS } from '../dist/library.js';
import legacyEasySix from '../dist/library/easy6.js';
import legacyMediumSix from '../dist/library/medium6.js';
import { newRewards, recordCompletion, setGift } from '../dist/rewards.js';
import { LEVELS } from '../dist/puzzles.js';
import { FAMILY_SAVE_KEY } from '../dist/family.js';
import { dismissStarCardDialog } from './star-dialog.mjs';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = process.env.SUDOKU_URL || 'http://127.0.0.1:8765/';
const output = resolve(dirname(fileURLToPath(import.meta.url)), '../output/playwright');
const browser = await webkit.launch({ headless: true });
const problems = [];
const capturing = new WeakSet();

// WebKit blocks the empty inline stylesheet Playwright inserts for capture.
// Keep CSP enabled and ignore this tool-generated warning only during capture.
async function screenshot(page, options) {
  capturing.add(page);
  try { await page.screenshot(options); }
  finally { capturing.delete(page); }
}
const requests = new Set();
const sixTiers = [
  { level: 'easy6', label: '简单', lower: 17, upper: 19, total: 1500 },
  { level: 'medium6', label: '进阶', lower: 14, upper: 16, total: 900 },
  { level: 'hard6', label: '挑战', lower: 11, upper: 13, total: 600 },
];
const oldTierEntries = { easy6: legacyEasySix, medium6: legacyMediumSix };
const dimensions = [
  ['ipad-portrait', 834, 1194, true],
  ['ipad-landscape', 1194, 834, true],
  ['ipad-small-portrait', 768, 1024, true],
  ['ipad-small-landscape', 1024, 768, true],
  ['ipad-toolbar-landscape', 1180, 660, true],
  ['ipad-small-toolbar-landscape', 1024, 650, true],
  ['ipad-split-view', 600, 834, false],
  ['phone-portrait', 375, 667, false],
  ['narrow-phone-portrait', 354, 667, false],
];

async function open(width, height, init, seed, prepareContext) {
  const context = await browser.newContext({
    viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2,
    isMobile: true, hasTouch: true, locale: 'zh-CN', reducedMotion: 'reduce',
  });
  if (init) await context.addInitScript(init);
  if (prepareContext) await prepareContext(context);
  if (seed) {
    await context.addInitScript(({ key, value, occupiedKeys }) => {
      if (!occupiedKeys.some(candidate => localStorage.getItem(candidate))) {
        localStorage.setItem(key, JSON.stringify(value));
      }
    }, { ...seed, occupiedKeys: [seed.key, V3_SAVE_KEY, V4_SAVE_KEY, SAVE_KEY, FAMILY_SAVE_KEY] });
  }
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (capturing.has(page) && message.text().startsWith('Refused to apply a stylesheet because its hash,')) return;
    problems.push(message.text());
  });
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
  });
  page.on('request', (request) => requests.add(request.url()));
  const response = await page.goto(url);
  assert.equal(response.status(), 200);
  await page.locator('#board[data-puzzle-id]').waitFor();
  return { page, context };
}

const cell = (page, index) => page.locator(`#board [data-index="${index}"]`);
const key = (page, number) =>
  page.getByRole('group', { name: '数字键' }).getByRole('button', { name: String(number), exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function text(page, selector, expected) {
  await page.waitForFunction(({ selector, source, flags }) =>
    new RegExp(source, flags).test(document.querySelector(selector)?.innerText), {
    selector, source: expected.source, flags: expected.flags,
  });
}

async function checkLayout(page, width, height, allVisible) {
  const layout = await page.evaluate(() => {
    const bounds = (element) => element.getBoundingClientRect().toJSON();
    return {
      viewportWidth: document.documentElement.clientWidth,
      viewportHeight: document.documentElement.clientHeight,
      contentWidth: document.documentElement.scrollWidth,
      board: bounds(document.getElementById('board')),
      game: bounds(document.querySelector('.game')),
      puzzle: bounds(document.querySelector('.puzzle')),
      controls: bounds(document.querySelector('.controls')),
      toolbox: bounds(document.querySelector('.toolbox')),
      status: bounds(document.querySelector('.orbit-card')),
      progress: bounds(document.querySelector('.progress')),
      targets: [...document.querySelectorAll('button:not(.cell):not(dialog button):not([hidden])')].filter(button => !button.closest('[hidden]')).map(bounds),
    };
  });
  assert.equal(layout.viewportWidth, width);
  assert.equal(layout.viewportHeight, height);
  assert.equal(layout.contentWidth, width, 'page has no horizontal overflow');
  assert.ok(Math.abs(layout.board.width - layout.board.height) < 1, 'board is square');
  assert.ok(layout.board.x >= 0 && layout.board.right <= width && layout.board.bottom <= height);
  const { game, puzzle, controls, board, toolbox, status, progress } = layout;
  const equal = (a, b, label) => assert.ok(Math.abs(a - b) < 1, `${label}: ${a} vs ${b}`);
  equal(game.left, puzzle.left, 'puzzle starts at the left content edge');
  equal(board.left + board.right, puzzle.left + puzzle.right, 'board is centered in its column');
  if (allVisible) {
    equal(puzzle.width, controls.width, 'columns have equal widths');
    equal(game.right, controls.right, 'controls reach the right content edge');
    equal(controls.right, toolbox.right, 'toolbox fills the right column');
    assert.ok(controls.left - puzzle.right >= 20, 'columns have a touch gutter');
    assert.ok(status.bottom <= height && progress.bottom <= height, 'status and progress fit the first viewport');
  } else {
    assert.ok(controls.top >= puzzle.bottom, 'controls stack below the puzzle');
    equal(controls.width, puzzle.width, 'stacked sections use the same width');
  }
  for (const target of layout.targets) {
    assert.ok(target.height >= 44 && target.width >= 44, JSON.stringify(target));
    assert.ok(target.left >= 0 && target.right <= width);
    if (allVisible) assert.ok(target.bottom <= height, JSON.stringify(target));
  }
  return {
    puzzleWidth: puzzle.width,
    controlsWidth: controls.width,
    rightGap: game.right - toolbox.right,
    boardWidth: board.width,
    boardHeight: board.height,
    boardCenterOffset: (board.left + board.right - puzzle.left - puzzle.right) / 2,
    boardBottom: board.bottom,
    statusBottom: status.bottom,
    horizontalOverflow: layout.contentWidth - width,
    smallestTarget: Math.min(...layout.targets.flatMap(({ width, height }) => [width, height])),
  };
}

function v2Fixture() {
  return {
    version: 2, level: 'warmup', score: 0, wins: 0, hardWins: 0,
    lastLevels: { 6: 'easy6', 9: 'easy' }, rewards: newRewards(),
    rounds: Object.fromEntries(Object.keys(LEVELS).map(level => [level, newRound(level)])),
  };
}

function seedEarned(game, at, points, firstSerial = 1) {
  assert.equal(points % 10, 0);
  for (let offset = 0; offset < points / 10; offset += 1) {
    recordCompletion(game.rewards, puzzleFor('warmup', firstSerial + offset).id, 10, at);
  }
  game.wins += points / 10;
  game.score += points;
}

// Temporary local PIN generated for this isolated browser run only.
const testPin = String(randomInt(100_000_000, 999_999_999));
const anotherPin = () => String(Number(testPin) + 1);

async function enterPin(page, value) {
  await page.getByLabel('家长 PIN', { exact: true }).fill(value);
  await button(page, '解锁设置').tap();
}

async function unlockGiftSettings(page) {
  await enterPin(page, testPin);
  await button(page, '新增礼物').waitFor();
}

async function currentPuzzle(page, level) {
  const board = page.locator('#board[data-puzzle-id]');
  const id = await board.getAttribute('data-puzzle-id');
  if (id.startsWith('v1-')) return puzzleFor(level, Number(id.split('-').at(-1)));
  await loadLibrary(level);
  const entry = oldTierEntries[level]?.find(([oldId]) => oldId === id);
  const puzzle = catalogPuzzle(level, id) ?? (entry && puzzleFromEntry(entry));
  assert.ok(puzzle, `Expected ${level}, received ${id}`);
  return puzzle;
}

function puzzleFromEntry([id, clues, solution]) {
  return { id, clues: Array.from(clues, Number), solution: Array.from(solution, Number) };
}

const chosen = (page, label) => button(page, label).and(page.locator('[aria-pressed="true"]')).waitFor();

async function libraryCounts(page, level, solved) {
  const total = LIBRARY_TOTALS[level];
  const row = page.locator(`#library-usage tr[data-level="${level}"] td`);
  await page.waitForFunction(({ level, expected }) => {
    const cells = document.querySelectorAll(`#library-usage tr[data-level="${level}"] td`);
    return JSON.stringify([...cells].map(node => Number(node.textContent))) === JSON.stringify(expected);
  }, { level, expected: [total, solved, total - solved] });
  assert.deepEqual((await row.allTextContents()).map(Number), [total, solved, total - solved]);
}

const openLibrary = async page => {
  await dismissStarCardDialog(page);
  await button(page, '题库').tap();
};
const closeLibrary = page => page.locator('#library-close').tap();
const boardId = page => page.locator('#board').getAttribute('data-puzzle-id');
const localSave = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), FAMILY_SAVE_KEY);

async function changedBoard(page, previous) {
  await page.waitForFunction(id => {
    const current = document.getElementById('board').dataset.puzzleId;
    return current && current !== id;
  }, previous);
}

async function solve(page, level, stopBefore = -1) {
  const { clues, solution } = await currentPuzzle(page, level);
  for (const [index, clue] of clues.entries()) {
    if (!clue && index !== stopBefore && (await cell(page, index).innerText()) !== String(solution[index])) {
      await cell(page, index).tap();
      await key(page, solution[index]).tap();
    }
  }
  // First valid settlement opens the constellation draw modal; clear it for later taps.
  await dismissStarCardDialog(page);
}

async function checkHelpAndFeedback(page, level) {
  const { boxRows, boxCols } = LEVELS[level];
  const cells = page.locator('#board button');
  const before = await cells.allTextContents();
  assert.equal(await page.locator('#hint, #hints-left').count(), 0);
  assert.equal(await page.getByRole('button', { name: /提示/ }).count(), 0);
  await button(page, '怎么玩').tap();
  await text(page, '#modal-content', new RegExp(`${boxRows}×${boxCols} 的小宫`));
  assert.doesNotMatch(await page.locator('#modal-content').innerText(), /提示/);
  await page.keyboard.press('Escape');
  await button(page, '检查').tap();
  await text(page, '#status', /目前填的都对/);
  assert.deepEqual(await cells.allTextContents(), before);
}

async function checkNewSixTier(page, { level, label, lower, upper }) {
  await button(page, label).tap();
  await page.locator(`#board[data-level="${level}"][data-puzzle-id]`).waitFor();
  const puzzle = await currentPuzzle(page, level);
  assert.ok(catalogPuzzle(level, puzzle.id), 'Active board must belong to the new catalog');
  const given = puzzle.clues.filter(Boolean).length;
  assert.ok(given >= lower && given <= upper, `${label} has ${given} givens`);
  assert.equal(await page.locator('#board .fixed').count(), given);
  await text(page, '#given-count', new RegExp(`\\b${given}\\b`));
  if (level === 'easy6') {
    assert.equal(given, 19);
    await text(page, '#given-count', /容易上手/);
  }
  return puzzle;
}

async function checkNewSixUsage(page, easySolved = 0) {
  await openLibrary(page);
  for (const { level, lower, upper, total } of sixTiers) {
    assert.equal(LIBRARY_TOTALS[level], total);
    await libraryCounts(page, level, level === 'easy6' ? easySolved : 0);
    const row = page.locator(`#library-usage tr[data-level="${level}"]`);
    assert.match(await row.innerText(), new RegExp(`${lower}\\s*[–—-]\\s*${upper}`));
  }
  await closeLibrary(page);
}

try {
  await mkdir(output, { recursive: true });
  const measurements = [];
  console.log(`WebKit ${browser.version()} · headless · mobile touch · ${url}`);

  for (const [name, width, height, allVisible] of dimensions) {
    const { page, context } = await open(width, height);
    const warmupLayout = await checkLayout(page, width, height, allVisible);
    assert.equal(await page.locator('#board button').count(), 16);
    if (name === 'ipad-portrait') await checkHelpAndFeedback(page, 'warmup');
    await button(page, '6×6').tap();
    await page.locator('#board[data-size="6"]').waitFor();
    const sixLayout = await checkLayout(page, width, height, allVisible);
    assert.equal(await page.locator('#board button').count(), 36);
    assert.equal(await page.locator('#keypad button').count(), 6);
    assert.equal(await page.locator('.box-right:not(.edge-right)').count(), 6);
    assert.equal(await page.locator('.box-bottom:not(.edge-bottom)').count(), 12);
    const six = await currentPuzzle(page, 'easy6');
    const sixBlank = six.clues.indexOf(0);
    await cell(page, sixBlank).tap();
    await key(page, six.solution[sixBlank]).tap();
    await text(page, `#board [data-index="${sixBlank}"]`, new RegExp(`^${six.solution[sixBlank]}$`));
    await screenshot(page, { path: resolve(output, `${name}-6x6.png`), fullPage: true });
    if (name === 'ipad-portrait') await checkHelpAndFeedback(page, 'easy6');
    if (name === 'ipad-portrait' || name === 'ipad-landscape') {
      const expected = {};
      for (const tier of sixTiers) {
        const puzzle = await checkNewSixTier(page, tier);
        expected[tier.level] = puzzle.clues.filter(Boolean).length;
        await screenshot(page, { path: resolve(output, `${name}-new-${tier.level}.png`), fullPage: true });
      }
      await checkNewSixUsage(page);
      await button(page, '简单').tap();
      await page.locator('#board[data-level="easy6"]').waitFor();
      await page.reload();
      await page.locator('#board[data-level="easy6"]').waitFor();
      assert.equal(await boardId(page), six.id);
      assert.equal(await cell(page, sixBlank).innerText(), String(six.solution[sixBlank]));
      await solve(page, 'easy6');
      await text(page, '#status', /过关啦！获得 10 分/);
      await text(page, '#score', /^10$/);
      await checkNewSixUsage(page, 1);
      await page.reload();
      await text(page, '#status', /过关啦！获得 10 分/);
      await checkNewSixUsage(page, 1);
      await button(page, '换一题').tap();
      await changedBoard(page, six.id);
      const next = await currentPuzzle(page, 'easy6');
      assert.ok(catalogPuzzle('easy6', next.id));
      assert.equal(next.clues.filter(Boolean).length, 19, 'next early easy puzzle keeps 19 givens');
      await text(page, '#score', /^10$/);
      const paths = [...requests].map(request => new URL(request).pathname);
      for (const tier of sixTiers) {
        assert.ok(paths.some(path => path.endsWith('/' + tier.level + '.js')));
      }
      console.log(`PASS ${name} new 6×6 · givens ${expected.easy6}/${expected.medium6}/${expected.hard6} · tier ranges and 1500/900/600 totals · touch win +10, solved +1 · tier switch/reload/next · fixed public catalog set`);
    }
    await button(page, '9×9').tap();
    await page.locator('#board[data-size="9"]').waitFor();
    await button(page, '挑战').tap();
    await chosen(page, '挑战');
    const nineLayout = await checkLayout(page, width, height, allVisible);
    assert.equal(await page.locator('#board button').count(), 81);
    assert.equal(await page.locator('#keypad button').count(), 9);
    const puzzle = await currentPuzzle(page, 'hard');
    const blank = puzzle.clues.indexOf(0);
    await cell(page, blank).tap();
    await key(page, puzzle.solution[blank]).tap();
    const entered = await cell(page, blank).innerText();
    assert.equal(entered, String(puzzle.solution[blank]));
    if (allVisible) assert.equal(await page.evaluate(() => window.scrollY), 0, 'touch entry stays in the first viewport');
    if (name === 'ipad-portrait') await checkHelpAndFeedback(page, 'hard');
    measurements.push({
      name, width, height,
      modes: { 4: warmupLayout, 6: sixLayout, 9: nineLayout },
      touchEntry: { 6: { index: sixBlank, value: six.solution[sixBlank] }, 9: { index: blank, value: Number(entered) } },
    });
    await screenshot(page, { path: resolve(output, `${name}.png`), fullPage: true });
    console.log(`PASS ${name} ${width}×${height} · 4×4 / 6×6 / 9×9 · 44px controls · touch entry`);
    await context.close();
  }
  await writeFile(resolve(output, 'layout-measurements.json'), JSON.stringify(measurements, null, 2) + '\n');
  console.log('PASS all board sizes · no hint control or help text · check feedback leaves cells unchanged');

  const { page, context } = await open(834, 1194, null, { key: V2_SAVE_KEY, value: v2Fixture() });
  await cell(page, 0).tap();
  assert.equal(await cell(page, 0).innerText(), '4');
  assert.equal(await key(page, 2).isDisabled(), true);
  await cell(page, 1).tap();
  await key(page, 4).tap();
  assert.equal(await cell(page, 1).evaluate((element) => element.classList.contains('conflict')), true);
  await text(page, '#status', /重复/);
  await button(page, '检查').tap();
  await text(page, '#status', /下划线/);
  await button(page, '擦除').tap();
  assert.equal(await cell(page, 1).innerText(), '');
  await button(page, '↶ 撤销').tap();
  assert.equal(await cell(page, 1).innerText(), '4');
  await button(page, '擦除').tap();
  await button(page, '笔记').tap();
  await key(page, 2).tap();
  await key(page, 3).tap();
  assert.match(await cell(page, 1).getAttribute('aria-label'), /笔记 2、3/);
  await button(page, '换一题').tap();
  await button(page, '继续这题').tap();
  assert.match(await cell(page, 1).getAttribute('aria-label'), /笔记 2、3/);
  await page.reload();
  assert.match(await cell(page, 1).getAttribute('aria-label'), /笔记 2、3/);
  await button(page, '简单').tap();
  await chosen(page, '简单');
  await button(page, '热身').tap();
  await chosen(page, '热身');
  assert.match(await cell(page, 1).getAttribute('aria-label'), /笔记 2、3/);
  assert.equal(await button(page, '笔记').getAttribute('aria-pressed'), 'false');
  await cell(page, 1).tap();
  await key(page, 2).tap();
  assert.equal(await cell(page, 1).innerText(), '2');
  await page.reload();
  assert.equal(await cell(page, 1).innerText(), '2');
  await button(page, '↶ 撤销').tap();
  assert.match(await cell(page, 1).getAttribute('aria-label'), /笔记 2、3/);
  await solve(page, 'warmup');
  await text(page, '#score', /^10$/);
  await text(page, '#status', /过关啦！获得 10 分.*第一颗星/);
  await screenshot(page, { path: resolve(output, 'warmup-win.png'), fullPage: true });
  await button(page, '贴纸册').tap();
  await text(page, '#modal-content', /已收集 1 \/ 6/);
  await screenshot(page, { path: resolve(output, 'stickers.png'), fullPage: true });
  await button(page, '关闭').tap();
  await page.reload();
  await text(page, '#score', /^10$/);
  assert.equal(await button(page, '↶ 撤销').isDisabled(), true);
  assert.equal(await key(page, 2).isDisabled(), true);
  assert.equal(await button(page, '检查').isDisabled(), true);
  console.log('PASS fixed clues · duplicate/check feedback · erase/undo · notes · mid-game reload · 4×4 reward/sticker · win reload/no rescoring');

  await button(page, '换一题').tap();
  await changedBoard(page, puzzleFor('warmup').id);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  const skipped = await currentPuzzle(page, 'warmup');
  await cell(page, skipped.clues.indexOf(0)).tap();
  await key(page, 1).tap();
  await button(page, '换一题').tap();
  await button(page, '换新题').tap();
  await changedBoard(page, skipped.id);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await text(page, '#progress-text', /^已填 0/);
  await button(page, '怎么玩').tap();
  await text(page, '#modal-content', /2×2 的小宫/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog[open]').count(), 0);
  const next = await currentPuzzle(page, 'warmup');
  const start = next.clues.findIndex((clue, index) => !clue && index % 4 !== 3);
  assert.ok(start >= 0);
  await cell(page, start).focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await cell(page, start + 1).evaluate((element) => element === document.activeElement), true);
  await cell(page, start).focus();
  await page.keyboard.press(String(next.solution[start]));
  assert.equal(await cell(page, start).innerText(), String(next.solution[start]));
  await page.keyboard.press('Backspace');
  assert.equal(await cell(page, start).innerText(), '');

  await button(page, '进阶').tap();
  await chosen(page, '进阶');
  assert.equal(await page.locator('#board button').count(), 81);
  await button(page, '简单').tap();
  await chosen(page, '简单');
  await page.setViewportSize({ width: 1194, height: 834 });
  await checkLayout(page, 1194, 834, true);
  await solve(page, 'easy');
  await text(page, '#score', /^40$/);
  await page.reload();
  await text(page, '#score', /^40$/);
  await text(page, '#status', /过关啦！获得 30 分/);
  await screenshot(page, { path: resolve(output, 'easy-win-landscape.png'), fullPage: true });
  await button(page, '热身').tap();
  await chosen(page, '热身');
  await text(page, '#progress-text', /^已填 0/);
  await button(page, '简单').tap();
  await chosen(page, '简单');
  await text(page, '#score', /^40$/);
  await text(page, '#status', /过关啦！获得 30 分/);
  console.log('PASS new-game confirmation/cancel · help/Escape · keyboard · 9×9 landscape complete · level resume · 9×9 one-time reward');
  await context.close();

  const previous = newGame();
  const warmup = puzzleFor('warmup');
  const previousRound = previous.rounds.warmup = newRound('warmup');
  const oldBlank = warmup.clues.indexOf(0);
  previousRound.hints = 2;
  previousRound.values[oldBlank] = warmup.solution[oldBlank];
  previousRound.undo.push({ index: oldBlank, value: 0, marks: 0 });
  const previousSession = await open(834, 1194, undefined, { key: SAVE_KEY, value: previous });
  const previousPage = previousSession.page;
  assert.equal(await boardId(previousPage), warmup.id);
  assert.equal(await cell(previousPage, oldBlank).innerText(), String(warmup.solution[oldBlank]));
  await button(previousPage, '↶ 撤销').tap();
  assert.equal(await cell(previousPage, oldBlank).innerText(), '');
  await button(previousPage, '换一题').tap();
  await button(previousPage, '继续这题').tap();
  await solve(previousPage, 'warmup');
  await text(previousPage, '#score', /^4$/);
  await previousPage.reload();
  await text(previousPage, '#status', /过关啦！获得 4 分/);
  const previousSave = await localSave(previousPage);
  assert.equal(previousSave.rounds.warmup.hints, 2);
  assert.deepEqual(Object.values(previousSave.rewards.months).flatMap(month => month.completions)
    .map(({ roundId, points }) => ({ roundId, points })), [{ roundId: warmup.id, points: 4 }]);
  await previousSession.context.close();
  console.log('PASS V5 warmup with hint history · filled cell and undo restored · discard confirmation · original 4-point award recorded once');

  const shared = await open(834, 1194, null, { key: V2_SAVE_KEY, value: v2Fixture() });
  const other = await shared.context.newPage();
  await other.goto(url);
  await other.locator('#board[data-puzzle-id]').waitFor();
  await cell(shared.page, 5).tap();
  await cell(other, 7).tap();
  await key(other, 4).tap();
  await shared.page.waitForFunction(() => document.getElementById('status').textContent.includes('已同步'));
  assert.equal(await cell(shared.page, 5).getAttribute('aria-pressed'), 'true');
  await key(shared.page, 3).tap();
  assert.equal(await cell(shared.page, 5).innerText(), '3');
  assert.equal(await cell(shared.page, 1).innerText(), '');
  await other.waitForFunction(() => document.querySelector('[data-index="5"]').textContent === '3');
  await button(other, '简单').tap();
  await shared.page.waitForFunction(() => document.getElementById('status').textContent.includes('请先选'));
  assert.equal(await key(shared.page, 2).isDisabled(), true);
  await other.evaluate(({ saveKey, lockKey }) => {
    // Pause a writer after publication to keep the other tab's redraw queued.
    void navigator.locks.request(lockKey, () => new Promise(resolve => {
      window.releaseSudokuTestLock = resolve;
      const snapshot = JSON.parse(localStorage.getItem(saveKey));
      snapshot.level = 'warmup';
      localStorage.setItem(saveKey, JSON.stringify(snapshot));
    }));
  }, { saveKey: FAMILY_SAVE_KEY, lockKey: V2_SAVE_KEY });
  await other.waitForFunction(() => typeof window.releaseSudokuTestLock === 'function');
  try {
    await text(shared.page, '#status', /题库加载中/);
    assert.equal(await shared.page.locator('#board').isVisible(), false);
    assert.equal(await button(shared.page, '检查').isDisabled(), true);
  } finally {
    await other.evaluate(() => window.releaseSudokuTestLock());
  }
  await shared.page.locator('#board[data-size="4"][data-puzzle-id]').waitFor();
  await shared.context.close();
  console.log('PASS same-round sync preserves selection · changed round requires a fresh selection · stale board disabled until serialized redraw');

  const december = new Date('2026-12-31T15:58:00Z');
  const january = new Date('2026-12-31T16:00:00Z');
  const nextWeek = new Date('2027-01-03T16:00:00Z');
  const monthlySave = v2Fixture();
  seedEarned(monthlySave, december.getTime(), 790);
  seedEarned(monthlySave, january.getTime(), 800, 100);
  const monthly = await open(834, 1194, undefined, { key: V2_SAVE_KEY, value: monthlySave });
  const child = monthly.page;
  const rewardDialog = child.locator('#reward-dialog');
  await child.clock.setFixedTime(december);
  await button(child, '每月挑战').tap();
  await text(child, '.month-summary', /2026 年 12 月.*北京时间/s);
  await text(child, '.month-summary', /本月累计 790 \/ 800 分/);
  await button(child, '家长设置').tap();
  await child.getByLabel('家长 PIN', { exact: true }).fill(testPin);
  await child.getByLabel('再输一次 PIN', { exact: true }).fill(testPin);
  await button(child, '建立 PIN').tap();
  await text(child, '#reward-message', /PIN 已建立/);
  assert.equal(await button(child, '新增礼物').count(), 0);
  await enterPin(child, anotherPin());
  await text(child, '#reward-message', /PIN 不正确/);
  assert.equal(await button(child, '新增礼物').count(), 0);
  assert.deepEqual((await localSave(child)).rewards.gifts, []);
  await enterPin(child, testPin);
  await text(child, '#reward-message', /试得太快/);
  await child.clock.setFixedTime(new Date(december.getTime() + 3000));
  await unlockGiftSettings(child);
  assert.equal(await button(child, '保存目标').count(), 0);
  await button(child, '新增礼物').tap();
  await child.getByLabel('礼物名称').fill('选故事');
  await child.getByLabel('兑换所需积分').fill('8');
  await button(child, '保存礼物').tap();
  await text(child, '#reward-message', /礼物已保存/);
  await button(child, '返回礼物').tap();
  assert.equal(await button(child, '兑换 选故事').isDisabled(), true);
  await text(child, '#reward-content', /再得 10 分解锁/);
  await screenshot(child, { path: resolve(output, 'gifts-locked.png'), fullPage: true });
  await button(child, '家长设置').tap();
  await child.locator('#reward-content input[type="password"]').waitFor();
  await unlockGiftSettings(child);
  await rewardDialog.getByRole('button', { name: '关闭', exact: true }).tap();
  await button(child, '6×6').tap();
  await child.locator('#board[data-size="6"][data-puzzle-id]').waitFor();
  await button(child, '进阶').tap();
  await chosen(child, '进阶');
  const medium = await currentPuzzle(child, 'medium6');
  const firstEmpty = medium.clues.indexOf(0);
  await cell(child, firstEmpty).tap();
  await button(child, '笔记').tap();
  await key(child, 6).tap();
  assert.match(await cell(child, firstEmpty).getAttribute('aria-label'), /笔记 6/);
  await button(child, '9×9').tap();
  await child.locator('#board[data-size="9"][data-puzzle-id]').waitFor();
  await button(child, '挑战').tap();
  await chosen(child, '挑战');
  const hard = await currentPuzzle(child, 'hard');
  const hardBlank = hard.clues.indexOf(0);
  await cell(child, hardBlank).tap();
  await key(child, hard.solution[hardBlank]).tap();
  await button(child, '6×6').tap();
  await child.locator('#board[data-size="6"][data-puzzle-id]').waitFor();
  assert.match(await cell(child, firstEmpty).getAttribute('aria-label'), /笔记 6/);
  await button(child, '挑战').tap();
  await chosen(child, '挑战');
  await button(child, '简单').tap();
  await chosen(child, '简单');
  await child.setViewportSize({ width: 1194, height: 834 });
  await solve(child, 'easy6');
  await text(child, '#score', /^1600$/);
  await text(child, '#status', /过关啦！获得 10 分/);
  await screenshot(child, { path: resolve(output, 'six-win-landscape.png'), fullPage: true });
  await child.reload();
  await text(child, '#status', /过关啦！获得 10 分/);
  await button(child, '9×9').tap();
  await text(child, `#board [data-index="${hardBlank}"]`, new RegExp(`^${hard.solution[hardBlank]}$`));
  await button(child, '6×6').tap();
  await text(child, '#status', /过关啦！获得 10 分/);
  console.log('PASS rectangular pencil notes · 6×6 three tiers · separate rounds/preferences · 6×6 touch completion, points and reload');

  const second = await monthly.context.newPage();
  await second.goto(url);
  assert.equal(await second.evaluate(() => Date.now()), december.getTime() + 3000);
  assert.equal(await child.evaluate(() => Boolean(navigator.locks)), true);
  await button(child, '礼物').tap();
  await button(child, '兑换 选故事').tap();
  await second.evaluate(lockKey => {
    void navigator.locks.request(lockKey, () => new Promise(resolve => {
      window.releaseGiftTestLock = resolve;
    }));
  }, V2_SAVE_KEY);
  await second.waitForFunction(() => typeof window.releaseGiftTestLock === 'function');
  try {
    await button(child, '确认兑换').tap();
    await rewardDialog.getByRole('button', { name: '关闭', exact: true }).tap();
    await button(child, '礼物').tap();
  } finally {
    await second.evaluate(() => window.releaseGiftTestLock());
  }
  await child.evaluate(lockKey => navigator.locks.request(lockKey, () => {}), V2_SAVE_KEY);
  await text(child, '.month-summary', /可兑换余额 800 分/);
  assert.equal((await localSave(child)).rewards.months['2026-12'].redemptions.length, 0);
  await rewardDialog.getByRole('button', { name: '关闭', exact: true }).tap();
  for (const tab of [child, second]) {
    await button(tab, '礼物').tap();
    await text(tab, '.month-summary', /可兑换余额 800 分/);
    await button(tab, '兑换 选故事').tap();
    await text(tab, '#reward-content', /用 8 分兑换「选故事」/);
  }
  await Promise.all([child, second].map(tab => button(tab, '确认兑换').evaluate(node => node.click())));
  for (const tab of [child, second]) {
    await text(tab, '.month-summary', /礼物已解锁.*可兑换余额 792 分/s);
    assert.equal(await tab.locator('#reward-content li').filter({ hasText: '使用 8 分' }).count(), 1);
    await text(tab, '#reward-content', /本周已兑/);
    assert.equal(await button(tab, '兑换 选故事').isDisabled(), true);
  }
  await child.reload();
  await button(child, '礼物').tap();
  await text(child, '.month-summary', /本月累计 800 \/ 800 分.*礼物已解锁.*可兑换余额 792 分/s);
  await screenshot(child, { path: resolve(output, 'gifts-redeemed.png'), fullPage: true });
  await child.clock.setFixedTime(january);
  await rewardDialog.getByRole('button', { name: '关闭', exact: true }).tap();
  await button(child, '礼物').tap();
  await text(child, '.month-summary', /2027 年 1 月.*本月累计 800 \/ 800 分.*可兑换余额 800 分/s);
  await child.locator('#reward-content details').last().evaluate(node => { node.open = true; });
  await text(child, '#reward-content', /选故事.*使用 8 分/s);
  assert.equal(await button(child, '兑换 选故事').isDisabled(), true);
  await button(child, '家长设置').tap();
  await unlockGiftSettings(child);
  await button(child, '编辑').tap();
  await child.getByLabel('礼物名称').fill('选电影');
  await child.getByLabel('兑换所需积分').fill('9');
  await button(child, '保存礼物').tap();
  await text(child, '#reward-content', /选电影/);
  await button(child, '下架').tap();
  await text(child, '#reward-content', /已下架/);
  await button(child, '上架').tap();
  await text(child, '#reward-message', /已上架/);
  await button(child, '返回礼物').tap();
  assert.equal(await button(child, '兑换 选电影').isDisabled(), true);
  await child.locator('#reward-content details').last().evaluate(node => { node.open = true; });
  await text(child, '#reward-content', /选故事.*使用 8 分/s);
  await child.clock.setFixedTime(nextWeek);
  await child.evaluate(() => window.dispatchEvent(new Event('focus')));
  await button(child, '兑换 选电影').tap();
  await button(child, '确认兑换').tap();
  await text(child, '.month-summary', /本月累计 800 \/ 800 分.*可兑换余额 791 分/s);
  await child.locator('#reward-content details').last().evaluate(node => { node.open = true; });
  await text(child, '#reward-content', /选电影.*使用 9 分.*选故事.*使用 8 分/s);
  await child.reload();
  await button(child, '礼物').tap();
  assert.equal(await button(child, '兑换 选电影').isDisabled(), true);
  await button(child, '家长设置').tap();
  await child.locator('#reward-content input[type="password"]').waitFor();
  await rewardDialog.getByRole('button', { name: '关闭', exact: true }).tap();
  await text(child, '#score', /^1600$/);
  await monthly.context.close();
  console.log(`PASS gift settings rejects wrong password and relocks · temporary local PIN unlocks and edits · actual touch solve reaches 800 · closing queued confirmation cancels it · two-tab redemption debits once · rename/reactivation and same-week month rollover preserve claim · next Beijing week redeems again`);

  const legacyGame = v2Fixture();
  const { lastLevels, rewards, ...legacy } = legacyGame;
  legacy.version = 1;
  legacy.score = 120;
  for (const tier of ['easy6', 'medium6', 'hard6']) delete legacy.rounds[tier];
  const migration = await open(834, 1194, null, { key: LEGACY_SAVE_KEY, value: legacy });
  await text(migration.page, '#score', /^120$/);
  await button(migration.page, '每月挑战').tap();
  await text(migration.page, '.month-summary', /本月累计 0 \/ 800 分/);
  await button(migration.page, '关闭').tap();
  await button(migration.page, '6×6').tap();
  await migration.page.locator('#board[data-size="6"]').waitFor();
  await migration.page.evaluate(({ key, save }) => localStorage.setItem(key, JSON.stringify(save)), {
    key: LEGACY_SAVE_KEY, save: { ...legacy, score: 199 },
  });
  await migration.page.reload();
  await migration.page.locator('#board[data-size="6"]').waitFor();
  await text(migration.page, '#score', /^120$/);
  await migration.context.close();
  console.log('PASS browser restores legacy total and zero monthly balance · an old tab write cannot replace the migrated save');

  const crossBand = historical => puzzleFromEntry(
    legacyEasySix.find(([id]) => id.startsWith(`lib-${historical}-`)));
  const settled = crossBand('easy6');
  const inFlight = crossBand('hard6');
  const otherInFlight = crossBand('medium6');
  function savedCatalogRound(puzzle, award) {
    return {
      id: puzzle.id, values: [...(award ? puzzle.solution : puzzle.clues)],
      marks: puzzle.clues.map(() => 0), hints: 0, undo: [], award, unlocked: [],
    };
  }
  const moved = savedCatalogRound(inFlight, 0);
  const movedBlank = inFlight.clues.indexOf(0);
  moved.values[movedBlank] = inFlight.solution[movedBlank];
  moved.hints = 1;
  moved.undo.push({ index: movedBlank, value: 0, marks: 0 });
  const queued = savedCatalogRound(otherInFlight, 0);
  const queuedBlank = otherInFlight.clues.indexOf(0);
  queued.marks[queuedBlank] = 1;
  const oldV3 = {
    ...v2Fixture(), version: 3, level: 'hard6', score: 20, wins: 1,
    lastLevels: { 6: 'hard6', 9: 'easy' }, completed: [settled.id], legacyHistoryIncomplete: false,
    rounds: Object.fromEntries(Object.keys(LEVELS).map(level => [level, null])),
  };
  oldV3.rounds.easy6 = savedCatalogRound(settled, 20);
  oldV3.rounds.hard6 = moved;
  oldV3.rounds.medium6 = queued;
  recordCompletion(oldV3.rewards, settled.id, 20, december.getTime());
  const historicalV3 = await open(834, 1194, undefined, {
    key: V3_SAVE_KEY, value: { ...oldV3, level: 'easy6', lastLevels: { 6: 'easy6', 9: 'easy' } },
  });
  assert.equal(await boardId(historicalV3.page), settled.id);
  await text(historicalV3.page, '#status', /获得 20 分/);
  await historicalV3.context.close();
  const migratedV3 = await open(834, 1194, undefined, { key: V3_SAVE_KEY, value: oldV3 });
  const v3Page = migratedV3.page;
  await chosen(v3Page, '简单');
  assert.equal(await boardId(v3Page), inFlight.id);
  await text(v3Page, '#score', /^20$/);
  assert.equal(await cell(v3Page, movedBlank).innerText(), String(inFlight.solution[movedBlank]));
  await openLibrary(v3Page);
  await libraryCounts(v3Page, 'easy6', 0);
  await closeLibrary(v3Page);
  await button(v3Page, '换一题').tap();
  await button(v3Page, '保留这题并继续另一题').tap();
  await changedBoard(v3Page, inFlight.id);
  assert.equal(await boardId(v3Page), queued.id);
  assert.match(await cell(v3Page, queuedBlank).getAttribute('aria-label'), /笔记 1/);
  await v3Page.reload();
  await v3Page.locator('#board[data-level="easy6"]').waitFor();
  assert.equal(await boardId(v3Page), queued.id);
  assert.match(await cell(v3Page, queuedBlank).getAttribute('aria-label'), /笔记 1/);
  await button(v3Page, '换一题').tap();
  await button(v3Page, '保留这题并继续另一题').tap();
  await changedBoard(v3Page, queued.id);
  assert.equal(await boardId(v3Page), inFlight.id);
  await v3Page.reload();
  await solve(v3Page, 'easy6');
  await text(v3Page, '#status', /获得 10 分/);
  await text(v3Page, '#score', /^30$/);
  await openLibrary(v3Page);
  await libraryCounts(v3Page, 'easy6', 0);
  await closeLibrary(v3Page);
  await button(v3Page, '换一题').tap();
  await button(v3Page, '换新题').tap();
  await changedBoard(v3Page, inFlight.id);
  const v3Next = await boardId(v3Page);
  assert.ok(catalogPuzzle('easy6', v3Next), 'ordinary next after an old win goes straight to the new catalog');
  assert.equal((await localSave(v3Page)).queuedRounds.easy6[0].id, queued.id);
  await text(v3Page, '#score', /^30$/);
  const { roundId, points, at, source } = (await localSave(v3Page)).rewards.months['2026-12'].completions[0];
  assert.deepEqual({ roundId, points, at, source }, { roundId: settled.id, points: 20, at: december.getTime(), source: 'sudoku' });
  await migratedV3.context.close();
  console.log('PASS v3 on-disk regroup · same-tier explicit resume and reload keep both old boards · historical +20 and old completion +10 preserved, new solved count stays 0 · ordinary next uses the new catalog');

  const [established, playing] = legacyMediumSix.slice(0, 2).map(puzzleFromEntry);
  const oldV4 = {
    ...oldV3, version: 4, level: 'medium6', score: 20, wins: 1,
    lastLevels: { 6: 'medium6', 9: 'easy' }, completed: [established.id], rewards: newRewards(),
    rounds: Object.fromEntries(Object.keys(LEVELS).map(level => [level, null])), queuedRounds: {},
  };
  const unfinished = savedCatalogRound(playing, 0);
  const lastOldBlank = playing.clues.lastIndexOf(0);
  for (const [index, clue] of playing.clues.entries()) {
    if (!clue && index !== lastOldBlank) unfinished.values[index] = playing.solution[index];
  }
  const earlierInsertion = playing.clues.indexOf(0);
  unfinished.undo.push({ index: earlierInsertion, value: 0, marks: 0 });
  unfinished.hints = 1;
  oldV4.rounds.medium6 = unfinished;
  recordCompletion(oldV4.rewards, established.id, 20, december.getTime());
  const oldShared = await open(1194, 834, undefined, { key: V4_SAVE_KEY, value: oldV4 });
  const oldTab = oldShared.page;
  assert.equal(await boardId(oldTab), playing.id);
  assert.equal(await cell(oldTab, earlierInsertion).innerText(), String(playing.solution[earlierInsertion]));
  await checkNewSixUsage(oldTab);

  const peer = await oldShared.context.newPage();
  await peer.goto(url);
  await peer.locator('#board[data-level="medium6"]').waitFor();
  for (const tab of [oldTab, peer]) {
    assert.equal(await boardId(tab), playing.id);
    await cell(tab, lastOldBlank).tap();
  }
  await Promise.all([oldTab, peer].map(tab =>
    key(tab, playing.solution[lastOldBlank]).evaluate(node => node.click())));
  for (const tab of [oldTab, peer]) {
    await text(tab, '#status', /过关啦！获得 20 分/);
    await text(tab, '#score', /^40$/);
    await dismissStarCardDialog(tab);
  }
  const savedV4 = await localSave(oldTab);
  assert.deepEqual(savedV4.completed, [established.id, playing.id]);
  const completions = Object.values(savedV4.rewards.months).flatMap(month => month.completions);
  assert.equal(completions.filter(entry => entry.roundId === playing.id && entry.points === 20).length, 1);
  await oldTab.reload();
  await text(oldTab, '#status', /过关啦！获得 20 分/);
  await checkNewSixUsage(oldTab);
  await button(oldTab, '换一题').tap();
  await changedBoard(oldTab, playing.id);
  const newMedium = await boardId(oldTab);
  assert.ok(catalogPuzzle('medium6', newMedium));
  await peer.waitForFunction(id => document.getElementById('board').dataset.puzzleId === id, newMedium);
  await peer.evaluate(({ key, save }) => {
    // Model an already-open baseline version writing its independent namespace.
    localStorage.setItem(key, JSON.stringify({ ...save, score: 21 }));
  }, { key: V4_SAVE_KEY, save: oldV4 });
  await Promise.all([oldTab.close(), peer.close()]);

  const reopened = await oldShared.context.newPage();
  await reopened.goto(url);
  await reopened.locator('#board[data-level="medium6"]').waitFor();
  assert.equal(await boardId(reopened), newMedium);
  await text(reopened, '#score', /^40$/);
  await button(reopened, '换一题').tap();
  await changedBoard(reopened, newMedium);
  assert.ok(catalogPuzzle('medium6', await boardId(reopened)));
  await oldShared.context.close();
  console.log('PASS production v4 save · old medium board and entered value restored · two-tab old completion scores current 20 exactly once · old history retained and excluded from new counts · refresh, next and reopening stay on new catalog despite stale baseline write');

  const fallbackSave = v2Fixture();
  const fallbackTime = new Date('2026-12-15T00:00:00Z');
  seedEarned(fallbackSave, fallbackTime.getTime(), 790);
  const { solution } = puzzleFor('warmup');
  fallbackSave.rounds.warmup.values = [...solution];
  fallbackSave.rounds.warmup.award = 10;
  fallbackSave.score += 10;
  fallbackSave.wins += 1;
  recordCompletion(fallbackSave.rewards, fallbackSave.rounds.warmup.id, 10, fallbackTime.getTime());
  setGift(fallbackSave.rewards, null, '选音乐', 3);
  const fallback = await open(834, 1194, () => Object.defineProperty(navigator, 'locks', { value: undefined }), {
    key: V2_SAVE_KEY, value: fallbackSave,
  });
  const fallbackOther = await fallback.context.newPage();
  await fallbackOther.goto(url);
  for (const tab of [fallback.page, fallbackOther]) {
    await tab.clock.setFixedTime(fallbackTime);
    await tab.waitForFunction(() => navigator.locks === undefined && indexedDB);
    await button(tab, '礼物').tap();
    await button(tab, '兑换 选音乐').tap();
  }
  await Promise.all([fallback.page, fallbackOther].map(tab => button(tab, '确认兑换').evaluate(node => node.click())));
  for (const tab of [fallback.page, fallbackOther]) {
    await text(tab, '.month-summary', /可兑换余额 797 分/);
    assert.equal(await tab.locator('#reward-content li').filter({ hasText: '使用 3 分' }).count(), 1);
  }
  await fallback.context.close();
  console.log('PASS IndexedDB fallback without Web Locks serializes the same gift across tabs');

  for (const [orientation, width, height, disableLocks] of [
    ['portrait', 834, 1194, false],
    ['landscape', 1194, 834, true],
  ]) {
    const { page, context } = await open(width, height, disableLocks
      ? () => Object.defineProperty(navigator, 'locks', { value: undefined }) : undefined);
    await page.waitForLoadState('networkidle');
    const loaded = await page.evaluate(() => performance.getEntriesByType('resource')
      .map(entry => new URL(entry.name).pathname).filter(pathname => pathname.includes('/library/')));
    // dino-two / dino-three are static imports of the shared family app (pre-star-card baseline).
    const publicAssets = ['dino-three', 'dino-two', 'manifest', 'membership', 'membership6-new',
      ...Object.keys(LEVELS), ...sixTiers.map(tier => tier.level + '-new')];
    assert.deepEqual([...new Set(loaded)].sort(), publicAssets.map(file => '/library/' + file + '.js').sort());
    await openLibrary(page);
    assert.equal(await page.locator('#library-usage tr').count(), 7);
    await text(page, '#library-dialog', /当前浏览器/);
    await libraryCounts(page, 'warmup', 0);
    const closeBounds = await page.locator('#library-close').boundingBox();
    assert.ok(closeBounds.height >= 44 && closeBounds.width >= 44);
    await screenshot(page, { path: resolve(output, `library-${orientation}.png`), fullPage: true });
    await closeLibrary(page);

    const dec = new Date('2026-12-31T15:59:59.999Z');
    const jan = new Date(dec.getTime() + 1);
    await page.clock.setFixedTime(dec);
    const first = await currentPuzzle(page, 'warmup');
    const last = first.clues.lastIndexOf(0);
    await solve(page, 'warmup', last);
    const other = await context.newPage();
    await other.clock.setFixedTime(dec);
    await other.goto(url);
    await other.locator('#board[data-puzzle-id]').waitFor();
    const observer = await context.newPage();
    await observer.goto(url);
    await observer.locator('#board[data-puzzle-id]').waitFor();
    await openLibrary(observer);
    await libraryCounts(observer, 'warmup', 0);
    for (const tab of [page, other]) await cell(tab, last).tap();
    await Promise.all([page, other].map(tab => key(tab, first.solution[last]).evaluate(node => node.click())));
    await libraryCounts(observer, 'warmup', 1);
    for (const tab of [page, other]) {
      await text(tab, '#score', /^10$/);
      await dismissStarCardDialog(tab);
    }
    const saved = await localSave(page);
    assert.deepEqual(saved.completed, [first.id]);
    assert.equal(saved.rewards.months['2026-12'].completions.length, 1);

    await page.clock.setFixedTime(jan);
    await page.reload();
    await page.locator('#board[data-puzzle-id]').waitFor();
    assert.equal(await boardId(page), first.id);
    await text(page, '#status', /过关啦/);
    await openLibrary(page);
    await libraryCounts(page, 'warmup', 1);
    await closeLibrary(page);
    await button(page, '每月挑战').tap();
    await text(page, '.month-summary', /2027 年 1 月.*本月累计 0/s);
    await page.locator('#reward-close').tap();
    await button(page, '换一题').tap();
    await changedBoard(page, first.id);
    await openLibrary(page);
    await libraryCounts(page, 'warmup', 1);
    await context.close();
    console.log(`PASS iPad ${orientation} · fixed catalog requests · touch library/solve/next · ${disableLocks ? 'IndexedDB' : 'Web Locks'} same-round finish scores once · observer counts · reload and Beijing rollover`);
  }

  const roster = await loadLibrary('warmup');
  const nearEnd = {
    ...v2Fixture(), version: 3,
    completed: roster.slice(0, -2).map(([id]) => id), legacyHistoryIncomplete: false,
    rounds: Object.fromEntries(Object.keys(LEVELS).map(level => [level, null])),
  };
  const { page: lastPage, context: lastContext } = await open(1194, 834, null, {
    key: SAVE_KEY, value: nearEnd,
  });
  const firstRemaining = await boardId(lastPage);
  assert.equal(firstRemaining, roster.at(-2)[0]);
  await button(lastPage, '换一题').tap();
  await changedBoard(lastPage, firstRemaining);
  const lastRemaining = await boardId(lastPage);
  assert.equal(lastRemaining, roster.at(-1)[0]);
  await button(lastPage, '换一题').tap();
  await changedBoard(lastPage, lastRemaining);
  assert.equal(await boardId(lastPage), firstRemaining);
  await openLibrary(lastPage);
  await libraryCounts(lastPage, 'warmup', roster.length - 2);
  await closeLibrary(lastPage);
  await solve(lastPage, 'warmup');
  await text(lastPage, '#score', /^10$/);
  await button(lastPage, '换一题').tap();
  await changedBoard(lastPage, firstRemaining);
  assert.equal(await boardId(lastPage), lastRemaining);
  await solve(lastPage, 'warmup');
  await text(lastPage, '#score', /^20$/);
  await button(lastPage, '换一题').tap();
  await text(lastPage, '#status', /^这档题已全部完成$/);
  assert.equal(await boardId(lastPage), lastRemaining);
  await openLibrary(lastPage);
  await libraryCounts(lastPage, 'warmup', roster.length);
  await closeLibrary(lastPage);
  await button(lastPage, '6×6').tap();
  await lastPage.locator('#board[data-size="6"][data-puzzle-id]').waitFor();
  await chosen(lastPage, '6×6');
  await lastContext.close();
  console.log('PASS skipped unsolved available again after wrap · exhausted count and message · no recycling · board sizes still selectable');

  const blocked = await open(375, 667, () => {
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('Storage unavailable'); } });
  });
  await text(blocked.page, '#save-warning', /无法保存/);
  await solve(blocked.page, 'warmup');
  await text(blocked.page, '#score', /^10$/);
  await blocked.context.close();
  const corrupt = await open(375, 667, () => localStorage.setItem('sudoku-star-garden-v1', 'broken'));
  await text(corrupt.page, '#save-warning', /无法保存/);
  assert.equal(await corrupt.page.locator('#board button').count(), 16);
  const blank = (await currentPuzzle(corrupt.page, 'warmup')).clues.indexOf(0);
  await cell(corrupt.page, blank).tap();
  await key(corrupt.page, 2).tap();
  assert.equal(await corrupt.page.locator('#save-warning').isVisible(), false);
  await corrupt.context.close();
  console.log('PASS unavailable storage keeps game playable · corrupt storage recovers on next save');

  assert.deepEqual(problems, []);
  assert.ok(requests.size >= 4);
  for (const request of requests) assert.equal(new URL(request).origin, new URL(url).origin);
  console.log(`PASS no browser/HTTP errors · ${requests.size} distinct requests, all same origin`);
} finally {
  await browser.close();
}
