// Headless check of the fixed 5-point Dino Make Ten round on the public build.
// Usage: node scripts/dino-fixed-score-browser.mjs [chromium|webkit]
// Set DINO_OLD_DIST to an extracted dist/ of the previous release (for example
// `git archive 4649e65 dist | tar -x -C /tmp/v19`) to add the cross-version tab checks.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { FAMILY_SAVE_KEY, readFamily, reserveStart, serializeFamily } from '../dist/family.js';
import { currentQuestion, dinoAction, startDino } from '../dist/dino.js';
import { recordCompletion, redeemGift, redemptionOffer, monthlyProgress, setGift } from '../dist/rewards.js';
import { applyDraw } from '../dist/dino-album.js';

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.argv[2] || 'chromium';
const dist = new URL('../dist/', import.meta.url);
const oldDist = process.env.DINO_OLD_DIST ? pathToFileURL(process.env.DINO_OLD_DIST.replace(/\/$/, '') + '/') : null;
const evidence = new URL(`../output/evidence/dino-fixed-score/public-${engine}/`, import.meta.url);
await mkdir(evidence, { recursive: true });
const START = Date.parse('2026-12-06T08:00:00Z');
const Q = 20_000;
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg', svg: 'image/svg+xml', json: 'application/json', txt: 'text/plain' };
const problems = [];
const notes = [];
const passes = [];
// Card images fetched under the public page's connect-src 'none'; image loading is untouched by this change.
const BASELINE_CSP = /^Connecting to '[^']+\/media\/dino\/[a-z]+\.webp' violates the following Content Security Policy directive: "connect-src 'none'"|^Refused to connect to \S+\/media\/dino\/[a-z]+\.webp because it does not appear in the connect-src directive|^Failed to load resource: Blocked by Content Security Policy\.$/;

