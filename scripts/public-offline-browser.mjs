import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { delimiter } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { newGame, newRound } from '../dist/progress.js';
import { puzzleFor } from '../dist/puzzles.js';

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.env.PUBLIC_OFFLINE_BROWSER || 'chromium';
const sitesRedirect = process.argv.includes('--sites-307');
// Releases already installed in browsers, each upgraded in turn: v11 caches index.html under v3,
// v12 caches / under v4, v13 caches / under v5, v14 caches / under v6, live v15 caches / under v7.
// A legacy dist serves every public asset from that release; a legacy worker swaps only the worker script.
// PUBLIC_OFFLINE_LEGACY_DIST lists full dists separated by ':', oldest first.
const legacies = await Promise.all([
  process.env.PUBLIC_OFFLINE_V3_WORKER && { worker: process.env.PUBLIC_OFFLINE_V3_WORKER },
  process.env.PUBLIC_OFFLINE_V4_WORKER && { worker: process.env.PUBLIC_OFFLINE_V4_WORKER },
  ...(process.env.PUBLIC_OFFLINE_LEGACY_DIST?.split(delimiter).filter(Boolean) ?? []).map(dist => ({ dist })),
].filter(Boolean).map(async ({ worker, dist }) => {
  const script = await readFile(worker ?? dist + '/games-common.js');
  return { dist, script, version: /cachePrefix \+ '(v\d+):'/.exec(script.toString())[1] };
}));
const currentVersion = 'v8';
let servingLegacy = null;
let allowLegacyIndex = false;
let invalidAsset;
let indexRedirects = 0;
const privateRequests = [];
const preloadCredentials = [];
const network = new Set();
const validTypes = { js: 'text/javascript', html: 'text/html', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg' };
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  const path = pathname.slice(1) || 'index.html';
  network.add(pathname);
  if (path.startsWith('api/') || /^(play|portal|private-client)([/.]|$)|^(family|private)(\/|$)/.test(path)) {
    privateRequests.push(path);
    return res.writeHead(503, { 'Cache-Control': 'no-store' }).end('Private service down');
  }
  if (req.headers.authorization && pathname === '/style.css') return res.writeHead(401).end();
  if (req.headers['sec-fetch-dest'] === 'empty' && (req.headers.cookie || req.headers.authorization)) {
    preloadCredentials.push(req.url);
  }
  if (pathname === '/offline-test-probe.html') {
    return res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end('<title>Offline test</title>');
  }
  if (pathname === '/index.html' && sitesRedirect && !allowLegacyIndex) {
    indexRedirects++;
    return res.writeHead(307, { Location: '/', 'Cache-Control': 'no-store' }).end();
  }
  if (pathname === '/' && invalidAsset?.root) {
    return res.writeHead(invalidAsset.status, { 'Content-Type': invalidAsset.type }).end(invalidAsset.body);
  }
  if (pathname === '/style.css' && invalidAsset?.redirect) {
    return res.writeHead(307, { Location: '/redirected-style.css' }).end();
  }
  if (pathname === '/redirected-style.css') {
    return res.writeHead(200, { 'Content-Type': 'text/css' }).end('body {}');
  }
  try {
    if (!/^[\w./-]+$/.test(path) || path.includes('..')) throw new Error('Invalid path');
    const body = servingLegacy?.dist ? await readFile(servingLegacy.dist + '/' + path)
      : servingLegacy && path === 'games-common.js' ? servingLegacy.script
        : await readFile(new URL('../dist/' + path, import.meta.url));
    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': validTypes[path.split('.').at(-1)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
const listen = port => new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
await listen(0);
const { port } = server.address();
const base = `http://127.0.0.1:${port}/`;
const outageEvidence = engine === "chromium" ? "origin unavailable + browser offline" : "origin unavailable";
console.log(`Testing ${engine} with ${outageEvidence} (${sitesRedirect ? 'Sites 307' : 'static 200'})`);
const browser = await playwright[engine].launch({ headless: true });
const key = 'sudoku-star-garden-v6';
const games = ['egg-delivery', 'insect-light', 'number-detective'];
const errors = [];
const offOrigin = new Set();
async function newContext(options) {
  const context = await browser.newContext(options);
  context.on('request', request => {
    if (new URL(request.url()).origin !== new URL(base).origin) offOrigin.add(request.url());
  });
  return context;
}

async function cacheEntries(page, version) {
  return page.evaluate(async name => {
    const cache = await caches.open(name);
    return (await cache.keys()).map(request => new URL(request.url).pathname).sort();
  }, `star-garden-offline-${version}:${base}`);
}

async function cachedText(page, version, path) {
  return page.evaluate(async ([name, path]) => (await (await caches.open(name)).match(path))?.text(),
    [`star-garden-offline-${version}:${base}`, path]);
}

async function assertCanonicalCache(page) {
  const entries = await cacheEntries(page, currentVersion);
  assert.equal(entries.length, 118);
  assert.ok(entries.includes('/'));
  assert.ok(!entries.includes('/index.html'));
  assert.ok(entries.every(path => /^(?:\/|\/(?:style\.css|star-cards\.css|[a-z-]+\.js|library\/[a-z0-9-]+\.js|media\/dino\/(?:[a-z]+\.webp|voice\/[a-z]+\.mp3)|media\/constellations\/constellation-[a-z]{3}\.webp))$/.test(path)));
  assert.equal(entries.filter(path => path.startsWith('/media/constellations/')).length, 12);
  for (const path of ['/star-album.js', '/star-view.js', '/star-cards.css']) assert.ok(entries.includes(path), path);
  assert.equal(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL), base + 'games-common.js');
}

async function waitForCache(page) {
  try {
    await page.waitForFunction(() => document.getElementById('public-offline-status').textContent.includes('已就绪'));
  } catch (error) {
    console.error(await page.evaluate(async () => ({
      controller: navigator.serviceWorker.controller?.scriptURL,
      registrations: (await navigator.serviceWorker.getRegistrations()).map(r => [r.active?.state, r.installing?.state]),
      caches: await Promise.all((await caches.keys()).map(async name => [name, (await (await caches.open(name)).keys()).length])),
    })));
    throw error;
  }
}

function stopOrigin() {
  if (!server.listening) return;
  return new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

async function disconnect(context) {
  // WebKit's browser-level offline emulation blocks navigation before the worker.
  await stopOrigin();
  assert.equal(server.listening, false);
  if (engine === 'chromium') await context.setOffline(true);
}

async function waitForWorkerCondition(page, condition, label, argument = base) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await page.evaluate(condition, argument)) return;
    await delay(50);
  }
  assert.fail(`${label}: ${JSON.stringify(await page.evaluate(async () => ({
    controller: navigator.serviceWorker.controller?.state,
    worker: (await navigator.serviceWorker.getRegistration())?.installing?.state,
    caches: await caches.keys(),
  })))}`);
}

