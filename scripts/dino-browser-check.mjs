import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { LEVELS, puzzleFor } from '../dist/puzzles.js';
import { catalogPuzzle, loadLibrary } from '../dist/library.js';
import { FAMILY_SAVE_KEY } from '../dist/family.js';
import { SAVE_KEY, V2_SAVE_KEY } from '../dist/progress.js';
import { dismissStarCardDialog } from './star-dialog.mjs';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = process.env.SUDOKU_URL || 'http://127.0.0.1:8765/';
const origin = new URL(url).origin;
const evidence = new URL('../output/playwright/', import.meta.url);
await mkdir(evidence, { recursive: true });
const browser = await webkit.launch({ headless: true });
const base = 'bacd4056bb59992d4ec7d02533648264b65cc1e5';
const midnight = Date.parse('2026-12-31T16:00:00Z');
const initial = midnight - 20_000;
const problems = [];
const traffic = [];
const baseAssets = new Map();

const get = (page, id) => page.locator('#' + id);
const button = (page, name) => page.getByRole('button', { name, exact: true });
const tap = (page, id) => get(page, id).tap();
const observe = (page, id, pattern) => page.waitForFunction(({ id, pattern }) =>
  new RegExp(pattern).test(document.getElementById(id)?.innerText), { id, pattern: pattern.source });
const read = (page, key = FAMILY_SAVE_KEY) => page.evaluate(name => JSON.parse(localStorage.getItem(name)), key);
const monthEntries = save => Object.values(save.rewards.months).flatMap(record => record.completions);
const dinoEntries = save => monthEntries(save).filter(e => e.source === 'dino');
const setTime = (page, wall, monotonic = wall - initial) => page.evaluate(({ wall, monotonic }) => {
  localStorage.setItem('e2e-wall', String(wall));
  localStorage.setItem('e2e-monotonic', String(monotonic));
}, { wall, monotonic });
const screenshot = (page, name) => page.screenshot({ path: new URL(name + '.png', evidence).pathname });

async function open(width, height, { fallback = false } = {}) {
  const context = await browser.newContext({
    viewport: { width, height }, screen: { width, height },
    isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'zh-CN',
  });
  context.on('request', request => traffic.push({
    url: request.url(), method: request.method(), body: request.postData(),
  }));
  context.on('response', response => {
    if (response.status() >= 400) problems.push('HTTP ' + response.status() + ' ' + response.url());
  });
  context.on('page', page => page.on('pageerror', error => problems.push(error.message)));
  await context.addInitScript(({ initial, fallback }) => {
    if (fallback) Object.defineProperty(navigator, 'locks', { value: undefined });
    Date.now = () => Number(localStorage.getItem('e2e-wall') ?? initial);
    Object.defineProperty(performance, 'now', { value: () => Number(localStorage.getItem('e2e-monotonic') ?? 0) });
    const random = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = values => values instanceof Uint32Array ? values.fill(1) : random(values);
    const unexpected = () => { throw new Error('Unexpected media, speech or permission call'); };
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = unexpected;
    if (navigator.permissions) navigator.permissions.query = unexpected;
    window.SpeechRecognition = window.webkitSpeechRecognition = unexpected;
  }, { initial, fallback });
  await context.route('**/v7/**', async route => {
    const relative = new URL(route.request().url()).pathname.slice('/v7/'.length) || 'index.html';
    assert.match(relative, /^[a-z0-9/.-]+$/);
    if (!baseAssets.has(relative)) baseAssets.set(relative, execFileSync('git', ['show', base + ':dist/' + relative]));
    const types = { js: 'text/javascript', html: 'text/html', css: 'text/css' };
    await route.fulfill({ contentType: types[relative.split('.').at(-1)], body: baseAssets.get(relative) });
  });
  return context;
}

async function pageAt(context, path = '') {
  const page = await context.newPage();
  await page.goto(new URL(path, url).href);
  await page.locator('#board[data-puzzle-id]').waitFor({ state: 'attached' });
  return page;
}

