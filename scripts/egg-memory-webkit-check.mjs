import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAMILY_SAVE_KEY, readFamily, serializeFamily } from '../dist/family.js';
import { newRound } from '../dist/progress.js';
import { recordCompletion } from '../dist/rewards.js';
import { openStore } from '../private/store.js';
import { privateServer } from '../private/server.js';
import { roles, seedSynthetic } from '../private/seed.js';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const distDir = join(rootDir, 'dist');
const outDir = join(rootDir, 'output/playwright/egg-memory');
const tmpDir = await mkdtemp(join(tmpdir(), 'egg-memory-webkit-'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
};

let publicOffline = false;
const publicRequests = [];
const publicHttp = createServer(async (req, res) => {
  publicRequests.push(req.url);
  if (publicOffline) {
    res.destroy();
    return;
  }
  const url = new URL(req.url, 'http://127.0.0.1');
  let rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (rel === 'play/' || rel === 'parent/') rel += 'index.html';
  const file = resolve(distDir, rel);
  if (!file.startsWith(distDir)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});

let simNow = Date.parse('2026-11-30T14:00:00.000Z'); // 22:00 Shanghai Nov 30
const clock = () => simNow;

publicHttp.listen(0, '127.0.0.1');
await once(publicHttp, 'listening');
const publicUrl = `http://127.0.0.1:${publicHttp.address().port}/`;

const keyfile = join(tmpDir, 'tls.key');
const certfile = join(tmpDir, 'tls.crt');
execFileSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
  '-keyout', keyfile, '-out', certfile,
], { stdio: 'ignore' });
const tls = { key: await readFile(keyfile), cert: await readFile(certfile) };
const store = openStore(':memory:', clock, { accountSync: true, retentionDays: 14 });
await seedSynthetic(store, clock(), { accountSync: true });
const privateHttps = privateServer(store, { tls }).listen(0, '127.0.0.1');
await once(privateHttps, 'listening');
const privateUrl = `https://127.0.0.1:${privateHttps.address().port}`;

await mkdir(outDir, { recursive: true });
const browser = await webkit.launch({ headless: true });

let allowOfflineNetErrors = false;
let allowExpected409 = false;
function attachErrorGuard(page, problems) {
  page.on('pageerror', err => {
    if (allowOfflineNetErrors && /access control checks|Load failed|cancelled/i.test(err.message)) return;
    problems.push(`pageerror: ${err.message}`);
  });
  page.on('console', msg => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (text.includes('Content Security Policy')) return;
      if (allowExpected409 && text.includes('409')) return;
      if (allowOfflineNetErrors && /Failed to load resource|access control checks|offline|127\.0\.0\.1/i.test(text)) return;
      problems.push(`console.error: ${text} (${msg.location()?.url ?? page.url()})`);
    }
  });
}

async function inspectLayout(page, label) {
  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    const tiles = [...document.querySelectorAll('#egg-board .tile')].map(el => el.getBoundingClientRect());
    const buttons = ['#egg-primary', '#egg-secondary', '#egg-pause', '#egg-observe']
      .map(sel => document.querySelector(sel))
      .filter(el => el && !el.hidden)
      .map(el => ({ id: el.id, rect: el.getBoundingClientRect() }));
    const board = document.querySelector('#egg-board').getBoundingClientRect();
    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      scrollHeight: doc.scrollHeight,
      tileCount: tiles.length,
      minTileW: Math.min(...tiles.map(r => r.width)),
      minTileH: Math.min(...tiles.map(r => r.height)),
      boardBottom: board.bottom,
      buttons,
    };
  });
  assert.equal(metrics.tileCount, 25, `${label}: 25 tiles`);
  assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `${label}: no horizontal overflow (${metrics.scrollWidth} > ${metrics.clientWidth})`);
  assert.ok(metrics.minTileW >= 48 && metrics.minTileH >= 48, `${label}: tiles >= 48px (${metrics.minTileW}x${metrics.minTileH})`);
  for (const btn of metrics.buttons) {
    assert.ok(btn.rect.height >= 48, `${label}: button ${btn.id} height >= 48 (${btn.rect.height})`);
  }
  return metrics;
}

async function assertWalkDOMHidden(page) {
  const hiddenCheck = await page.evaluate(() => {
    const arrows = document.querySelectorAll('#egg-board .arrow').length;
    const nests = document.querySelectorAll('#egg-board img.nest').length;
    const beats = document.querySelectorAll('#egg-board [data-beat]').length;
    const labels = [...document.querySelectorAll('#egg-board .tile')].map(el => el.getAttribute('aria-label') || '');
    const leaked = labels.some(l => l.includes('蛋巢') || l.includes('向'));
    return { arrows, nests, beats, leaked };
  });
  assert.deepEqual(hiddenCheck, { arrows: 0, nests: 0, beats: 0, leaked: false }, 'Walk DOM must not expose route/nest/arrows');
}

async function setPageTime(page, targetMs) {
  simNow = targetMs;
  await page.clock.setSystemTime(targetMs);
}

async function advanceTime(page, ms) {
  simNow += ms;
  await page.clock.runFor(ms);
}

// WebKit logs a fetch that an intentional reload cuts off; the page itself handles it.
async function reloadCuttingRequests(page, waitUntil) {
  const allowed = allowOfflineNetErrors;
  allowOfflineNetErrors = true;
  try {
    await page.reload({ waitUntil });
    // WebKit reports the aborted fetch on the turn after reload resolves.
    await page.waitForTimeout(300);
  } finally {
    allowOfflineNetErrors = allowed;
  }
}

async function reloadKeepingClock(page, waitUntil = 'domcontentloaded') {
  const exactNow = await page.evaluate(() => Date.now()).catch(() => simNow);
  simNow = Math.max(simNow, exactNow);
  await page.clock.setSystemTime(simNow);
  await reloadCuttingRequests(page, waitUntil);
  const afterNow = await page.evaluate(() => Date.now()).catch(() => simNow);
  if (afterNow < simNow) await page.clock.setSystemTime(simNow);
  else simNow = afterNow;
}

async function wrongNeighborOnBoard(page, route) {
  const start = route[0];
  const bad = [start + 1, start - 1, start + 5, start - 5].find(c =>
    c >= 0 && c < 25 &&
    Math.abs((c % 5) - (start % 5)) + Math.abs(Math.floor(c / 5) - Math.floor(start / 5)) === 1 &&
    c !== route[1]);
  return bad;
}

// The success title is painted in the same turn as the save. A click that
// lands while that save still holds the action lock is ignored, so retry
// until the next preview actually opens.
async function openNextDailyLevel(page, len) {
  const label = `挑战 ${len} 步`;
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.locator('#egg-primary', { hasText: label }).click();
    const opened = await page.waitForFunction(() => {
      const phase = document.querySelector('#egg-board')?.dataset.phase;
      return phase === 'preview' || phase === 'walk';
    }, null, { timeout: 2000 }).then(() => true).catch(() => false);
    if (opened) return;
  }
  throw new Error(`Next level did not open: ${label}`);
}

async function playDailyLevel(page, { pass = true, expectedDurationMs }) {
  try {
    await page.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview', null, { timeout: 6000 });
  } catch (err) {
    const diag = await page.evaluate(() => ({
      title: document.getElementById('egg-title')?.textContent,
      notice: document.getElementById('egg-notice')?.textContent,
      phase: document.getElementById('egg-board')?.dataset.phase,
      now: Date.now(),
      save: JSON.parse(localStorage.getItem('sudoku-star-garden-v6')),
    }));
    throw new Error(`Preview timeout: ${JSON.stringify({ ...diag, saveEgg: diag.save?.egg, wallFloor: diag.save?.wallFloor, clockFloor: diag.save?.clockFloor })}`);
  }
  const stateBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('sudoku-star-garden-v6')).egg.daily);
  const route = stateBefore.route;
  const duration = stateBefore.previewDeadline - stateBefore.previewStartAt;
  if (expectedDurationMs !== undefined) assert.equal(duration, expectedDurationMs);
  assert.equal(stateBefore.phase, 'preview');

  // Verify mid-preview shows arrows + nest, then advance to end of preview.
  await page.waitForSelector('#egg-board img.nest');
  await page.waitForSelector('#egg-board .arrow');
  await advanceTime(page, duration + 30);
  await page.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
  await assertWalkDOMHidden(page);

  if (pass) {
    for (let i = 1; i < route.length; i++) {
      await page.locator(`#egg-board .tile[data-cell="${route[i]}"]`).click();
    }
    await page.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '送到啦！');
  } else {
    const bad = await wrongNeighborOnBoard(page, route);
    let cur = route[0];
    const total = route.length - 1;
    for (let step = 1; step <= total; step++) {
      cur = step === 1 ? bad : (cur === bad ? route[0] : bad);
      await page.locator(`#egg-board .tile[data-cell="${cur}"]`).click();
      if (step < total) {
        const phase = await page.evaluate(() => document.querySelector('#egg-board')?.dataset.phase);
        assert.equal(phase, 'walk', `Must stay in walk until full ${total} steps`);
      }
    }
    await page.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天结束啦');
  }
}

