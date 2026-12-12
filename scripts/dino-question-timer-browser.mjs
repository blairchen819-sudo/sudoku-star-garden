// Headless check of Dino Make Ten per-question timing on the public static build.
// Usage: node scripts/dino-question-timer-browser.mjs [chromium|webkit]
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { randomInt } from 'node:crypto';
import { FAMILY_SAVE_KEY, readFamily, reserveStart, serializeFamily } from '../dist/family.js';
import { startDino } from '../dist/dino.js';

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.argv[2] || 'chromium';
const dist = new URL('../dist/', import.meta.url);
const evidence = new URL(`../output/dino-question-timer/${engine}/`, import.meta.url);
await mkdir(evidence, { recursive: true });
const START = Date.parse('2026-12-06T08:00:00Z');
const Q = 20_000;
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg' };
const problems = [];
const baselineNotes = [];
const passes = [];
// Also logged by the untouched baseline build (6240dd6) after an offline reload cycle in Chromium.
const BASELINE_CSP = /^Connecting to '[^']+\/media\/dino\/[a-z]+\.webp' violates the following Content Security Policy directive: "connect-src 'none'"/;

// WebKit cannot reload under Playwright's setOffline, so it loses the network by connection reset instead.
let outage = false;
const server = createServer(async (req, res) => {
  if (outage) return req.socket.destroy();
  const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1) || 'index.html';
  if (path.split('/').includes('..')) return res.writeHead(404).end();
  try {
    const body = await readFile(new URL(path, dist));
    res.writeHead(200, { 'Content-Type': types[path.split('.').at(-1)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await playwright[engine].launch({ headless: true });

const pass = message => {
  passes.push(message);
  console.log(`PASS ${engine} · ${message}`);
};
const text = (page, id) => page.locator('#' + id).innerText();
const waitText = (page, id, pattern) => page.waitForFunction(({ id, source }) =>
  new RegExp(source).test(document.getElementById(id)?.textContent ?? ''), { id, source: pattern.source },
  { timeout: 10_000, polling: 100 });
const save = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), FAMILY_SAVE_KEY);
// Wall and monotonic time move together in one key so another tab never reads a torn pair.
const setClock = (page, wall) => page.evaluate(({ wall, start }) => {
  localStorage.setItem('e2e-clock', JSON.stringify([wall, wall - start]));
}, { wall, start: START });
// WebKit reports Playwright's screenshot stylesheet as a style-src refusal under the page CSP.
let shooting = false;
const toolNotes = [];
async function shot(page, name) {
  shooting = true;
  try {
    await page.screenshot({ path: new URL(name + '.png', evidence).pathname, fullPage: true });
    await page.waitForTimeout(50);
  } finally {
    shooting = false;
  }
}

async function open({ seed } = {}) {
  const context = await browser.newContext({ viewport: { width: 430, height: 900 }, locale: 'zh-CN', serviceWorkers: 'allow' });
  context.on('page', page => {
    page.on('pageerror', error => problems.push(`${engine} after "${passes.at(-1) ?? 'start'}" pageerror ${error.message}`));
    page.on('console', message => {
      if (message.type() !== 'error') return;
      if (BASELINE_CSP.test(message.text())) return baselineNotes.push(message.text());
      if (shooting && /^Refused to apply a stylesheet .* style-src/.test(message.text())) return toolNotes.push(message.text());
      problems.push(`${engine} after "${passes.at(-1) ?? 'start'}" ${page.url()} console ${message.text()}`);
    });
  });
  await context.addInitScript(({ start, seed, key }) => {
    try {
      if (seed && !localStorage.getItem('e2e-seeded')) {
        localStorage.setItem(key, seed);
        localStorage.setItem('e2e-seeded', '1');
      }
      const clock = () => JSON.parse(localStorage.getItem('e2e-clock') ?? JSON.stringify([start, 0]));
      Date.now = () => clock()[0];
      Object.defineProperty(performance, 'now', { value: () => clock()[1] });
    } catch { /* about:blank has no storage */ }
  }, { start: START, seed, key: FAMILY_SAVE_KEY });
  return context;
}

async function dinoPage(context, path = '#dino') {
  const page = await context.newPage();
  await page.goto(url + path);
  if (path === '#dino') await page.locator('#dino:not([hidden])').waitFor();
  return page;
}

// Distinct value combinations on the table, as card indexes.
async function combos(page) {
  const cards = await page.$$eval('#dino-cards button', nodes => nodes.map(node => Number(node.textContent)));
  const count = Number(/选 (\d) 张/.exec(await text(page, 'dino-position'))[1]);
  const found = new Map();
  (function walk(start, picked) {
    if (picked.length === count) {
      const values = picked.map(index => cards[index]);
      const key = [...values].sort((a, b) => a - b).join('+');
      if (values.reduce((sum, value) => sum + value, 0) === 10 && !found.has(key)) found.set(key, picked);
      return;
    }
    for (let index = start; index < cards.length; index += 1) walk(index + 1, [...picked, index]);
  })(0, []);
  return [...found.values()];
}

async function submit(page, indexes) {
  for (const index of indexes) {
    const card = page.locator('#dino-cards button').nth(index);
    await card.click();
    await page.locator(`#dino-cards button:nth-child(${index + 1})[aria-pressed="true"]`).waitFor();
  }
  await page.locator('#dino-submit:not([disabled])').click();
}

async function clearQuestion(page) {
  const number = Number(/第 (\d+) 题/.exec(await text(page, 'dino-position'))[1]);
  const [first, second] = await combos(page);
  await submit(page, first);
  await waitText(page, 'dino-position', /本题已找到 1 \/ 2 组/);
  await submit(page, second);
  if (number < 10) await waitText(page, 'dino-position', new RegExp(`第 ${number + 1} 题`));
  return number;
}

const context = await open();
const lobby = await dinoPage(context, '');
let offlineShell = false;
try {
  await waitText(lobby, 'public-offline-status', /离线游戏文件已就绪/);
  offlineShell = true;
} catch { /* WebKit headless may not finish the worker install; the offline step is then skipped. */ }
await lobby.close();

const a = await dinoPage(context);
await waitText(a, 'dino-limits', /每题 20 秒，找出 2 组不同的凑十组合就自动进下一题/);
await shot(a, '01-lobby');
await a.locator('#dino-two').click();
await a.locator('#dino-play:not([hidden])').waitFor();
assert.equal(await text(a, 'dino-time'), '20');
assert.equal(await a.locator('#dino-next').isHidden(), true);
await waitText(a, 'dino-position', /第 1 题 · 已完成 0 \/ 10 · 选 2 张 · 本题已找到 0 \/ 2 组/);
await shot(a, '02-question-start');
pass('normal start shows a 20-second question clock, no whole-round control and no next button');

const [first, second] = await combos(a);
await submit(a, first);
await waitText(a, 'dino-feedback', /再找一组不同的/);
await submit(a, [...first].reverse());
await waitText(a, 'dino-feedback', /已经找过/);
await waitText(a, 'dino-position', /第 1 题 .*本题已找到 1 \/ 2 组/);
pass('one combination and a reordered repeat keep the same question');

await setClock(a, START + 15_000);
await waitText(a, 'dino-time', /^5$/);
await a.reload();
await a.locator('#dino-play:not([hidden])').waitFor();
await waitText(a, 'dino-time', /^5$/);
await waitText(a, 'dino-position', /第 1 题 .*本题已找到 1 \/ 2 组/);
pass('reload at 15 s keeps the same question, its found combination and 5 s left');

await submit(a, second);
await waitText(a, 'dino-position', /第 2 题 · 已完成 1 \/ 10/);
await waitText(a, 'dino-time', /^20$/);
await waitText(a, 'dino-feedback', /第 1 题找齐两组/);
assert.equal((await save(a)).dino.run.deadline, START + 15_000 + Q);
await shot(a, '03-auto-advance');
pass('second distinct combination at 15 s auto-advances; question 2 restarts at 20 s');

const b = await dinoPage(context);
await waitText(b, 'dino-position', /第 2 题/);
await setClock(a, START + 20_000);
await clearQuestion(a);
await waitText(b, 'dino-position', /第 3 题 · 已完成 2 \/ 10/);
await waitText(b, 'dino-time', /^20$/);
await setClock(b, START + 24_000);
await clearQuestion(b);
await waitText(a, 'dino-position', /第 4 题 · 已完成 3 \/ 10/);
const shared = await save(a);
assert.equal(shared.dino.run.deadline, START + 24_000 + Q);
assert.equal(shared.protection.rounds.filter(row => row.game === 'dino-ten').length, 1);
await b.close();
pass('two tabs share one round: each tab sees the other tab\'s auto-advance and the same deadline');

if (offlineShell) {
  const offline = async value => engine === 'webkit' ? (outage = value) : context.setOffline(value);
  await offline(true);
  await setClock(a, START + 30_000);
  await a.reload();
  await a.locator('#dino-play:not([hidden])').waitFor();
  await waitText(a, 'dino-time', /^14$/);
  await clearQuestion(a);
  await waitText(a, 'dino-time', /^20$/);
  await offline(false);
  await a.reload();
  await waitText(a, 'dino-position', /第 5 题 · 已完成 4 \/ 10/);
  await waitText(a, 'dino-time', /^20$/);
  pass('offline reload keeps the question deadline; play continues offline and reads back after reconnect');
} else {
  await setClock(a, START + 30_000);
  await clearQuestion(a);
  console.log(`SKIP ${engine} · offline reload (service worker not ready in this engine)`);
}

const deadline = (await save(a)).dino.run.deadline;
await setClock(a, deadline + 1);
await a.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
await a.locator('#dino-lobby:not([hidden])').waitFor();
await waitText(a, 'dino-result-text', /第 5 题 20 秒到了，还没找齐两组不同的组合，这局未完成/);
await waitText(a, 'dino-result-text', /只完成了 4 \/ 10 题，不抽卡、不计入今日三局/);
await waitText(a, 'dino-quota', /今日还剩 3 \/ 3 完整局/);
const timedOut = await save(a);
assert.equal(timedOut.dino.last.reason, 'time');
assert.equal(timedOut.dino.last.at, deadline);
assert.equal(timedOut.dino.usage.completes, 0);
assert.equal(Object.values(timedOut.rewards.months).flatMap(month => month.completions).length, 0);
assert.deepEqual(timedOut.dino.album.counts, {});
assert.equal(timedOut.protection.rounds.find(row => row.round_id === timedOut.dino.last.id).end_reason, 'time');
assert.equal(await a.locator('#dino-two').isEnabled(), true);
await shot(a, '04-timeout');
pass('returning to the tab after the deadline ends the round with the reason; quota 3/3, no points, no card, retry enabled');

let now = deadline + 5_000;
await setClock(a, now);
await a.locator('#dino-three').click();
await a.locator('#dino-play:not([hidden])').waitFor();
await waitText(a, 'dino-time', /^20$/);
for (let number = 1; number <= 10; number += 1) {
  now += 3_000;
  await setClock(a, now);
  await clearQuestion(a);
}
await a.locator('#dino-lobby:not([hidden])').waitFor();
await waitText(a, 'dino-result-text', /这局完成啦！ 完成了 10 题/);
await waitText(a, 'dino-quota', /今日还剩 2 \/ 3 完整局/);
await a.locator('#dino-draw:not([hidden])').waitFor();
const settled = await save(a);
const entries = Object.values(settled.rewards.months).flatMap(month => month.completions).filter(row => row.source === 'dino');
assert.equal(entries.length, 1);
assert.equal(entries[0].points, settled.dino.last.score);
assert.deepEqual([settled.dino.last.score, settled.dino.last.base, settled.dino.last.bonus], [5, 5, 0]);
assert.equal(settled.dino.last.completed, 10);
assert.equal(Object.values(settled.dino.album.counts).reduce((sum, value) => sum + value, 0), 1);
await shot(a, '05-complete');
await a.reload();
await waitText(a, 'dino-result-text', /这局完成啦/);
const reread = await save(a);
assert.equal(Object.values(reread.rewards.months).flatMap(month => month.completions).length, 1);
assert.deepEqual(reread.dino.album, settled.dino.album);
pass(`ten cleared pick-3 questions settle once: ${settled.dino.last.score} points, one card, quota 2/3; reload adds nothing`);

const pin = String(randomInt(100_000_000, 999_999_999));
await a.locator('#gifts').click();
await a.getByRole('button', { name: '家长设置', exact: true }).click();
await a.getByLabel('家长 PIN', { exact: true }).fill(pin);
await a.getByLabel('再输一次 PIN', { exact: true }).fill(pin);
await a.getByRole('button', { name: '建立 PIN', exact: true }).click();
await waitText(a, 'reward-message', /PIN 已建立/);
await a.getByLabel('家长 PIN', { exact: true }).fill(pin);
await a.getByRole('button', { name: '解锁设置', exact: true }).click();
await a.getByRole('heading', { name: '礼物管理' }).waitFor();
assert.equal(await a.getByLabel('每局秒数').count(), 0);
assert.equal(await a.getByRole('button', { name: '保存恐龙设置' }).count(), 0);
assert.match(await a.locator('#reward-content').innerText(), /每题 20 秒，找出 2 组不同的凑十组合就自动进下一题/);
await shot(a, '06-parent-settings');
pass('parent settings show the fixed per-question rule and no whole-round seconds control');
await context.close();

// A round in flight from the previous release keeps its own whole-round clock.
const legacy = readFamily(null, true);
legacy.dino.settings.seconds = 300;
startDino(legacy.dino, 2, START, 'dino:legacy-tab', Array.from({ length: 50 }, (_, index) => index));
const { run } = legacy.dino;
delete run.questionMs;
delete run.limit;
run.settings = { ...run.settings, seconds: 300 };
run.deadline = START + 300_000;
reserveStart(legacy, 'dino-ten', 'practice', START, run.id, { difficulty: 2, deadline: run.deadline, questions: run.questions });
const legacyContext = await open({ seed: serializeFamily(legacy) });
const old = await dinoPage(legacyContext);
await old.locator('#dino-play:not([hidden])').waitFor();
await waitText(old, 'dino-time', /^300$/);
assert.equal(await old.locator('#dino-next').isVisible(), true);
assert.doesNotMatch(await text(old, 'dino-position'), /本题已找到/);
const [legacyAnswer] = await combos(old);
await submit(old, legacyAnswer);
await old.locator('#dino-next:not([disabled])').click();
await waitText(old, 'dino-position', /第 2 题 · 已完成 1 \/ 10/);
await waitText(old, 'dino-time', /^300$/);
await setClock(old, START + 300_000);
await old.locator('#dino-lobby:not([hidden])').waitFor();
await waitText(old, 'dino-result-text', /时间到啦，这局未完成。/);
const legacyEnd = await save(old);
assert.equal(legacyEnd.dino.usage.completes, 0);
assert.equal(Object.values(legacyEnd.rewards.months).flatMap(month => month.completions).length, 0);
await shot(old, '07-legacy-run');
pass('a pre-update in-flight round keeps its 300 s whole-round clock and one-answer next button, then times out without spending a slot');
await legacyContext.close();

await browser.close();
server.close();
assert.deepEqual(problems, []);
await writeFile(new URL('summary.json', evidence), JSON.stringify({ engine, passes, problems, baselineNotes, toolNotes }, null, 2));
if (baselineNotes.length) console.log(`NOTE ${engine} · ${baselineNotes.length} baseline offline-cache CSP console line(s), same as 6240dd6`);
console.log(`DONE ${engine} · ${passes.length} checks · evidence ${evidence.pathname}`);
