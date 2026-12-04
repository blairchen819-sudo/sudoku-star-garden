import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { puzzleFor } from '../public/puzzles.js';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = process.env.SUDOKU_URL || 'http://127.0.0.1:8765/';
const output = resolve(dirname(fileURLToPath(import.meta.url)), '../output/playwright');
const browser = await webkit.launch({ headless: true });
const problems = [];
const requests = new Set();
const dimensions = [
  ['ipad-portrait', 834, 1194, true],
  ['ipad-landscape', 1194, 834, true],
  ['ipad-small-portrait', 768, 1024, true],
  ['ipad-small-landscape', 1024, 768, true],
  ['phone-portrait', 375, 667, false],
];

async function open(width, height, init) {
  const context = await browser.newContext({
    viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2,
    isMobile: true, hasTouch: true, locale: 'zh-CN', reducedMotion: 'reduce',
  });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
  });
  page.on('request', (request) => requests.add(request.url()));
  const response = await page.goto(url);
  assert.equal(response.status(), 200);
  await page.getByRole('button', { name: '热身' }).waitFor();
  return { page, context };
}

const cell = (page, index) => page.locator(`#board [data-index="${index}"]`);
const key = (page, number) =>
  page.getByRole('group', { name: '数字键' }).getByRole('button', { name: String(number), exact: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function text(page, selector, expected) {
  assert.match(await page.locator(selector).innerText(), expected);
}

async function checkLayout(page, width, height, allVisible) {
  const layout = await page.evaluate(() => {
    const bounds = (element) => element.getBoundingClientRect().toJSON();
    return {
      viewportWidth: document.documentElement.clientWidth,
      viewportHeight: document.documentElement.clientHeight,
      contentWidth: document.documentElement.scrollWidth,
      board: bounds(document.getElementById('board')),
      targets: [...document.querySelectorAll('button:not(.cell):not(dialog button)')].map(bounds),
    };
  });
  assert.equal(layout.viewportWidth, width);
  assert.equal(layout.viewportHeight, height);
  assert.equal(layout.contentWidth, width, 'page has no horizontal overflow');
  assert.ok(Math.abs(layout.board.width - layout.board.height) < 1, 'board is square');
  assert.ok(layout.board.x >= 0 && layout.board.right <= width && layout.board.bottom <= height);
  for (const target of layout.targets) {
    assert.ok(target.height >= 44 && target.width >= 44, JSON.stringify(target));
    assert.ok(target.left >= 0 && target.right <= width);
    if (allVisible) assert.ok(target.bottom <= height, JSON.stringify(target));
  }
}

async function solve(page, level, serial = 0) {
  const { clues, solution } = puzzleFor(level, serial);
  for (const [index, clue] of clues.entries()) {
    if (!clue && (await cell(page, index).innerText()) !== String(solution[index])) {
      await cell(page, index).tap();
      await key(page, solution[index]).tap();
    }
  }
}

try {
  await mkdir(output, { recursive: true });
  console.log(`WebKit ${browser.version()} · headless · mobile touch · ${url}`);

  for (const [name, width, height, allVisible] of dimensions) {
    const { page, context } = await open(width, height);
    await checkLayout(page, width, height, allVisible);
    assert.equal(await page.locator('#board button').count(), 16);
    await button(page, '挑战').tap();
    await checkLayout(page, width, height, allVisible);
    assert.equal(await page.locator('#board button').count(), 81);
    assert.equal(await page.locator('#keypad button').count(), 9);
    const puzzle = puzzleFor('hard', 0);
    const blank = puzzle.clues.indexOf(0);
    await cell(page, blank).tap();
    await key(page, puzzle.solution[blank]).tap();
    assert.equal(await cell(page, blank).innerText(), String(puzzle.solution[blank]));
    await page.screenshot({ path: resolve(output, `${name}.png`), fullPage: true });
    console.log(`PASS ${name} ${width}×${height} · 4×4 / 9×9 · 44px controls · touch entry`);
    await context.close();
  }

  const { page, context } = await open(834, 1194);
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
  await button(page, '热身').tap();
  assert.match(await cell(page, 1).getAttribute('aria-label'), /笔记 2、3/);
  await button(page, '提示 2').tap();
  assert.equal(await cell(page, 1).innerText(), '2');
  await page.reload();
  assert.equal(await cell(page, 1).innerText(), '2');
  await button(page, '↶ 撤销').tap();
  assert.match(await cell(page, 1).getAttribute('aria-label'), /笔记 2、3/);
  await button(page, '提示 1').tap();
  assert.equal(await button(page, '提示 0').isDisabled(), true);
  await solve(page, 'warmup');
  await text(page, '#score', /^4$/);
  await text(page, '#status', /过关啦！获得 4 分.*第一颗星/);
  await page.screenshot({ path: resolve(output, 'warmup-win.png'), fullPage: true });
  await button(page, '贴纸册').tap();
  await text(page, '#modal-content', /已收集 1 \/ 6/);
  await page.screenshot({ path: resolve(output, 'stickers.png'), fullPage: true });
  await button(page, '关闭').tap();
  await page.reload();
  await text(page, '#score', /^4$/);
  assert.equal(await button(page, '↶ 撤销').isDisabled(), true);
  assert.equal(await key(page, 2).isDisabled(), true);
  assert.equal(await button(page, '检查').isDisabled(), true);
  console.log('PASS fixed clues · duplicate/check feedback · erase/undo · notes · hints · mid-game reload · 4×4 reward/sticker · win reload/no rescoring');

  await button(page, '换一题').tap();
  assert.equal(await page.locator('dialog').isVisible(), false);
  await cell(page, puzzleFor('warmup', 1).clues.indexOf(0)).tap();
  await key(page, 1).tap();
  await button(page, '换一题').tap();
  await button(page, '换新题').tap();
  assert.equal(await page.locator('dialog').isVisible(), false);
  await text(page, '#progress-text', /^已填 0/);
  await button(page, '怎么玩').tap();
  await text(page, '#modal-content', /粗线/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog').isVisible(), false);
  const start = puzzleFor('warmup', 2).clues.indexOf(0);
  await cell(page, start).focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await cell(page, start + 1).evaluate((element) => element === document.activeElement), true);
  await cell(page, start).focus();
  await page.keyboard.press(String(puzzleFor('warmup', 2).solution[start]));
  assert.equal(await cell(page, start).innerText(), String(puzzleFor('warmup', 2).solution[start]));
  await page.keyboard.press('Backspace');
  assert.equal(await cell(page, start).innerText(), '');

  await button(page, '进阶').tap();
  assert.equal(await page.locator('#board button').count(), 81);
  await button(page, '简单').tap();
  await page.setViewportSize({ width: 1194, height: 834 });
  await checkLayout(page, 1194, 834, true);
  await solve(page, 'easy');
  await text(page, '#score', /^24$/);
  await page.reload();
  await text(page, '#score', /^24$/);
  await text(page, '#status', /过关啦！获得 20 分/);
  await page.screenshot({ path: resolve(output, 'easy-win-landscape.png'), fullPage: true });
  await button(page, '热身').tap();
  await text(page, '#progress-text', /^已填 0/);
  await button(page, '简单').tap();
  await text(page, '#score', /^24$/);
  await text(page, '#status', /过关啦！获得 20 分/);
  console.log('PASS new-game confirmation/cancel · help/Escape · keyboard · 9×9 landscape complete · level resume · 9×9 one-time reward');
  await context.close();

  const shared = await open(834, 1194);
  const other = await shared.context.newPage();
  await other.goto(url);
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
  await shared.context.close();
  console.log('PASS same-round tab synchronization preserves selected cell · changed round requires a fresh cell selection');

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
  const blank = puzzleFor('warmup', 0).clues.indexOf(0);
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
