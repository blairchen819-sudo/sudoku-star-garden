// Headless acceptance for independent /join/ entry (W2-261207-0EA41762).
// Usage: node scripts/family-entry-browser-check.mjs [chromium|webkit]
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createEntryEdge, serveEntry, SYNTHETIC_FAMILY_CODE, SYNTHETIC_NEW_PUBLIC_ID,
  SYNTHETIC_OLD_PARENT_EMAIL, SYNTHETIC_OLD_PARENT_PASSWORD,
  SYNTHETIC_PARENT_CODE, SYNTHETIC_PARENT_EMAIL, SYNTHETIC_PARENT_PASSWORD,
} from './family-entry-fixture.mjs';

const engine = process.argv[2] ?? 'chromium';
const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const evidence = fileURLToPath(new URL(`../output/family-entry/${engine}/`, import.meta.url));
const code = SYNTHETIC_FAMILY_CODE;
const publicId = SYNTHETIC_NEW_PUBLIC_ID;
const viewports = [['手机', 390, 844], ['iPad竖屏', 768, 1024], ['iPad横屏', 1024, 768]];
const passed = [];
const work = await mkdtemp(join(tmpdir(), 'family-entry-browser-'));
const fixture = await createEntryEdge({ live: true });
const resetGuard = () => fixture.sql.run(
  'UPDATE family_code_entries SET failures = 0, window_start = NULL, window_failures = 0, locked_until = NULL WHERE public_id = ?',
  publicId);

const context = (width, height, options = {}) => browser.newContext({
  viewport: { width, height }, hasTouch: true, ignoreHTTPSErrors: true, serviceWorkers: 'block', ...options,
});
const shot = (page, name) => page.screenshot({ path: join(evidence, name + '.png') });
const welcomeReady = page => page.locator('#start:enabled').waitFor({ timeout: 20_000 });
async function openKeypad(page) {
  await page.locator('#start:enabled').click();
  await page.waitForFunction(() => document.getElementById('password').open);
}
async function submit(page, digits) {
  for (const digit of digits) await page.locator('#keys .digit', { hasText: digit }).click();
  await page.locator('#confirm').click();
}
async function waitForError(page, pattern) {
  await page.waitForFunction(source => new RegExp(source).test(document.getElementById('error').textContent), pattern.source);
}
async function lobbyReady(page) {
  await page.waitForURL(url => new URL(url).pathname === '/play/', { timeout: 20_000 });
  await page.waitForFunction(() => /家庭档案已同步|游戏会话|已同步/.test(document.getElementById('private-status')?.textContent ?? ''),
    null, { timeout: 20_000 });
}
async function parentLogin(page, email, password) {
  await page.goto(`${site}/parent/`);
  await page.locator('#login').waitFor({ timeout: 20_000 });
  await page.fill('#login [name="username"]', email);
  await page.fill('#login [name="password"]', password);
  await page.locator('#login button').click();
  await page.locator('#parent:not([hidden])').waitFor({ timeout: 20_000 });
}
async function check(name, work) {
  await work();
  passed.push(name);
  console.log('ok -', name);
}