let serveOld = false;
let canonicalCredits = true;
const server = createServer(async (req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1) || 'index.html';
  if (path.split('/').includes('..')) return res.writeHead(404).end();
  // Sites serves .html pages at their canonical extensionless URL.
  if (canonicalCredits && path === 'media/constellations/credits.html') return res.writeHead(307, { Location: '/media/constellations/credits' }).end();
  if (path === 'media/constellations/credits') path += '.html';
  try {
    const body = await readFile(new URL(path, serveOld ? oldDist : dist));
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
const setClock = (page, wall) => page.evaluate(({ wall, start }) => {
  localStorage.setItem('e2e-clock', JSON.stringify([wall, wall - start]));
}, { wall, start: START });
const dinoEntries = family => Object.values(family.rewards.months).flatMap(month => month.completions)
  .filter(row => row.source === 'dino');
const cardTotal = family => Object.values(family.dino.album.counts).reduce((sum, value) => sum + value, 0);
const available = family => monthlyProgress(family.rewards, START).available;
let shooting = false;
async function shot(page, name) {
  shooting = true;
  try {
    await page.screenshot({ path: new URL(name + '.png', evidence).pathname, fullPage: true });
    await page.waitForTimeout(50);
  } finally {
    shooting = false;
  }
}

async function open({ seed, workers = 'block' } = {}) {
  const context = await browser.newContext({ viewport: { width: 430, height: 900 }, locale: 'zh-CN', serviceWorkers: workers });
  context.on('page', page => {
    page.on('pageerror', error => problems.push(`${engine} after "${passes.at(-1) ?? 'start'}" pageerror ${error.message}`));
    page.on('console', message => {
      if (message.type() !== 'error') return;
      if (BASELINE_CSP.test(message.text())) return notes.push(message.text());
      if (shooting && /^Refused to apply a stylesheet .* style-src/.test(message.text())) return notes.push(message.text());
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

async function dinoPage(context) {
  const page = await context.newPage();
  await page.goto(url + '#dino');
  await page.locator('#dino:not([hidden])').waitFor();
  return page;
}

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
    await page.locator('#dino-cards button').nth(index).click();
    await page.locator(`#dino-cards button:nth-child(${index + 1})[aria-pressed="true"]`).waitFor();
  }
  await page.locator('#dino-submit:not([disabled])').click();
}

// Clears the current question with both answers `offset` ms after it was dealt.
async function clearAt(page, offset, { beforeSecond } = {}) {
  const number = Number(/第 (\d+) 题/.exec(await text(page, 'dino-position'))[1]);
  const dealtAt = currentQuestion((await save(page)).dino.run).dealtAt;
  await setClock(page, dealtAt + offset - 1);
  const [first, second] = await combos(page);
  await submit(page, first);
  await waitText(page, 'dino-position', /本题已找到 1 \/ 2 组/);
  await beforeSecond?.();
  await setClock(page, dealtAt + offset);
  await submit(page, second);
  if (number < 10) await waitText(page, 'dino-position', new RegExp(`第 ${number + 1} 题`));
  return number;
}

// --- Fresh public profile: both difficulties, fast and slow ---
const context = await open({ workers: 'allow' });
const a = await dinoPage(context);
await waitText(a, 'dino-limits', /得 5 分并抽卡，不按快慢加分/);
const rules = await a.locator('.dino-rules').evaluate(node => node.textContent);
assert.match(rules, /每局做满 10 题，结算时得 5 分/);
assert.doesNotMatch(rules, /速度分|每组新答案得 10 分/);
await shot(a, '01-lobby');
pass('lobby and rules state 10 questions for a fixed 5 points; no speed points anywhere');

await a.locator('#dino-two').click();
await a.locator('#dino-play:not([hidden])').waitFor();
await waitText(a, 'dino-score', /^做满 10 题得 5 分$/);
const [one, two] = await combos(a);
await submit(a, one);
await waitText(a, 'dino-feedback', /^答对啦！.*再找一组不同的/);
await submit(a, [...one].reverse());
await waitText(a, 'dino-feedback', /已经找过/);
const cards = await a.$$eval('#dino-cards button', nodes => nodes.map(node => Number(node.textContent)));
const wrong = cards.flatMap((x, i) => cards.map((y, j) => [i, j, x + y])).find(([i, j, total]) => i < j && total !== 10);
await submit(a, wrong.slice(0, 2));
await waitText(a, 'dino-feedback', /还没有凑成 10/);
assert.doesNotMatch(await text(a, 'dino-feedback'), /分/);
await waitText(a, 'dino-position', /第 1 题 .*本题已找到 1 \/ 2 组/);
assert.equal(dinoEntries(await save(a)).length, 0);
await setClock(a, START + 400);
await submit(a, two);
await waitText(a, 'dino-position', /第 2 题/);
pass('a correct answer, a reordered repeat and a wrong sum add no points; repeat and wrong keep the question');

for (let step = 2; step <= 9; step += 1) await clearAt(a, 400);
await waitText(a, 'dino-position', /第 10 题 · 已完成 9 \/ 10/);
let state = await save(a);
assert.equal(dinoEntries(state).length, 0);
assert.equal(available(state), 0);
assert.equal(cardTotal(state), 0);
await waitText(a, 'dino-score', /^做满 10 题得 5 分$/);
await shot(a, '02-two-fast-q10');
await clearAt(a, 400, { beforeSecond: async () => {
  const mid = await save(a);
  assert.equal(dinoEntries(mid).length, 0);
} });
await a.locator('#dino-lobby:not([hidden])').waitFor();
await waitText(a, 'dino-result-text', /这局完成啦！ 完成了 10 题。.*本局 5 分，已记入 12 月积分。/);
assert.doesNotMatch(await text(a, 'dino-result-text'), /速度|基础/);
await waitText(a, 'dino-quota', /今日还剩 2 \/ 3 完整局/);
state = await save(a);
assert.deepEqual(dinoEntries(state).map(row => row.points), [5]);
assert.equal(available(state), 5);
assert.equal(cardTotal(state), 1);
await shot(a, '03-two-fast-settled');
pass('two-card fast round (0.4 s per answer): balance 0 through question 9 and the first answer of 10, then +5, one card, 2/3 left');

const b = await dinoPage(context);
await a.locator('#dino-three').click();
await a.locator('#dino-play:not([hidden])').waitFor();
await waitText(b, 'dino-position', /第 1 题/);
for (let step = 1; step <= 10; step += 1) {
  const page = step % 2 ? a : b;
  await clearAt(page, Q - 1);
  if (step === 5) {
    await a.reload();
    await a.locator('#dino-play:not([hidden])').waitFor();
  }
}
await a.locator('#dino-lobby:not([hidden])').waitFor();
await waitText(a, 'dino-result-text', /本局 5 分，已记入 12 月积分。/);
await waitText(b, 'dino-result-text', /本局 5 分/);
await waitText(a, 'dino-quota', /今日还剩 1 \/ 3 完整局/);
state = await save(a);
assert.deepEqual(dinoEntries(state).map(row => row.points), [5, 5]);
assert.equal(cardTotal(state), 2);
await shot(a, '04-three-slow-settled');
pass('three-card slow round (answers at 19.999 s), split over two tabs with a reload: exactly +5 and one more card, 1/3 left');

for (const page of [a, b]) {
  await page.reload();
  await waitText(page, 'dino-result-text', /本局 5 分/);
}
state = await save(a);
assert.deepEqual(dinoEntries(state).map(row => row.points), [5, 5]);
assert.equal(cardTotal(state), 2);
pass('reloading both tabs after settlement books nothing again');
await b.close();

let now = START + 30 * 60_000;
for (let attempt = 1; attempt <= 3; attempt += 1) {
  now += 60_000;
  await setClock(a, now);
  await a.locator('#dino-two:not([disabled])').click();
  await a.locator('#dino-play:not([hidden])').waitFor();
  await clearAt(a, 2000);
  const { deadline } = (await save(a)).dino.run;
  await setClock(a, deadline + 1);
  await a.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await a.locator('#dino-lobby:not([hidden])').waitFor();
  await waitText(a, 'dino-result-text', /第 2 题 20 秒到了.*本局 0 分，做满 10 题才得 5 分。/);
  await waitText(a, 'dino-quota', /今日还剩 1 \/ 3 完整局/);
  assert.equal(await a.locator('#dino-two').isEnabled(), true);
  if (attempt === 2) await a.reload();
  now = deadline + 1;
}
state = await save(a);
assert.deepEqual(dinoEntries(state).map(row => row.points), [5, 5]);
assert.equal(cardTotal(state), 2);
await shot(a, '05-timeouts');
pass('three consecutive 20 s timeouts (one reload between): 0 points, no card, quota stays 1/3 and restart is enabled at once');
await context.close();

// --- Old public profile with history and a round in flight from the previous build ---
const old = readFamily(null, true);
old.score = 75;
recordCompletion(old.rewards, 'synthetic-old-sudoku', 900, START - 3600_000, 'sudoku');
recordCompletion(old.rewards, 'dino:synthetic-old-done', 280, START - 1800_000, 'dino');
setGift(old.rewards, null, '合成旧礼物', 100);
redeemGift(old.rewards, redemptionOffer(monthlyProgress(old.rewards, START - 1700_000), old.rewards.gifts[0]), START - 1700_000, 'synthetic-old-redeem');
old.dino.album = applyDraw(old.dino.album, 'dino:synthetic-old-done', 2, [0, 0]).album;
const bag = Array.from({ length: 400 }, (_, index) => index * 7 + 3);
startDino(old.dino, 2, START, 'dino:synthetic-in-flight', bag);
reserveStart(old, 'dino-ten', 'practice', START, 'dino:synthetic-in-flight', { difficulty: 2, deadline: old.dino.run.limit });
for (let step = 0; step < 6; step += 1) {
  const run = old.dino.run;
  const question = currentQuestion(run);
  const found = new Map();
  for (let i = 0; i < question.cards.length; i += 1) {
    for (let j = i + 1; j < question.cards.length; j += 1) {
      const key = [question.cards[i], question.cards[j]].sort().join('+');
      if (question.cards[i] + question.cards[j] === 10 && !found.has(key)) found.set(key, [i, j]);
    }
  }
  for (const selected of [...found.values()].slice(0, 2)) {
    question.selected = [...selected];
    assert.equal(dinoAction(old, { id: run.id, number: step + 1, selected: selected.join(',') }, { type: 'submit' },
      question.dealtAt + 1000, bag), null);
  }
}
Object.assign(old.dino.run, { score: 165, base: 120, bonus: 45 });
const before = JSON.parse(serializeFamily(old));
const oldContext = await open({ seed: serializeFamily(old) });
const resumed = await dinoPage(oldContext);
await setClock(resumed, currentQuestion(old.dino.run).dealtAt + 500);
await resumed.reload();
await resumed.locator('#dino-play:not([hidden])').waitFor();
await waitText(resumed, 'dino-position', /第 7 题 · 已完成 6 \/ 10/);
await waitText(resumed, 'dino-score', /^做满 10 题得 5 分$/);
for (let step = 7; step <= 10; step += 1) await clearAt(resumed, 900);
await resumed.locator('#dino-lobby:not([hidden])').waitFor();
await waitText(resumed, 'dino-result-text', /本局 5 分，已记入 12 月积分。/);
state = await save(resumed);
const ledger = family => Object.values(family.rewards.months).flatMap(month => [...month.completions, ...month.redemptions]);
for (const row of ledger(before)) assert.deepEqual(ledger(state).find(entry => entry.id === row.id), row);
assert.deepEqual(dinoEntries(state).map(row => [row.roundId, row.points]),
  [['dino:synthetic-old-done', 280], ['dino:synthetic-in-flight', 5]]);
assert.equal(available(state), available(before) + 5);
assert.equal(cardTotal(state), cardTotal(before) + 1);
assert.equal(state.score, 75);
await shot(resumed, '06-old-profile-resumed');
pass(`old profile: history (Sudoku 900, Dino 280, redemption, card) unchanged; a round resumed with 165 old points settles once at 5 (balance ${available(before)} → ${available(state)})`);
await oldContext.close();

// --- Previous build still open in one tab, current build in another ---
if (oldDist) {
  // Previous build (cache v14) installed while credits answered 200, then updated
  // under Sites' canonical credits redirect, which the v14 worker cannot follow.
  const upgrade = await open({ workers: 'allow' });
  serveOld = true;
  canonicalCredits = false;
  const installed = await upgrade.newPage();
  await installed.goto(url, { waitUntil: 'domcontentloaded' });
  const cacheNames = page => page.evaluate(async () => (await caches.keys()).filter(name => name.startsWith('star-garden-offline-')));
  const until = async (check, label) => {
    for (const stop = Date.now() + 30_000; ; await installed.waitForTimeout(200)) {
      if (await check().catch(() => false)) return;
      if (Date.now() > stop) throw new Error(label + ' timed out: ' + (await cacheNames(installed).catch(() => [])).join());
    }
  };
  await until(async () => (await installed.evaluate(() => Boolean(navigator.serviceWorker.controller))) &&
    (await cacheNames(installed)).some(name => name.startsWith('star-garden-offline-v14-')), 'v14 install');
  assert.doesNotMatch(await installed.content(), /结算时得 5 分/);
  serveOld = false;
  canonicalCredits = true;
  // The first load after the release is still answered by the installed v14 worker;
  // it fetches v16 in the background and the next load uses it.
  await installed.reload({ waitUntil: 'domcontentloaded' });
  const firstLoad = /结算时得 5 分/.test(await installed.content());
  const started = Date.now();
  await until(async () => {
    const names = await cacheNames(installed);
    return names.length === 1 && names[0].startsWith('star-garden-offline-v19-detective-trays:');
  }, 'v16 activation');
  const activation = ((Date.now() - started) / 1000).toFixed(1);
  const after = await cacheNames(installed);
  await installed.reload({ waitUntil: 'domcontentloaded' });
  assert.match(await installed.content(), /结算时得 5 分/);
  await installed.reload({ waitUntil: 'domcontentloaded' });
  assert.match(await installed.content(), /结算时得 5 分/);
  notes.push(`installed v14 public cache under the credits 307 redirect: first reload ${firstLoad ? 'already new' : 'still the previous build'}; v16 active ${activation} s later (caches ${after.join(',')}); the next load shows the new rules`);
  pass(`installed previous build under the Sites credits redirect: the first reload installs cache v16 (${activation} s, v14 removed), the next load shows the 5-point rules`);
  await upgrade.close();

  const cross = await open();
  serveOld = true;
  const stale = await dinoPage(cross);
  await waitText(stale, 'dino-limits', /每题 20 秒/);
  assert.doesNotMatch(await text(stale, 'dino-limits'), /得 5 分/);
  await stale.locator('#dino-two').click();
  await stale.locator('#dino-play:not([hidden])').waitFor();
  for (let step = 1; step <= 5; step += 1) await clearAt(stale, 1000);
  assert.ok((await save(stale)).dino.run.score > 0);
  serveOld = false;
  const fresh = await dinoPage(cross);
  await waitText(fresh, 'dino-position', /第 6 题 · 已完成 5 \/ 10/);
  for (let step = 6; step <= 10; step += 1) await clearAt(fresh, 1000);
  await fresh.locator('#dino-lobby:not([hidden])').waitFor();
  await waitText(fresh, 'dino-result-text', /本局 5 分/);
  await stale.locator('#dino-lobby:not([hidden])').waitFor();
  state = await save(fresh);
  assert.deepEqual(dinoEntries(state).map(row => row.points), [5]);
  assert.equal(cardTotal(state), 1);
  await stale.reload();
  await waitText(stale, 'dino-result-text', /本局 5 分/);
  assert.deepEqual(dinoEntries(await save(stale)).map(row => row.points), [5]);
  pass('a round started in a tab still running the previous build and finished in a current tab books 5 once; the old tab adds nothing and reloads into the new rule');

  serveOld = true;
  const legacyTab = await dinoPage(cross);
  serveOld = false;
  await setClock(legacyTab, START + 3600_000);
  await legacyTab.locator('#dino-two').click();
  await legacyTab.locator('#dino-play:not([hidden])').waitFor();
  const watcher = await dinoPage(cross);
  try {
    for (let step = 1; step <= 10; step += 1) await clearAt(legacyTab, 1000);
  } catch (error) {
    await shot(legacyTab, 'debug-legacy-tab');
    console.log('DEBUG', await text(legacyTab, 'dino-position'), '|', await text(legacyTab, 'dino-feedback'),
      '|', await text(legacyTab, 'dino-notice').catch(() => ''), '|', await text(legacyTab, 'dino-equation'));
    throw error;
  }
  await legacyTab.locator('#dino-lobby:not([hidden])').waitFor();
  await watcher.locator('#dino-lobby:not([hidden])').waitFor();
  await watcher.reload();
  await waitText(watcher, 'dino-result-text', /这局完成啦/);
  state = await save(watcher);
  const entries = dinoEntries(state);
  assert.equal(entries.length, 2);
  assert.equal(new Set(entries.map(row => row.roundId)).size, 2);
  assert.equal(cardTotal(state), 2);
  notes.push(`unrefreshed previous-build tab completed its own round with ${entries[1].points} points (old rule); the current tab booked nothing extra`);
  pass(`an unrefreshed previous-build tab that completes a round itself books it once (${entries[1].points}, old rule); the current tab adds no 5 and no card`);
  await cross.close();
} else {
  console.log(`SKIP ${engine} · cross-version tabs (set DINO_OLD_DIST)`);
}

await browser.close();
server.close();
await writeFile(new URL('summary.json', evidence), JSON.stringify({ engine, passes, problems, notes }, null, 2));
assert.deepEqual(problems, []);
console.log(`DONE ${engine} · ${passes.length} checks · evidence ${evidence.pathname}`);