async function assertInstallRejected(label) {
  const context = await newContext();
  try {
    const page = await context.newPage();
    await page.goto(base + 'offline-test-probe.html');
    await page.evaluate(() => navigator.serviceWorker.register('/games-common.js', {
      type: 'module', updateViaCache: 'none',
    }).then(() => undefined));
    await waitForWorkerCondition(page, async () => !await navigator.serviceWorker.getRegistration() &&
      (await caches.keys()).length === 0, label);
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null);
    console.log(`PASS ${engine} · rejects ${label} and discards incomplete cache`);
  } finally {
    await context.close();
  }
}

async function assertUpgrade(legacy) {
  const { version } = legacy;
  const context = await newContext();
  try {
    const page = await context.newPage();
    const legacySave = newGame();
    const round = newRound('warmup');
    const blank = round.values.indexOf(0);
    round.values[blank] = puzzleFor('warmup').solution[blank];
    legacySave.rounds.warmup = round;
    await page.goto(base + 'offline-test-probe.html');
    await page.evaluate(save => localStorage.setItem('sudoku-star-garden-v5', JSON.stringify(save)), legacySave);
    servingLegacy = legacy;
    // v3 only installs where index.html answers 200.
    allowLegacyIndex = version === 'v3';
    await page.goto(base);
    await waitForCache(page);
    const entries = await cacheEntries(page, version);
    assert.equal(entries.length, 103);
    assert.equal(entries.includes('/index.html'), version === 'v3');
    assert.equal(entries.includes('/'), version !== 'v3');
    assert.ok(!entries.some(path => path.includes('star-') || path.includes('constellation')));
    if (legacy.dist) assert.equal(await cachedText(page, version, '/game.js'),
      await readFile(legacy.dist + '/game.js', 'utf8'), 'legacy build is installed');
    // Keep a reference to the incumbent controller so activation in this open tab is observable.
    await page.evaluate(() => {
      window.originalController = navigator.serviceWorker.controller;
      document.getElementById('public-offline-status').textContent = '等待新版本';
    });
    servingLegacy = null;
    allowLegacyIndex = false;
    await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update(); });
    await waitForWorkerCondition(page, async name => navigator.serviceWorker.controller?.state === 'activated' &&
      navigator.serviceWorker.controller !== window.originalController &&
      (await caches.keys()).join() === name, `${currentVersion} activation`, `star-garden-offline-${currentVersion}:${base}`);
    await assertCanonicalCache(page);
    await waitForCache(page);

    const probe = await context.newPage();
    await probe.goto(base + 'offline-test-probe.html');
    const privatePaths = ['/play/', '/family/', '/private/'];
    assert.deepEqual(await probe.evaluate(async paths => Promise.all(paths.map(async path =>
      (await fetch(path)).status)), privatePaths), [503, 503, 503]);
    assert.deepEqual(privateRequests.splice(0).sort(), privatePaths.map(path => path.slice(1)).sort());
    assert.equal(await probe.evaluate(async () => (await fetch('/style.css', {
      headers: { Authorization: 'Bearer fixture-only' },
    })).status), 401);
    await probe.close();

    await disconnect(context);
    await page.goto(base + 'index.html#sudoku');
    await page.locator(`#board[data-puzzle-id="${round.id}"]:visible`).waitFor();
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).rounds.warmup, key), round);
    assert.equal(await page.locator('#sudoku-start').count(), 0);
    assert.equal(await page.locator('#star-album-open').count(), 1, 'offline shell comes from the new cache');
    assert.equal(await page.locator(`#board [data-index="${blank}"].filled`).count(), 1);
    await page.locator('#clear:enabled').waitFor();
    await listen(port);
    console.log(`PASS ${engine} · ${version}${legacy.dist ? ' (full legacy dist)' : ''}→${currentVersion} takes control in an open tab at the same script URL, removes ${version}, and resumes a synthetic v5 save offline with the current board controls; private routes and Authorization bypass the cache`);
  } finally {
    servingLegacy = null;
    allowLegacyIndex = false;
    await context.close();
  }
}

