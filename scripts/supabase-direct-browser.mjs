import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { solutions } from '../dist/dino.js';
import { monthlyProgress } from '../dist/rewards.js';
import { apiOrigin, siteOrigin, localDatabase, localFetch, localStatus } from './supabase-direct-local.mjs';

const oldRevision = '2af9e285393fc36d6d34b65a676637ef4beb7fc0';
const [, , candidate] = process.argv;
const concurrent = candidate === 'concurrent-enter';
const engine = concurrent ? 'chromium' : candidate;
const evidence = (process.env.SUDOKU_DIRECT_EVIDENCE ??
  (concurrent ? 'output/evidence/concurrent-enter' : 'output/evidence/supabase-direct')).replace(/\/$/, '') + '/';
const engines = { chromium, webkit };
assert.ok(Object.hasOwn(engines, engine), 'Choose chromium or webkit');
await mkdir(evidence, { recursive: true });
const storage = localStatus();
const { ANON_KEY: key, SERVICE_ROLE_KEY: adminKey } = storage;
const dayOne = Date.parse('2026-12-05T14:00:00Z');
const dayMs = 86400000;
let shanghaiTime = dayOne;
const realStart = Date.now();
const clock = () => shanghaiTime + Date.now() - realStart;
const clockHeader = () => new Date(clock()).toISOString();
const transport = await localFetch('/functions/v1/family/policy', { key });
assert.equal(transport.status, 200);
assert.equal(transport.body.collectionEnabled, false);
assert.match(transport.tls, /^TLS/);

