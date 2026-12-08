// Headless acceptance for independent /join/ entry (W2-261207-0EA41762).
// Usage: node scripts/family-entry-browser-check.mjs [chromium|webkit]
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import playwright from 'playwright';
import {
  createEntryEdge, serveEntry, SYNTHETIC_FAMILY_CODE, SYNTHETIC_NEW_PUBLIC_ID,
} from './family-entry-fixture.mjs';

const engine = process.argv[2] ?? 'chromium';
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
async function check(name, work) {
  await work();
  passed.push(name);
  console.log('ok -', name);
}

let browser;
let servers;
try {
  await rm(evidence, { recursive: true, force: true });
  await mkdir(evidence, { recursive: true });
  process.env.SUDOKU_FAMILY_ENTRY_PUBLIC_ID = publicId;
  servers = await serveEntry(fixture, work, { http: true });
  servers.stage('site', root);
  servers.use('site');
  const site = servers.siteOrigin;
  const join = `${site}/join/?e=${publicId}`;
  browser = await playwright[engine].launch({ headless: true });

  await check('join welcome and keypad at phone and iPad sizes', async () => {
    for (const [label, width, height] of viewports) {
      resetGuard();
      const ctx = await context(width, height);
      const page = await ctx.newPage();
      await page.goto(join);
      await welcomeReady(page);
      await openKeypad(page);
      await page.locator('#keys .digit', { hasText: '2' }).click();
      await page.locator('#keys .digit', { hasText: '7' }).click();
      await shot(page, `${label}-数字键盘`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true);
      await ctx.close();
    }
  });

  await check('NEW digit entry opens play; OLD email login still works on Edge', async () => {
    resetGuard();
    const ctx = await context(390, 844);
    const page = await ctx.newPage();
    await page.goto(join);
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

  await check('wrong public_id cannot open NEW; lock before password work; parent unlock', async () => {
    resetGuard();
    const ctx = await context(390, 844);
    const page = await ctx.newPage();
    await page.goto(`${site}/join/?e=${'ab'.repeat(16)}`);
    await welcomeReady(page);
    await openKeypad(page);
    await submit(page, code);
    await waitForError(page, /家庭入口暂未开放|暂时无法确认|密码不正确/);
    await page.goto(join);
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

  await check('public root and play email form still present (original entry regression)', async () => {
    const ctx = await context(390, 844);
    const page = await ctx.newPage();
    await page.goto(site + '/');
    assert.ok(await page.locator('#choose-lobby, #score, body').count());
    await page.goto(site + '/play/');
    assert.equal(await page.locator('#game-login').count(), 1);
    assert.match(await page.content(), /玩法邮箱|登录玩法账号/);
    await ctx.close();
  });

  console.log(JSON.stringify({ engine, passed: passed.length, evidence }));
} finally {
  await browser?.close();
  await servers?.close();
  await rm(work, { recursive: true, force: true });
}
