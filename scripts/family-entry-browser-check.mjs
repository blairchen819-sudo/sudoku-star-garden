// Headless acceptance for W2-261207-0EA41762: the welcome page and family code keypad
// (screens next to the approved v1.0 design), code entry into the original family lobby,
// old entries landing on the welcome page, and the upgrade from the released v24 site
// keeping the family save and this browser's guest save retrievable.
// Usage: node scripts/family-entry-browser-check.mjs [chromium|webkit] [<approved design directory>]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import playwright from 'playwright';
import { FAMILY_SAVE_KEY, serializeFamily } from '../dist/family.js';
import {
  createEntryEdge, guestSave, serveEntry, setFamilyCode, SYNTHETIC_FAMILY_CODE,
  SYNTHETIC_PARENT_EMAIL, SYNTHETIC_PARENT_PASSWORD,
} from './family-entry-fixture.mjs';

const engine = process.argv[2] ?? 'chromium';
const approved = process.argv[3] ?? process.env.FAMILY_ENTRY_APPROVED ?? '';
const released = process.env.FAMILY_ENTRY_RELEASED ?? '4e60a05';
const root = fileURLToPath(new URL('../', import.meta.url));
const evidence = fileURLToPath(new URL(`../output/family-entry/${engine}/`, import.meta.url));
const code = SYNTHETIC_FAMILY_CODE;
const viewports = [['手机', 390, 844], ['iPad竖屏', 768, 1024], ['iPad横屏', 1024, 768]];
const passed = [];
const consoleLog = [];
const work = await mkdtemp(join(tmpdir(), 'family-entry-browser-'));
let browser;
let servers;

const fixture = await createEntryEdge({ live: true });
const resetGuard = () => fixture.sql.run(
  'UPDATE family_entry SET failures = 0, window_start = NULL, window_failures = 0, locked_until = NULL');

function watch(page, label) {
  page.on('console', message => consoleLog.push(`${label} ${message.type()}: ${message.text()}`));
  page.on('pageerror', error => consoleLog.push(`${label} pageerror: ${error.message}`));
}
const context = (width, height, options = {}) => browser.newContext({
  viewport: { width, height }, hasTouch: true, ignoreHTTPSErrors: true, serviceWorkers: 'block', ...options,
});
const shot = (page, name) => page.screenshot({ path: join(evidence, name + '.png') });
const welcomeReady = page => page.locator('#start:enabled').waitFor({ timeout: 20_000 });

async function openKeypad(page) {
  await page.locator('#start:enabled').click();
  await page.waitForFunction(() => document.getElementById('password').open);
  await page.waitForTimeout(500);
}
async function typeCode(page, digits) {
  for (const digit of digits) await page.locator('#keys .digit', { hasText: digit }).click();
}
async function submit(page, digits) {
  await typeCode(page, digits);
  await page.locator('#confirm').click();
}
const errorText = page => page.locator('#error').textContent();
async function waitForError(page, pattern) {
  await page.waitForFunction(source => new RegExp(source).test(document.getElementById('error').textContent), pattern.source);
}
async function lobbyReady(page) {
  await page.waitForURL(url => new URL(url).pathname === '/play/', { timeout: 20_000 });
  await page.waitForFunction(() => /家庭档案已同步/.test(document.getElementById('private-status')?.textContent ?? ''),
    null, { timeout: 20_000 });
}
async function limitsShown(page) {
  await page.waitForFunction(() => /恐龙凑十\s*今日剩余 2 次开局/.test(document.body.innerText) &&
    /昆虫红绿灯\s*家长已暂停/.test(document.body.innerText), null, { timeout: 20_000 });
}
async function boardResumed(page) {
  await page.getByRole('heading', { name: '给星星找座位' }).waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => document.getElementById('score')?.textContent === '1020', null, { timeout: 20_000 });
  const { cell, value } = fixture.household.board;
  assert.equal((await page.locator('#board .cell').nth(cell).textContent()).trim(), String(value));
}
async function familyState() {
  const edge = fixture.edge(servers.siteOrigin);
  const base = servers.edgeOrigin + '/functions/v1/family';
  const headers = { origin: servers.siteOrigin, 'Content-Type': 'application/json' };
  const grant = await (await edge(new Request(base + '/family/entry', { method: 'POST', headers, body: JSON.stringify({ code }) }))).json();
  return (await edge(new Request(base + '/game/play-state', {
    headers: { origin: servers.siteOrigin, 'X-Sudoku-Game-Grant': grant.token },
  }))).json();
}
async function noCodeLeak(page, label) {
  const surface = await page.evaluate(() => JSON.stringify({
    html: document.documentElement.outerHTML, url: location.href,
    local: Object.entries(localStorage), session: Object.entries(sessionStorage),
  }));
  assert.ok(!surface.includes(code), label + ' shows the family code');
}