try {
  if (sitesRedirect) {
    const alias = await fetch(base + 'index.html', { redirect: 'manual' });
    assert.equal(alias.status, 307);
    assert.equal(alias.headers.get('location'), '/');
    const root = await fetch(base);
    assert.equal(root.status, 200);
    assert.match(await root.text(), /id="public-offline-status"/);
    console.log('PASS real HTTP GET /index.html → 307 Location: /; GET / → 200 lobby');
  }
  const redirectsBeforeGameplay = indexRedirects;
  for (const game of games) {
    const context = await newContext();
    context.setDefaultTimeout(8000);
    const createPage = async time => {
      const page = await context.newPage();
      page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text()); });
      page.on('pageerror', error => errors.push(error.message));
      await page.clock.install({ time });
      return page;
    };
    const page = await createPage(new Date('2026-12-06T02:00:00Z'));
    const rows = p => p.evaluate(({ key, game }) =>
      JSON.parse(localStorage.getItem(key)).protection.rounds.filter(row => row.game === game), { key, game });
    const current = async p => (await rows(p)).at(-1);
    const wait = (p, predicate, value) => p.waitForFunction(({ key, game, predicate, value }) => {
      const row = JSON.parse(localStorage.getItem(key) ?? '{}').protection?.rounds.filter(row => row.game === game).at(-1);
      if (!row) return false;
      if (predicate === 'step') return row.snapshot?.step === value;
      if (predicate === 'trial') return (row.snapshot?.active?.trial ?? 0) >= value;
      if (predicate === 'question') return row.snapshot?.index === value;
      if (predicate === 'end') return row.end_reason === value;
    }, { key, game, predicate, value });
    const play = p => p.locator('#new-game-play');
    const named = (p, name) => play(p).getByRole('button', { name, exact: true });
    const startGame = p => p.locator('#new-game-options button').click();
    const notice = p => p.locator('#new-game-notice');
    const moves = { up: '↑ 向上', down: '↓ 向下', left: '← 向左', right: '→ 向右' };

    await page.goto(base);
    await waitForCache(page);
    await page.locator(`#lobby a[href="#${game}"]`).click();
    await page.selectOption('#new-game-mode', 'observation');
    if (game === 'egg-delivery') {
      // The matched second observation is the route with a limited preview.
      const prior = await page.evaluate(async () => {
        const { planEgg } = await import('/egg-delivery.js');
        return planEgg({ mode: 'observation', date: '2026-12-05' });
      });
      await page.evaluate(({ key, game, prior }) => {
        const family = JSON.parse(localStorage.getItem(key));
        family.protection.rounds.push({
          game, round_id: 'prior-observation', mode: 'observation',
          started_shanghai_date: '2026-12-05', item_ids: [prior.route.id],
          condition: prior.condition, end_reason: 'completed',
        });
        localStorage.setItem(key, JSON.stringify(family));
      }, { key, game, prior });
      await page.reload();
      await page.selectOption('#new-game-mode', 'observation');
    }
    await startGame(page);
    if (game === 'insect-light') {
      await named(page, '点昆虫').click();
      await named(page, '我会等一等').click();
      await named(page, '开始正式一局').click();
      await wait(page, 'trial', 1);
      await named(page, '点昆虫').click();
      assert.equal((await current(page)).snapshot.active?.tapped, undefined);
    } else if (game === 'egg-delivery') {
      await wait(page, 'step', 0);
      assert.equal((await current(page)).plan.condition, 'preview-hidden');
      await page.clock.fastForward(6100);
      await play(page).getByText('路线卡已收起。').waitFor();
      await named(page, moves[(await current(page)).plan.route.steps[0]]).click();
      await wait(page, 'step', 1);
    } else {
      await wait(page, 'question', 0);
      await named(page, String((await current(page)).plan.questions[0].answer)).click();
      await wait(page, 'question', 1);
    }
    const original = await current(page);
    const before = (await rows(page)).length;
    const verify = async p => {
      await notice(p).getByText('已继续上一局。', { exact: true }).waitFor();
      const row = await current(p);
      for (const field of ['round_id', 'deadline', 'plan', 'condition', 'mode', 'difficulty']) {
        assert.deepEqual(row[field], original[field], field);
      }
      assert.equal((await rows(p)).length, before);
      assert.equal(row.events, undefined);
      if (game === "egg-delivery") {
        assert.equal(row.snapshot.step, 1);
        assert.equal(await play(p).locator(".edu-route-cell").count(), 0);
      } else if (game === "number-detective") {
        assert.equal(row.snapshot.index, 1);
        assert.equal(row.snapshot.correct, 1);
      }
    };
    await page.reload();
    await verify(page);
    if (game === 'insect-light') {
      await wait(page, 'trial', 2);
      assert.equal((await current(page)).events, undefined);
    }

    await disconnect(context);
    await page.reload();
    await verify(page);
    await page.locator('#choose-lobby').click();
    await page.locator(`#lobby a[href="#${game}"]`).click();
    await verify(page);

    const tab = await createPage(new Date(await page.evaluate(() => Date.now()) + 1000));
    await tab.goto(base + '#' + game);
    try { await verify(tab); } catch (error) {
      console.error(game, await notice(tab).textContent(), (await current(tab))?.end_reason);
      throw error;
    }
    await page.locator('#new-game-play .edu-game').waitFor({ state: 'detached' });
    if (engine === 'webkit') await tab.locator('#choose-lobby').click();
    await tab.clock.fastForward(121000);
    if (engine === 'webkit') await tab.locator(`#lobby a[href="#${game}"]`).click();
    await wait(tab, 'end', 'timeout');
    const ended = await current(tab);
    assert.equal(ended.events, undefined);
    assert.equal(ended.snapshot, undefined);
    await tab.reload();
    assert.deepEqual(await current(tab), ended);
    assert.equal(ended.summary.points, 0);
    assert.equal(await tab.evaluate(key => Object.values(JSON.parse(localStorage.getItem(key)).rewards.months)
      .flatMap(month => month.completions).length, key), 0);
    assert.equal((await rows(tab)).length, before);
    console.log(`PASS ${engine} ${game} · reload, offline reload, lobby reentry, cross-tab ownership, timeout`);
    await context.close();
    await listen(port);
  }
  for (const game of ['sudoku', 'dino']) {
    const context = await newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true });
    context.setDefaultTimeout(10000);
    await context.addInitScript(() => {
      const NativeAudio = window.Audio;
      window.Audio = function (src) {
        const audio = new NativeAudio(src);
        audio.addEventListener('playing', () => { window.offlineVoicePlayed = true; });
        return audio;
      };
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const save = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
    const lobby = () => page.locator('#choose-lobby').click();
    const open = () => page.locator(`#lobby a[href="#${game}"]`).click();
    const completions = state => Object.values(state.rewards.months).flatMap(row => row.completions);
    await context.addCookies([{ name: 'fixture-only', value: 'public-offline-check', url: base }]);
    await page.goto(base);
    await waitForCache(page);
    await assertCanonicalCache(page);
    assert.equal(await page.locator('#lobby a:visible').count(), 5);
    await open();
    let verify;
    let finish;
    let id;
    if (game === 'sudoku') {
      const puzzle = await page.evaluate(async key => {
        const { loadLibrary } = await import('/library.js');
        const { puzzleForRound } = await import('/progress.js');
        const state = JSON.parse(localStorage.getItem(key));
        await loadLibrary(state.level);
        return puzzleForRound(state.level, state.rounds[state.level]);
      }, key);
      const blanks = puzzle.clues.flatMap((digit, index) => digit ? [] : [index]);
      const enter = async index => {
        await page.locator(`#board [data-index="${index}"]`).click();
        await page.locator('#keypad button').getByText(String(puzzle.solution[index]), { exact: true }).click();
      };
      await enter(blanks[0]);
      await page.waitForFunction(({ key, index, digit }) =>
        JSON.parse(localStorage.getItem(key)).rounds.warmup.values[index] === digit,
      { key, index: blanks[0], digit: puzzle.solution[blanks[0]] });
      const original = (await save()).rounds.warmup;
      assert.equal(original.values[blanks[0]], puzzle.solution[blanks[0]]);
      id = original.id;
      verify = async () => {
        await page.locator(`#board[data-puzzle-id="${puzzle.id}"]:visible`).waitFor();
        assert.deepEqual((await save()).rounds.warmup, original);
      };
      finish = async () => {
        for (const index of blanks.slice(1)) await enter(index);
        await page.getByText(/过关啦！获得/).first().waitFor();
        await page.waitForFunction(() => document.getElementById('star-card-dialog')?.open &&
          document.querySelector('#star-card-body .star-picture')?.naturalWidth > 0);
        assert.deepEqual(await page.evaluate(() => ({
          css: [...document.styleSheets].some(sheet => sheet.href?.endsWith('/star-cards.css') && sheet.cssRules.length > 0),
          js: performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname)
            .filter(path => path === '/star-album.js' || path === '/star-view.js').sort(),
        })), { css: true, js: ['/star-album.js', '/star-view.js'] });
        assert.equal(Object.keys((await save()).constellations.draws).length, 1);
        await page.locator('#star-card-close').click();
      };
    } else {
      await page.locator('#dino-two').click();
      const cards = page.locator('#dino-cards button');
      const solve = async nth => {
        await cards.nth(5).waitFor();
        const values = (await cards.allTextContents()).map(Number);
        const pairs = new Map();
        values.forEach((value, first) => values.forEach((other, second) => {
          if (second > first && value + other === 10 && !pairs.has(Math.min(value, other))) pairs.set(Math.min(value, other), [first, second]);
        }));
        const [first, second] = [...pairs.values()][nth];
        await cards.nth(first).click();
        await cards.nth(first).and(page.locator('[aria-pressed="true"]')).waitFor();
        await cards.nth(second).click();
        await cards.nth(second).and(page.locator('[aria-pressed="true"]')).waitFor();
        await page.locator('#dino-submit').click();
      };
      const clear = async question => {
        await page.locator('#dino-position').getByText(`第 ${question} 题`).waitFor();
        await solve(0);
        await page.locator('#dino-position').getByText('本题已找到 1 / 2 组').waitFor();
        await solve(1);
      };
      await solve(0);
      await page.locator('#dino-position').getByText('本题已找到 1 / 2 组').waitFor();
      const original = (await save()).dino.run;
      assert.ok(original.score > 0);
      id = original.id;
      verify = async () => {
        await cards.nth(5).waitFor();
        assert.deepEqual((await save()).dino.run, original);
      };
      finish = async () => {
        await solve(1);
        for (let question = 2; question <= 10; question++) {
          await page.waitForFunction(({ key, question }) =>
            JSON.parse(localStorage.getItem(key)).dino.run?.questions.length === question, { key, question });
          await clear(question);
        }
        await page.locator('#dino-result-text').getByText(/完成了 10 题/).waitFor();
        const result = (await save()).dino.last;
        assert.equal(result.reason, 'completed');
        assert.equal(result.completed, 10);
        await page.locator('#dino-open-from-result').click();
        const image = page.locator('#dino-album img').first();
        await image.waitFor();
        await page.waitForFunction(() => document.querySelector('#dino-album img')?.naturalWidth > 0);
        await page.locator('.dino-voice-play').click();
        await page.waitForFunction(() => window.offlineVoicePlayed === true);
        await page.locator('#dino-album-close').click();
      };
    }
    await disconnect(context);
    await page.reload();
    await verify();
    const alias = await page.goto(base + 'index.html#' + game);
    assert.equal(alias.status(), 200);
    assert.equal(page.url(), base + 'index.html#' + game);
    await verify();
    await lobby();
    await open();
    await verify();
    await finish();
    const earned = completions(await save());
    assert.equal(earned.filter(entry => entry.roundId === id).length, 1);
    await page.reload();
    await lobby();
    await open();
    assert.deepEqual(completions(await save()), earned);
    await context.close();
    await listen(port);
    console.log(`PASS ${engine} ${game} · offline reload, lobby reentry, exact saved state, one completion credit`);
  }
  assert.equal(indexRedirects, redirectsBeforeGameplay);
  assert.deepEqual(errors, []);
  assert.deepEqual(privateRequests, []);
  assert.deepEqual(preloadCredentials, []);
  assert.deepEqual([...offOrigin], []);
  assert.ok(![...network].some(path => /supabase|\/auth\/v1|\/rest\/v1|\/functions\/v1/i.test(path)));
  console.log(`PASS ${engine} · 118 cached assets (103 + 15 constellation) keyed by /, no redirected prefetch, no cross-origin or Supabase endpoints`);
  if (sitesRedirect) {
    const marker = '<p id="public-offline-status"></p>';
    for (const [label, fixture] of [
      ['non-200 lobby', { root: true, status: 203, type: 'text/html', body: marker }],
      ['incorrect lobby MIME', { root: true, status: 200, type: 'text/plain', body: marker }],
      ['missing lobby marker', { root: true, status: 200, type: 'text/html', body: '<p>Wrong HTML</p>' }],
      ['redirected static asset', { redirect: true }],
    ]) {
      invalidAsset = fixture;
      await assertInstallRejected(label);
    }
    invalidAsset = undefined;
    assert.ok(!network.has('/redirected-style.css'));
    const v3 = legacies.find(legacy => legacy.version === 'v3');
    if (v3) {
      servingLegacy = v3;
      await assertInstallRejected('baseline v3 on Sites 307');
      servingLegacy = null;
    }
    const rejected = v3 ? 1 : 0;
    assert.equal(indexRedirects, redirectsBeforeGameplay + rejected);
    for (const legacy of legacies) await assertUpgrade(legacy);
    assert.equal(indexRedirects, redirectsBeforeGameplay + rejected);
  }
  const cold = await newContext();
  const probe = await cold.newPage();
  const down = await probe.goto(base + 'api/game/limits');
  assert.equal(down.status(), 503);
  await disconnect(cold);
  await assert.rejects(probe.goto(base, { timeout: 5000 }));
  await cold.close();
  console.log(`PASS ${engine} · private endpoint 503, no app calls to private routes, credential-free allowlist, cold offline unavailable`);
} finally {
  await browser.close();
  await stopOrigin();
}
