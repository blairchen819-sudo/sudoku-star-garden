// Headless check that normal Dino timeouts leave the protective daily start for a retry on the public build.
// Usage: node scripts/dino-retry-quota-browser.mjs [chromium|webkit]
// DINO_SITE_DIRECTORY serves a staged site root instead of dist/.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { FAMILY_SAVE_KEY, readFamily, remainingStarts } from '../dist/family.js';

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.argv[2] || 'chromium';
const site = process.env.DINO_SITE_DIRECTORY;
const dist = site ? pathToFileURL(site.replace(/\/$/, '') + '/') : new URL('../dist/', import.meta.url);
const evidence = new URL(`../output/dino-retry-quota/${site ? 'staged-' : ''}${engine}/`, import.meta.url);
await mkdir(evidence, { recursive: true });
const START = Date.parse('2026-12-06T08:00:00Z');
const NEXT_DAY = Date.parse('2026-12-06T16:00:05Z');
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg', json: 'application/json' };
const problems = [];
const passes = [];
const BASELINE_CSP = /^Connecting to '[^']+\/media\/dino\/[a-z]+\.webp' violates the following Content Security Policy directive: "connect-src 'none'"/;

const server = createServer(async (req, res) => {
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
const waitQuota = (page, count) => page.waitForFunction(expected =>
  document.querySelector('[data-quota="dino-ten"]')?.textContent === `今日剩余 ${expected} 次开局`, count,
  { timeout: 10_000, polling: 100 });
const save = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), FAMILY_SAVE_KEY);
const starts = async (page, at) => remainingStarts(readFamily(JSON.stringify(await save(page)), false), 'dino-ten', at);
const ledger = state => Object.values(state.rewards.months).flatMap(month => month.completions).filter(row => row.source === 'dino');
const cards = state => Object.values(state.dino.album.counts).reduce((sum, value) => sum + value, 0);
let now = START;
const setClock = (page, wall) => page.evaluate(({ wall, start }) => {
  localStorage.setItem('e2e-clock', JSON.stringify([wall, wall - start]));
}, { wall, start: START });

const context = await browser.newContext({ viewport: { width: 430, height: 900 }, locale: 'zh-CN' });
context.on('page', page => {
  page.on('pageerror', error => problems.push(`pageerror ${error.message}`));
  page.on('console', message => {
    if (message.type() === 'error' && !BASELINE_CSP.test(message.text()) &&
      !/^Refused to apply a stylesheet .* style-src/.test(message.text())) problems.push(`console ${message.text()}`);
  });
});
await context.addInitScript(({ start }) => {
  try {
    const clock = () => JSON.parse(localStorage.getItem('e2e-clock') ?? JSON.stringify([start, 0]));
    Date.now = () => clock()[0];
    Object.defineProperty(performance, 'now', { value: () => clock()[1] });
  } catch { /* about:blank has no storage */ }
}, { start: START });

async function dinoPage() {
  const page = await context.newPage();
  await page.goto(url + '#dino');
  await page.locator('#dino:not([hidden])').waitFor();
  return page;
}

async function combos(page) {
  const values = await page.$$eval('#dino-cards button', nodes => nodes.map(node => Number(node.textContent)));
  const count = Number(/选 (\d) 张/.exec(await text(page, 'dino-position'))[1]);
  const found = new Map();
  (function walk(start, picked) {
    if (picked.length === count) {
      const chosen = picked.map(index => values[index]);
      const key = [...chosen].sort((x, y) => x - y).join('+');
      if (chosen.reduce((sum, value) => sum + value, 0) === 10 && !found.has(key)) found.set(key, picked);
      return;
    }
    for (let index = start; index < values.length; index += 1) walk(index + 1, [...picked, index]);
  })(0, []);
  return [...found.values()];
}

async function submit(page, indexes) {
  for (const index of indexes) {
    await page.locator('#dino-cards button').nth(index).click();
    await page.locator(`#dino-cards button:nth-child(${index + 1})[aria-pressed="true"]`).waitFor();
  }
  await page.locator('#dino-submit:not([disabled])').click();
}

async function begin(page, total = 10) {
  await page.locator('#dino-two:not([disabled])').click();
  await page.locator('#dino-play:not([hidden])').waitFor();
  await waitText(page, 'dino-position', new RegExp(`第 1 题 · 已完成 0 / ${total}`));
}

async function complete(page) {
  await begin(page);
  for (let number = 1; number <= 10; number += 1) {
    now += 3_000;
    await setClock(page, now);
    const [first, second] = await combos(page);
    await submit(page, first);
    await waitText(page, 'dino-position', /本题已找到 1 \/ 2 组/);
    await submit(page, second);
    if (number < 10) await waitText(page, 'dino-position', new RegExp(`第 ${number + 1} 题`));
  }
  await page.locator('#dino-lobby:not([hidden])').waitFor();
  await waitText(page, 'dino-result-text', /这局完成啦/);
}