async function solveSudoku(page) {
  const board = get(page, 'board');
  const level = await board.getAttribute('data-level');
  const id = await board.getAttribute('data-puzzle-id');
  await loadLibrary(level);
  const puzzle = id.startsWith('v1-') ? puzzleFor(level, Number(id.split('-').at(-1))) : catalogPuzzle(level, id);
  for (const [index, digit] of puzzle.clues.entries()) {
    if (digit) continue;
    await page.locator('#board button[data-index="' + index + '"]').tap();
    await page.getByRole('group', { name: '数字键' }).getByRole('button', { name: String(puzzle.solution[index]), exact: true }).tap();
  }
  await observe(page, 'status', /过关啦/);
  // Constellation draw modal steals pointer after first valid settlement.
  await dismissStarCardDialog(page);
}

async function submit(page, indices) {
  for (const index of indices) {
    const card = get(page, 'dino-cards').getByRole('button').nth(index);
    await card.tap();
    await card.and(page.locator('[aria-pressed="true"]')).waitFor();
  }
  await tap(page, 'dino-submit');
}

async function tableCards(page) {
  return page.evaluate(() => [...document.querySelectorAll('#dino-cards button')].map(node => Number(node.textContent)));
}

function answerCombos(cards, count) {
  const out = [];
  function walk(start, picked) {
    if (picked.length === count) {
      const values = picked.map(index => cards[index]);
      if (values.reduce((sum, value) => sum + value, 0) === 10) {
        const key = [...values].sort((a, b) => a - b).join('+');
        out.push({ key, indices: [...picked] });
      }
      return;
    }
    for (let index = start; index < cards.length; index += 1) walk(index + 1, [...picked, index]);
  }
  walk(0, []);
  return out;
}

function uniqueAnswers(cards, count) {
  const seen = new Map();
  for (const entry of answerCombos(cards, count)) {
    if (!seen.has(entry.key)) seen.set(entry.key, entry.indices);
  }
  return [...seen.entries()].map(([key, indices]) => ({ key, indices }));
}

async function holdLock(page) {
  await page.evaluate(name => {
    void navigator.locks.request(name, () => new Promise(resolve => { window.releaseTestLock = resolve; }));
  }, V2_SAVE_KEY);
  await page.waitForFunction(() => typeof window.releaseTestLock === 'function');
  return () => page.evaluate(() => window.releaseTestLock());
}

async function layout(page, name, width, height) {
  const sizes = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    cards: [...document.querySelectorAll('#dino-cards button')].map(n => n.getBoundingClientRect().toJSON()),
    confirm: document.getElementById('dino-submit').getBoundingClientRect().toJSON(),
  }));
  assert.equal(sizes.width, width);
  assert.equal(sizes.cards.length, 6);
  for (const target of [...sizes.cards, sizes.confirm]) {
    assert.ok(target.width >= 56 && target.height >= 48 && target.bottom < height && target.right <= width);
  }
  await screenshot(page, name);
}

async function seedV7(page) {
  await page.evaluate(async ({ key, tiers, now }) => {
    const { newGame, newRound } = await import('/v7/progress.js');
    const { recordCompletion, redemptionOffer, redeemGift, monthlyProgress, setGift } = await import('/v7/rewards.js');
    const game = newGame();
    const november = Date.parse('2026-11-15T12:00:00Z');
    const earn = (first, count, at) => {
      for (let serial = first; serial < first + count; serial += 1) {
        const round = newRound('warmup', serial);
        game.completed.push(round.id);
        recordCompletion(game.rewards, round.id, 10, at);
        game.wins += 1;
        game.score += 10;
      }
    };
    earn(1, 77, now);
    earn(100, 80, november);
    setGift(game.rewards, null, '测试礼物', 12);
    setGift(game.rewards, null, '以往的礼物', 3);
    redeemGift(game.rewards, redemptionOffer(monthlyProgress(game.rewards, november), game.rewards.gifts[1]), november);
    if (Object.keys(game.rounds).length !== tiers) throw new Error('Unexpected baseline shape');
    localStorage.setItem(key, JSON.stringify(game));
  }, { key: SAVE_KEY, tiers: Object.keys(LEVELS).length, now: initial });
  await page.reload();
  await page.locator('#board[data-puzzle-id]').waitFor();
  await solveSudoku(page);
}