const problems = [];
try {
  // === PART 1: Public Client (iPad Portrait 768x1024, 820x1180, Landscape 1024x768 + Legacy Upgrade) ===
  {
    const ctx = await browser.newContext({ viewport: { width: 768, height: 1024 } });
    const page = await ctx.newPage();
    attachErrorGuard(page, problems);
    await page.clock.install({ time: simNow });

    // Seed an old v6 save WITHOUT `egg` field (legacy score + historical rewards + sudoku round + dino).
    const oldFamily = readFamily(null, true);
    oldFamily.score = 60;
    recordCompletion(oldFamily.rewards, 'old-sudoku-1', 60, simNow - 86_400_000, 'sudoku');
    oldFamily.rounds.warmup = newRound('warmup', 1);
    const oldSaveObj = JSON.parse(serializeFamily(oldFamily));
    delete oldSaveObj.egg;

    await page.addInitScript(({ key, val }) => {
      if (!sessionStorage.getItem('__seeded')) {
        localStorage.setItem(key, val);
        sessionStorage.setItem('__seeded', '1');
      }
    }, { key: FAMILY_SAVE_KEY, val: JSON.stringify(oldSaveObj) });

    await page.goto(publicUrl + '#egg-delivery', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天送蛋去哪儿？');
    await inspectLayout(page, 'public-768x1024-home');
    await page.screenshot({ path: join(outDir, '01-ipad-portrait-768-home.png'), fullPage: false });

    // Check legacy data preserved + other tabs/dialogs intact.
    const upgraded = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), FAMILY_SAVE_KEY);
    assert.equal(upgraded.score, 60);
    assert.equal(Object.values(upgraded.rewards.months).flatMap(m => m.completions).length, 1);
    assert.deepEqual(upgraded.egg.seen, {});

    // Check 820x1180 portrait & 1024x768 landscape layouts.
    await page.setViewportSize({ width: 820, height: 1180 });
    await inspectLayout(page, 'public-820x1180-home');
    await page.setViewportSize({ width: 1024, height: 768 });
    await inspectLayout(page, 'public-1024x768-landscape');
    await page.screenshot({ path: join(outDir, '02-ipad-landscape-1024-home.png'), fullPage: false });
    await page.setViewportSize({ width: 768, height: 1024 });

    // Teaching flow (independent of daily quota & score).
    await page.locator('#egg-secondary', { hasText: '先练习一下' }).click();
    await page.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await advanceTime(page, 6050);
    await page.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    await page.locator('#egg-secondary', { hasText: '提示一步' }).click();
    await page.locator('#egg-pause', { hasText: '结束练习' }).click();
    await page.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天送蛋去哪儿？');

    // Day 1 (Nov 30): pass 3..9, fail 10 -> 9 points!
    await page.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await page.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await playDailyLevel(page, { pass: true, expectedDurationMs: 6000 }); // 3
    for (let len = 4; len <= 9; len++) {
      await openNextDailyLevel(page, len);
      const expectedDurationMs = len <= 6 ? 6000 : len * 1000;
      await playDailyLevel(page, { pass: true, expectedDurationMs });
    }
    await page.locator('#egg-primary', { hasText: '挑战 10 步' }).click();
    // Verify preview 10s & screenshot mid-preview and during walk!
    await page.waitForSelector('#egg-board .arrow');
    await page.screenshot({ path: join(outDir, '03-ipad-portrait-768-preview10.png'), fullPage: false });
    await advanceTime(page, 10030);
    await page.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    await assertWalkDOMHidden(page);
    await page.screenshot({ path: join(outDir, '04-ipad-portrait-768-walk10.png'), fullPage: false });

    // Check keyboard & illegal diagonal click do not move dinosaur.
    const route10 = await page.evaluate(() => JSON.parse(localStorage.getItem('sudoku-star-garden-v6')).egg.daily.route);
    const start10 = route10[0];
    const diag = [start10 + 6, start10 - 6, start10 + 4, start10 - 4].find(c =>
      c >= 0 && c < 25 && Math.abs((c % 5) - (start10 % 5)) === 1 && Math.abs(Math.floor(c / 5) - Math.floor(start10 / 5)) === 1);
    await page.locator(`#egg-board .tile[data-cell="${diag}"]`).click({ force: true });
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('sudoku-star-garden-v6')).egg.daily.path.length), 1);

    // Arrow key moves focus without walking!
    await page.locator(`#egg-board .tile[data-cell="${start10}"]`).focus();
    const rightCell = start10 % 5 < 4 ? start10 + 1 : start10 - 1;
    await page.keyboard.press(start10 % 5 < 4 ? 'ArrowRight' : 'ArrowLeft');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.cell), String(rightCell));
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('sudoku-star-garden-v6')).egg.daily.path.length), 1);

    // Finish 10-step with error -> settles 9 points!
    const bad10 = await wrongNeighborOnBoard(page, route10);
    let cur = start10;
    for (let s = 1; s <= 10; s++) {
      cur = s === 1 ? bad10 : (cur === bad10 ? start10 : bad10);
      await page.locator(`#egg-board .tile[data-cell="${cur}"]`).click();
    }
    await page.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天结束啦');
    assert.match(await page.locator('#egg-meter').textContent(), /9 分/);
    await page.screenshot({ path: join(outDir, '05-ipad-portrait-768-settled9.png'), fullPage: false });

    // Reload stays locked with 9 points and 1 ledger entry.
    await reloadKeepingClock(page, 'networkidle');
    await page.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天结束啦');
    assert.match(await page.locator('#egg-meter').textContent(), /9 分/);
    const afterDay1 = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), FAMILY_SAVE_KEY);
    const novCompletions = afterDay1.rewards.months['2026-11'].completions.filter(c => c.source === 'egg-delivery');
    assert.equal(novCompletions.length, 1);
    assert.equal(novCompletions[0].points, 9);

    // Verify lobby quota = 0 today, sudoku + constellation album still intact!
    await page.locator('#choose-lobby').click();
    assert.match(await page.locator('[data-quota="egg-delivery"]').textContent(), /剩余 0 次/);
    await page.locator('#lobby a[href="#sudoku"]').click();
    await page.waitForSelector('#board .cell');
    await page.locator('#star-album-open').click();
    await page.waitForSelector('#star-album[open]');
    await page.locator('#star-album-close').click();

    // Day 2 (Dec 1): advance past midnight -> pass 3..11 -> opens 12!
    await setPageTime(page, Date.parse('2026-12-01T02:00:00.000Z'));
    await page.locator('#choose-lobby').click();
    assert.match(await page.locator('[data-quota="egg-delivery"]').textContent(), /剩余 1 次/);
    await page.locator('#lobby a[href="#egg-delivery"]').click();
    await page.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await page.locator('#egg-primary', { hasText: '开始看路线' }).click();
    for (let len = 3; len <= 11; len++) {
      if (len > 3) await openNextDailyLevel(page, len);
      await playDailyLevel(page, { pass: true, expectedDurationMs: len <= 6 ? 6000 : len * 1000 });
    }
    assert.equal(await page.locator('#egg-primary').textContent(), '挑战 12 步');

    // Day 3 (Dec 2): cross-day rollover settles 11 points into Dec ledger, Day 3 first-level failure -> 0 points!
    await setPageTime(page, Date.parse('2026-12-02T02:00:00.000Z'));
    await reloadKeepingClock(page, 'networkidle');
    await page.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天送蛋去哪儿？');
    await page.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await page.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await playDailyLevel(page, { pass: false, expectedDurationMs: 6000 });
    assert.match(await page.locator('#egg-meter').textContent(), /0 分/);
    const afterDay3 = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), FAMILY_SAVE_KEY);
    const decCompletions = afterDay3.rewards.months['2026-12'].completions.filter(c => c.source === 'egg-delivery');
    assert.equal(decCompletions.length, 1);
    assert.equal(decCompletions[0].points, 11);

    // Check legacy in-flight egg-1 save falls back to #new-game without breaking!
    const legacyEggCtx = await browser.newContext({ viewport: { width: 768, height: 1024 } });
    const legacyPage = await legacyEggCtx.newPage();
    attachErrorGuard(legacyPage, problems);
    const legacyEggFamily = readFamily(null, true);
    legacyEggFamily.protection.rounds.push({
      game: 'egg-delivery', mode: 'practice', round_id: 'legacy-egg-inflight',
      started_shanghai_date: '2026-12-02', started_at: simNow, end_reason: null,
      plan: {
        mode: 'practice', difficulty: 'low', bank_version: 'egg-1', condition: 'practice-visible',
        route: { id: 'egg-low-p01', cells: [[0, 0], [1, 0], [2, 0]], steps: ['right', 'right'], length: 2, turns: 0, branches: 2 },
      },
      snapshot: { step: 0, errors: 0, reviews: 0, hints: 0, phase: 'walking', readyAt: simNow },
    });
    await legacyPage.addInitScript(({ key, val }) => {
      localStorage.setItem(key, val);
    }, { key: FAMILY_SAVE_KEY, val: serializeFamily(legacyEggFamily) });
    await legacyPage.goto(publicUrl + '#egg-delivery', { waitUntil: 'networkidle' });
    await legacyPage.waitForSelector('#new-game:not([hidden]) .edu-egg-board');
    // Finishing the in-flight egg-1 round hands the page over to the memory challenge.
    for (let i = 0; i < 2; i++) await legacyPage.locator('#new-game button', { hasText: '→ 向右' }).click();
    await legacyPage.waitForSelector('#egg-memory:not([hidden])');
    await legacyPage.waitForFunction(() => document.querySelector('#egg-title')?.textContent.trim().length > 0 &&
      !document.querySelector('#egg-primary')?.hidden);
    await legacyEggCtx.close();

    // A walk left unfinished past the 120-second round limit settles at the highest passed level.
    const timeoutCtx = await browser.newContext({ viewport: { width: 768, height: 1024 } });
    const timeoutPage = await timeoutCtx.newPage();
    attachErrorGuard(timeoutPage, problems);
    await timeoutPage.clock.install({ time: simNow });
    await timeoutPage.goto(publicUrl + '#egg-delivery', { waitUntil: 'networkidle' });
    await timeoutPage.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天送蛋去哪儿？');
    await timeoutPage.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await timeoutPage.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await playDailyLevel(timeoutPage, { pass: true, expectedDurationMs: 6000 });
    await timeoutPage.locator('#egg-primary', { hasText: '挑战 4 步' }).click();
    const route4 = await timeoutPage.evaluate(() => JSON.parse(localStorage.getItem('sudoku-star-garden-v6')).egg.daily.route);
    await advanceTime(timeoutPage, 6030);
    await timeoutPage.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    await timeoutPage.locator(`#egg-board .tile[data-cell="${route4[1]}"]`).click();
    await advanceTime(timeoutPage, 120_500);
    await timeoutPage.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天结束啦');
    const timedOut = await timeoutPage.evaluate(() => JSON.parse(localStorage.getItem('sudoku-star-garden-v6')));
    assert.equal(timedOut.egg.last.reason, 'timeout');
    assert.equal(timedOut.egg.last.points, 3);
    const timeoutCompletions = Object.values(timedOut.rewards.months).flatMap(m => m.completions)
      .filter(c => c.source === 'egg-delivery');
    assert.deepEqual(timeoutCompletions.map(c => c.points), [3]);
    await timeoutCtx.close();

    // Verify long route revisit & sequential step labels during preview + pseudo-variant rejection (background doesn't add variants).
    const revisitCheck = await page.evaluate(async () => {
      const { nextDailyRoute } = await import('/library/egg-routes.js');
      const longRoute = nextDailyRoute(11, []);
      const uniqueCells = new Set(longRoute.cells).size;
      // Check pseudo-variant: changing background label in seen array doesn't bypass direction dedup.
      const r1 = nextDailyRoute(3, []);
      const r2 = nextDailyRoute(3, [r1.signature]);
      return {
        length: longRoute.length,
        hasRevisitOrValid: longRoute.cells.length === 12 && uniqueCells <= 12,
        r1Dirs: r1.dirs,
        r2Dirs: r2.dirs,
        dirsDistinct: r1.dirs !== r2.dirs,
      };
    });
    assert.equal(revisitCheck.length, 11);
    assert.equal(revisitCheck.hasRevisitOrValid, true);
    assert.equal(revisitCheck.dirsDistinct, true);

    // Check 32-day cross-day distinct 3-step direction routes in browser engine.
    const dedupCheck = await page.evaluate(async () => {
      const { nextDailyRoute } = await import('/library/egg-routes.js');
      const seen = [];
      const dirs = new Set();
      for (let i = 0; i < 32; i++) {
        const r = nextDailyRoute(3, seen);
        dirs.add(r.dirs);
        seen.push(r.signature);
      }
      return { total: seen.length, uniqueDirs: dirs.size };
    });
    assert.deepEqual(dedupCheck, { total: 32, uniqueDirs: 32 });

    // Check public anonymous client made zero private/API requests!
    assert.equal(publicRequests.some(u => u.startsWith('/api/') || u.startsWith('/play/')), false, 'Public client stays anonymous');

    // Check public WebKit Service Worker offline preview reload on Day 4 (Dec 3)!
    await setPageTime(page, Date.parse('2026-12-03T02:00:00.000Z'));
    await reloadKeepingClock(page, 'networkidle');
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await page.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await page.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    await advanceTime(page, 2500);
    publicOffline = true;
    await reloadKeepingClock(page, 'domcontentloaded');
    publicOffline = false;
    await page.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    const pubRem = await page.evaluate(() => {
      const d = JSON.parse(localStorage.getItem('sudoku-star-garden-v6')).egg.daily;
      return d.previewDeadline - Date.now();
    });
    assert.ok(pubRem > 1500 && pubRem <= 3700, `Public offline reload keeps remaining preview (~3.5s), got ${pubRem}`);

    await ctx.close();
  }

  // === PART 2: Private /play/ Family Account + Concurrency + Offline + Consent + Observation (WebKit iPad 768x1024) ===
  {
    simNow = Date.parse('2026-12-05T14:00:00.000Z'); // 22:00 Shanghai Dec 5
    const ctxA = await browser.newContext({ viewport: { width: 768, height: 1024 }, ignoreHTTPSErrors: true });
    const ctxB = await browser.newContext({ viewport: { width: 768, height: 1024 }, ignoreHTTPSErrors: true });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    attachErrorGuard(pageA, problems);
    attachErrorGuard(pageB, problems);
    await pageA.clock.install({ time: simNow });
    await pageB.clock.install({ time: simNow });

    async function openPrivateAccount(page, enableConsent = true) {
      await page.goto(privateUrl, { waitUntil: 'domcontentloaded' });
      await page.locator('[name="username"]').fill(roles[0].username);
      await page.locator('[name="password"]').fill(roles[0].password);
      await page.locator('#login button').click();
      await page.locator('#parent:not([hidden])').waitFor();
      if (enableConsent && await page.locator('#consent').isEnabled()) {
        await page.locator('#consent').click();
        await page.locator('#profile').getByText(/已同意/).waitFor();
      }
      await page.locator('#launch').click();
      await page.locator('#private-shell:not([hidden])').waitFor();
      await page.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    }

    await openPrivateAccount(pageA, true);
    await openPrivateAccount(pageB, true);

    await pageA.locator('#lobby a[href="#egg-delivery"]').click();
    await pageA.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天送蛋去哪儿？');
    await inspectLayout(pageA, 'private-play-768x1024');
    await pageA.screenshot({ path: join(outDir, '06-private-play-768-home.png'), fullPage: false });

    // Start daily challenge on Device A, then verify Device B is blocked by server 1/day concurrency!
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');

    allowExpected409 = true;
    const concurrentResult = await pageB.evaluate(async () => {
      return await syntheticGame.reserve('concurrent-b-1', 'egg-delivery', { mode: 'play', bankVersion: 'egg-memory-v1' });
    });
    allowExpected409 = false;
    assert.match(concurrentResult, /次数已用完/);

    // Complete 3 steps on Device A, advance to 4 steps, reload mid-preview -> still has remaining ~3s, finish 4 steps -> fail 5 steps offline = 4 pts!
    const route3 = await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily.route);
    await advanceTime(pageA, 6050);
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    for (let i = 1; i < route3.length; i++) {
      await pageA.locator(`#egg-board .tile[data-cell="${route3[i]}"]`).click();
    }
    await pageA.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '送到啦！');

    await pageA.locator('#egg-primary', { hasText: '挑战 4 步' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    await advanceTime(pageA, 3000);
    await reloadKeepingClock(pageA, 'domcontentloaded');
    await pageA.locator('#private-shell:not([hidden])').waitFor();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    const remainingBefore = await pageA.evaluate(() => {
      const d = JSON.parse(syntheticGame.storage.getItem()).egg.daily;
      return d.previewDeadline - Date.now();
    });
    assert.ok(remainingBefore > 1000 && remainingBefore <= 3200, `Expected remaining preview ~3s after reload, got ${remainingBefore}`);
    await advanceTime(pageA, remainingBefore + 50);
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    const route4 = await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily.route);
    for (let i = 1; i < route4.length; i++) {
      await pageA.locator(`#egg-board .tile[data-cell="${route4[i]}"]`).click();
    }
    await pageA.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '送到啦！');

    // Start 5 steps, go OFFLINE via ctxA.setOffline(true), fail offline -> settles locally at 4 points, then reconnect online -> syncs once to server!
    await pageA.locator('#egg-primary', { hasText: '挑战 5 步' }).click();
    await advanceTime(pageA, 6050);
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    allowOfflineNetErrors = true;
    await ctxA.setOffline(true);
    await pageA.locator('#private-status').getByText(/设备离线/).waitFor();

    const route5 = await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily.route);
    const bad5 = await wrongNeighborOnBoard(pageA, route5);
    let cur = route5[0];
    for (let s = 1; s <= 5; s++) {
      cur = s === 1 ? bad5 : (cur === bad5 ? route5[0] : bad5);
      await pageA.locator(`#egg-board .tile[data-cell="${cur}"]`).click();
    }
    await pageA.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天结束啦');

    await ctxA.setOffline(false);
    allowOfflineNetErrors = false;
    await pageA.evaluate(() => dispatchEvent(new Event('online')));
    await pageA.evaluate(() => syntheticGame.sync());
    await pageA.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    // Replay idempotency: a second sync does not double-credit!
    await pageA.evaluate(() => syntheticGame.sync());

    // Verify server monthly ledger on Device B matches authoritative 4 points (single entry)!
    await pageB.evaluate(() => syntheticGame.sync());
    const serverPoints = await pageB.evaluate(() => {
      const snap = JSON.parse(syntheticGame.storage.getItem());
      return snap.rewards.months['2026-12'].completions.filter(c => c.source === 'egg-delivery');
    });
    assert.equal(serverPoints.length, 1);
    assert.equal(serverPoints[0].points, 4);

    // Run independent observation (fixed 3-step x 6s x 3 routes): complete Trial 1, pause+resume Trial 2, exit Trial 3!
    await pageA.locator('#egg-observe').click();
    await pageA.locator('#egg-sheet-confirm', { hasText: '进入观察' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-kicker')?.textContent.includes('第 1 / 3 条'));
    const obsPlan = await pageA.evaluate(() => {
      const r = JSON.parse(syntheticGame.storage.getItem()).protection.rounds.findLast(x => x.mode === 'observation');
      return r.plan;
    });
    assert.equal(obsPlan.difficulty, 'step-3');
    assert.equal(obsPlan.condition, 'fixed-3step-6s-no-rewatch');
    await advanceTime(pageA, 6050);
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    for (let i = 1; i < obsPlan.routes[0].cells.length; i++) {
      await pageA.locator(`#egg-board .tile[data-cell="${obsPlan.routes[0].cells[i]}"]`).click();
    }
    await pageA.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '走完一条啦');
    await pageA.locator('#egg-primary', { hasText: '看第 2 条' }).click();
    await advanceTime(pageA, 6050);
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    await pageA.locator('#egg-pause', { hasText: '暂停' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '先休息一下');
    await pageA.locator('#egg-secondary', { hasText: '结束观察' }).click();
    await pageA.locator('#egg-sheet-confirm', { hasText: '结束观察' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天结束啦');
    await pageA.evaluate(() => syntheticGame.sync());
    await pageA.locator('#private-status').getByText(/家庭档案已同步/).waitFor();

    // Inspect recorded observation events on server API!
    const loginRes = await ctxA.request.post(privateUrl + '/api/login', { data: roles[0] });
    const { token: pTok } = await loginRes.json();
    const profRes = await ctxA.request.get(privateUrl + '/api/profiles', { headers: { Authorization: `Bearer ${pTok}` } });
    const [{ id: profId }] = await profRes.json();
    const evRes = await ctxA.request.get(
      `${privateUrl}/api/profiles/${profId}/events?from=2026-12-05&to=2026-12-06&game=egg-delivery&mode=observation`,
      { headers: { Authorization: `Bearer ${pTok}` } },
    );
    const evBody = await evRes.json();
    const endEv = evBody.events.find(e => e.event_type === 'end');
    assert.ok(endEv, 'Observation round_end recorded');
    assert.equal(endEv.details.valid_routes, 1);
    assert.equal(endEv.details.total_routes, 3);
    const steps = evBody.events.filter(e => e.event_type === 'step');
    assert.ok(steps.length >= 3 && steps.every(e => Number.isInteger(e.active_ms) && e.active_ms >= 0),
      'every observation step carries active time');
    const interruptedTrials = evBody.events.filter(e => e.event_type === 'answer' && e.outcome === 'interrupted')
      .map(e => e.presentation_order);
    assert.deepEqual(interruptedTrials, [2]);
    assert.equal(evBody.assignments[0].evidence_state, 'interrupted');

    // Leaving the game while a step is still being written closes the same observation round.
    await setPageTime(pageA, Date.parse('2026-12-06T02:00:00.000Z'));
    await reloadKeepingClock(pageA);
    await pageA.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-observe').click();
    await pageA.locator('#egg-sheet-confirm', { hasText: '进入观察' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-kicker')?.textContent.includes('第 1 / 3 条'));
    const racePlan = await pageA.evaluate(() =>
      JSON.parse(syntheticGame.storage.getItem()).protection.rounds.findLast(x => x.mode === 'observation').plan);
    await advanceTime(pageA, 6050);
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    await pageA.evaluate(cell => {
      document.querySelector(`#egg-board .tile[data-cell="${cell}"]`).click();
      location.hash = '';
    }, racePlan.routes[0].cells[1]);
    await pageA.waitForFunction(() => !location.hash);
    await pageA.waitForTimeout(300);
    await pageA.evaluate(() => syntheticGame.sync());
    const { token: raceTok } = await (await ctxA.request.post(privateUrl + '/api/login', { data: roles[0] })).json();
    const raceBody = await (await ctxA.request.get(
      `${privateUrl}/api/profiles/${profId}/events?from=2026-12-06&to=2026-12-07&game=egg-delivery&mode=observation`,
      { headers: { Authorization: `Bearer ${raceTok}` } },
    )).json();
    assert.ok(Array.isArray(raceBody.events), JSON.stringify(raceBody));
    const raceRounds = new Set(raceBody.events.map(e => e.round_id));
    assert.equal(raceRounds.size, 1, 'one observation round on the exit day');
    assert.equal(raceBody.events.filter(e => e.event_type === 'end').length, 1, 'the exited observation is closed once');
    assert.ok(raceBody.events.some(e => e.event_type === 'step'), 'the in-flight step is kept in the closed round');

    // A start the server booked just before midnight is not played as the next day's challenge.
    await pageA.goto('about:blank');
    await setPageTime(pageA, Date.parse('2026-12-06T15:59:50.000Z'));
    await openPrivateAccount(pageA, false);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.exposeFunction('crossMidnight', () => pageA.clock.setSystemTime(Date.parse('2026-12-06T16:00:02.000Z')));
    await pageA.evaluate(() => {
      const reserve = syntheticGame.reserve;
      syntheticGame.reserve = async (...args) => {
        const result = await reserve.apply(syntheticGame, args);
        syntheticGame.reserve = reserve;
        await crossMidnight();
        return result;
      };
    });
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.getByText('已到新的一天，请重新点开始。').waitFor();
    assert.equal(await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily), null);
    simNow = Date.parse('2026-12-06T16:00:03.000Z');
    await pageA.clock.setSystemTime(simNow);
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    assert.equal(await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily.day), '2026-12-07');

    // Reverse midnight skew: when the server is already on Dec 9 (00:00:05) while the
    // device clock is 30s slow (23:59:35 Dec 8), the first click plays the server's
    // Dec 9 booking and settles 3 points cleanly.
    await pageA.goto('about:blank');
    simNow = Date.parse('2026-12-08T16:00:05.000Z'); // 00:00:05 Dec 9 on server
    await pageA.clock.setSystemTime(Date.parse('2026-12-08T15:59:35.000Z')); // 23:59:35 Dec 8 on device (30s slow)
    await openPrivateAccount(pageA, false);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    const routeDec9 = await pageA.evaluate(() => {
      const d = JSON.parse(syntheticGame.storage.getItem()).egg.daily;
      return { day: d.day, cells: d.route };
    });
    assert.equal(routeDec9.day, '2026-12-09');
    simNow += 6050;
    await pageA.clock.runFor(6050);
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    for (let i = 1; i < routeDec9.cells.length; i++) {
      simNow += 200;
      await pageA.clock.runFor(200);
      await pageA.locator(`#egg-board .tile[data-cell="${routeDec9.cells[i]}"]`).click();
    }
    await pageA.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '送到啦！');
    await pageA.locator('#egg-secondary', { hasText: '结束今天' }).click();
    await pageA.locator('#egg-sheet-confirm', { hasText: '结束并结算' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天结束啦');
    await pageA.evaluate(() => syntheticGame.sync());
    await pageA.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    const dec9Completions = await pageA.evaluate(() =>
      JSON.parse(syntheticGame.storage.getItem()).rewards.months['2026-12'].completions.filter(c => c.source === 'egg-delivery'));
    assert.ok(dec9Completions.some(c => c.points === 3), '30s-slow device settled 3 points on Dec 9 without settlement_expired');

    // A start the server booked but the device could not save (the clock ran
    // back meanwhile) is reused by the next tap instead of spending a new start.
    await pageA.goto('about:blank');
    await pageB.goto('about:blank');
    simNow = Date.parse('2026-12-10T02:00:00.000Z');
    await setPageTime(pageA, simNow);
    await openPrivateAccount(pageA, false);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.exposeFunction('rewindClock', () => pageA.clock.setSystemTime(Date.parse('2026-12-10T01:50:00.000Z')));
    await pageA.evaluate(() => {
      const reserve = syntheticGame.reserve;
      globalThis.heldReservations = [];
      syntheticGame.reserve = async (...args) => {
        heldReservations.push(args[0]);
        const result = await reserve.apply(syntheticGame, args);
        if (heldReservations.length === 1) await rewindClock();
        return result;
      };
    });
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.getByText('设备时间往回调了，请家长核对时间。').waitFor();
    assert.equal(await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily), null);
    simNow = Date.parse('2026-12-10T02:00:05.000Z');
    await pageA.clock.setSystemTime(simNow);
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    const held = await pageA.evaluate(() => ({
      calls: heldReservations,
      roundId: JSON.parse(syntheticGame.storage.getItem()).egg.daily.roundId,
    }));
    assert.equal(held.calls.length, 1, 'the second tap reuses the booked start');
    assert.equal(held.roundId, held.calls[0]);
    const dec10Route = await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily.route);
    await pageA.evaluate(() => syntheticGame.sync());
    await pageA.goto('about:blank');

    // Real time advances past the 6s preview (to +7s). Page B opens on lobby so
    // sessionStorage caches the round, then reloads (skipping attach!) with a 30s-slow
    // clock: the already-expired preview must enter walk immediately rather than linger.
    simNow = Date.parse('2026-12-10T02:00:12.000Z');
    await pageB.goto('about:blank');
    await pageB.clock.setSystemTime(simNow - 30_000);
    await openPrivateAccount(pageB, false);
    let attachCalls = 0;
    const countAttach = req => { if (req.url().endsWith('/attach')) attachCalls++; };
    pageB.on('request', countAttach);
    await pageB.reload({ waitUntil: 'domcontentloaded' });
    await pageB.locator('#private-shell:not([hidden])').waitFor();
    await pageB.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    pageB.off('request', countAttach);
    assert.equal(attachCalls, 0, 'reload with cached round skips attach');
    await pageB.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageB.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    await pageB.evaluate(() => syntheticGame.sync());
    await pageB.goto('about:blank');

    // Now a 30s-fast device opens on lobby (caching the round), reloads without attach,
    // walks the 3 steps, and settles 3 points without 409 settlement_expired.
    const fastCtx = await browser.newContext({ viewport: { width: 768, height: 1024 }, ignoreHTTPSErrors: true });
    const fastPage = await fastCtx.newPage();
    attachErrorGuard(fastPage, problems);
    await fastPage.clock.install({ time: simNow + 30_000 });
    await openPrivateAccount(fastPage, false);
    let fastAttachCalls = 0;
    const countFastAttach = req => { if (req.url().endsWith('/attach')) fastAttachCalls++; };
    fastPage.on('request', countFastAttach);
    await fastPage.reload({ waitUntil: 'domcontentloaded' });
    await fastPage.locator('#private-shell:not([hidden])').waitFor();
    await fastPage.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    fastPage.off('request', countFastAttach);
    assert.equal(fastAttachCalls, 0, 'fast-device reload with cached round skips attach');
    await fastPage.evaluate(() => { location.hash = '#egg-delivery'; });
    await fastPage.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    for (let i = 1; i < dec10Route.length; i++) {
      simNow += 200;
      await fastPage.clock.runFor(200);
      await fastPage.locator(`#egg-board .tile[data-cell="${dec10Route[i]}"]`).click();
    }
    await fastPage.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '送到啦！');
    await fastPage.locator('#egg-secondary', { hasText: '结束今天' }).click();
    await fastPage.locator('#egg-sheet-confirm', { hasText: '结束并结算' }).click();
    await fastPage.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天结束啦');
    await fastPage.evaluate(() => syntheticGame.sync());
    await fastPage.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    const dec10Completions = await fastPage.evaluate(() =>
      JSON.parse(syntheticGame.storage.getItem()).rewards.months['2026-12'].completions.filter(c => c.roundId === JSON.parse(syntheticGame.storage.getItem()).egg.last.roundId));
    assert.equal(dec10Completions.length, 1);
    assert.equal(dec10Completions[0].points, 3, '30s-fast cached-round reload settled 3 points without settlement_expired');
    await fastPage.waitForTimeout(150);
    await fastPage.goto('about:blank');
    await fastCtx.close();

    // Real save() failure (saveStorage.setItem throws after reserveStart consumed pendingStarts)
    // followed by page reload: retrying must reuse the booked start and enter preview cleanly.
    simNow = Date.parse('2026-12-11T02:00:00.000Z');
    await setPageTime(pageA, simNow);
    await openPrivateAccount(pageA, false);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.evaluate(() => {
      const origReserve = syntheticGame.reserve;
      const origSetItem = syntheticGame.storage.setItem;
      globalThis.diskFailReservations = [];
      syntheticGame.reserve = async (...args) => {
        diskFailReservations.push(args[0]);
        const res = await origReserve.apply(syntheticGame, args);
        if (diskFailReservations.length === 1) {
          let failedOnce = false;
          syntheticGame.storage.setItem = function (...setArgs) {
            if (!failedOnce) {
              failedOnce = true;
              throw new Error('QuotaExceededError');
            }
            return origSetItem.apply(this, setArgs);
          };
        }
        return res;
      };
    });
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.getByText('这台浏览器暂时无法保存，请稍后再试。').waitFor();
    const bookedBeforeReload = await pageA.evaluate(() => ({
      calls: diskFailReservations,
      daily: JSON.parse(syntheticGame.storage.getItem()).egg.daily,
    }));
    assert.equal(bookedBeforeReload.calls.length, 1);
    assert.equal(bookedBeforeReload.daily, null);
    await reloadCuttingRequests(pageA, 'domcontentloaded');
    await pageA.locator('#private-shell:not([hidden])').waitFor();
    await pageA.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    const resumedRoundId = await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily.roundId);
    assert.equal(resumedRoundId, bookedBeforeReload.calls[0], 'reload after save failure reuses the booked start');
    await pageA.evaluate(() => syntheticGame.sync());
    await pageA.goto('about:blank');

    // A challenge picked up on another device holds, with no preview, walk or
    // settlement, until that device has a verified server clock (offline, then
    // online with the measurement failing), and then resumes in its real phase.
    simNow = Date.parse('2026-12-12T02:00:00.000Z');
    await setPageTime(pageA, simNow);
    await openPrivateAccount(pageA, false);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    const pickedUp = await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily);
    await pageA.evaluate(() => syntheticGame.sync());
    await pageA.goto('about:blank');

    simNow += 2000;
    await pageB.clock.setSystemTime(simNow + 30_000); // Device B runs 30 s fast.
    await openPrivateAccount(pageB, false);
    await pageB.evaluate(() => {
      globalThis.measuredClock = { clockOffset: syntheticGame.clockOffset, ensureClockOffset: syntheticGame.ensureClockOffset };
      syntheticGame.clockOffset = () => null;
      syntheticGame.ensureClockOffset = async () => null;
      location.hash = '#egg-delivery';
    });
    const clockHold = () => pageB.evaluate(() => {
      const daily = JSON.parse(syntheticGame.storage.getItem()).egg.daily;
      return {
        phase: document.querySelector('#egg-board').dataset.phase,
        title: document.querySelector('#egg-title').textContent,
        hint: document.querySelector('#egg-hint').textContent,
        retry: !document.querySelector('#egg-primary').hidden && document.querySelector('#egg-primary').textContent,
        shown: document.querySelectorAll('#egg-board .arrow, #egg-board img.nest, #egg-board [data-neighbor]').length,
        saved: { phase: daily.phase, path: daily.path.length, anchorDevice: daily.anchorDevice, settled: daily.settled },
      };
    });
    await pageB.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'clock');
    simNow += 10_000;
    await pageB.clock.runFor(10_000);
    await pageB.locator(`#egg-board .tile[data-cell="${pickedUp.route[1]}"]`).click({ force: true });
    let hold = await clockHold();
    assert.deepEqual({ phase: hold.phase, title: hold.title, shown: hold.shown, saved: hold.saved }, {
      phase: 'clock', title: '先核对时间', shown: 0,
      saved: { phase: 'preview', path: 1, anchorDevice: pickedUp.anchorDevice, settled: false },
    }, 'an unmeasured clock shows no expired preview and saves no walk or settlement');

    allowOfflineNetErrors = true;
    await ctxB.setOffline(true);
    await pageB.evaluate(() => dispatchEvent(new Event('offline')));
    await pageB.locator('#private-status').getByText(/设备离线/).waitFor();
    simNow += 2100;
    await pageB.clock.runFor(2100);
    hold = await clockHold();
    assert.equal(hold.phase, 'clock');
    assert.match(hold.hint, /离线/);
    assert.equal(hold.retry, false, 'no retry is offered while offline');
    await ctxB.setOffline(false);
    allowOfflineNetErrors = false;
    await pageB.evaluate(() => dispatchEvent(new Event('online')));
    await pageB.evaluate(() => syntheticGame.sync());
    await pageB.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    simNow += 2100;
    await pageB.clock.runFor(2100);
    hold = await clockHold();
    assert.equal(hold.phase, 'clock', 'a failed online measurement keeps the hold');
    assert.equal(hold.retry, '重新核对');
    assert.equal(hold.saved.settled, false);

    await pageB.evaluate(() => Object.assign(syntheticGame, measuredClock));
    await pageB.locator('#egg-primary', { hasText: '重新核对' }).click();
    await pageB.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk');
    const resumedDaily = await pageB.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily);
    assert.notEqual(resumedDaily.anchorDevice, pickedUp.anchorDevice, 'Device B anchors once its clock is verified');
    await assertWalkDOMHidden(pageB);
    for (let i = 1; i < pickedUp.route.length; i++) {
      await pageB.locator(`#egg-board .tile[data-cell="${pickedUp.route[i]}"]`).click();
    }
    await pageB.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '送到啦！');
    await pageB.locator('#egg-secondary', { hasText: '结束今天' }).click();
    await pageB.locator('#egg-sheet-confirm', { hasText: '结束并结算' }).click();
    await pageB.waitForFunction(() => document.querySelector('#egg-title')?.textContent === '今天结束啦');
    await pageB.evaluate(() => syntheticGame.sync());
    await pageB.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    const pickedUpSettled = await pageB.evaluate(roundId => {
      const snap = JSON.parse(syntheticGame.storage.getItem());
      return { last: snap.egg.last, credits: snap.rewards.months['2026-12'].completions.filter(c => c.roundId === roundId) };
    }, pickedUp.roundId);
    assert.equal(pickedUpSettled.last.roundId, pickedUp.roundId);
    assert.ok(Math.abs(pickedUpSettled.last.at - simNow) < 2000, 'the settlement is stamped on the server clock');
    assert.deepEqual(pickedUpSettled.credits.map(c => c.points), [3], 'the resumed challenge settles once on the family account');
    await pageB.goto('about:blank');

    // The server books a start but its receipt is lost, then the page reloads:
    // the next tap asks for the same start and plays it instead of hitting the day limit.
    await pageA.addInitScript(() => {
      const realFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (init?.method === 'POST' && /\/api\/game\/rounds$/.test(url)) {
          if (globalThis.dropRoundReceipts > 0) {
            globalThis.dropRoundReceipts--;
            await realFetch(input, init);
            throw new TypeError('Load failed');
          }
          const fault = globalThis.roundFetchFault;
          if (fault) {
            globalThis.roundFetchFault = null;
            if (fault === 'refuse409') {
              return new Response(JSON.stringify({ error: 'daily_limit' }), {
                status: 409, headers: { 'Content-Type': 'application/json' },
              });
            }
            if (fault === 'gateway502') {
              const upstream = await realFetch(input, init);
              if (!upstream.ok) throw new Error('booking failed upstream');
              return new Response(JSON.stringify({ error: 'bad_gateway' }), {
                status: 502, headers: { 'Content-Type': 'application/json' },
              });
            }
          }
        }
        return realFetch(input, init);
      };
    });
    simNow = Date.parse('2026-12-13T02:00:00.000Z');
    await setPageTime(pageA, simNow);
    await openPrivateAccount(pageA, false);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.evaluate(() => { globalThis.dropRoundReceipts = 1; });
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.getByText('私库暂时无法开局，请联网后再试。').waitFor();
    const lostReceipt = await pageA.evaluate(() => ({
      daily: JSON.parse(syntheticGame.storage.getItem()).egg.daily,
      held: JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'egg-held-start')),
      available: syntheticGame.quota('egg-delivery', 'play').available,
    }));
    assert.equal(lostReceipt.daily, null);
    assert.ok(lostReceipt.held?.id, 'the start ID is kept before the booking request');
    assert.equal(lostReceipt.available, 0, 'the server booked the start whose receipt was lost');
    await reloadKeepingClock(pageA);
    await pageA.locator('#private-shell:not([hidden])').waitFor();
    await pageA.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    assert.equal(await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily.roundId),
      lostReceipt.held.id, 'a lost receipt and a reload recover the same challenge');
    await pageA.evaluate(() => syntheticGame.sync());
    await pageA.goto('about:blank');

    // The receipt arrives, but the page reloads before the first save.
    simNow = Date.parse('2026-12-14T02:00:00.000Z');
    await setPageTime(pageA, simNow);
    await openPrivateAccount(pageA, false);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.evaluate(() => {
      const reserve = syntheticGame.reserve;
      syntheticGame.reserve = async (...args) => {
        await reserve.apply(syntheticGame, args);
        sessionStorage.setItem('bookedBeforeSave', args[0]);
        location.reload();
        return new Promise(() => {});
      };
    });
    const reloaded = pageA.waitForEvent('load');
    allowOfflineNetErrors = true; // The forced reload cuts off requests still in flight.
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await reloaded;
    allowOfflineNetErrors = false;
    if (await pageA.evaluate(() => Date.now()) < simNow) await pageA.clock.setSystemTime(simNow);
    await pageA.locator('#private-shell:not([hidden])').waitFor();
    await pageA.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    const bookedUnsaved = await pageA.evaluate(() => ({
      booked: sessionStorage.getItem('bookedBeforeSave'),
      held: JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'egg-held-start'))?.id,
      daily: JSON.parse(syntheticGame.storage.getItem()).egg.daily,
    }));
    assert.ok(bookedUnsaved.booked);
    assert.equal(bookedUnsaved.held, bookedUnsaved.booked);
    assert.equal(bookedUnsaved.daily, null);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    assert.equal(await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily.roundId),
      bookedUnsaved.booked, 'a reload before the first save recovers the same challenge');
    await pageA.evaluate(() => syntheticGame.sync());
    await pageA.goto('about:blank');

    // A booked start that is held for reuse is not consumed while the parent has paused the game.
    const parentLimits = async paused => {
      const { token } = await (await ctxA.request.post(privateUrl + '/api/login', { data: roles[0] })).json();
      const headers = { Authorization: `Bearer ${token}` };
      const current = await (await ctxA.request.get(`${privateUrl}/api/profiles/${profId}/limits`, { headers })).json();
      const { daily_limit, observation_limit } = current.games['egg-delivery'];
      const res = await ctxA.request.put(`${privateUrl}/api/profiles/${profId}/limits/egg-delivery`, {
        headers, data: { daily_limit, observation_limit, paused },
      });
      assert.equal(res.status(), 200);
    };
    simNow = Date.parse('2026-12-15T02:00:00.000Z');
    await setPageTime(pageA, simNow);
    await openPrivateAccount(pageA, false);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.exposeFunction('rewindForPause', () => pageA.clock.setSystemTime(Date.parse('2026-12-15T01:50:00.000Z')));
    await pageA.evaluate(() => {
      const reserve = syntheticGame.reserve;
      syntheticGame.reserve = async (...args) => {
        const result = await reserve.apply(syntheticGame, args);
        syntheticGame.reserve = reserve;
        await rewindForPause();
        return result;
      };
    });
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.getByText('设备时间往回调了，请家长核对时间。').waitFor();
    const heldForPause = await pageA.evaluate(() => {
      const id = JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'egg-held-start'))?.id;
      return { id, reserved: syntheticGame.hasReservation(id), daily: JSON.parse(syntheticGame.storage.getItem()).egg.daily };
    });
    assert.ok(heldForPause.id && heldForPause.reserved && heldForPause.daily === null);
    await parentLimits(true);
    simNow = Date.parse('2026-12-15T02:00:05.000Z');
    await pageA.clock.setSystemTime(simNow);
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.locator('#egg-notice').getByText('这款游戏已由家长暂停。').waitFor();
    const pausedHold = await pageA.evaluate(id => ({
      held: JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'egg-held-start'))?.id,
      reserved: syntheticGame.hasReservation(id),
      daily: JSON.parse(syntheticGame.storage.getItem()).egg.daily,
    }), heldForPause.id);
    assert.deepEqual(pausedHold, { held: heldForPause.id, reserved: true, daily: null },
      'the parent pause is checked before a held booking is consumed, and the booking is kept');
    await parentLimits(false);
    await reloadKeepingClock(pageA);
    await pageA.locator('#private-shell:not([hidden])').waitFor();
    await pageA.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    assert.equal(await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily.roundId),
      heldForPause.id, 'after the parent resumes, the held booking is played');
    await pageA.evaluate(() => syntheticGame.sync());
    await pageA.goto('about:blank');

    // Cross-midnight slow device (server at 00:00:05 Dec 17, device 30s behind at 23:59:35 Dec 16)
    // loses the start receipt, then reaches Dec 17 and reloads: the held ID is stamped with the
    // server's Shanghai day and recovers the booked Dec 17 challenge.
    simNow = Date.parse('2026-12-16T16:00:05.000Z');
    await pageA.clock.setSystemTime(simNow - 30_000);
    await openPrivateAccount(pageA, false);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.evaluate(() => { globalThis.dropRoundReceipts = 1; });
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.getByText('私库暂时无法开局，请联网后再试。').waitFor();
    const midnightLost = await pageA.evaluate(() => ({
      held: JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'egg-held-start')),
      available: syntheticGame.quota('egg-delivery', 'play').available,
    }));
    assert.equal(midnightLost.held?.day, '2026-12-17', 'pre-request held start uses the server Shanghai day');
    assert.equal(midnightLost.available, 0);
    await pageA.clock.setSystemTime(simNow);
    await reloadKeepingClock(pageA);
    await pageA.locator('#private-shell:not([hidden])').waitFor();
    await pageA.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).waitFor();
    assert.equal(await pageA.locator('#egg-primary').isEnabled(), true, 'server booking survives the slow device crossing midnight');
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    assert.equal(await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily.roundId),
      midnightLost.held.id, 'cross-midnight lost receipt recovers the same challenge');
    await pageA.evaluate(() => syntheticGame.sync());
    await pageA.goto('about:blank');

    // A definitive 409 daily_limit clears the held ID, whereas an indeterminate 502 gateway
    // response after the server booked the round keeps the held ID across reload and recovers it.
    simNow = Date.parse('2026-12-18T02:00:00.000Z');
    await setPageTime(pageA, simNow);
    await openPrivateAccount(pageA, false);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.evaluate(() => { globalThis.roundFetchFault = 'refuse409'; });
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.getByText('私库今天的开局次数已用完。').waitFor();
    const afterDefinite409 = await pageA.evaluate(() => ({
      held: JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'egg-held-start')),
      available: syntheticGame.quota('egg-delivery', 'play').available,
    }));
    assert.equal(afterDefinite409.held, null, 'explicit 409 daily_limit releases the held round ID');
    assert.equal(afterDefinite409.available, 1);

    await pageA.evaluate(() => { globalThis.roundFetchFault = 'gateway502'; });
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.getByText('私库暂时无法开局，请联网后再试。').waitFor();
    const afterGateway502 = await pageA.evaluate(() => ({
      held: JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'egg-held-start')),
      available: syntheticGame.quota('egg-delivery', 'play').available,
    }));
    assert.ok(afterGateway502.held?.id, 'indeterminate 502 gateway error preserves the held round ID');
    assert.equal(afterGateway502.available, 0);
    await reloadKeepingClock(pageA);
    await pageA.locator('#private-shell:not([hidden])').waitFor();
    await pageA.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).waitFor();
    assert.equal(await pageA.locator('#egg-primary').isEnabled(), true, 'challenge remains recoverable after 502 gateway error and reload');
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    assert.equal(await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily.roundId),
      afterGateway502.held.id, '502 gateway error and reload recover the same challenge');
    await pageA.evaluate(() => syntheticGame.sync());
    await pageA.goto('about:blank');

    // Slow device loses yesterday's booking receipt just before server midnight,
    // then another device books today's challenge: reloading while still 30s slow
    // must refuse yesterday's expired booking instead of starting its preview,
    // discard the stale held ID, and reflect today's occupied quota.
    simNow = Date.parse('2026-12-19T15:59:55.000Z');
    await pageA.clock.setSystemTime(simNow - 30_000);
    await openPrivateAccount(pageA, false);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.evaluate(() => { globalThis.dropRoundReceipts = 1; });
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.getByText('私库暂时无法开局，请联网后再试。').waitFor();
    const yesterdayLost = await pageA.evaluate(() => ({
      held: JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'egg-held-start')),
      available: syntheticGame.quota('egg-delivery', 'play').available,
    }));
    assert.equal(yesterdayLost.held?.day, '2026-12-19');
    assert.equal(yesterdayLost.available, 0);
    simNow += 10_000; // Server enters 2026-12-20 00:00:05 Shanghai.
    await pageB.clock.setSystemTime(simNow);
    await openPrivateAccount(pageB, false);
    const bookedTodayOnB = await pageB.evaluate(async () => {
      const id = '00000000000000000000000000000020';
      const error = await syntheticGame.reserve(id, 'egg-delivery', { mode: 'play', bankVersion: 'egg-memory-v1' });
      return { error, day: syntheticGame.roundDay(id), available: syntheticGame.quota('egg-delivery', 'play').available };
    });
    assert.deepEqual(bookedTodayOnB, { error: null, day: '2026-12-20', available: 0 });
    allowOfflineNetErrors = true;
    await pageB.goto('about:blank');
    allowOfflineNetErrors = false;
    await pageA.clock.setSystemTime(simNow - 30_000); // Device A is still 30s behind (2026-12-19 23:59:35).
    await reloadCuttingRequests(pageA, 'domcontentloaded');
    await pageA.locator('#private-shell:not([hidden])').waitFor();
    await pageA.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.locator('#egg-notice').getByText('已到新的一天，请重新点开始。').waitFor();
    const staleRejected = await pageA.evaluate(id => ({
      phase: document.querySelector('#egg-board').dataset.phase,
      daily: JSON.parse(syntheticGame.storage.getItem()).egg?.daily?.day ?? null,
      knownBookingDay: syntheticGame.roundDay(id),
      serverDay: syntheticGame.serverDay(),
      held: JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'egg-held-start')),
    }), yesterdayLost.held.id);
    assert.equal(staleRejected.knownBookingDay, '2026-12-19');
    assert.equal(staleRejected.serverDay, '2026-12-20');
    assert.equal(staleRejected.phase, 'ready', 'yesterday booking must not enter preview');
    assert.equal(staleRejected.daily, null, 'yesterday booking must not create daily state');
    assert.equal(staleRejected.held, null, 'yesterday held start must be discarded');
    await pageA.locator('#egg-secondary', { hasText: '返回' }).click();
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).waitFor();
    assert.equal(await pageA.locator('#egg-primary').isEnabled(), false, 'today entry reflects Device B occupying today');
    allowOfflineNetErrors = true;
    await pageA.goto('about:blank');
    allowOfflineNetErrors = false;

    // A confirmed booking from the previous server day still has today's quota.
    // The parent pause is checked before that booking is released. The same click
    // must not clear the marker and start a new round.
    simNow = Date.parse('2026-12-21T02:00:00.000Z');
    await setPageTime(pageA, simNow);
    await openPrivateAccount(pageA, false);
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    const confirmedStaleId = '00000000000000000000000000000021';
    const confirmedStale = await pageA.evaluate(async id => {
      const error = await syntheticGame.reserve(id, 'egg-delivery', { mode: 'play', bankVersion: 'egg-memory-v1' });
      const record = { epoch: syntheticGame.epoch, id, day: syntheticGame.roundDay(id), confirmed: true };
      localStorage.setItem(syntheticGame.savePrefix + 'egg-held-start', JSON.stringify(record));
      return { error, day: record.day, reserved: syntheticGame.hasReservation(id) };
    }, confirmedStaleId);
    assert.deepEqual(confirmedStale, { error: null, day: '2026-12-21', reserved: true });
    simNow = Date.parse('2026-12-21T16:05:00.000Z');
    await pageA.clock.setSystemTime(simNow);
    await reloadKeepingClock(pageA);
    await pageA.locator('#private-shell:not([hidden])').waitFor();
    await pageA.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    await pageA.evaluate(() => { location.hash = '#egg-delivery'; });
    await parentLimits(true);
    await pageA.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.locator('#egg-notice').getByText('这款游戏已由家长暂停。').waitFor();
    const pausedStale = await pageA.evaluate(id => ({
      held: JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'egg-held-start')),
      reserved: syntheticGame.hasReservation(id),
      phase: document.querySelector('#egg-board')?.dataset.phase ?? null,
      daily: JSON.parse(syntheticGame.storage.getItem()).egg?.daily ?? null,
    }), confirmedStaleId);
    assert.equal(pausedStale.held?.id, confirmedStaleId, 'a paused parent keeps the confirmed stale booking');
    assert.equal(pausedStale.held?.confirmed, true);
    assert.equal(pausedStale.reserved, true);
    assert.equal(pausedStale.daily, null);
    assert.notEqual(pausedStale.phase, 'preview');
    await parentLimits(false);
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.locator('#egg-notice').getByText('已到新的一天，请重新点开始。').waitFor();
    const releasedStale = await pageA.evaluate(id => ({
      held: JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'egg-held-start')),
      reserved: syntheticGame.hasReservation(id),
      phase: document.querySelector('#egg-board')?.dataset.phase ?? null,
      daily: JSON.parse(syntheticGame.storage.getItem()).egg?.daily ?? null,
      available: syntheticGame.quota('egg-delivery', 'play').available,
      startedToday: JSON.parse(syntheticGame.storage.getItem()).protection.rounds
        .filter(row => row.round_id === id || row.started_shanghai_date === '2026-12-22').length,
    }), confirmedStaleId);
    assert.equal(releasedStale.held, null, 'the expired confirmed booking is cleared only after release');
    assert.equal(releasedStale.reserved, false, 'the expired confirmed booking is released');
    assert.equal(releasedStale.daily, null, 'the same click must not start today');
    assert.notEqual(releasedStale.phase, 'preview');
    assert.equal(releasedStale.startedToday, 0);
    assert.equal(releasedStale.available, 1, 'today quota remains for the next click');
    await pageA.locator('#egg-primary', { hasText: '开始看路线' }).click();
    await pageA.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    assert.notEqual(await pageA.evaluate(() => JSON.parse(syntheticGame.storage.getItem()).egg.daily.roundId),
      confirmedStaleId, 'the following click starts a new challenge');
    await pageA.evaluate(() => syntheticGame.sync());
    await pageA.goto('about:blank');

    // Verify revoked consent hides observation button!
    const { token: revokeTok } = await (await ctxA.request.post(privateUrl + '/api/login', { data: roles[0] })).json();
    await ctxA.request.put(`${privateUrl}/api/profiles/${profId}/consent`, {
      headers: { Authorization: `Bearer ${revokeTok}` }, data: { enabled: false },
    });
    const noConsentCtx = await browser.newContext({ viewport: { width: 768, height: 1024 }, ignoreHTTPSErrors: true });
    const noConsentPage = await noConsentCtx.newPage();
    attachErrorGuard(noConsentPage, problems);
    await noConsentPage.clock.install({ time: simNow });
    await noConsentPage.goto(privateUrl, { waitUntil: 'domcontentloaded' });
    await noConsentPage.locator('[name="username"]').fill(roles[0].username);
    await noConsentPage.locator('[name="password"]').fill(roles[0].password);
    await noConsentPage.locator('#login button').click();
    await noConsentPage.locator('#parent:not([hidden])').waitFor();
    await noConsentPage.locator('#launch').click();
    await noConsentPage.locator('#private-shell:not([hidden])').waitFor();
    await noConsentPage.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    await noConsentPage.locator('#lobby a[href="#egg-delivery"]').click();
    await noConsentPage.waitForFunction(() => Boolean(document.querySelector('#egg-title')?.textContent));
    assert.equal(await noConsentPage.locator('#egg-observe').isHidden(), true);
    await noConsentCtx.close();

    await ctxA.close();
    await ctxB.close();
  }

  assert.deepEqual(problems, [], `Browser errors occurred:\n${problems.join('\n')}`);
  console.log('PASS headless iPad WebKit verification (768x1024, 820x1180, 1024x768, legacy upgrade and egg-1 handover, 3->10->9pts, 120s walk timeout, 11->12, first-fail 0, 32-day dedup, private account concurrency/offline/observation/consent, unverified-clock hold, lost-receipt and pre-save reload recovery, parent pause before reuse)');
} finally {
  await browser.close();
  await new Promise(resolve => publicHttp.close(resolve));
  await new Promise(resolve => privateHttps.close(resolve));
  await store.close();
  await rm(tmpDir, { recursive: true, force: true });
}