async function user(profiles) {
  const username = 'synthetic-' + randomUUID() + '@example.test';
  const password = randomBytes(20).toString('hex');
  const reply = await localFetch('/auth/v1/admin/users', { key: adminKey, token: adminKey, method: 'POST',
    data: { email: username, password, email_confirm: true } });
  assert.equal(reply.status, 200);
  const family = randomUUID();
  const ids = Array.from({ length: profiles }, randomUUID).sort();
  if (ids.length) await localDatabase(storage, false, async db => {
    await db.query("INSERT INTO family_direct.families VALUES ($1, $1, '', '')", [family]);
    await db.query('INSERT INTO family_direct.parent_accounts VALUES ($1, $2)', [reply.body.id, family]);
    for (const id of ids) await db.query('INSERT INTO family_direct.profiles (id,family_id) VALUES ($1,$2)', [id, family]);
  });
  return { username, password, ids };
}
const primary = await user(2);
const foreign = await user(1);
const unmapped = await user(0);
async function jwt(credentials) {
  const result = await localFetch('/auth/v1/token?grant_type=password', {
    key, method: 'POST', data: { email: credentials.username, password: credentials.password },
  });
  assert.equal(result.status, 200);
  return result.body.access_token;
}
const parent = await jwt(primary);
const outsider = await jwt(foreign);
const noFamily = await jwt(unmapped);
const [profile, alt] = primary.ids;
const path = '/profiles/' + profile;
const query = path + '/events?from=2026-12-05&to=2026-12-06&limit=200';
const api = (path, method = 'GET', data, token) => {
  const game = token && /^[a-f0-9]{64}$/.test(token);
  return localFetch('/functions/v1/family' + path, {
    key, token: game ? undefined : token, method, data,
    headers: { 'x-sudoku-test-clock': clockHeader(), ...(game && { 'x-sudoku-game-grant': token }) },
  });
};
const summary = { engine, tls: transport.tls, defaultCollectionDisabled: true, oldRevision };
const network = [];
const browser = await engines[engine].launch({ headless: true });
async function run() {
  const [one, two, other, guest] = await Promise.all(Array.from({ length: 4 }, () =>
    browser.newContext({ acceptDownloads: true, ignoreHTTPSErrors: true })));
  const [a, b, c, publicPage] = await Promise.all([one, two, other, guest].map(context => context.newPage()));
  for (const [index, page] of [a, b, c, publicPage].entries()) {
    page.setDefaultTimeout(20000);
    await page.clock.install({ time: clock() });
    await page.addInitScript(apiOrigin => {
      const fetcher = window.fetch;
      window.fetch = async (url, options) => {
        if (String(url).startsWith(apiOrigin + '/functions/v1/family')) {
          const headers = new Headers(options?.headers);
          headers.set('x-sudoku-test-clock', new Date().toISOString());
          const response = await fetcher(url, { ...options, headers });
          const fault = window.sudokuReceiptFault;
          if (fault && String(url).endsWith('/game/play-state') && options?.method === 'PUT' &&
              JSON.parse(options.body).operation_id === fault.operationId) {
            fault.receipts.push({ status: response.status, duplicate: (await response.clone().json()).duplicate });
            if (fault.receipts.length === 1) throw new TypeError('Synthetic loss of save receipt');
          }
          return response;
        }
        return fetcher(url, options);
      };
    }, apiOrigin);
    page.on('request', request => {
      const { origin, pathname } = new URL(request.url());
      if (!['http:', 'https:'].includes(new URL(request.url()).protocol)) return;
      const type = request.resourceType();
      const entry = { session: index + 1, origin, path: pathname, method: request.method(), type };
      network.push(entry);
      void request.response().then(async response => {
        if (!response) return;
        entry.status = response.status();
        if (entry.origin === apiOrigin && entry.status >= 400) {
          const error = (await response.json()).error;
          if (/^[a-z_]+$/.test(error ?? '')) entry.error = error;
        }
      }).catch(() => {});
    });
  }
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const state = page => page.evaluate(() => JSON.parse(syntheticGame.storage.getItem()));
  const grant = page => page.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')));
  const accountStatus = page => page.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
  const open = (page, name) => page.locator('#lobby a[href="#' + name + '"]').click();
  const back = page => page.locator('#choose-lobby').click();
  const start = page => page.locator('#new-game-options button').click();
  const play = page => page.locator('#new-game-play');
  const sync = page => page.evaluate(() => syntheticGame.sync());
  const picker = page => page.getByRole('combobox', { name: '切换家庭档案' });
  const idlePortal = page => page.locator('#parent:not([aria-busy])').waitFor();
  const optionsFor = page => picker(page).locator('option').evaluateAll(items => items.map(item => item.value));
  async function login(page, credentials, goto = true) {
    if (goto) await page.goto(siteOrigin + '/family/', { waitUntil: 'domcontentloaded' });
    await page.locator('[name=username]').fill(credentials.username);
    await page.locator('[name=password]').fill(credentials.password);
    await button(page, '登录').click();
    await idlePortal(page);
  }
  async function enter(page) {
    await idlePortal(page);
    await button(page, '进入家庭游戏').click();
    await page.locator('#private-shell').waitFor();
    assert.ok(await sync(page));
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await accountStatus(page);
  }
  function waitSave(page, game, condition) {
    return page.waitForFunction(({ game, condition }) => {
      const snapshot = JSON.parse(syntheticGame.storage.getItem());
      const round = snapshot.protection.rounds.findLast(row => row.game === game);
      return round && (condition === 'end' ? round.end_reason === 'completed' : Boolean(round.snapshot));
    }, { game, condition });
  }
  async function upload(page, raw, message) {
    await page.locator('input[type=file]').setInputFiles({ name: 'synthetic-old.json', mimeType: 'application/json', buffer: raw });
    await page.locator('#status').getByText(message, { exact: true }).waitFor();
    await idlePortal(page);
  }
  async function download(page, name) {
    const [file] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
    return readFile(await file.path());
  }

  // Load the prior published bundle on the same isolated origin, as an in-place
  // static update would. Fixture setup injects rewards; migration uses the UI.
  await publicPage.route(siteOrigin + '/_old/**', async route => {
    const { pathname } = new URL(route.request().url());
    const name = pathname.slice('/_old/'.length) || 'index.html';
    if (!/^[\w./-]+$/.test(name)) return route.abort();
    try {
      const bytes = execFileSync('git', ['show', oldRevision + ':dist/' + name],
        { maxBuffer: 10_000_000, stdio: ['ignore', 'pipe', 'ignore'] });
      const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
      await route.fulfill({ body: bytes, contentType: type });
    } catch { await route.fulfill({ status: 404 }); }
  });
  await publicPage.goto(siteOrigin + '/_old/');
  await publicPage.locator('#board .cell:not(.fixed)').first().click();
  await publicPage.locator('#keypad button').first().click();
  await publicPage.evaluate(async () => {
    const { applyDraw } = await import('/_old/dino-album.js');
    const { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } = await import('/_old/rewards.js');
    const save = JSON.parse(localStorage.getItem('sudoku-star-garden-v6'));
    const at = Date.now();
    save.score = 63;
    save.parent.pin = { salt: 'synthetic-old-salt', digest: 'a'.repeat(64) };
    save.dino.settings.seconds = 91;
    save.dino.usage = { day: '2026-12-05', questions: 10, starts: 2, completes: 1 };
    save.dino.album = applyDraw(save.dino.album, 'published-synthetic-draw', 2, [0, 0]).album;
    recordCompletion(save.rewards, 'published-synthetic-earn', 900, at, 'sudoku');
    for (const name of ['旧站合成兑换', '合成新礼物']) setGift(save.rewards, null, name, 100);
    redeemGift(save.rewards, redemptionOffer(monthlyProgress(save.rewards, at), save.rewards.gifts[0]), at, 'published-redeem');
    localStorage.setItem('sudoku-star-garden-v6', JSON.stringify(save));
  });
  await publicPage.goto(siteOrigin);
  await button(publicPage, '每日限额').click();
  const packet = await download(publicPage, '导出普通玩法存档');
  assert.equal(JSON.parse(packet).save.parent.pin, null);
  assert.equal(await publicPage.evaluate(() => typeof globalThis.syntheticGame), 'undefined');
  const publicCalls = network.filter(row => row.session === 4 && row.origin === apiOrigin);
  assert.equal(publicCalls.length, 0);
  const anonymous = await Promise.all([
    api('/game/play-state'), api('/game/play-state', 'PUT', {}), api(path + '/play-state'),
  ]);
  assert.deepEqual(anonymous.map(result => result.status), [401, 401, 401]);
  assert.equal((await api('/profiles', 'GET', undefined, noFamily)).status, 403);
  const apiTableChecks = [];
  for (const token of [key, parent]) for (const method of ['GET', 'POST']) {
    const result = await localFetch('/rest/v1/play_state?select=revision', {
      key, token, method, data: method === 'POST' ? {} : undefined,
      headers: { 'Accept-Profile': 'family_direct', 'Content-Profile': 'family_direct' },
    });
    assert.equal(result.status, 406);
    apiTableChecks.push({ method, status: result.status, role: token === key ? 'anon' : 'authenticated' });
  }
  assert.equal((await api(path + '/account-session', 'POST', {}, outsider)).status, 404);
  assert.equal((await api(path + '/play-state', 'GET', undefined, outsider)).status, 404);
  assert.equal((await api(path, 'DELETE', undefined, outsider)).status, 404);
  await publicPage.locator('#limits-dialog button', { hasText: '关闭' }).click();
  await publicPage.getByRole('link', { name: '家长家庭档案' }).click();
  await publicPage.locator('#login').waitFor();
  await login(a, primary);
  await login(b, primary);
  await login(c, foreign);
  assert.deepEqual(await optionsFor(a), primary.ids);
  assert.deepEqual(await optionsFor(b), primary.ids);
  assert.deepEqual(await optionsFor(c), foreign.ids);
  await upload(a, packet, '普通玩法存档已迁入家庭档案。');
  await upload(a, packet, '此存档已迁入。');
  const competing = JSON.parse(packet);
  competing.save.score++;
  await upload(a, Buffer.from(JSON.stringify(competing)), '此档案已有进度，无法覆盖或合并。');
  assert.equal((await api(path + '/play-state', 'GET', undefined, parent)).body.revision, 1);
  if (concurrent) {
    const safari = await webkit.launch({ headless: true });
    async function checkEntry(name, credentials, id, parentToken, legacyConflict = false) {
      const profilePath = '/profiles/' + id + '/play-state';
      const initial = (await api(profilePath, 'GET', undefined, parentToken)).body;
      const emptyProfile = name !== 'populated';
      assert.equal(initial.revision, emptyProfile ? 0 : 1);
      assert.equal(initial.snapshot.protection.rounds.length === 0, emptyProfile);
      if (!emptyProfile) assert.equal(initial.snapshot.dino.settings.seconds, 91);
      const devices = await Promise.all([browser, safari].map(instance =>
        instance.newContext({ ignoreHTTPSErrors: true })));
      let release;
      const bothRead = new Promise(resolve => { release = resolve; });
      const revisions = [];
      try {
        const pages = await Promise.all(devices.map(device => device.newPage()));
        for (const page of pages) {
          await page.exposeFunction('initialSaveRead', revision => {
            revisions.push(revision);
            if (revisions.length === 2) release();
            return bothRead;
          });
          await page.addInitScript(({ apiOrigin, legacyConflict }) => {
            window.entryCheck = { writes: [], statuses: [], starts: 0 };
            document.addEventListener('DOMContentLoaded', () => {
              const status = document.querySelector('#private-status');
              if (status) new MutationObserver(() => window.entryCheck.statuses.push(status.textContent))
                .observe(status, { subtree: true, characterData: true, childList: true });
            });
            const fetcher = window.fetch;
            let read = false;
            window.fetch = async (url, options) => {
              const response = await fetcher(url, options);
              const pathname = String(url).slice(apiOrigin.length);
              if (!String(url).startsWith(apiOrigin + '/functions/v1/family/game/')) return response;
              if (pathname.endsWith('/game/rounds') && options?.method === 'POST') window.entryCheck.starts++;
              if (!pathname.endsWith('/game/play-state')) return response;
              const result = await response.clone().json();
              if (options?.method === 'PUT') {
                const legacy = legacyConflict && response.ok && result.duplicate;
                const { revision: base, operation_id: operation } = JSON.parse(options.body);
                window.entryCheck.writes.push({ base, operation, status: response.status, duplicate: result.duplicate,
                  revision: result.revision, error: result.error, ...(legacy && { clientStatus: 409 }) });
                if (legacy) return new Response(JSON.stringify({ error: 'save_conflict' }), { status: 409 });
              } else if (!read && response.ok) {
                read = true;
                await window.initialSaveRead(result.revision);
              }
              return response;
            };
          }, { apiOrigin, legacyConflict });
        }
        await Promise.all(pages.map(async page => {
          await login(page, credentials);
          await picker(page).selectOption(id);
          await idlePortal(page);
        }));
        await Promise.all(pages.map(async page => {
          await button(page, '进入家庭游戏').click();
          await page.locator('#private-shell').waitFor();
        }));
        assert.ok((await Promise.all(pages.map(sync))).every(Boolean));
        await Promise.all(pages.map(page => page.evaluate(() => dispatchEvent(new Event('online')))));
        await Promise.all(pages.map(accountStatus));
        const final = (await api(profilePath, 'GET', undefined, parentToken)).body;
        assert.deepEqual(revisions, [initial.revision, initial.revision]);
        assert.equal(final.revision, initial.revision + Number(emptyProfile));
        assert.deepEqual(final.snapshot.protection.rounds, initial.snapshot.protection.rounds);
        assert.deepEqual(final.snapshot.protection.settings, initial.snapshot.protection.settings);
        assert.deepEqual(final.snapshot.dino.settings, initial.snapshot.dino.settings);
        assert.equal(final.snapshot.score, initial.snapshot.score);
        const results = await Promise.all(pages.map(async (page, index) => {
          const engine = ['chromium', 'webkit'][index];
          assert.equal(await page.locator('#lobby:visible nav a').count(), 5);
          const local = await state(page);
          assert.deepEqual(local, final.snapshot);
          const { statuses, writes, starts } = await page.evaluate(() => window.entryCheck);
          assert.equal(starts, 0);
          assert.ok(statuses.every(status => !status.includes('待送的本机改动未生效')));
          await page.screenshot({ path: evidence + name + '-' + engine + '.png' });
          return { engine, statuses, writes, starts };
        }));
        const writes = results.flatMap(device => device.writes);
        if (!emptyProfile) {
          assert.deepEqual(writes, []);
        } else {
          assert.equal(new Set(writes.map(write => write.operation)).size, 2);
          assert.deepEqual(writes.map(write => write.base), [initial.revision, initial.revision]);
          assert.deepEqual(writes.map(write => write.status), [200, 200]);
          assert.deepEqual(writes.map(write => write.duplicate).sort(), [false, true]);
          assert.deepEqual(writes.map(write => write.revision), [final.revision, final.revision]);
        }
        assert.equal(writes.filter(write => write.clientStatus === 409).length, Number(legacyConflict));
        return { name, initialRevision: initial.revision, finalRevision: final.revision,
          rounds: final.snapshot.protection.rounds.length, dinoSeconds: final.snapshot.dino.settings.seconds, devices: results };
      } finally {
        await Promise.all(devices.map(device => device.close()));
      }
    }
    try {
      const results = [];
      results.push(await checkEntry('empty', primary, alt, parent));
      results.push(await checkEntry('populated', primary, profile, parent));
      results.push(await checkEntry('legacy-conflict', foreign, foreign.ids[0], outsider, true));
      await writeFile(evidence + 'concurrent-enter.json', JSON.stringify(results, null, 2) + '\n');
      console.log('Concurrent entry passed in Chromium and WebKit');
    } finally {
      await safari.close();
    }
    return;
  }
  await Promise.all([enter(a), enter(b)]);
  assert.equal((await grant(a)).collect, false);
  assert.notEqual((await grant(a)).token, (await grant(b)).token);
  const imported = await state(b);
  assert.equal(imported.score, 63);
  assert.equal(imported.dino.settings.seconds, 91);
  assert.equal(monthlyProgress(imported.rewards, clock()).available, 800);
  assert.equal(Object.keys(imported.dino.album.counts).length, 1);
  assert.equal(imported.protection.rounds.filter(row => row.game === 'dino-ten').length, 2);
  assert.ok(Object.values(imported.rounds).some(round => round?.undo.length > 0));
  const game = (await grant(b)).token;
  assert.equal((await api('/game/limits', 'GET', undefined, game)).body.games['dino-ten'].remaining.total, 1);
  for (const [endpoint, method, data] of [[query], ['/profiles'], [path + '/play-state'], [path + '/export?from=2026-12-05&to=2026-12-06'],
    [path + '/consent', 'PUT', { enabled: true }], [path, 'DELETE']]) {
    assert.equal((await api(endpoint, method, data, game)).status, 403);
  }
  assert.equal((await api('/game/play-state', 'GET', undefined, parent)).status, 403);
  await open(b, 'sudoku');
  await b.locator('#board .cell:not(.fixed)').first().waitFor();
  assert.equal((await api(query, 'GET', undefined, parent)).body.events.length, 0);
  Object.assign(summary, { independentContexts: 4, anonymous: [401, 401, 401], gameParentRoutes: 403,
    unmappedParent: 403, foreignFamily: 404, apiTableChecks, migrated: { score: 63, balance: 800,
      retainedRedemptions: 1, albumSpecies: 1, dinoSeconds: 91, dinoStartsRemaining: 1, resumedSudoku: true,
      repeatRevision: 1, competingImportShown: true, pinExcluded: true } });

  async function playDay(page, { finishSudoku = false } = {}) {
    await open(page, 'sudoku');
    const blank = page.locator('#board .cell:not(.fixed)');
    try { await blank.first().waitFor(); }
    catch (error) {
      console.error('Sudoku board', await page.locator('#status').innerText(), await page.locator('#private-status').innerText(),
        'blocked', await page.locator('#sudoku-blocked').innerText());
      throw error;
    }
    const board = await page.evaluate(async () => {
      const { puzzleForRound } = await import('/play/progress.js');
      const family = JSON.parse(syntheticGame.storage.getItem());
      const puzzle = puzzleForRound(family.level, family.rounds[family.level]);
      return puzzle.clues.flatMap((clue, index) => clue ? [] : [puzzle.solution[index]]);
    });
    for (const [index, digit] of (finishSudoku ? board : board.slice(0, 1)).entries()) {
      await blank.nth(index).click();
      await button(page, String(digit)).click();
    }
    if (finishSudoku) await waitSave(page, 'sudoku', 'end');
    assert.ok(await sync(page));
    await back(page);
    await open(page, 'dino');
    await page.locator('#dino-two').click();
    await page.locator('#dino-submit').waitFor();
    const run = (await state(page)).dino.run;
    const cards = run.questions[0].cards;
    const picks = [];
    for (const value of [...solutions(cards, run.count)][0].split('+').map(Number)) {
      const index = cards.findIndex((card, i) => card === value && !picks.includes(i));
      picks.push(index);
      await button(page, value + '，第 ' + (index + 1) + ' 张牌').click();
    }
    await page.locator('#dino-submit').click();
    await back(page);
    await open(page, 'egg-delivery');
    await page.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await page.locator('#egg-primary', { hasText: '开始看路线' }).click();
    // The Edge clock runs in real time, so wait out the 6-second preview.
    await page.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk', null, { timeout: 15000 });
    // A first-level miss settles today's challenge at 0 points.
    const route = (await state(page)).egg.daily.route;
    const miss = [route[0] + 1, route[0] - 1, route[0] + 5, route[0] - 5].find(cell => cell >= 0 && cell < 25 &&
      Math.abs(cell % 5 - route[0] % 5) + Math.abs(Math.floor(cell / 5) - Math.floor(route[0] / 5)) === 1 && cell !== route[1]);
    for (let step = 0; step < 3; step++) {
      await page.locator(`#egg-board .tile[data-cell="${step % 2 ? route[0] : miss}"]`).click();
    }
    await page.waitForFunction(() => JSON.parse(syntheticGame.storage.getItem()).protection.rounds
      .findLast(row => row.game === 'egg-delivery')?.end_reason === 'failed');
    assert.ok(await sync(page));
    await back(page);
    await open(page, 'insect-light');
    await button(page, '今日挑战').click();
    if (await button(page, '开始练习').isVisible()) {
      await button(page, '开始练习').click();
      await play(page).locator('.insect-target[data-signal="go"][data-live]').waitFor();
      await play(page).locator('.insect-target').click();
      await button(page, '练习等一等').click();
      await play(page).locator('.insect-target[data-signal="stop"][data-live]').waitFor();
      await button(page, '回到今日挑战').click();
      await button(page, '今日挑战').click();
    }
    await button(page, '开始').click();
    await play(page).locator('.insect-target[data-signal="go"][data-live]').waitFor();
    await play(page).locator('.insect-target').click();
    await play(page).locator('.insect-target:not([data-signal])').waitFor();
    await back(page);
    await open(page, 'number-detective');
    await start(page);
    await play(page).locator('h3').waitFor();
    const detective = (await state(page)).protection.rounds.findLast(row => row.game === 'number-detective');
    await button(page, String(detective.plan.questions[0].answer)).click();
    await waitSave(page, 'number-detective', 'active');
    assert.ok(await sync(page));
    return detective;
  }

  // Quota race and profile picker operate under real family grants.
  const altPath = '/profiles/' + alt;
  const altGrants = await Promise.all(Array.from({ length: 2 }, () => api(altPath + '/account-session', 'POST', {}, parent)));
  assert.equal((await api(altPath + '/limits/sudoku', 'PUT', { daily_limit: 1, observation_limit: 0, paused: false }, parent)).status, 200);
  const tickets = ['race-a', 'race-b'].map(round_id => ({ round_id, game: 'sudoku', mode: 'play' }));
  const races = await Promise.all(tickets.map((ticket, index) => api('/game/rounds', 'POST', ticket, altGrants[index].body.token)));
  assert.deepEqual(races.map(row => row.status).sort(), [200, 409]);
  const winner = races.findIndex(row => row.status === 200);
  assert.equal((await api('/game/rounds', 'POST', tickets[winner], altGrants[1 - winner].body.token)).body.resumed, true);
  await login(a, primary);
  await picker(a).selectOption(alt);
  await enter(a);
  assert.equal((await grant(a)).profile, alt);
  assert.equal((await state(a)).score, 0);
  await login(a, primary);
  await picker(a).selectOption(profile);
  await idlePortal(a);
  await button(a, '同意采集').click();
  await a.locator('#profile').getByText(/已同意/).waitFor();
  await enter(a);
  await login(b, primary);
  await enter(b);
  assert.equal((await grant(a)).collect, true);

  await open(a, 'sudoku');
  await a.locator('#modes button', { hasText: '6×6' }).click();
  await a.locator('#board .cell:not(.fixed)').first().waitFor();
  await back(a);
  const detective = await playDay(a, { finishSudoku: true });
  const earned = await state(a);
  assert.ok(earned.score > 63);
  await back(a);
  assert.ok(await sync(a));
  await sync(b);
  assert.equal((await state(b)).score, earned.score);
  assert.equal(monthlyProgress((await state(b)).rewards, clock()).available, monthlyProgress(earned.rewards, clock()).available);
  await open(b, 'number-detective');
  await b.locator('#new-game-notice').getByText('已继续上一局。', { exact: true }).waitFor();
  assert.equal((await state(b)).protection.rounds.findLast(row => row.game === 'number-detective').round_id, detective.round_id);

  const outbox = page => page.evaluate(() => Object.keys(localStorage)
    .filter(key => key.startsWith('synthetic-profile:') && key.includes(':account:'))
    .map(key => JSON.parse(localStorage.getItem(key))).find(record => record.pending)?.pending);
  async function waitPending(page) {
    await page.waitForFunction(() => Object.keys(localStorage)
      .filter(key => key.startsWith('synthetic-profile:') && key.includes(':account:'))
      .some(key => JSON.parse(localStorage.getItem(key))?.pending));
    return outbox(page);
  }
  const operationCount = operation => localDatabase(storage, true, async db => +(await db.query(
    'SELECT count(*) FROM family_direct.play_operations WHERE profile_id = $1 AND operation_id = $2', [profile, operation]
  )).rows[0].count);

  // Offline change is frozen in the browser, then the first server receipt is
  // dropped. A second browser request must use the original operation ID.
  assert.ok(await sync(b));
  const offlineAnswer = button(b, String(detective.plan.questions[1].answer));
  await offlineAnswer.waitFor();
  await two.setOffline(true);
  await offlineAnswer.click();
  const pending = await waitPending(b);
  assert.equal(await operationCount(pending.operation_id), 0);
  await b.evaluate(operationId => { window.sudokuReceiptFault = { operationId, receipts: [] }; }, pending.operation_id);
  await two.setOffline(false);
  await b.evaluate(() => dispatchEvent(new Event('online')));
  await b.waitForFunction(() => window.sudokuReceiptFault.receipts.length >= 1);
  assert.equal(await operationCount(pending.operation_id), 1);
  await b.evaluate(() => dispatchEvent(new Event('online')));
  await sync(b).catch(() => {});
  await b.waitForFunction(() => window.sudokuReceiptFault.receipts.length >= 2);
  await accountStatus(b);
  const receipts = await b.evaluate(() => window.sudokuReceiptFault.receipts);
  assert.deepEqual(receipts, [{ status: 200, duplicate: false }, { status: 200, duplicate: true }]);
  assert.equal(await operationCount(pending.operation_id), 1);
  await sync(a);
  assert.equal((await state(a)).protection.rounds.findLast(row => row.game === 'number-detective').snapshot.index, 2);
  summary.offlineOperation = { operationId: pending.operation_id, requests: receipts.length, databaseRows: 1 };

  // A completes a real edit while B branches from the same revision offline.
  // On reconnection the remote winner becomes visible in B's board.
  await back(b);
  assert.ok(await sync(b));
  await open(a, 'sudoku');
  await a.locator('#modes button', { hasText: '9×9' }).click();
  await a.locator('#board .cell:not(.fixed)').first().waitFor();
  assert.ok(await sync(a));
  assert.ok(await sync(b));
  await open(b, 'sudoku');
  const aBlank = a.locator('#board .cell:not(.fixed)').last();
  const bBlank = b.locator('#board .cell:not(.fixed)').last();
  await aBlank.waitFor();
  await bBlank.waitFor();
  const cell = Number(await aBlank.getAttribute('data-index'));
  const winningDigit = await a.evaluate(async index => {
    const { puzzleForRound } = await import('/play/progress.js');
    const family = JSON.parse(syntheticGame.storage.getItem());
    return puzzleForRound(family.level, family.rounds[family.level]).solution[index];
  }, cell);
  await two.setOffline(true);
  await bBlank.click();
  await button(b, String(winningDigit % 9 + 1)).click();
  const loser = await waitPending(b);
  await aBlank.click();
  await button(a, String(winningDigit)).click();
  assert.ok(await sync(a));
  const winningState = (await api('/game/play-state', 'GET', undefined, (await grant(a)).token)).body;
  assert.ok(winningState.revision > loser.revision);
  await two.setOffline(false);
  await b.evaluate(() => dispatchEvent(new Event('online')));
  await b.locator('#private-status').getByText(/待送的本机改动未生效/).waitFor();
  assert.equal(await operationCount(loser.operation_id), 0);
  assert.deepEqual((await state(b)).rounds, winningState.snapshot.rounds);
  await b.locator('#private-status').scrollIntoViewIfNeeded();
  await b.screenshot({ path: evidence + engine + '-conflict.png', fullPage: true });
  summary.conflict = { rejectedOperationId: loser.operation_id, winningRevision: winningState.revision, uiNotice: true };

  // Generate an actual observation condition through the ordinary game page.
  await back(a);
  await open(a, 'egg-delivery');
  await a.locator('#egg-observe').click();
  await a.locator('#egg-sheet-confirm', { hasText: '进入观察' }).click();
  await a.waitForFunction(() => document.querySelector('#egg-kicker')?.textContent.includes('第 1 / 3 条'));
  await a.waitForFunction(() => !Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:')));
  await back(a);

  shanghaiTime += dayMs;
  await Promise.all([a, b].map(page => page.clock.fastForward(dayMs)));
  await login(a, primary);
  await login(b, primary);
  await enter(a);
  await enter(b);
  assert.equal((await api('/game/limits', 'GET', undefined, (await grant(a)).token)).body.shanghai_date, '2026-12-06');
  await open(a, 'sudoku');
  await a.locator('#modes button', { hasText: '9×9' }).click();
  await a.locator('#levels [data-level=medium]').click();
  await a.locator('#board .cell:not(.fixed)').first().waitFor();
  await back(a);
  await playDay(a);
  await a.waitForFunction(() => !Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:')));
  const rows = (await api(query, 'GET', undefined, parent)).body.events;
  const counts = Object.fromEntries(['2026-12-05', '2026-12-06'].map(day => [day, Object.fromEntries(
    ['sudoku', 'dino-ten', 'egg-delivery', 'insect-light', 'number-detective']
      .map(game => [game, rows.filter(row => row.shanghai_date === day && row.game === game).length]))]));
  for (const group of Object.values(counts)) for (const count of Object.values(group)) assert.ok(count > 0, JSON.stringify(counts));
  const readerSql = (await readFile('docs/account-event-read.sql', 'utf8'))
    .replace('BEGIN READ ONLY;', '').replace('ROLLBACK;', '')
    .replace("'REPLACE_WITH_AUTHORIZED_PROFILE_ID'::text", '$1::text');
  const sqlTotal = await localDatabase(storage, true, async db => (await db.query(readerSql, [profile])).rowCount);
  assert.equal(sqlTotal, rows.length);
  const specimen = rows.find(row => row.mode === 'observation' && row.condition);
  assert.ok(specimen);
  const filtered = await localDatabase(storage, true, async db => (await db.query(
    `SELECT e.shanghai_date, e.game, e.condition, e.bank_version, e.schema_version, e.event_id
     FROM family_direct.events e WHERE profile_id = $1 AND shanghai_date BETWEEN $2 AND $3
       AND game = $4 AND condition = $5 AND bank_version = $6 AND schema_version = $7 ORDER BY event_id`,
    [profile, '2026-12-05', '2026-12-06', specimen.game, specimen.condition, specimen.bank_version, specimen.schema_version]
  )).rows);
  summary.observations = { dates: counts, condition: specimen.condition, bankVersion: specimen.bank_version,
    dictionaryVersion: specimen.schema_version, readOnlySqlTotal: sqlTotal, matchingReadOnlyRows: filtered.length };

  await a.locator('#gifts').click();
  await button(a, '兑换 合成新礼物').click();
  await button(a, '确认兑换').click();
  await a.locator('#reward-message').getByText('已兑换「合成新礼物」！', { exact: true }).waitFor();
  const afterGift = (await api(path + '/play-state', 'GET', undefined, parent)).body;
  assert.ok(afterGift.snapshot.rewards.months['2026-12'].redemptions.length > 1);
  await a.locator('#reward-close').click();
  await back(a);
  assert.ok(await sync(a));
  await sync(b);
  await open(b, 'number-detective');
  const active = (await state(a)).protection.rounds.findLast(row => row.game === 'number-detective');
  await b.locator('#new-game-notice').getByText('已继续上一局。', { exact: true }).waitFor();
  assert.ok(await sync(b));
  const revokeAnswer = button(b, String(active.plan.questions[1].answer));
  await revokeAnswer.waitFor();
  await two.setOffline(true);
  await revokeAnswer.click();
  const revokedOperation = await waitPending(b);
  await login(a, primary);
  const filters = a.locator('#filters');
  for (const [name, value] of [['from', '2026-12-05'], ['to', '2026-12-06'],
    ['condition', specimen.condition], ['bank_version', specimen.bank_version]]) await filters.locator('[name=' + name + ']').fill(value);
  await filters.locator('[name=game]').selectOption(specimen.game);
  await filters.locator('[name=schema_version]').selectOption(String(specimen.schema_version));
  await button(a, '查询流水').click();
  await idlePortal(a);
  const browserRows = JSON.parse(await a.locator('#results').innerText()).events;
  assert.deepEqual(browserRows.map(row => row.event_id).sort(), filtered.map(row => row.event_id));
  const exported = JSON.parse(await download(a, '下载当前页 JSON'));
  assert.deepEqual(exported.events, browserRows);
  await idlePortal(a);
  await button(a, '撤回同意').click();
  await a.locator('#profile').getByText(/未同意/).waitFor();
  await two.setOffline(false);
  await b.evaluate(() => dispatchEvent(new Event('online')));
  await b.locator('#private-status').getByText(/旧待送改动已丢弃/).waitFor();
  assert.equal(await outbox(b), undefined);
  assert.equal(await operationCount(revokedOperation.operation_id), 0);
  assert.equal(await b.locator('#private-shell').isHidden(), true);
  await b.screenshot({ path: evidence + engine + '-revoked.png' });
  await login(b, primary);
  await enter(b);
  assert.equal((await grant(b)).collect, false);
  assert.equal(monthlyProgress((await state(b)).rewards, clock()).available, monthlyProgress(afterGift.snapshot.rewards, clock()).available);
  const deletedGrant = (await grant(b)).token;
  a.once('dialog', dialog => dialog.accept());
  await button(a, '删除合成档案').click();
  await a.locator('#profile').getByText(new RegExp(alt)).waitFor();
  assert.equal((await api('/game/play-state', 'GET', undefined, deletedGrant)).status, 401);
  await localDatabase(storage, true, async db => {
    for (const table of ['profiles', 'events', 'rounds', 'play_state', 'play_operations', 'play_rounds', 'sessions']) {
      const { rowCount } = await db.query(`SELECT 1 FROM family_direct.${table} WHERE ${table === 'profiles' ? 'id' : 'profile_id'} = $1`, [profile]);
      assert.equal(rowCount, 0, table);
    }
    const { rows } = await db.query(`SELECT rolname, has_schema_privilege(rolname, 'family_direct', 'USAGE, CREATE') AS access,
      EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'family_direct' AND c.relkind = 'r' AND (
          has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          OR has_any_column_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))) AS table_access
      FROM pg_roles r WHERE rolname IN ('anon', 'authenticated', 'authenticator', 'service_role')`);
    assert.equal(rows.length, 4);
    assert.ok(rows.every(row => !row.access && !row.table_access));
  });
  assert.ok(network.every(row => [siteOrigin, apiOrigin].includes(row.origin)));
  const fetches = network.filter(row => ['fetch', 'xhr'].includes(row.type));
  const staticScripts = new Set(['/games-common.js', '/play/offline-worker.js']);
  const familyRequests = fetches.filter(row => row.origin !== siteOrigin);
  const staticFetches = fetches.filter(row => row.origin === siteOrigin);
  assert.ok(staticFetches.every(row => row.method === 'GET' && staticScripts.has(row.path)));
  assert.ok(familyRequests.length > 15);
  assert.ok(familyRequests.every(row => row.origin === apiOrigin &&
    /^\/(auth\/v1\/token|functions\/v1\/family\/)/.test(row.path)));
  assert.ok(familyRequests.some(row => row.path.endsWith('/play-state') && row.method === 'PUT' && row.status === 200));
  assert.ok(familyRequests.some(row => row.path.endsWith('/export') && row.status === 200));
  Object.assign(summary, { quotaRace: [200, 409], switchedProfile: true, resumedDifferentDevice: true, pointsShared: true,
    exportRows: exported.events.length, relinquishedQueuedChange: true, deletionCascades: true,
    staticScriptFetches: [...new Set(staticFetches.map(row => row.path))],
    familyRequestCount: familyRequests.length, familyRequestOrigins: [...new Set(familyRequests.map(row => row.origin))] });
  console.log(JSON.stringify(summary, null, 2));
  await writeFile(evidence + engine + '.json', JSON.stringify(summary, null, 2) + '\n');
}
try {
  await run();
} finally {
  await writeFile(evidence + engine + '-network.json', JSON.stringify(network, null, 2) + '\n');
  await browser.close();
}