try {
  const context = await open(834, 1194);
  const stale = await pageAt(context, 'v7/');
  await seedV7(stale);
  const oldSave = await read(stale, SAVE_KEY);
  assert.equal(oldSave.score, 1580);
  assert.equal(oldSave.rewards.months['2026-11'].redemptions.length, 1);

  const portrait = await pageAt(context);
  const migrated = await read(portrait);
  assert.deepEqual(migrated.completed, oldSave.completed);
  assert.deepEqual(migrated.rounds, oldSave.rounds);
  assert.deepEqual(migrated.rewards.gifts, oldSave.rewards.gifts);
  assert.equal(migrated.parent.pin, null);
  await tap(portrait, 'new');
  await solveSudoku(portrait);
  await observe(portrait, 'score', /^1590$/);
  await tap(stale, 'new');
  await solveSudoku(stale);
  assert.equal((await read(stale, SAVE_KEY)).score, 1590);
  assert.equal((await read(portrait)).score, 1590);
  console.log('PASS same-origin archived v7 app writes real v5 format; historical gift/redemption, boards, wins and points migrate once');

  await tap(portrait, 'choose-dino');
  const landscape = await pageAt(context, '#dino');
  await landscape.setViewportSize({ width: 1194, height: 834 });
  await observe(portrait, 'dino-quota', /15 题.*3 局/);
  const releaseStart = await holdLock(stale);
  await Promise.all([portrait, landscape].map(tab => get(tab, 'dino-two').evaluate(node => node.click())));
  await releaseStart();
  for (const tab of [portrait, landscape]) await observe(tab, 'dino-position', /第 1 \/ 5 题.*2 张/);
  let save = await read(portrait);
  assert.deepEqual(save.dino.usage, { day: '2026-12-31', questions: 1, starts: 1 });
  const firstId = save.dino.run.id;
  await layout(portrait, 'dino-ipad-portrait', 834, 1194);
  await layout(landscape, 'dino-ipad-landscape', 1194, 834);
  const firstCards = await tableCards(portrait);
  const firstAnswers = uniqueAnswers(firstCards, 2);
  assert.ok(firstAnswers.length >= 2, `need two answers, got ${firstCards}`);
  const [answerA, answerB] = firstAnswers;
  await submit(portrait, answerA.indices);
  await observe(portrait, 'dino-feedback', /基础 10 分 \+ 速度 5 分 = 15 分/);
  await submit(portrait, [...answerA.indices].reverse());
  await observe(portrait, 'dino-feedback', /已经找过.*0 分/);
  const sameKeyAlt = answerCombos(firstCards, 2).find(entry =>
    entry.key === answerA.key && entry.indices.join(',') !== answerA.indices.join(','));
  if (sameKeyAlt) {
    await submit(portrait, sameKeyAlt.indices);
    await observe(portrait, 'dino-feedback', /已经找过.*0 分/);
  }
  const wrong = [0, 1].every((index, slot) => answerA.indices[slot] === index) ? [0, 2] : [0, 1];
  const wrongSum = firstCards[wrong[0]] + firstCards[wrong[1]];
  assert.notEqual(wrongSum, 10);
  await submit(portrait, wrong);
  await observe(portrait, 'dino-feedback', new RegExp(`${wrongSum}，还没有凑成 10`));
  await setTime(portrait, initial + 11_000);
  await submit(portrait, answerB.indices);
  await observe(portrait, 'dino-feedback', /速度 0 分/);
  assert.equal((await read(portrait)).dino.run.score, 25);
  await get(portrait, 'dino-cards').getByRole('button').nth(answerB.indices[0]).tap();
  await tap(portrait, 'choose-sudoku');
  await observe(portrait, 'score', /^1590$/);
  await tap(portrait, 'choose-dino');
  await portrait.reload();
  await observe(portrait, 'dino-equation', new RegExp(`${firstCards[answerB.indices[0]]} \\+ □ = 10`));
  assert.equal((await read(portrait)).dino.run.id, firstId);
  await tap(portrait, 'dino-next');
  await observe(landscape, 'dino-position', /第 2 \/ 5/);
  assert.equal((await read(landscape)).dino.usage.questions, 2);
  await tap(portrait, 'dino-finish');
  await observe(landscape, 'dino-result-text', /本局 25 分.*基础 20 \+ 速度 5/);
  assert.ok((await read(portrait)).dino.last.draw?.id);
  assert.equal(dinoEntries(await read(portrait)).length, 1);

  await tap(landscape, 'gifts');
  await landscape.waitForFunction(() => document.querySelector('.month-summary')?.innerText.includes('815'));
  await button(landscape, '兑换 测试礼物').tap();
  await button(landscape, '确认兑换').tap();
  await observe(landscape, 'reward-message', /已兑换/);
  await landscape.waitForFunction(() => document.querySelector('.month-summary')?.innerText.includes('803'));
  const ledger = await get(landscape, 'reward-content').innerText();
  assert.match(ledger, /星星数独/);
  assert.match(ledger, /恐龙凑十/);
  assert.match(ledger, /\+25 分/);
  assert.match(ledger, /−12 分/);
  await tap(landscape, 'reward-close');
  console.log('PASS touch 2-card play, two distinct answers, physical duplicate and reversed duplicate, wrong answer, 5-to-0 speed, round scoring, reload/switch/second tab, combined 815 → 803 redemption');

  // Start the next round on the old civil day. Queue a genuine submit behind
  // the shared lock, then advance past the absolute deadline before it executes.
  await setTime(portrait, midnight - 5_000);
  await tap(portrait, 'dino-three');
  await observe(portrait, 'dino-position', /3 张/);
  const threeCards = await tableCards(portrait);
  const threeAnswers = uniqueAnswers(threeCards, 3);
  assert.ok(threeAnswers.length >= 1, `three-card answers missing for ${threeCards}`);
  await submit(portrait, threeAnswers[0].indices);
  await observe(portrait, 'dino-feedback', /速度 5 分/);
  const pending = threeAnswers[1]?.indices || threeAnswers[0].indices.map((index, slot) => (index + 1 + slot) % 6);
  for (const index of pending.slice(0, 3)) {
    const card = get(portrait, 'dino-cards').getByRole('button').nth(index);
    await card.tap();
    await card.and(portrait.locator('[aria-pressed="true"]')).waitFor();
  }
  save = await read(portrait);
  const timedId = save.dino.run.id;
  const deadline = save.dino.run.deadline;
  assert.equal(deadline, midnight + 55_000);
  assert.deepEqual(save.dino.usage, { day: '2026-12-31', questions: 3, starts: 2 });
  await setTime(portrait, midnight);
  await observe(landscape, 'dino-quota', /15 题.*3 局/);
  assert.equal((await read(landscape)).dino.run.id, timedId);
  const releaseEnd = await holdLock(stale);
  await get(portrait, 'dino-submit').evaluate(node => node.click());
  await setTime(portrait, deadline + 50);
  await releaseEnd();
  await observe(portrait, 'dino-result-text', /时间到啦.*0 分.*本局 15 分/);
  await portrait.reload();
  await landscape.reload();
  await observe(portrait, 'dino-result-text', /本局 15 分/);
  const expired = await read(portrait);
  assert.equal(expired.dino.last.at, deadline);
  assert.equal(expired.dino.run, null);
  assert.equal(expired.rewards.months['2027-01'].completions.filter(e => e.roundId === timedId).length, 1);

  // The archived v7 tab can write again but cannot replace any v6 data.
  await tap(stale, 'new');
  await solveSudoku(stale);
  assert.equal((await read(stale, SAVE_KEY)).score, 1600);
  const reopened = await pageAt(context, '#dino');
  await observe(reopened, 'dino-quota', /15 题.*3 局/);
  assert.equal((await read(reopened)).score, 1590);
  assert.equal(dinoEntries(await read(reopened)).length, 2);
  await tap(reopened, 'dino-two');
  await observe(reopened, 'dino-quota', /14 题.*2 局/);
  await reopened.close();
  const live = await read(landscape);
  assert.deepEqual(live.dino.usage, { day: '2027-01-01', questions: 1, starts: 1 });
  await setTime(landscape, midnight - 1, 80_000);
  const reloaded = await pageAt(context, '#dino');
  await observe(reloaded, 'dino-result-text', /时间到啦/);
  assert.notEqual((await read(reloaded)).dino.usage.day, '2026-12-31');
  await tap(reloaded, 'dino-two');
  await observe(reloaded, 'dino-notice', /时间往回调/);
  assert.equal((await read(reloaded)).dino.run, null);
  console.log('PASS Shanghai Dec 31 23:59:55 → Jan 1 00:00 quota; old run kept; 00:00:55.000 absolute settlement; queued late answer zero; two reloads and stale v7 writes; rollback cannot restart or reuse old day');

  const queuedPin = String(randomInt(100_000_000, 999_999_999));
  await tap(reloaded, 'gifts');
  await button(reloaded, '家长设置').tap();
  await reloaded.getByLabel('家长 PIN', { exact: true }).fill(queuedPin);
  await reloaded.getByLabel('再输一次 PIN', { exact: true }).fill(queuedPin);
  await button(reloaded, '建立 PIN').tap();
  await observe(reloaded, 'reward-message', /PIN 已建立/);
  await reloaded.getByLabel('家长 PIN', { exact: true }).fill(queuedPin);
  await button(reloaded, '解锁设置').tap();
  await button(reloaded, '保存恐龙设置').waitFor();
  await reloaded.getByLabel('每局秒数').fill('20');
  const releaseSettings = await holdLock(stale);
  try {
    await button(reloaded, '保存恐龙设置').tap();
    await tap(reloaded, 'reward-close');
    await tap(reloaded, 'choose-sudoku');
  } finally {
    await releaseSettings();
  }
  await reloaded.evaluate(name => navigator.locks.request(name, () => {}), V2_SAVE_KEY);
  assert.equal((await read(reloaded)).dino.settings.seconds, 60);
  console.log('PASS a queued settings change loses authorization if the parent closes settings or switches games before commit');

  const requestsWithHistory = traffic.length;
  const independent = await open(768, 1024);
  const fresh = await pageAt(independent, '#dino');
  await observe(fresh, 'dino-quota', /15 题.*3 局/);
  await tap(fresh, 'gifts');
  await observe(fresh, 'reward-content', /还没有可兑换的礼物/);
  await fresh.waitForLoadState('networkidle');
  const catalogPaths = requests => [...new Set(requests.map(request => new URL(request.url).pathname)
    .filter(path => path.startsWith('/library/')))].sort();
  assert.deepEqual(catalogPaths(traffic.slice(requestsWithHistory)), catalogPaths(traffic.slice(0, requestsWithHistory)));
  const empty = await read(fresh);
  assert.deepEqual(empty.rewards.gifts, []);
  assert.deepEqual(empty.rewards.months, {});
  assert.equal(empty.parent.pin, null);
  await independent.close();
  await context.close();

  const family = await open(1024, 768, { fallback: true });
  const parent = await pageAt(family, '#dino');
  const child = await pageAt(family, '#dino');
  const pin = String(randomInt(100_000_000, 999_999_999));
  const otherPin = String(Number(pin) + 1);
  await tap(parent, 'gifts');
  await button(parent, '家长设置').tap();
  await parent.getByLabel('家长 PIN', { exact: true }).fill(pin);
  await parent.getByLabel('再输一次 PIN', { exact: true }).fill(pin);
  await button(parent, '建立 PIN').tap();
  await observe(parent, 'reward-message', /PIN 已建立/);
  assert.equal(await button(parent, '保存恐龙设置').count(), 0);
  const storedPin = (await read(parent)).parent.pin;
  assert.match(storedPin.salt, /^[a-f0-9]{32}$/);
  assert.match(storedPin.digest, /^[a-f0-9]{64}$/);
  assert.ok(!Object.values(storedPin).includes(pin));
  const unlock = async (page, value) => {
    await page.getByLabel('家长 PIN', { exact: true }).fill(value);
    await button(page, '解锁设置').tap();
  };
  await unlock(parent, otherPin);
  await observe(parent, 'reward-message', /PIN 不正确/);
  await tap(child, 'gifts');
  await button(child, '家长设置').tap();
  await unlock(child, pin);
  await observe(child, 'reward-message', /试得太快/);
  assert.equal(await button(child, '保存恐龙设置').count(), 0);
  await setTime(parent, initial + 2_000);
  await unlock(parent, pin);
  await button(parent, '保存恐龙设置').waitFor();
  await parent.getByLabel('每局秒数').fill('10');
  await parent.getByLabel('每局最多发几题').fill('2');
  await parent.getByLabel('每天最多发几题').fill('2');
  await parent.getByLabel('每天最多开几局').fill('1');
  await button(parent, '保存恐龙设置').tap();
  await observe(parent, 'reward-message', /已保存/);
  await tap(parent, 'reward-close');
  await tap(child, 'reward-close');
  await Promise.all([parent, child].map(tab => get(tab, 'dino-three').evaluate(node => node.click())));
  await observe(parent, 'dino-position', /1 \/ 2 题.*3 张/);
  await observe(child, 'dino-quota', /1 题.*0 局/);
  const pinCards = await tableCards(child);
  const pinAnswers = uniqueAnswers(pinCards, 3);
  assert.ok(pinAnswers.length >= 2, `pin-flow answers missing for ${pinCards}`);
  await submit(child, pinAnswers[0].indices);
  await observe(child, 'dino-feedback', new RegExp(`${pinAnswers[0].key.replaceAll('+', ' \\+ ')} = 10`));
  await submit(child, pinAnswers[1].indices);
  await observe(child, 'dino-feedback', new RegExp(`${pinAnswers[1].key.replaceAll('+', ' \\+ ')} = 10`));
  assert.equal((await read(parent)).dino.usage.starts, 1);
  const originalDeadline = (await read(parent)).dino.run.deadline;

  await tap(parent, 'gifts');
  await button(parent, '家长设置').tap();
  await unlock(parent, pin);
  await button(parent, '保存恐龙设置').waitFor();
  await parent.getByLabel('每局秒数').fill('30');
  await parent.getByLabel('每局最多发几题').fill('3');
  await button(parent, '保存恐龙设置').tap();
  await observe(parent, 'reward-message', /已保存/);
  await parent.reload();
  assert.equal((await read(parent)).dino.run.deadline, originalDeadline);
  await observe(parent, 'dino-position', /1 \/ 2 题/);
  await tap(parent, 'gifts');
  await button(parent, '家长设置').tap();
  assert.equal(await button(parent, '保存恐龙设置').count(), 0);
  await tap(parent, 'reward-close');
  await tap(parent, 'dino-next');
  await observe(child, 'dino-quota', /0 题.*0 局/);
  await observe(child, 'dino-position', /2 \/ 2 题/);
  assert.equal(await get(child, 'dino-next').innerText(), '完成这局');
  await tap(child, 'dino-next');
  await observe(parent, 'dino-result-text', /玩完啦.*30 分/);
  await observe(parent, 'dino-limits', /今天的次数用完/);
  assert.equal(await get(parent, 'dino-three').isDisabled(), true);
  await tap(parent, 'choose-sudoku');
  await solveSudoku(parent);
  await observe(parent, 'score', /^10$/);
  await child.evaluate(() => localStorage.clear());
  await parent.getByRole('button', { name: '换一题', exact: true }).tap();
  assert.equal(await read(parent), null);
  await parent.reload();
  await parent.locator('#board[data-puzzle-id]').waitFor();
  await observe(parent, 'score', /^0$/);
  assert.equal((await read(parent)).parent.pin, null);
  await family.close();
  console.log('PASS separate browser empty; new local PIN requires verification; wrong/rapid cross-tab attempts blocked; correct PIN saves; refresh locks; locked IndexedDB parallel start, quota and next-run setting semantics; Sudoku unaffected; clearing local data is not undone by an open tab');

  assert.deepEqual(problems, []);
  for (const request of traffic) {
    const target = new URL(request.url);
    assert.equal(target.origin, origin);
    assert.equal(target.search, '');
    assert.equal(request.method, 'GET');
    assert.equal(request.body, null);
  }
  console.log('PASS ' + traffic.length + ' static-only GETs, zero requests with household data or cross-origin destinations, no media/speech/permission API invoked');
} finally {
  await browser.close();
}
