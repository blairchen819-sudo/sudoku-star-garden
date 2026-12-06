import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await webkit.launch({ headless: true });
const host = 'https://lobby-fixture.test/';
const key = 'sudoku-star-garden-v6';
const errors = [];
const privateRequests = [];
function chooseCards(cards, count, indices = [], start = 0) {
  if (indices.length === count) return indices.reduce((sum, i) => sum + cards[i], 0) === 10 ? indices : null;
  for (let index = start; index < cards.length; index++) {
    const result = chooseCards(cards, count, [...indices, index], index + 1);
    if (result) return result;
  }
  return null;
}

function chooseTwo(cards, count) {
  const found = new Map();
  (function walk(start, picked) {
    if (picked.length === count) {
      const values = picked.map(i => cards[i]);
      const key = [...values].sort((a, b) => a - b).join('+');
      if (values.reduce((sum, value) => sum + value, 0) === 10 && !found.has(key)) found.set(key, picked);
      return;
    }
    for (let index = start; index < cards.length; index++) walk(index + 1, [...picked, index]);
  })(0, []);
  return [...found.values()];
}

try {
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*', async route => {
    if (!route.request().url().startsWith(host)) return route.abort();
    const path = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    if (path.startsWith('api/') || path === 'private-client.js') privateRequests.push(path);
    if (!/^[a-z0-9_./-]+$/i.test(path) || path.includes('..')) return route.abort();
    const type = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp',
      mp3: 'audio/mpeg', svg: 'image/svg+xml' }[path.split('.').at(-1)] ?? 'application/octet-stream';
    try {
      const body = await readFile(new URL('../dist/' + path, import.meta.url));
      return route.fulfill({ contentType: type, body });
    } catch { return route.fulfill({ status: 404 }); }
  });
  await page.goto(host);
  const byId = id => page.locator('#' + id);
  const open = hash => page.locator(`#lobby a[href="#${hash}"]`).click();
  const back = () => byId('choose-lobby').click();
  const waitSave = expression => page.waitForFunction(({ key, expression }) => {
    const save = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (expression === 'egg-exit') return save.protection?.rounds.some(row =>
      row.game === 'egg-delivery' && row.end_reason === 'manual_exit');
    if (expression === 'limit') return save.protection?.settings['egg-delivery']?.dailyLimit === 1;
  }, { key, expression });
  const load = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);

  assert.equal(await page.locator('#lobby a[href^="#"]:visible').count(), 5);
  await open('sudoku');
  const cell = page.locator('#board .cell:not(.fixed)').first();
  await cell.click();
  await page.locator('#keypad button').first().click();
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('数字'));
  await byId('undo').click();
  await byId('notes').click();
  await page.locator('#keypad button').first().click();
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).rounds.warmup.marks.some(Boolean), key);
  await back();
  await open('sudoku');
  assert.ok((await load()).rounds.warmup.marks.some(Boolean));
  await back();

  await open('dino');
  for (const [difficulty, count] of [['two', 2], ['three', 3]]) {
    await byId('dino-' + difficulty).click();
    for (let question = 1; question <= 10; question++) {
      const buttons = page.locator('#dino-cards button');
      await buttons.nth(5).waitFor();
      const cards = (await buttons.allTextContents()).map(Number);
      assert.equal(cards.length, 6);
      // Two distinct combinations per question; the second one auto-advances.
      const [first, second] = chooseTwo(cards, count);
      assert.ok(first && second);
      for (const index of first) await buttons.nth(index).click();
      await byId('dino-submit').click();
      await page.locator('#dino-position').getByText('本题已找到 1 / 2 组').waitFor();
      for (const index of second) await buttons.nth(index).click();
      await byId('dino-submit').click();
      if (question < 10) await page.locator('#dino-position').getByText(`第 ${question + 1} 题`).waitFor();
    }
    await byId('dino-' + difficulty).waitFor();
    const result = (await load()).dino.last;
    assert.equal(result.completed, 10);
    assert.ok(result.draw?.id);
    assert.equal(result.credited, true);
  }
  await byId('dino-open-from-result').click();
  const voice = page.locator('.dino-voice-play');
  await voice.click();
  await page.waitForFunction(() => document.querySelector('.dino-voice-play')?.getAttribute('aria-pressed') === 'true');
  await byId('dino-album-close').click();
  await back();

  await open('egg-delivery');
  await byId('new-game-mode').selectOption('observation');
  const start = byId('new-game-options').getByRole('button', { name: '开始' });
  await start.click();
  await page.getByRole('button', { name: '结束本局' }).click();
  await waitSave('egg-exit');
  let save = await load();
  const [egg] = save.protection.rounds.filter(row => row.game === 'egg-delivery');
  assert.equal(egg.summary.points, 0);
  assert.equal(egg.events, undefined);
  await page.reload();
  assert.equal((await load()).protection.rounds.filter(row => row.game === 'egg-delivery').length, 1);
  await back();
  await open('insect-light');
  await page.getByRole('button', { name: '今日挑战' }).click();
  await page.getByRole('button', { name: '开始练习' }).click();
  await page.locator('.insect-target[data-signal="go"]').waitFor();
  await back();
  assert.equal((await load()).protection.rounds.filter(row => row.game === 'insect-light').length, 0);
  await open('number-detective');
  await byId('new-game-mode').selectOption('practice');
  await start.click();
  await page.getByRole('button', { name: '结束本局' }).click();
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).protection.rounds.some(row =>
    row.game === 'number-detective' && row.end_reason === 'manual_exit'), key);
  await back();

  await byId('limits-open').click();
  const dialog = byId('limits-dialog');
  for (const input of await dialog.locator('input[type=password]').all()) await input.fill('827361');
  await dialog.getByRole('button', { name: '建立 PIN' }).click();
  await dialog.getByRole('button', { name: '解锁限额设置' }).waitFor();
  await dialog.locator('input[type=password]').fill('827361');
  await dialog.getByRole('button', { name: '解锁限额设置' }).click();
  await dialog.getByLabel('恐龙送蛋每日次数').fill('1');
  await dialog.getByLabel('暂停昆虫红绿灯').check();
  await dialog.getByRole('button', { name: '保存每日限额' }).click();
  await waitSave('limit');
  await dialog.getByRole('button', { name: '关闭' }).click();
  await open('egg-delivery');
  await page.waitForFunction(() => document.querySelector('#new-game-options button').disabled);
  assert.match(await byId('new-game-quota').textContent(), /次数已用完/);
  await back();
  await open('insect-light');
  assert.match(await byId('new-game-quota').textContent(), /已由家长暂停/);
  await back();
  await open('number-detective');
  await byId('new-game-mode').selectOption('observation');
  await page.clock.install();
  await start.click();
  await page.getByRole('button', { name: '结束本局' }).waitFor();
  await page.clock.fastForward(121_000);
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).protection.rounds.some(row =>
    row.game === 'number-detective' && row.end_reason === 'timeout'), key);
  await back();
  await open('number-detective');
  await byId('new-game-mode').selectOption('practice');
  await start.click();
  const detectorPlay = byId('new-game-play');
  await detectorPlay.locator('.edu-game').waitFor();
  const plan = (await load()).protection.rounds.filter(row => row.game === 'number-detective').at(-1).plan;
  for (const question of plan.questions) {
    await detectorPlay.locator('.edu-controls button').first().click();
  }
  await page.waitForFunction(key => Object.values(JSON.parse(localStorage.getItem(key)).rewards.months)
    .some(month => month.completions.some(entry => entry.source === 'number-detective' && entry.points === 10)), key);
  await page.goto(host + '#dino');
  await byId('dino-title').waitFor();
  assert.deepEqual(errors, []);
  assert.deepEqual(privateRequests, []);
  console.log('WebKit 触摸 iPad：五入口、大厅往返、#dino、数独填数/撤销/笔记、凑十两档各完成 10 题及积分/抽卡/图鉴/配音、新局退出与超时、普通局统一积分、观察零分、刷新、PIN 限额拒绝、独立暂停、匿名无私库请求均通过。');
} catch (error) {
  if (errors.length) console.error(errors.join(
));
  throw error;
} finally {
  await browser.close();
}
