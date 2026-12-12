// Headless acceptance for independent /join/ entry (W2-261207-0EA41762 / W2-261209-0CDF99D8).
// Usage: node scripts/family-entry-browser-check.mjs [chromium|webkit]
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serializeFamily } from '../dist/family.js';
import {
  currentQuestion, dinoAction, dinoRoundDuration, startDino,
} from '../dist/dino.js';
import { shanghaiDate } from '../dist/games-common.js';
import {
  createEntryEdge, guestSave, serveEntry, SYNTHETIC_FAMILY_CODE, SYNTHETIC_NEW_PUBLIC_ID,
  SYNTHETIC_PARENT_CODE,
} from './family-entry-fixture.mjs';

const dinoRolls = () => Array.from({ length: 400 }, (_, index) => index * 7 + 3);
const keyOf = values => [...values].sort((a, b) => a - b).join('+');
function dinoCombos(run) {
  const { cards } = currentQuestion(run);
  const found = new Map();
  (function walk(start, picked) {
    if (picked.length === run.count) {
      const values = picked.map(index => cards[index]);
      if (values.reduce((sum, value) => sum + value, 0) === 10 && !found.has(keyOf(values))) {
        found.set(keyOf(values), picked);
      }
      return;
    }
    for (let index = start; index < cards.length; index += 1) walk(index + 1, [...picked, index]);
  })(0, []);
  return [...found.values()];
}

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
async function expectUnifiedLogin(page) {
  await page.waitForURL(url => {
    const next = new URL(url);
    return next.pathname === '/' || next.pathname === '/index.html';
  }, { timeout: 20_000 });
  await welcomeReady(page);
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

  await check('formal stage omits family id and email login chrome on public paths', async () => {
    const config = await readFile(join(staged, 'family-config.js'), 'utf8');
    assert.doesNotMatch(config, /familyEntryPublicId/);
    assert.doesNotMatch(config, new RegExp(publicId));
    for (const page of ['parent/index.html', 'family/index.html', 'garden/index.html']) {
      const html = await readFile(join(staged, page), 'utf8');
      assert.match(html, /public-route-redirect\.js/);
      assert.doesNotMatch(html, /type="email"|家长邮箱|玩法邮箱/);
      assert.doesNotMatch(html, /\/join\//);
    }
    const play = await readFile(join(staged, 'play/index.html'), 'utf8');
    assert.doesNotMatch(play, /type="email"|玩法邮箱|家长邮箱/);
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

  await check('bare /join/ stays closed; NEW ?e= opens play; OLD email API login still works', async () => {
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

  await check('legacy /garden/ /parent/ /family/ bounce to unified login; session resumes /play/', async () => {
    resetGuard();
    for (const path of ['/garden/', '/parent/', '/family/']) {
      const ctx = await context(390, 844);
      const page = await ctx.newPage();
      await page.goto(site + path);
      await expectUnifiedLogin(page);
      assert.equal(await page.locator('input[type="email"]').count(), 0);
      await shot(page, `直达-${path.replace(/\W+/g, '') || 'root'}`);
      await ctx.close();
    }
    const logged = await context(390, 844);
    const page = await logged.newPage();
    await page.goto(site + '/');
    await welcomeReady(page);
    await openKeypad(page);
    await submit(page, code);
    await lobbyReady(page);
    await page.goto(site + '/garden/');
    await page.waitForURL(url => new URL(url).pathname === '/play/', { timeout: 20_000 });
    await lobbyReady(page);
    await logged.close();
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

  await check('formal root is family welcome; /play/ first screen has no email; albums and parent gate', async () => {
    resetGuard();
    const empty = await context(390, 844);
    const blank = await empty.newPage();
    await blank.goto(site + '/play/');
    await expectUnifiedLogin(blank);
    assert.equal(await blank.locator('input[type="email"]').count(), 0);
    assert.equal(await blank.locator('text=玩法邮箱').count(), 0);
    await shot(blank, '无会话-play回根');
    await empty.close();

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
    await ctx.close();
  });

  await check('old root cache upgrade keeps guest save and shows unified login', async () => {
    const guest = guestSave(Date.now());
    const guestRaw = serializeFamily(guest);
    const ctx = await context(390, 844);
    const page = await ctx.newPage();
    await page.addInitScript(raw => {
      localStorage.setItem('sudoku-star-garden-v6', raw);
    }, guestRaw);
    await page.goto(site + '/');
    await page.evaluate(async () => {
      const cache = await caches.open('star-garden-offline-v99:http://legacy.test/');
      await cache.put('/', new Response('<html><body>旧花园壳</body></html>', { headers: { 'Content-Type': 'text/html' } }));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await welcomeReady(page);
    assert.equal(await page.locator('#choose-lobby').count(), 0);
    assert.equal(await page.locator('#start').count(), 1);
    await page.locator('#guest-archive:not([hidden])').waitFor({ timeout: 20_000 });
    assert.match(await page.locator('#guest-archive-summary').innerText(), /总积分 820/);
    assert.equal(await page.evaluate(() => localStorage.getItem('sudoku-star-garden-v6')?.includes('"score":820')), true);
    assert.equal(await page.evaluate(async () => (await caches.keys()).some(name => name.startsWith('star-garden-offline-'))), false);
    await shot(page, '旧缓存升级-统一登录与旧档');
    await ctx.close();
  });

  await check('family completes sudoku+dino cards; refresh and new browser read same profile ledger', async () => {
    resetGuard();
    const ctx = await context(390, 844);
    const page = await ctx.newPage();
    await page.goto(site + '/');
    await welcomeReady(page);
    await openKeypad(page);
    await submit(page, code);
    await lobbyReady(page);
    const grant = await page.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant') ?? 'null'));
    assert.ok(grant?.profile && grant?.token && grant.account);
    const edge = fixture.edge(site);
    const playState = token => edge(new Request(servers.edgeOrigin + '/functions/v1/family/game/play-state', {
      headers: { origin: site, 'X-Sudoku-Game-Grant': token },
    }));
    const writeState = (token, body) => edge(new Request(servers.edgeOrigin + '/functions/v1/family/game/play-state', {
      method: 'PUT',
      headers: { origin: site, 'Content-Type': 'application/json', 'X-Sudoku-Game-Grant': token },
      body: JSON.stringify(body),
    }));
    const accountRaw = () => page.evaluate(() => globalThis.syntheticGame.storage.getItem());
    const privateSave = async () => JSON.parse(await accountRaw());
    const fillCell = async (index, digit) => {
      await page.locator(`#board [data-index="${index}"]`).click();
      await page.locator('#keypad button').getByText(String(digit), { exact: true }).click();
      await page.waitForFunction(({ index: cell, digit: value }) => {
        const state = JSON.parse(globalThis.syntheticGame.storage.getItem());
        return state.rounds[state.level].values[cell] === value;
      }, { index, digit }, { timeout: 20_000 });
    };

    await page.locator('#lobby a[href="#sudoku"]').click();
    await page.locator('#sudoku:not([hidden])').waitFor({ timeout: 20_000 });
    const start = page.locator('#sudoku-start');
    if (await start.count() && await start.isVisible()) await start.click();
    await page.locator('#board[data-puzzle-id]:visible').waitFor({ timeout: 20_000 });
    await page.waitForFunction(() => {
      try {
        const state = JSON.parse(globalThis.syntheticGame.storage.getItem());
        return Boolean(state?.rounds?.[state.level]?.id);
      } catch { return false; }
    }, null, { timeout: 20_000 });
    const board = await page.evaluate(async () => {
      const { loadLibrary, loadSavedPuzzle } = await import('/play/library.js');
      const { puzzleForRound } = await import('/play/progress.js');
      const state = JSON.parse(globalThis.syntheticGame.storage.getItem());
      const round = state.rounds[state.level];
      await loadLibrary(state.level);
      await loadSavedPuzzle(state.level, round.id);
      const puzzle = puzzleForRound(state.level, round);
      if (!puzzle?.solution) throw new Error('puzzle unavailable for ' + round.id);
      return { level: state.level, id: round.id, clues: puzzle.clues, solution: puzzle.solution, score: state.score };
    });
    const blanks = board.clues.flatMap((digit, index) => digit ? [] : [index]);
    assert.ok(blanks.length > 0);
    for (const index of blanks) await fillCell(index, board.solution[index]);
    await page.waitForFunction(roundId => {
      const state = JSON.parse(globalThis.syntheticGame.storage.getItem());
      return state.rounds[state.level]?.award > 0 && state.constellations?.draws?.[roundId]?.id;
    }, board.id, { timeout: 30_000 });
    const afterSudoku = await privateSave();
    const starRoundId = board.id;
    const starId = afterSudoku.constellations.draws[starRoundId].id;
    assert.ok(starId);
    assert.ok(afterSudoku.score > board.score);
    await page.waitForFunction(() => document.getElementById('star-card-dialog')?.open ||
      /星座卡/.test(document.getElementById('status')?.textContent ?? ''), null, { timeout: 20_000 });
    if (await page.locator('#star-card-dialog').evaluate(node => node.open).catch(() => false)) {
      await page.locator('#star-card-close').click();
    }
    await page.locator('#choose-lobby').click();
    await page.locator('#lobby:not([hidden])').waitFor({ timeout: 20_000 });
    await page.waitForFunction(() =>
      document.querySelector('#private-status')?.textContent?.includes('已同步') ||
      document.querySelector('#private-status')?.textContent?.includes('家庭档案已同步'),
    null, { timeout: 30_000 });

    const { readFamily } = await import('../dist/family.js');
    let read = await (await playState(grant.token)).json();
    assert.equal(read.snapshot.constellations.draws[starRoundId].id, starId);
    const at = Date.now();
    const dinoFamily = readFamily(JSON.stringify(read.snapshot), false);
    const dinoRoundId = 'family-dino-' + at;
    startDino(dinoFamily.dino, 2, at, dinoRoundId, dinoRolls(), 'classic');
    const started = await edge(new Request(servers.edgeOrigin + '/functions/v1/family/game/rounds', {
      method: 'POST',
      headers: { origin: site, 'Content-Type': 'application/json', 'X-Sudoku-Game-Grant': grant.token },
      body: JSON.stringify({
        round_id: 'ui-' + dinoRoundId, game: 'dino-ten', mode: 'play',
        duration_ms: dinoRoundDuration(dinoFamily.dino.run),
      }),
    }));
    const startText = await started.text();
    assert.equal(started.status, 200, startText);
    const startBody = JSON.parse(startText);
    dinoFamily.protection.rounds.push({
      game: 'dino-ten', mode: 'play', round_id: dinoRoundId,
      started_shanghai_date: shanghaiDate(at),
      started_at: at, deadline: Date.parse(startBody.deadline_utc), end_reason: null,
    });
    for (let step = 0; step < 10; step += 1) {
      const [first, second] = dinoCombos(dinoFamily.dino.run);
      for (const selected of [first, second]) {
        currentQuestion(dinoFamily.dino.run).selected = [...selected];
        assert.equal(dinoAction(dinoFamily, {
          id: dinoRoundId, number: dinoFamily.dino.run.questions.length, selected: selected.join(','),
        }, { type: 'submit' }, at, dinoRolls()), null);
      }
    }
    dinoFamily.protection.rounds.at(-1).end_reason = 'completed';
    const dinoDrawKey = dinoRoundId;
    const put = await writeState(grant.token, {
      operation_id: 'card-dino-' + dinoRoundId, revision: read.revision, epoch: grant.epoch,
      snapshot: JSON.parse(serializeFamily(dinoFamily)),
    });
    const putText = await put.text();
    assert.equal(put.status, 200, putText);
    const afterCards = await (await playState(grant.token)).json();
    assert.equal(afterCards.snapshot.constellations.draws[starRoundId].id, starId);
    assert.ok(afterCards.snapshot.dino.album.draws[dinoDrawKey]?.id);
    const dinoCardId = afterCards.snapshot.dino.album.draws[dinoDrawKey].id;
    const score = afterCards.snapshot.score;

    await page.reload({ waitUntil: 'domcontentloaded' });
    await lobbyReady(page);
    await page.waitForFunction(() => !document.getElementById('lobby-star-album')?.disabled, null, { timeout: 20_000 });
    await page.locator('#lobby-star-album').click();
    await page.waitForFunction(() => document.getElementById('star-album')?.open, null, { timeout: 20_000 });
    await shot(page, '家庭-星座发卡');
    await page.locator('#star-album-close').click();
    await page.locator('#lobby-dino-album').click();
    await page.waitForFunction(() => document.getElementById('dino-album')?.open, null, { timeout: 20_000 });
    await shot(page, '家庭-恐龙发卡');
    await page.locator('#dino-album-close').click();
    await ctx.close();

    const second = await context(1024, 768);
    const pageB = await second.newPage();
    await pageB.goto(site + '/');
    await welcomeReady(pageB);
    await openKeypad(pageB);
    await submit(pageB, code);
    await lobbyReady(pageB);
    const grantB = await pageB.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant') ?? 'null'));
    assert.equal(grantB.profile, grant.profile);
    const remote = await (await playState(grantB.token)).json();
    assert.equal(remote.snapshot.constellations.draws[starRoundId].id, starId);
    assert.equal(remote.snapshot.dino.album.draws[dinoDrawKey].id, dinoCardId);
    assert.equal(remote.snapshot.score, score);
    assert.equal(await pageB.evaluate(() => localStorage.getItem('sudoku-star-garden-v6')), null);
    await shot(pageB, '新浏览器-同档读回卡片');
    await second.close();
  });

  console.log(JSON.stringify({ engine, passed: passed.length, evidence }));
} finally {
  await browser?.close();
  await servers?.close();
  await rm(work, { recursive: true, force: true });
}
