import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { puzzleFor } from '../dist/puzzles.js';
import { awardCompletion, LEGACY_SAVE_KEY, newGame, SAVE_KEY } from '../dist/progress.js';
import { setGift } from '../dist/rewards.js';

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
      targets: [...document.querySelectorAll('button:not(.cell):not(dialog button):not([hidden])')].map(bounds),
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
    await button(page, '6×6').tap();
    await page.locator('#board[data-size="6"]').waitFor();
    await checkLayout(page, width, height, allVisible);
    assert.equal(await page.locator('#board button').count(), 36);
    assert.equal(await page.locator('#keypad button').count(), 6);
    assert.equal(await page.locator('.box-right:not(.edge-right)').count(), 6);
    assert.equal(await page.locator('.box-bottom:not(.edge-bottom)').count(), 12);
    const six = puzzleFor('easy6');
    const sixBlank = six.clues.indexOf(0);
    await cell(page, sixBlank).tap();
    await key(page, six.solution[sixBlank]).tap();
    await text(page, `#board [data-index="${sixBlank}"]`, new RegExp(`^${six.solution[sixBlank]}$`));
    await page.screenshot({ path: resolve(output, `${name}-6x6.png`), fullPage: true });
    await button(page, '9×9').tap();
    await page.locator('#board[data-size="9"]').waitFor();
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
    console.log(`PASS ${name} ${width}×${height} · 4×4 / 6×6 / 9×9 · 44px controls · touch entry`);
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
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await cell(page, puzzleFor('warmup', 1).clues.indexOf(0)).tap();
  await key(page, 1).tap();
  await button(page, '换一题').tap();
  await button(page, '换新题').tap();
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await text(page, '#progress-text', /^已填 0/);
  await button(page, '怎么玩').tap();
  await text(page, '#modal-content', /2×2 的小宫/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog[open]').count(), 0);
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

  const monthly = await open(834, 1194);
  const child = monthly.page;
  const december = new Date('2026-12-31T15:59:59.999Z');
  const january = new Date(december.getTime() + 1);
  const rewardDialog = child.locator('#reward-dialog');
  await child.clock.setFixedTime(december);
  await button(child, '每月挑战').tap();
  await text(child, '.month-summary', /2026 年 12 月.*北京时间/s);
  await text(child, '.month-summary', /本月累计 0 \/ 100 分/);
  await button(child, '礼物设置').tap();
  await child.getByLabel('每月解锁目标（分）').fill('20');
  await button(child, '保存目标').tap();
  await text(child, '#reward-message', /目标已保存/);
  await button(child, '新增礼物').tap();
  await child.getByLabel('礼物名称').fill('选故事');
  await child.getByLabel('兑换所需积分').fill('8');
  await button(child, '保存礼物').tap();
  await text(child, '#reward-message', /礼物已保存/);
  await button(child, '返回礼物').tap();
  assert.equal(await button(child, '兑换 选故事').isDisabled(), true);
  await text(child, '#reward-content', /再得 20 分解锁 · 余额还差 8 分/);
  await child.screenshot({ path: resolve(output, 'gifts-locked.png'), fullPage: true });
  await rewardDialog.getByRole('button', { name: '关闭', exact: true }).tap();
  await button(child, '6×6').tap();
  await button(child, '进阶').tap();
  const medium = puzzleFor('medium6');
  const firstEmpty = medium.clues.indexOf(0);
  await cell(child, firstEmpty).tap();
  await button(child, '笔记').tap();
  await key(child, 6).tap();
  assert.match(await cell(child, firstEmpty).getAttribute('aria-label'), /笔记 6/);
  await button(child, '9×9').tap();
  await button(child, '挑战').tap();
  const hard = puzzleFor('hard');
  const hardBlank = hard.clues.indexOf(0);
  await cell(child, hardBlank).tap();
  await key(child, hard.solution[hardBlank]).tap();
  await button(child, '6×6').tap();
  assert.match(await cell(child, firstEmpty).getAttribute('aria-label'), /笔记 6/);
  await button(child, '挑战').tap();
  await button(child, '简单').tap();
  await child.setViewportSize({ width: 1194, height: 834 });
  await solve(child, 'easy6');
  await text(child, '#score', /^20$/);
  await text(child, '#status', /过关啦！获得 20 分/);
  await child.screenshot({ path: resolve(output, 'six-win-landscape.png'), fullPage: true });
  await child.reload();
  await text(child, '#status', /过关啦！获得 20 分/);
  await button(child, '9×9').tap();
  await text(child, `#board [data-index="${hardBlank}"]`, new RegExp(`^${hard.solution[hardBlank]}$`));
  await button(child, '6×6').tap();
  await text(child, '#status', /过关啦！获得 20 分/);
  console.log('PASS rectangular pencil notes · 6×6 three tiers · separate rounds/preferences · 6×6 touch completion, points and reload');

  const second = await monthly.context.newPage();
  await second.clock.setFixedTime(december);
  await second.goto(url);
  assert.equal(await child.evaluate(() => Boolean(navigator.locks)), true);
  for (const tab of [child, second]) {
    await button(tab, '礼物').tap();
    await text(tab, '.month-summary', /可兑换余额 20 分/);
    await button(tab, '兑换 选故事').tap();
    await text(tab, '#reward-content', /用 8 分兑换「选故事」/);
  }
  await Promise.all([child, second].map(tab => button(tab, '确认兑换').evaluate(node => node.click())));
  for (const tab of [child, second]) {
    await text(tab, '.month-summary', /礼物已解锁.*可兑换余额 12 分/s);
    assert.equal(await tab.locator('#reward-content li').filter({ hasText: '使用 8 分' }).count(), 1);
  }
  await child.reload();
  await button(child, '礼物').tap();
  await text(child, '.month-summary', /本月累计 20 \/ 20 分.*礼物已解锁.*可兑换余额 12 分/s);
  await child.screenshot({ path: resolve(output, 'gifts-redeemed.png'), fullPage: true });
  await button(child, '兑换 选故事').tap();
  await child.clock.setFixedTime(january);
  await button(child, '确认兑换').tap();
  await text(child, '#reward-message', /新月份/);
  await text(child, '.month-summary', /2027 年 1 月.*本月累计 0 \/ 20 分.*可兑换余额 0 分/s);
  await text(child, '#reward-content', /选故事.*使用 8 分/s);
  await button(child, '礼物设置').tap();
  await button(child, '编辑').tap();
  await child.getByLabel('礼物名称').fill('选电影');
  await child.getByLabel('兑换所需积分').fill('9');
  await button(child, '保存礼物').tap();
  await text(child, '#reward-content', /选电影/);
  await button(child, '停用').tap();
  await text(child, '#reward-content', /已停用/);
  await button(child, '返回礼物').tap();
  assert.equal(await button(child, '兑换 选电影').count(), 0);
  await text(child, '#reward-content', /选故事.*使用 8 分/s);
  await rewardDialog.getByRole('button', { name: '关闭', exact: true }).tap();
  await text(child, '#score', /^20$/);
  await monthly.context.close();
  console.log('PASS goal/gift forms · locked reasons · actual redemption · concurrent two-tab confirmation debits once · reload · Beijing rollover and stale confirmation · immutable history after edit/disable');

  const legacyGame = newGame();
  const { lastLevels, rewards, ...legacy } = legacyGame;
  legacy.version = 1;
  legacy.score = 120;
  for (const tier of ['easy6', 'medium6', 'hard6']) delete legacy.rounds[tier];
  const migration = await open(834, 1194);
  await migration.page.evaluate(({ key, save }) => localStorage.setItem(key, JSON.stringify(save)), {
    key: LEGACY_SAVE_KEY, save: legacy,
  });
  await migration.page.reload();
  await text(migration.page, '#score', /^120$/);
  await button(migration.page, '每月挑战').tap();
  await text(migration.page, '.month-summary', /本月累计 0 \/ 100 分/);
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

  const fallback = await open(834, 1194, () => Object.defineProperty(navigator, 'locks', { value: undefined }));
  const fallbackSave = newGame();
  fallbackSave.rewards.goal = 10;
  const { solution } = puzzleFor('warmup');
  fallbackSave.rounds.warmup.values = [...solution];
  awardCompletion(fallbackSave, 'warmup', solution);
  setGift(fallbackSave.rewards, null, '选音乐', 3);
  await fallback.page.evaluate(({ key, save }) => localStorage.setItem(key, JSON.stringify(save)), {
    key: SAVE_KEY, save: fallbackSave,
  });
  await fallback.page.reload();
  const fallbackOther = await fallback.context.newPage();
  await fallbackOther.goto(url);
  for (const tab of [fallback.page, fallbackOther]) {
    await tab.waitForFunction(() => navigator.locks === undefined && indexedDB);
    await button(tab, '礼物').tap();
    await button(tab, '兑换 选音乐').tap();
  }
  await Promise.all([fallback.page, fallbackOther].map(tab => button(tab, '确认兑换').evaluate(node => node.click())));
  for (const tab of [fallback.page, fallbackOther]) {
    await text(tab, '.month-summary', /可兑换余额 7 分/);
    assert.equal(await tab.locator('#reward-content li').filter({ hasText: '使用 3 分' }).count(), 1);
  }
  await fallback.context.close();
  console.log('PASS IndexedDB fallback without Web Locks serializes the same gift across tabs');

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