async function timeOut(page) {
  await begin(page);
  const { deadline } = (await save(page)).dino.run;
  now = deadline + 1;
  await setClock(page, now);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.locator('#dino-lobby:not([hidden])').waitFor();
  await waitText(page, 'dino-result-text', /20 秒到了，还没找齐两组不同的组合，这局未完成/);
  now += 5_000;
  await setClock(page, now);
}

const a = await dinoPage();
await waitQuota(a, 3);
await complete(a);
await complete(a);
await waitQuota(a, 1);
await waitText(a, 'dino-quota', /今日还剩 1 \/ 3 完整局/);
assert.equal(await starts(a, now), 1);
assert.equal(ledger(await save(a)).length, 2);
pass('two finished rounds: two completions, two cards, one protective start left');

let b;
for (let attempt = 1; attempt <= 4; attempt += 1) {
  await timeOut(a);
  await waitQuota(a, 1);
  await waitText(a, 'dino-quota', /今日还剩 1 \/ 3 完整局/);
  assert.equal(await a.locator('#dino-two').isEnabled(), true);
  assert.equal(await starts(a, now), 1);
  if (attempt === 2) {
    await a.reload();
    await a.locator('#dino:not([hidden])').waitFor();
    await waitQuota(a, 1);
  }
  if (attempt === 3) {
    b = await dinoPage();
    await waitQuota(b, 1);
    await waitText(b, 'dino-quota', /今日还剩 1 \/ 3 完整局/);
    assert.deepEqual(await save(b), await save(a));
  }
}
const afterTimeouts = await save(a);
assert.equal(afterTimeouts.protection.rounds.filter(row => row.end_reason === 'time').length, 4);
assert.equal(ledger(afterTimeouts).length, 2);
assert.equal(cards(afterTimeouts), 2);
await a.screenshot({ path: new URL('01-after-four-timeouts.png', evidence).pathname, fullPage: true });
pass('four consecutive timeouts, with a reload and a second tab in between, keep one start, the retry button, two completions and two cards');

await complete(b);
await waitQuota(b, 0);
await waitQuota(a, 0);
const settled = await save(b);
assert.equal(ledger(settled).length, 3);
assert.equal(new Set(ledger(settled).map(row => row.roundId)).size, 3);
assert.equal(cards(settled), 3);
assert.equal(settled.dino.usage.completes, 3);
assert.equal(await starts(b, now), 0);
pass(`the retry finishes in the second tab: one more completion (${settled.dino.last.score} points) and one more card, zero starts left`);

const blocked = async () => {
  await a.locator('#dino-two[disabled]').waitFor({ state: 'attached' });
  assert.equal(await a.locator('#dino-three').isDisabled(), true);
  assert.equal((await save(a)).dino.run, null);
};
await blocked();
await a.reload();
await a.locator('#dino:not([hidden])').waitFor();
await waitQuota(a, 0);
await blocked();
assert.deepEqual(await save(a), settled);
await a.screenshot({ path: new URL('02-zero-blocked.png', evidence).pathname, fullPage: true });
await b.close();
pass('zero balance blocks a new start; reload changes nothing');

now = NEXT_DAY;
await setClock(a, now);
await a.reload();
await a.locator('#dino:not([hidden])').waitFor();
await waitQuota(a, 3);
await waitText(a, 'dino-quota', /今日还剩 3 \/ 3 完整局/);
await timeOut(a);
await waitQuota(a, 3);
pass('the next Shanghai day restores three starts, and a timeout there still keeps all three');

await a.locator('#dino-variant').selectOption('observation');
await begin(a, 4);
await a.locator('#dino-finish').click();
await a.locator('#dino-lobby:not([hidden])').waitFor();
await waitQuota(a, 2);
await a.screenshot({ path: new URL('03-next-day-observation.png', evidence).pathname, fullPage: true });
pass('an observation round ended early still spends its start');

const sky = await context.newPage();
await sky.goto(url + '#sudoku');
await sky.locator('#star-album-open').click();
await sky.locator('#star-album[open]').waitFor();
assert.equal(await sky.locator('#star-album-title').innerText(), '星座图鉴');
await sky.screenshot({ path: new URL('04-constellation-album.png', evidence).pathname, fullPage: true });
pass('the constellation album still opens from the public sudoku page');

await context.close();
await browser.close();
server.close();
assert.deepEqual(problems, []);
await writeFile(new URL('summary.json', evidence), JSON.stringify({ engine, passes, problems }, null, 2));
console.log(`DONE ${engine} · ${passes.length} checks · evidence ${evidence.pathname}`);
