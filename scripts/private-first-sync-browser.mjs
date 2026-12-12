import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, devices, webkit } from 'playwright';
import { privateServer } from '../private/server.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { openStore } from '../private/store.js';

const evidence = new URL('../output/evidence/webkit-first-sync/', import.meta.url);
const tmp = await mkdtemp(join(tmpdir(), 'sudoku-first-sync-'));
const store = openStore(':memory:', Date.now, { accountSync: true });
const faults = new Map();
const report = {};
let server;
const browsers = [];
const status = page => page.locator('#private-status');
const waitStatus = (page, text) => status(page).getByText(text).waitFor();
const synced = '家庭档案已同步 · 行为采集关闭';
const syncing = '正在同步家庭档案…';
const failure = /私库同步失败|无法进入私库游戏|无法确认游戏会话/;
const conflict = /其他设备或家长先更新了档案/;
const playState = '/api/game/play-state';
const limits = '/api/game/limits';
const online = page => page.evaluate(() => dispatchEvent(new Event('online')));
const focus = page => page.evaluate(() => dispatchEvent(new Event('focus')));
const sync = page => page.evaluate(() => syntheticGame.sync());
const statuses = page => page.evaluate(() => window.syncStatuses);
const snapshot = page => page.evaluate(() => JSON.parse(syntheticGame.storage.getItem()));
const screenshot = (page, name) => page.screenshot({ path: new URL(name + '.png', evidence).pathname });

