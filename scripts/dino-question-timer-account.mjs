// Family-account overlay check for Dino per-question timing, on the synthetic local private server.
// Usage: node scripts/dino-question-timer-account.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { openStore } from '../private/store.js';
import { privateServer } from '../private/server.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { monthlyProgress } from '../dist/rewards.js';

const evidence = new URL('../output/dino-question-timer/account/', import.meta.url);
const directory = await mkdtemp(join(tmpdir(), 'dino-timer-account-'));
const startAt = Date.parse('2026-12-05T14:00:00Z');
const realStart = Date.now();
let skip = 0;
// Server and browser time advance together; skip moves both past a question deadline.
const clock = () => startAt + Date.now() - realStart + skip;
let browser;
let store;
let server;

try {
  await mkdir(evidence, { recursive: true });
  const keyfile = join(directory, 'preview.key');
  const certfile = join(directory, 'preview.crt');
  execFileSync(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', keyfile, '-out', certfile], { stdio: 'ignore' });
  store = openStore(':memory:', clock, { accountSync: true });
  await seedSynthetic(store, clock(), { accountSync: true });
  server = privateServer(store, { tls: { key: await readFile(keyfile), cert: await readFile(certfile) } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'https://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ headless: true });
  const [one, two] = await Promise.all([0, 1].map(() => browser.newContext({ ignoreHTTPSErrors: true })));
  const [a, b] = await Promise.all([one.newPage(), two.newPage()]);
  const problems = [];
  for (const page of [a, b]) {
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => problems.push(error.message));
    await page.clock.install({ time: clock() });
  }
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const state = page => page.evaluate(() => JSON.parse(syntheticGame.storage.getItem()));
  const sync = page => page.evaluate(() => syntheticGame.sync());
  const text = (page, id) => page.locator('#' + id).innerText();
  const waitText = (page, id, pattern) => page.waitForFunction(({ id, source }) =>
    new RegExp(source).test(document.getElementById(id)?.textContent ?? ''), { id, source: pattern.source }, { polling: 100 });
  async function api(context, path, method = 'GET', data, token) {
    const response = await context.request.fetch(base + '/api' + path, {
      method, data, headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
    return { status: response.status(), body: await response.json() };
  }
  async function enter(page) {
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.locator('[name=username]').fill(roles[0].username);
    await page.locator('[name=password]').fill(roles[0].password);
    await button(page, '登录').click();
    await page.locator('#parent:not([aria-busy])').waitFor();
    if (await button(page, '同意采集').isEnabled()) {
      await button(page, '同意采集').click();
      await page.locator('#profile').getByText(/已同意/).waitFor();
    }
    await button(page, '进入家庭游戏').click();
    await page.locator('#private-shell').waitFor();
    await page.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    await page.locator('#lobby a[href="#dino"]').click();
    await page.locator('#dino:not([hidden])').waitFor();
  }
  async function combos(page) {
    const cards = await page.$$eval('#dino-cards button', nodes => nodes.map(node => Number(node.textContent)));
    const count = Number(/选 (\d) 张/.exec(await text(page, 'dino-position'))[1]);
    const found = new Map();
    (function walk(start, picked) {
      if (picked.length === count) {
        const values = picked.map(index => cards[index]);
        const key = [...values].sort((x, y) => x - y).join('+');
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
  async function clearQuestion(page) {
    const number = Number(/第 (\d+) 题/.exec(await text(page, 'dino-position'))[1]);
    const [first, second] = await combos(page);
    await submit(page, first);
    await waitText(page, 'dino-position', /本题已找到 1 \/ 2 组/);
    await submit(page, second);
    if (number < 10) await waitText(page, 'dino-position', new RegExp(`第 ${number + 1} 题`));
  }

  await enter(a);
  const grantA = await a.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')));
  const profile = grantA.profile;
  const parent = (await api(one, '/login', 'POST', roles[0])).body.token;
  const limitsBefore = (await api(one, '/game/limits', 'GET', undefined, grantA.token)).body.games['dino-ten'].remaining.total;

  await a.locator('#dino-two').click();
  await waitText(a, 'dino-time', /^20$/);
  const firstRun = (await state(a)).dino.run;
  assert.equal(firstRun.questionMs, 20_000);
  for (let question = 1; question <= 3; question += 1) await clearQuestion(a);
  assert.ok(await sync(a));

  // A second device resumes the same round on the same question and deadline, then advances it.
  await enter(b);
  await b.locator('#dino-play:not([hidden])').waitFor();
  await waitText(b, 'dino-position', /第 4 题 · 已完成 3 \/ 10/);
  assert.equal((await state(b)).dino.run.deadline, (await state(a)).dino.run.deadline);
  await clearQuestion(b);
  assert.ok(await sync(b));
  assert.ok(await sync(a));
  await a.evaluate(() => dispatchEvent(new Event('family-sync')));
  await waitText(a, 'dino-position', /第 5 题 · 已完成 4 \/ 10/);
  for (let question = 5; question <= 10; question += 1) await clearQuestion(a);
  await a.locator('#dino-lobby:not([hidden])').waitFor();
  await waitText(a, 'dino-result-text', /这局完成啦/);
  assert.ok(await sync(a));
  await a.waitForFunction(() => !Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:')));
  const settled = (await api(one, '/profiles/' + profile + '/play-state', 'GET', undefined, parent)).body.snapshot;
  const round = settled.protection.rounds.find(row => row.round_id === firstRun.id);
  assert.equal(round.end_reason, 'completed');
  assert.equal(round.deadline - round.started_at, 200_000);
  const earned = Object.values(settled.rewards.months).flatMap(month => month.completions).filter(row => row.roundId === firstRun.id);
  assert.equal(earned.length, 1);
  assert.equal(earned[0].points, settled.dino.last.score);
  assert.deepEqual([settled.dino.last.score, settled.dino.last.base, settled.dino.last.bonus], [5, 5, 0]);
  assert.equal(Object.values(settled.dino.album.counts).reduce((sum, value) => sum + value, 0), 1);
  const events = (await api(one, '/profiles/' + profile + '/events?from=2026-12-05&to=2026-12-06&limit=200', 'GET', undefined, parent))
    .body.events.filter(row => row.game === 'dino-ten' && row.round_id === 'ui-' + firstRun.id.replaceAll(':', '-'));
  const kinds = events.reduce((all, row) => ({ ...all, [row.event_type]: (all[row.event_type] ?? 0) + 1 }), {});
  assert.deepEqual(kinds, { start: 1, present: 10, answer: 20, end: 1 }, JSON.stringify(kinds));
  assert.ok(events.filter(row => row.event_type === 'answer').every(row => row.outcome === 'correct'));
  assert.equal(events.find(row => row.event_type === 'end').end_reason, 'completed');
  console.log(`PASS account · ten questions across two devices: reservation 200 s, 10 present + 20 correct answer events, one settlement of ${earned[0].points} points, one card`);

  await a.locator('#dino-three').click();
  await a.locator('#dino-play:not([hidden])').waitFor();
  await waitText(a, 'dino-position', /第 1 题 · 已完成 0 \/ 10 · 选 3 张/);
  await waitText(a, 'dino-time', /^20$/);
  const timedRun = (await state(a)).dino.run;
  const [only] = await combos(a);
  await submit(a, only);
  await waitText(a, 'dino-position', /本题已找到 1 \/ 2 组/);
  skip += 21_000;
  await a.clock.fastForward(21_000);
  await a.locator('#dino-lobby:not([hidden])').waitFor();
  await waitText(a, 'dino-result-text', /第 1 题 20 秒到了，还没找齐两组不同的组合，这局未完成/);
  assert.ok(await sync(a));
  await a.waitForFunction(() => !Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:')));
  const timed = (await api(one, '/profiles/' + profile + '/play-state', 'GET', undefined, parent)).body.snapshot;
  assert.equal(timed.protection.rounds.find(row => row.round_id === timedRun.id).end_reason, 'time');
  assert.equal(Object.values(timed.rewards.months).flatMap(month => month.completions).filter(row => row.roundId === timedRun.id).length, 0);
  assert.deepEqual(timed.dino.album, settled.dino.album);
  assert.equal(monthlyProgress(timed.rewards, clock()).earned, monthlyProgress(settled.rewards, clock()).earned);
  const timedEvents = (await api(one, '/profiles/' + profile + '/events?from=2026-12-05&to=2026-12-06&limit=200', 'GET', undefined, parent))
    .body.events.filter(row => row.round_id === 'ui-' + timedRun.id.replaceAll(':', '-'));
  assert.deepEqual(timedEvents.map(row => row.event_type), ['start', 'present', 'answer', 'end']);
  assert.equal(timedEvents.at(-1).end_reason, 'timeout');
  const limitsAfter = (await api(one, '/game/limits', 'GET', undefined, grantA.token)).body.games['dino-ten'].remaining.total;
  assert.equal(limitsAfter, limitsBefore - 1);
  console.log(`PASS account · 20 s timeout ends the round as time with a timeout end event; no points or card; protective starts ${limitsBefore} → ${limitsAfter} (only the completed round spends one)`);
  await a.screenshot({ path: new URL('account-timeout.png', evidence).pathname });
  assert.deepEqual(problems, []);
  await writeFile(new URL('summary.json', evidence), JSON.stringify({
    settledPoints: earned[0].points, eventKinds: kinds, timedEvents: timedEvents.map(row => row.event_type),
    startLimit: { before: limitsBefore, after: limitsAfter },
  }, null, 2));
} finally {
  await browser?.close();
  if (server?.listening) {
    const done = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await done;
  }
  await store?.close();
  await rm(directory, { recursive: true, force: true });
}