let browser;
let servers;
let site;
try {
  await rm(evidence, { recursive: true, force: true });
  await mkdir(evidence, { recursive: true });
  // Leave a leftover default-id env to prove formal stage ignores it.
  process.env.SUDOKU_FAMILY_ENTRY_PUBLIC_ID = publicId;
  servers = await serveEntry(fixture, work, { http: true });
  servers.stage('site', root);
  servers.use('site');
  site = servers.siteOrigin;
  const staged = join(work, 'site');
  const joinUrl = `${site}/join/?e=${publicId}`;
  browser = await playwright[engine].launch({ headless: true });

  await check('formal stage omits family id from public config and shared parent chrome', async () => {
    const config = await readFile(join(staged, 'family-config.js'), 'utf8');
    assert.doesNotMatch(config, /familyEntryPublicId/);
    assert.doesNotMatch(config, new RegExp(publicId));
    for (const page of ['parent/index.html', 'family/index.html']) {
      const html = await readFile(join(staged, page), 'utf8');
      assert.doesNotMatch(html, /\/join\//);
      assert.doesNotMatch(html, /新家庭入口|数字入口/);
    }
    const welcome = await readFile(join(staged, 'welcome.js'), 'utf8');
    assert.doesNotMatch(welcome, /config\.familyEntryPublicId/);
  });

  await check('join welcome and keypad at phone and iPad sizes', async () => {
    for (const [label, width, height] of viewports) {
      resetGuard();
      const ctx = await context(width, height);
      const page = await ctx.newPage();
      await page.goto(joinUrl);
      await welcomeReady(page);
      await openKeypad(page);
      await page.locator('#keys .digit', { hasText: '2' }).click();
      await page.locator('#keys .digit', { hasText: '7' }).click();
      await shot(page, `${label}-数字键盘`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true);
      await ctx.close();
    }
  });

  await check('bare /join/ stays closed; NEW ?e= opens play; OLD email login still works', async () => {
    resetGuard();
    const ctx = await context(390, 844);
    const page = await ctx.newPage();
    await page.goto(`${site}/join/`);
    await welcomeReady(page);
    await page.locator('#start:enabled').click();
    await waitForError(page, /家庭入口暂未开放/);
    await page.goto(joinUrl);
    await welcomeReady(page);
    await openKeypad(page);
    await submit(page, '000000');
    await waitForError(page, /密码不正确/);
    await submit(page, code);
    await lobbyReady(page);
    await shot(page, '手机-新家庭大厅');
    const edge = fixture.edge(site);
    const login = await edge(new Request(servers.edgeOrigin + '/functions/v1/family/game/login', {
      method: 'POST', headers: { origin: site, Authorization: 'Bearer synthetic-play-jwt' },
    }));
    assert.equal(login.status, 200, 'old email play login must stay open');
    const oldGrant = await login.json();
    assert.notEqual(oldGrant.profile, fixture.newProfile.id);
    await ctx.close();
  });

  await check('OLD parent UI has no join/unlock; NEW parent sees only own /join/?e=', async () => {
    const oldCtx = await context(390, 844);
    const oldPage = await oldCtx.newPage();
    await parentLogin(oldPage, SYNTHETIC_OLD_PARENT_EMAIL, SYNTHETIC_OLD_PARENT_PASSWORD);
    await shot(oldPage, '旧家长-无他户入口');
    assert.equal(await oldPage.locator('text=清除家庭入口试错锁定').count(), 0);
    assert.equal(await oldPage.locator('a[href*="/join/"]').count(), 0);
    await oldCtx.close();

    const newCtx = await context(390, 844);
    const newPage = await newCtx.newPage();
    await parentLogin(newPage, SYNTHETIC_PARENT_EMAIL, SYNTHETIC_PARENT_PASSWORD);
    await newPage.locator('text=清除家庭入口试错锁定').waitFor({ timeout: 20_000 });
    const href = await newPage.locator('a[href*="/join/"]').getAttribute('href');
    assert.equal(href, `/join/?e=${publicId}`);
    assert.equal(await newPage.locator('a[href="/join/"]').count(), 0);
    await shot(newPage, '新家长-本户入口');
    await newCtx.close();
  });

  await check('wrong public_id cannot open NEW; lock before password work; parent unlock', async () => {
    resetGuard();
    const ctx = await context(390, 844);
    const page = await ctx.newPage();
    await page.goto(`${site}/join/?e=${'ab'.repeat(16)}`);
    await welcomeReady(page);
    await openKeypad(page);
    await submit(page, code);
    await waitForError(page, /家庭入口暂未开放|暂时无法确认|密码不正确/);
    await page.goto(joinUrl);
    await welcomeReady(page);
    await openKeypad(page);
    for (let i = 0; i < 5; i++) {
      await submit(page, '000000');
      await page.locator('#error').waitFor({ timeout: 10_000 });
      await page.locator('#error').evaluate(node => { node.textContent = ''; });
    }
    await submit(page, code);
    await waitForError(page, /试错次数太多/);
    const goodSalt = fixture.sql.get('SELECT salt FROM family_code_entries WHERE public_id = ?', publicId).salt;
    fixture.sql.run('UPDATE family_code_entries SET salt = ? WHERE public_id = ?', 'zz'.repeat(16), publicId);
    await submit(page, code);
    await waitForError(page, /试错次数太多/);
    fixture.sql.run('UPDATE family_code_entries SET salt = ? WHERE public_id = ?', goodSalt, publicId);
    const unlocked = await fixture.edge(site)(new Request(servers.edgeOrigin + '/functions/v1/family/family/entry/unlock', {
      method: 'POST', headers: { origin: site, Authorization: 'Bearer synthetic-parent-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({ public_id: publicId }),
    }));
    assert.deepEqual([unlocked.status, await unlocked.json()], [200, { unlocked: true }]);
    await submit(page, code);
    await lobbyReady(page);
    await ctx.close();
  });

  await check('same NEW profile reads back in a second independent browser context', async () => {
    resetGuard();
    const first = await context(390, 844);
    const pageA = await first.newPage();
    await pageA.goto(joinUrl);
    await welcomeReady(pageA);
    await openKeypad(pageA);
    await submit(pageA, code);
    await lobbyReady(pageA);
    const grantA = await pageA.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant') ?? 'null'));
    assert.equal(grantA?.profile, fixture.newProfile.id);

    const second = await context(1024, 768);
    const pageB = await second.newPage();
    await pageB.goto(joinUrl);
    await welcomeReady(pageB);
    await openKeypad(pageB);
    await submit(pageB, code);
    await lobbyReady(pageB);
    const grantB = await pageB.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant') ?? 'null'));
    assert.equal(grantB?.profile, fixture.newProfile.id);
    assert.equal(grantA.profile, grantB.profile);
    assert.notEqual(grantA.token, grantB.token);
    const edge = fixture.edge(site);
    const stateA = await (await edge(new Request(servers.edgeOrigin + '/functions/v1/family/game/play-state', {
      headers: { origin: site, 'X-Sudoku-Game-Grant': grantA.token },
    }))).json();
    const stateB = await (await edge(new Request(servers.edgeOrigin + '/functions/v1/family/game/play-state', {
      headers: { origin: site, 'X-Sudoku-Game-Grant': grantB.token },
    }))).json();
    assert.equal(stateA.revision, stateB.revision);
    await shot(pageB, '第二上下文-同档读回');
    await first.close();
    await second.close();
  });

  await check('formal root is family welcome; code-only login reaches lobby with albums and parent gate', async () => {
    resetGuard();
    const ctx = await context(390, 844);
    const page = await ctx.newPage();
    await page.goto(site + '/');
    await welcomeReady(page);
    assert.equal(await page.locator('#start').count(), 1);
    assert.equal(await page.locator('#choose-lobby').count(), 0);
    await openKeypad(page);
    await submit(page, code);
    await lobbyReady(page);
    await shot(page, '根路径-家庭大厅');
    await page.locator('#lobby-star-album').waitFor({ timeout: 20_000 });
    await page.locator('#lobby-dino-album').waitFor({ timeout: 5_000 });
    assert.ok(await page.locator('#lobby-star-album').isVisible());
    assert.ok(await page.locator('#lobby-dino-album').isVisible());
    await page.waitForFunction(() => !document.getElementById('lobby-star-album')?.disabled, null, { timeout: 20_000 });
    await page.locator('#lobby-star-album').click();
    await page.waitForFunction(() => document.getElementById('star-album')?.open, null, { timeout: 20_000 });
    await shot(page, '大厅-星座图鉴');
    await page.locator('#star-album-close').click();
    await page.locator('#lobby-dino-album').click();
    await page.waitForFunction(() => document.getElementById('dino-album')?.open, null, { timeout: 20_000 });
    await shot(page, '大厅-恐龙图鉴');
    await page.locator('#dino-album-close').click();
    await page.locator('#limits-open:visible').waitFor({ timeout: 5_000 });
    await page.locator('#limits-open').click();
    await page.waitForFunction(() => document.getElementById('limits-dialog')?.open);
    await page.fill('#limits-content input[type="password"]', SYNTHETIC_PARENT_CODE);
    await page.locator('#limits-content button[type="submit"]').click();
    await page.locator('#limits-content').getByText('家长加分').waitFor({ timeout: 20_000 });
    await shot(page, '根路径-家长设置');
    await page.locator('#limits-dialog').evaluate(node => node.close());
    // Unauthenticated /play/ returns to unified root.
    const empty = await context(390, 844);
    const blank = await empty.newPage();
    await blank.goto(site + '/play/');
    await blank.waitForURL(url => {
      const next = new URL(url);
      return next.pathname === '/' || next.pathname === '/index.html';
    }, { timeout: 20_000 });
    await empty.close();
    await ctx.close();
  });

  console.log(JSON.stringify({ engine, passed: passed.length, evidence }));
} finally {
  await browser?.close();
  await servers?.close();
  await rm(work, { recursive: true, force: true });
}
