// Family-account check that normal Dino timeouts leave the protective daily start for a retry,
// on the synthetic local private server with two devices.
// Usage: node scripts/dino-retry-quota-account.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../private/store.js';
import { privateServer } from '../private/server.js';
import { roles, seedSynthetic } from '../private/seed.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const evidence = new URL('../output/dino-retry-quota/account/', import.meta.url);
const directory = await mkdtemp(join(tmpdir(), 'dino-retry-account-'));
const startAt = Date.parse('2026-12-05T14:00:00Z');
const realStart = Date.now();
let skip = 0;
// Server and browser time advance together; skip moves both past a deadline or a Shanghai midnight.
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
  const pages = [a, b];
  const problems = [];
  for (const page of pages) {
    page.setDefaultTimeout(20000);
    page.on('pageerror', error => problems.push(error.message));
    await page.clock.install({ time: clock() });
  }
  const passes = [];
  const pass = message => {
    passes.push(message);
    console.log('PASS account · ' + message);
  };
  const advance = async ms => {
    skip += ms;
    for (const page of pages) await page.clock.fastForward(ms);
  };
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const state = page => page.evaluate(() => JSON.parse(syntheticGame.storage.getItem()));
  const sync = page => page.evaluate(() => syntheticGame.sync());
  const text = (page, id) => page.locator('#' + id).innerText();
  const waitText = (page, id, pattern) => page.waitForFunction(({ id, source }) =>
    new RegExp(source).test(document.getElementById(id)?.textContent ?? ''), { id, source: pattern.source }, { polling: 100 });
  const waitQuota = (page, count) => page.waitForFunction(expected =>
    document.querySelector('[data-quota="dino-ten"]')?.textContent === `今日剩余 ${expected} 次开局`, count, { polling: 100 });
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
    await openDino(page);
  }
  async function openDino(page) {
    await page.locator('#private-shell').waitFor();
    await page.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    if (await page.locator('#dino').isHidden()) await page.locator('#lobby a[href="#dino"]').click();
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
  async function begin(page) {
    await page.locator('#dino-two:not([disabled])').click();
    await page.locator('#dino-play:not([hidden])').waitFor();
    await waitText(page, 'dino-position', /第 1 题 · 已完成 0 \/ 10/);
    await waitText(page, 'dino-time', /^20$/);
  }
  async function complete(page) {
    await begin(page);
    for (let number = 1; number <= 10; number += 1) {
      const [first, second] = await combos(page);
      await submit(page, first);
      await waitText(page, 'dino-position', /本题已找到 1 \/ 2 组/);
      await submit(page, second);
      if (number < 10) await waitText(page, 'dino-position', new RegExp(`第 ${number + 1} 题`));
    }
    await page.locator('#dino-lobby:not([hidden])').waitFor();
    await waitText(page, 'dino-result-text', /这局完成啦/);
    assert.ok(await sync(page));
  }
  async function timeOut(page) {
    await begin(page);
    await advance(21_000);
    await page.locator('#dino-lobby:not([hidden])').waitFor();
    await waitText(page, 'dino-result-text', /20 秒到了，还没找齐两组不同的组合，这局未完成/);
  }

  await enter(a);
  const grant = await a.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')));
  const parent = (await api(one, '/login', 'POST', roles[0])).body.token;
  const remaining = async () => (await api(one, '/game/limits', 'GET', undefined, grant.token)).body.games['dino-ten'].remaining.total;
  const waitRemaining = async expected => {
    for (let attempt = 0; attempt < 50 && await remaining() !== expected; attempt += 1) await a.waitForTimeout(200);
    assert.equal(await remaining(), expected);
  };
  const playState = async () => (await api(one, '/profiles/' + grant.profile + '/play-state', 'GET', undefined, parent)).body;
  const dinoLedger = snapshot => Object.values(snapshot.rewards.months).flatMap(month => month.completions)
    .filter(row => row.source === 'dino');
  const cardTotal = snapshot => Object.values(snapshot.dino.album.counts).reduce((sum, value) => sum + value, 0);
  const before = (await playState()).snapshot;
  await waitRemaining(3);

  await complete(a);
  await complete(a);
  await waitRemaining(1);
  await waitQuota(a, 1);
  pass('two finished rounds on device A: server and lobby show one protective start left');

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    await timeOut(a);
    await waitRemaining(1);
    await waitQuota(a, 1);
    assert.equal(await a.locator('#dino-two').isEnabled(), true);
    if (attempt === 2) {
      await a.reload();
      await openDino(a);
      await waitQuota(a, 1);
    }
    if (attempt === 3) {
      await enter(b);
      await waitQuota(b, 1);
      const revision = (await playState()).revision;
      for (const page of [a, b, a, b]) assert.ok(await sync(page));
      assert.equal((await playState()).revision, revision);
    }
  }
  const afterTimeouts = (await playState()).snapshot;
  const today = afterTimeouts.protection.rounds.filter(row => row.game === 'dino-ten' && row.started_shanghai_date === '2026-12-05');
  assert.deepEqual(today.map(row => row.end_reason), ['completed', 'completed', 'time', 'time', 'time', 'time']);
  assert.equal(dinoLedger(afterTimeouts).length - dinoLedger(before).length, 2);
  assert.equal(cardTotal(afterTimeouts) - cardTotal(before), 2);
  await a.screenshot({ path: new URL('01-after-four-timeouts.png', evidence).pathname, fullPage: true });
  pass('four consecutive timeouts, with a reload and a second device, keep one server start; repeated syncs leave the revision unchanged');

  await complete(b);
  await waitRemaining(0);
  const settled = (await playState()).snapshot;
  assert.equal(dinoLedger(settled).length - dinoLedger(before).length, 3);
  assert.equal(cardTotal(settled) - cardTotal(before), 3);
  const retry = dinoLedger(settled).at(-1);
  assert.equal(retry.points, settled.dino.last.score);
  assert.deepEqual([settled.dino.last.score, settled.dino.last.base, settled.dino.last.bonus], [5, 5, 0]);
  pass(`device B finishes the retry: one more settlement (${retry.points} points) and one more card, server balance zero`);

  assert.ok(await sync(a));
  await waitQuota(a, 0);
  await a.locator('#dino-two[disabled]').waitFor({ state: 'attached' });
  assert.equal(await a.locator('#dino-three').isDisabled(), true);
  assert.equal((await state(a)).dino.run, null);
  const direct = await api(one, '/game/rounds', 'POST', { round_id: 'ui-blocked-direct', game: 'dino-ten', mode: 'play', duration_ms: 200_000 }, grant.token);
  assert.equal(direct.status, 409);
  await a.reload();
  await openDino(a);
  for (const page of [a, b]) assert.ok(await sync(page));
  assert.deepEqual((await playState()).snapshot, settled);
  await a.screenshot({ path: new URL('02-zero-blocked.png', evidence).pathname, fullPage: true });
  pass('zero balance: the device A start and a direct server start are both refused; reload and resync change nothing');

  await advance(Date.parse('2026-12-05T16:00:05Z') - clock());
  await a.reload();
  await openDino(a);
  await waitRemaining(3);
  await waitQuota(a, 3);
  await timeOut(a);
  await waitRemaining(3);
  await waitQuota(a, 3);
  pass('after the Shanghai midnight the server and lobby show three starts, and a timeout there keeps all three');

  assert.deepEqual(problems, []);
  await writeFile(new URL('summary.json', evidence), JSON.stringify({
    passes, problems, endReasons: today.map(row => row.end_reason), retryPoints: retry.points,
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