async function sideBySide(name) {
  if (!approved) return;
  const design = await readFile(join(approved, name + '.png')).catch(() => null);
  if (!design) return;
  const built = await readFile(join(evidence, name + '.png'));
  const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
  await page.setContent(`<body style="margin:0;padding:16px;background:#ddd;font:14px sans-serif;display:flex;gap:16px">
    <figure style="margin:0"><figcaption>已批设计 v1.0 · ${name}</figcaption><img src="data:image/png;base64,${design.toString('base64')}"></figure>
    <figure style="margin:0"><figcaption>实现 · ${engine}</figcaption><img src="data:image/png;base64,${built.toString('base64')}"></figure></body>`);
  await page.screenshot({ path: join(evidence, '对照-' + name + '.png'), fullPage: true });
  await page.close();
}

async function check(name, work) {
  await work();
  passed.push(name);
  console.log('ok -', name);
}

try {
  await rm(evidence, { recursive: true, force: true });
  await mkdir(evidence, { recursive: true });
  servers = await serveEntry(fixture, work, { http: true });
  servers.stage('new', root);
  const baseline = join(work, 'released');
  await mkdir(baseline);
  execFileSync('sh', ['-c', `git archive ${released} | tar -x -C "${baseline}"`], { cwd: root });
  servers.stage('old', baseline);
  servers.use('new');
  const site = servers.siteOrigin;
  browser = await playwright[engine].launch({ headless: true });

  await check('welcome, keypad, wrong code and waiting screens at phone and iPad sizes', async () => {
    for (const [label, width, height] of viewports) {
      resetGuard();
      const ctx = await context(width, height);
      const page = await ctx.newPage();
      watch(page, label);
      await page.goto(site + '/');
      await welcomeReady(page);
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, label + ' overflows');
      await shot(page, `${label}-欢迎页`);
      await openKeypad(page);
      await typeCode(page, '27');
      assert.equal(await page.locator('#dots .dot').count(), 6);
      assert.equal(await page.locator('#dots .dot.filled').count(), 2);
      const modal = await page.locator('#modal').boundingBox();
      assert.ok(modal.y >= 0 && modal.y + modal.height <= height && modal.x >= 0 && modal.x + modal.width <= width, label + ' keypad clipped');
      for (const box of await page.locator('#keys button').evaluateAll(keys => keys.map(key => key.getBoundingClientRect().height))) {
        assert.ok(box >= 44, label + ' key under 44px');
      }
      await shot(page, `${label}-数字键盘`);
      await page.locator('#clear').click();
      await submit(page, '000000');
      await waitForError(page, /密码不正确，请再试一次。/);
      assert.equal(await page.locator('#dots .dot.filled').count(), 0);
      await shot(page, `${label}-密码错误`);
      servers.control.entryDelayMs = 2_000;
      await submit(page, code);
      await page.waitForFunction(() => document.getElementById('password').classList.contains('waiting'));
      await shot(page, `${label}-正在确认`);
      servers.control.entryDelayMs = 0;
      await lobbyReady(page);
      await noCodeLeak(page, label);
      await ctx.close();
      for (const state of ['欢迎页', '数字键盘', '密码错误']) await sideBySide(`${label}-${state}`);
    }
  });

  await check('five wrong codes lock before password work; parent settings unlock restores entry', async () => {
    resetGuard();
    const ctx = await context(390, 844);
    const page = await ctx.newPage();
    watch(page, 'lock');
    await page.goto(site + '/');
    await welcomeReady(page);
    // Staged parent UI must be the committed dist package, not a regenerated private copy.
    const portalJs = await readFile(join(work, 'new', 'portal.js'), 'utf8');
    assert.match(portalJs, /清除家庭入口试错锁定/);
    assert.match(portalJs, /\/family\/entry\/unlock/);
    assert.equal(portalJs, await readFile(join(root, 'dist/portal.js'), 'utf8'));
    await openKeypad(page);
    await page.keyboard.type('000000');
    await page.keyboard.press('Enter');
    await waitForError(page, /密码不正确，请再试一次。/);
    await page.locator('#error').evaluate(node => { node.textContent = ''; });
    for (let index = 2; index <= 4; index++) {
      await submit(page, '000000');
      await waitForError(page, /密码不正确，请再试一次。/);
      await page.locator('#error').evaluate(node => { node.textContent = ''; });
    }
    await submit(page, '000000');
    await waitForError(page, /试错次数太多，请 1 分钟后再试。/);
    await submit(page, code);
    await waitForError(page, /试错次数太多，请 1 分钟后再试。/);
    assert.equal(new URL(page.url()).pathname, '/');
    await shot(page, '手机-试错锁定');
    assert.equal(fixture.sql.get('SELECT failures FROM family_entry').failures, 5);

    const goodSalt = fixture.sql.get('SELECT salt FROM family_entry').salt;
    fixture.sql.run('UPDATE family_entry SET salt = ?', 'zz'.repeat(16));
    await submit(page, code);
    await waitForError(page, /试错次数太多，请 1 分钟后再试。/);
    assert.equal(fixture.sql.get('SELECT failures FROM family_entry').failures, 5);
    fixture.sql.run('UPDATE family_entry SET salt = ?', goodSalt);

    await page.goto(site + '/parent/');
    await page.locator('#login button:enabled').waitFor({ timeout: 20_000 });
    await page.locator('#login input[name=username]').fill(SYNTHETIC_PARENT_EMAIL);
    await page.locator('#login input[name=password]').fill(SYNTHETIC_PARENT_PASSWORD);
    await page.locator('#login button').click();
    await page.locator('#parent:not([hidden])').waitFor({ timeout: 20_000 });
    const unlock = page.getByRole('button', { name: '清除家庭入口试错锁定' });
    await unlock.waitFor({ timeout: 20_000 });
    await shot(page, '家长设置-解锁按钮');
    await unlock.click();
    await page.waitForFunction(() => /家庭入口试错锁定已清除/.test(document.getElementById('status')?.textContent ?? ''),
      null, { timeout: 20_000 });
    await shot(page, '家长设置-解锁成功');
    assert.equal(fixture.sql.get('SELECT failures FROM family_entry').failures, 0);
    assert.equal(fixture.sql.get('SELECT locked_until FROM family_entry').locked_until, null);

    await page.goto(site + '/');
    await welcomeReady(page);
    await openKeypad(page);
    await submit(page, code);
    await lobbyReady(page);
    await noCodeLeak(page, 'lock');
    await ctx.close();
  });

  await check('old addresses without the family code stop at the welcome page; the code then opens the deep link', async () => {
    resetGuard();
    const ctx = await context(768, 1024);
    const page = await ctx.newPage();
    watch(page, 'old-entry');
    for (const path of ['/#sudoku', '/index.html#dino', '/play/', '/play/#number-detective', '/play/index.html#sudoku']) {
      await page.goto(site + path);
      await welcomeReady(page);
      assert.ok(['/', '/index.html'].includes(new URL(page.url()).pathname), path + ' left the welcome page');
      assert.equal(await page.locator('#private-shell').count(), 0, path + ' shows the family shell');
    }
    // Email play login is refused while the family entry is on. A ticket issued
    // before cutover also cannot open /play/ once entry is re-enabled.
    const edge = fixture.edge(site);
    const loginRequest = () => edge(new Request(servers.edgeOrigin + '/functions/v1/family/game/login', {
      method: 'POST', headers: { origin: site, Authorization: 'Bearer synthetic-play-jwt' },
    }));
    assert.equal((await loginRequest()).status, 403);
    fixture.sql.run('UPDATE family_entry SET enabled = 0');
    const prior = await (await loginRequest()).json();
    assert.equal((await edge(new Request(servers.edgeOrigin + '/functions/v1/family/game/check', {
      method: 'POST', headers: { origin: site, 'X-Sudoku-Game-Grant': prior.token },
    }))).status, 200);
    fixture.sql.run('UPDATE family_entry SET enabled = 1');
    assert.equal((await edge(new Request(servers.edgeOrigin + '/functions/v1/family/game/check', {
      method: 'POST', headers: { origin: site, 'X-Sudoku-Game-Grant': prior.token },
    }))).status, 403);
    await page.evaluate(grant => sessionStorage.setItem('synthetic-game-grant', JSON.stringify(grant)), prior);
    await page.goto(site + '/play/#sudoku');
    await welcomeReady(page);
    assert.equal(new URL(page.url()).pathname, '/');
    await page.goto(site + '/#sudoku');
    await welcomeReady(page);
    await openKeypad(page);
    await submit(page, code);
    await page.waitForURL(site + '/play/#sudoku', { timeout: 20_000 });
    await boardResumed(page);
    await page.reload();
    await boardResumed(page);
    await shot(page, 'iPad竖屏-密码后直达数独');
    // A new family code closes this tab's grant; the family shell sends it back to the welcome page.
    setFamilyCode(fixture.sql, fixture.profile.id, '908172');
    await page.goto(site + '/play/');
    await welcomeReady(page);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('synthetic-game-grant')), null);
    await openKeypad(page);
    await submit(page, code);
    await waitForError(page, /密码不正确，请再试一次。/);
    setFamilyCode(fixture.sql, fixture.profile.id, code);
    await submit(page, code);
    await lobbyReady(page);
    await page.locator('#change-game-account').click();
    await welcomeReady(page);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('synthetic-game-grant')), null);
    await page.goto(site + '/play/');
    await welcomeReady(page);
    assert.equal(new URL(page.url()).pathname, '/');
    await ctx.close();
  });

  await check('upgrade from v24 keeps the family save and the guest save, retires the old offline cache', async () => {
    resetGuard();
    const before = await familyState();
    const seeded = serializeFamily(guestSave(Date.now()));
    servers.use('old');
    const ctx = await context(390, 844, { serviceWorkers: 'allow', acceptDownloads: true });
    const page = await ctx.newPage();
    watch(page, 'upgrade');
    await page.goto(site + '/');
    await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [FAMILY_SAVE_KEY, seeded]);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    assert.ok((await page.evaluate(() => caches.keys())).some(name => name.startsWith('star-garden-offline-')));
    // The v24 public game normalizes its own save on load; this is what the device holds before the upgrade.
    const guestRaw = await page.evaluate(key => localStorage.getItem(key), FAMILY_SAVE_KEY);
    assert.equal(JSON.parse(guestRaw).score, 820);
    await shot(page, '升级前-v24公开首页');
    // Before the family-entry cutover, v24 email play still works. After entry is
    // enabled (next), that ticket cannot open family play on the new site.
    fixture.sql.run('UPDATE family_entry SET enabled = 0');
    await page.goto(site + '/play/');
    await page.locator('#game-login input[name=username]').fill('synthetic@example.test');
    await page.locator('#game-login input[name=password]').fill('synthetic-email-password');
    await page.locator('#game-login button').click();
    await lobbyReady(page);
    await limitsShown(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await shot(page, '升级前-v24家庭大厅');
    fixture.sql.run('UPDATE family_entry SET enabled = 1');

    servers.use('new');
    await page.goto(site + '/');
    await page.waitForFunction(() => document.getElementById('start')?.disabled === false, null, { timeout: 30_000 })
      .catch(async () => { await page.reload(); await welcomeReady(page); });
    await page.waitForFunction(async () => !(await caches.keys()).some(name => name.startsWith('star-garden-offline-')),
      null, { timeout: 20_000 });
    const scopes = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(entry => entry.scope));
    assert.ok(!scopes.includes(site + '/'), 'the public root worker is still registered: ' + scopes);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), FAMILY_SAVE_KEY), guestRaw);
    await shot(page, '升级后-欢迎页');

    await page.goto(site + '/play/');
    await page.waitForURL(url => new URL(url).pathname === '/', { timeout: 30_000 });
    await welcomeReady(page);
    await openKeypad(page);
    await submit(page, code);
    await lobbyReady(page);
    await page.locator('#guest-archive').waitFor({ timeout: 20_000 });
    assert.equal(await page.locator('#guest-archive-summary').textContent(), '总积分 820 分，本月可用 780 分，兑换记录 1 条。');
    await limitsShown(page);
    await page.locator('#guest-archive').scrollIntoViewIfNeeded();
    await shot(page, '升级后-家庭大厅-本机旧存档');
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#guest-archive-download').click()]);
    const file = JSON.parse(await readFile(await download.path(), 'utf8'));
    assert.equal(download.suggestedFilename(), 'star-sudoku-play-save.json');
    assert.equal(file.format, 'star-sudoku-play-save-v1');
    assert.equal(file.save.score, 820);
    await writeFile(join(evidence, '下载的本机旧存档.json'), JSON.stringify(file, null, 1));
    assert.equal(await page.evaluate(key => localStorage.getItem(key), FAMILY_SAVE_KEY), guestRaw, 'guest save changed');

    // The downloaded guest save imports into an empty profile through the unchanged parent import.
    const extra = fixture.store.profiles(fixture.parentAuth).find(profile => profile.id !== fixture.profile.id);
    assert.equal(fixture.store.importPlay(fixture.parentAuth, extra.id, file).revision, 1);

    const after = await familyState();
    await page.goto(site + '/play/#sudoku');
    await boardResumed(page);
    await shot(page, '升级后-续局与积分');
    assert.equal(after.revision, before.revision, 'entering or upgrading wrote the family save');
    assert.deepEqual(after.snapshot, before.snapshot);

    const other = await context(1024, 768);
    const tablet = await other.newPage();
    watch(tablet, 'second-device');
    await tablet.goto(site + '/');
    await welcomeReady(tablet);
    await openKeypad(tablet);
    await submit(tablet, code);
    await lobbyReady(tablet);
    await limitsShown(tablet);
    assert.equal(await tablet.locator('#guest-archive').isHidden(), true, 'a device without a guest save shows the archive');
    await shot(tablet, 'iPad横屏-第二台设备家庭大厅');
    assert.deepEqual((await familyState()).snapshot, before.snapshot);
    await other.close();
    await ctx.close();
  });

  const leaks = consoleLog.filter(line => line.includes(code));
  assert.deepEqual(leaks, [], 'the family code reached the console');
  const pageErrors = consoleLog.filter(line => line.includes('pageerror'));
  await writeFile(join(evidence, 'console.log'), consoleLog.join('\n') + '\n');
  assert.deepEqual(pageErrors, [], 'page errors');
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ engine, released, passed, codeInConsole: false }, null, 1));
  console.log(JSON.stringify({ engine, passed: passed.length, evidence }));
} finally {
  await browser?.close();
  await servers?.close();
  await rm(work, { recursive: true, force: true });
}