try {
  await mkdir(evidence, { recursive: true });
  const keyPath = join(tmp, 'preview.key');
  const certPath = join(tmp, 'preview.crt');
  execFileSync(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', keyPath, '-out', certPath], { stdio: 'ignore' });
  await seedSynthetic(store, Date.now(), { accountSync: true });
  const [parent] = roles.map(credentials => store.auth(store.login(credentials).token, 'parent'));
  const [profile, other] = store.profiles(parent).map(row => row.id);
  const read = id => store.parentPlay(parent, id);
  const tls = { key: await readFile(keyPath), cert: await readFile(certPath) };
  server = privateServer(store, { tls });
  const [handle] = server.listeners('request');
  server.removeListener('request', handle);
  server.on('request', (req, res) => {
    if (req.url === '/first-sync-fixture') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<!doctype html><title>First sync fixture</title>');
    }
    const fault = faults.get(req.headers.authorization?.slice('Bearer '.length));
    if (fault && req.url.startsWith('/api/game/')) {
      const request = { at: Date.now(), path: req.url, method: req.method };
      fault.requests.push(request);
      const end = res.end.bind(res);
      // Delay a response after the application has produced it. A PUT in this
      // case can commit before the browser's native AbortSignal cancels fetch.
      res.end = body => {
        const payload = JSON.parse(body);
        request.ready = Date.now();
        request.status = res.statusCode;
        for (const field of ['revision', 'duplicate', 'error']) {
          if (Object.hasOwn(payload, field)) request[field] = payload[field];
        }
        return fault.delay?.(request, () => end(body)) ?? end(body);
      };
      if (fault.disconnect) return req.socket.destroy();
      if (fault.reject?.(request)) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ error: 'internal_error' }));
      }
    }
    return handle(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'https://127.0.0.1:' + server.address().port;
  for (const engine of [chromium, webkit]) browsers.push(await engine.launch({ headless: true }));

  async function newDevice(engine, profileId = profile) {
    const context = await browsers[engine === 'chromium' ? 0 : 1].newContext({
      ...(engine === 'webkit' && devices['iPad (gen 7)']), ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(25_000);
    const grant = await store.accountSession(parent, profileId);
    const fault = { requests: [] };
    const failures = [];
    const pageErrors = [];
    faults.set(grant.token, fault);
    page.on('pageerror', error => pageErrors.push(error.stack ?? error.message));
    page.on('requestfailed', request => {
      if (request.url().startsWith(base + '/api/game/')) failures.push({
        at: Date.now(), path: new URL(request.url()).pathname, method: request.method(), error: request.failure().errorText,
      });
    });
    await page.addInitScript(() => {
      window.syncStatuses = [];
      const collect = () => {
        const text = document.querySelector('#private-status')?.textContent;
        if (text && text !== window.syncStatuses.at(-1)?.text) window.syncStatuses.push({ at: Date.now(), text });
      };
      new MutationObserver(collect).observe(document, { subtree: true, childList: true, characterData: true });
    });
    await page.goto(base + '/first-sync-fixture');
    await page.evaluate(grant => sessionStorage.setItem('synthetic-game-grant', JSON.stringify(grant)), grant);
    return { context, page, fault, failures, engine, pageErrors, key: 'synthetic-profile:' + profileId + ':account:sudoku-star-garden-v6' };
  }
  const enter = device => device.page.goto(base + '/play/', { waitUntil: 'domcontentloaded' });
  async function ready({ page, pageErrors }) {
    await page.locator('#private-shell').waitFor();
    await waitStatus(page, synced);
    assert.deepEqual(pageErrors, []);
  }
  async function play(page) {
    await page.locator('#lobby a[href="#sudoku"]').click();
    await page.locator('#board .cell:not(.fixed)').first().waitFor();
  }
  async function edit(page, cell, digit) {
    await page.locator('#board .cell:not(.fixed)').nth(cell).click();
    await page.locator('#keypad').getByRole('button', { name: String(digit), exact: true }).click();
    // The first edit of a board waits for its private start.
    await page.waitForFunction(() => /数字填好了|重复数字/.test(document.querySelector('#status').textContent));
  }
  async function pending({ page, key }) {
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))?.pending, key);
    return page.evaluate(key => JSON.parse(localStorage.getItem(key)).pending, key);
  }

  async function concurrent(name, empty) {
    const before = read(profile);
    const pair = await Promise.all(['chromium', 'webkit'].map(engine => newDevice(engine)));
    const initialReads = [];
    try {
      for (const { fault } of pair) fault.delay = (request, send) => {
        if (request.path !== playState || request.method !== 'GET' || fault.read) return;
        fault.read = true;
        initialReads.push({ request, send });
        if (initialReads.length === 2) initialReads.forEach(row => row.send());
        return true;
      };
      await Promise.all(pair.map(enter));
      await Promise.all(pair.map(ready));
      await Promise.all(pair.map(({ page }) => sync(page)));
      const after = read(profile);
      assert.deepEqual(initialReads.map(row => row.request.revision), [before.revision, before.revision]);
      assert.equal(after.revision, before.revision + Number(empty));
      assert.deepEqual(after.snapshot.protection, before.snapshot.protection);
      assert.equal(after.snapshot.score, before.snapshot.score);
      if (!empty) assert.deepEqual(after.snapshot, before.snapshot);
      const writes = pair.flatMap(({ fault }) => fault.requests.filter(row => row.path === playState && row.method === 'PUT'));
      assert.deepEqual(writes.map(row => row.duplicate).sort(), empty ? [false, true] : []);
      if (empty) assert.ok(writes.every(row => row.status === 200 && row.revision === after.revision));
      report[name] = { initialRevision: before.revision, finalRevision: after.revision, writes, devices: [] };
      for (const { page, engine, failures } of pair) {
        const local = await snapshot(page);
        assert.deepEqual(local.rounds, after.snapshot.rounds);
        assert.deepEqual(local.protection, after.snapshot.protection);
        const timeline = await statuses(page);
        assert.ok(!timeline.some(row => failure.test(row.text) || conflict.test(row.text)));
        if (!empty) await play(page);
        await screenshot(page, `${name}-${engine}`);
        report[name].devices.push({ engine, viewport: page.viewportSize(), timeline, failures });
      }
      if (empty) {
        await play(pair[0].page);
        await edit(pair[0].page, 0, 1);
        assert.equal(await sync(pair[0].page), true);
        assert.ok(read(profile).snapshot.protection.rounds.length > 0);
      }
    } finally {
      await Promise.all(pair.map(({ context }) => context.close()));
    }
  }

  async function slowRead(engine, path) {
    const device = await newDevice(engine);
    const { page, fault, failures, context } = device;
    let first;
    try {
      fault.delay = (request, send) => {
        if (first || request.path !== path || request.method !== 'GET') return;
        first = request;
        return setTimeout(send, 6200);
      };
      await enter(device);
      await waitStatus(page, syncing);
      await screenshot(page, 'slow-' + engine + '-syncing');
      await ready(device);
      const abort = failures.find(row => row.path === path);
      const retry = fault.requests.find(row => row !== first && row.path === path);
      assert.ok(abort && retry);
      assert.ok(abort.at - first.at >= 4500 && abort.at - first.at <= 5900);
      assert.ok(retry.at - abort.at >= 250 && retry.at - abort.at <= 1300);
      const timeline = await statuses(page);
      assert.ok(!timeline.some(row => failure.test(row.text)));
      report['slow-' + engine] = { first, abort, retry, timeline };
    } finally {
      await context.close();
    }
  }

  async function offlineAndConflict() {
    const [a, b] = await Promise.all([newDevice('chromium'), newDevice('webkit')]);
    try {
      await Promise.all([a, b].map(enter));
      await Promise.all([a, b].map(ready));
      await Promise.all([a, b].map(({ page }) => play(page)));
      const before = read(profile).revision;
      b.fault.disconnect = true;
      await focus(b.page);
      await waitStatus(b.page, /设备离线.+档案和积分待联网确认/);
      await edit(b.page, 1, 2);
      const queued = await pending(b);
      assert.equal(queued.revision, before);
      assert.equal(read(profile).revision, before);
      await screenshot(b.page, 'offline-webkit');
      b.fault.disconnect = false;
      const mark = b.fault.requests.length;
      b.fault.delay = (request, send) => {
        if (!b.receiptHeld && request.method === 'PUT' && request.path === playState) {
          b.receiptHeld = true;
          return setTimeout(send, 6200);
        }
      };
      await online(b.page);
      await waitStatus(b.page, syncing);
      await ready(b);
      const attempts = b.fault.requests.slice(mark).filter(row => row.path === playState && row.method === 'PUT');
      assert.deepEqual(attempts.map(row => [row.status, row.revision, row.duplicate ?? false]),
        [[200, before + 1, false], [200, before + 1, true]]);
      assert.equal(store.sql.get('SELECT COUNT(*) AS count FROM play_operations WHERE operation_id = ?', queued.operation_id).count, 1);
      assert.equal(await b.page.evaluate(key => JSON.parse(localStorage.getItem(key)).pending, b.key), null);
      assert.equal(await sync(a.page), true);
      assert.deepEqual((await snapshot(a.page)).rounds, queued.snapshot.rounds);
      const timeline = await statuses(b.page);
      assert.ok(!timeline.some(row => failure.test(row.text)));
      report.offline = { queuedOperation: queued.operation_id, attempts, failures: [...b.failures], timeline, resumedOnChromium: true };

      b.fault.disconnect = true;
      await focus(b.page);
      await waitStatus(b.page, /设备离线/);
      await edit(b.page, 2, 2);
      const loser = await pending(b);
      await edit(a.page, 2, 3);
      assert.equal(await sync(a.page), true);
      const winner = read(profile);
      assert.ok(winner.revision > loser.revision);
      b.fault.disconnect = false;
      await online(b.page);
      await waitStatus(b.page, conflict);
      const rejected = b.fault.requests.find(row => row.status === 409);
      assert.equal(rejected?.error, 'save_conflict');
      assert.deepEqual((await snapshot(b.page)).rounds, winner.snapshot.rounds);
      await screenshot(b.page, 'conflict-webkit');
      report.conflict = { rejected, winnerRevision: winner.revision, timeline: await statuses(b.page) };
    } finally {
      await Promise.all([a, b].map(({ context }) => context.close()));
    }
  }

  async function httpError() {
    const device = await newDevice('webkit');
    const { page, fault, context } = device;
    try {
      await enter(device);
      await ready(device);
      const mark = fault.requests.length;
      fault.reject = request => request.path === playState && request.method === 'GET';
      await focus(page);
      await waitStatus(page, '私库同步失败 · internal_error');
      await screenshot(page, 'http-500-webkit');
      const attempts = fault.requests.slice(mark).filter(row => row.path === playState);
      assert.deepEqual(attempts.map(row => row.status), [500]);
      fault.reject = undefined;
      await online(page);
      await ready(device);
      report.http500 = { attempts, timeline: await statuses(page) };
    } finally {
      await context.close();
    }
  }

  async function exhausted() {
    const device = await newDevice('webkit', other);
    const { page, fault, context, failures } = device;
    try {
      fault.delay = (request, send) => request.path === playState ? setTimeout(send, 6200) : undefined;
      await enter(device);
      await waitStatus(page, '无法进入私库游戏 · 连接超时，请联网后刷新。');
      const attempts = fault.requests.filter(row => row.path === playState);
      assert.equal(attempts.length, 3);
      assert.equal(failures.filter(row => row.path === playState).length, 3);
      assert.equal(await page.locator('#private-shell').isHidden(), true);
      const timeline = await statuses(page);
      const elapsed = timeline.at(-1).at - attempts[0].at;
      assert.ok(elapsed >= 16_000 && elapsed <= 20_000, elapsed);
      report.exhausted = { elapsed, attempts, failures, timeline };
    } finally {
      await context.close();
    }
  }

  await concurrent('empty', true);
  await concurrent('populated', false);
  await Promise.all([slowRead('chromium', limits), slowRead('webkit', playState), exhausted()]);
  await offlineAndConflict();
  await httpError();
  console.log('PASS Chromium + iPad portrait WebKit: startup retry, outage, idempotent replay, true conflict, HTTP 500');
} finally {
  await writeFile(new URL('timelines.json', evidence), JSON.stringify(report, null, 2) + '\n');
  await Promise.all(browsers.map(browser => browser.close()));
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  await store.close();
  await rm(tmp, { recursive: true, force: true });
}
