import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPostgresStore, openStore } from '../private/store.js';
import { privateServer } from '../private/server.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { solutions } from '../dist/dino.js';
import { monthlyProgress } from '../dist/rewards.js';

const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.argv[2] ?? 'chromium';
assert.ok(['chromium', 'webkit'].includes(engine), 'Choose chromium or webkit');
const evidence = new URL(process.env.PRIVATE_ACCOUNT_OUTPUT ?? '../output/evidence/multidevice-sync/', import.meta.url);
const directory = await mkdtemp(join(tmpdir(), 'sudoku-account-preview-'));
const baseline = '193266a68c1a4d6825e7bceb6886ef7dc4caff82';
const published = '2af9e285393fc36d6d34b65a676637ef4beb7fc0';
const origin = 'https://synthetic-public.test';
const publishedOrigin = 'https://synthetic-published.test';
let shanghaiToday = Date.parse('2026-12-05T14:00:00Z');
const realStart = Date.now();
const clock = () => shanghaiToday + Date.now() - realStart;
const production = process.env.PRIVATE_ACCOUNT_PRODUCTION === '1';
const options = { accountSync: true, ...(production ? { production, retentionDays: 8 } : {}) };
const databaseUrl = process.env.PRIVATE_TEST_PG_URL;
const driver = databaseUrl ? 'postgres' : 'sqlite';
let browser;
let store;
let server;

function tlsPolicy(base, ca) {
  return new Promise((resolve, reject) => {
    const req = get(base + '/api/policy', { ca, rejectUnauthorized: true }, response => {
      assert.equal(response.statusCode, 200);
      const protocol = response.socket.getProtocol();
      let raw = '';
      response.setEncoding('utf8').on('data', chunk => { raw += chunk; });
      response.on('end', () => resolve({ ...JSON.parse(raw), protocol }));
    });
    req.on('error', reject);
  });
}

try {
  await mkdir(evidence, { recursive: true });
  const keyfile = join(directory, 'preview.key');
  const certfile = join(directory, 'preview.crt');
  execFileSync(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', keyfile, '-out', certfile], { stdio: 'ignore' });
  const tls = { key: await readFile(keyfile), cert: await readFile(certfile) };
  store = databaseUrl ? await openPostgresStore({ databaseUrl, schema: 'family_private_account',
    caFile: process.env.PRIVATE_TEST_PG_CA_FILE }, clock, options) : openStore(':memory:', clock, options);
  await seedSynthetic(store, clock(), { accountSync: true });
  server = privateServer(store, { tls }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'https://127.0.0.1:' + server.address().port;
  const transport = await tlsPolicy(base, tls.cert);
  assert.ok(transport.accountSync && transport.protocol.startsWith('TLS'));
  assert.equal(transport.production, production);
  assert.equal(transport.retentionDays, production ? 8 : 14);
  browser = await playwright[engine].launch({ headless: true });
  const [one, two, other, guest] = await Promise.all(Array.from({ length: 4 }, () =>
    browser.newContext({ ignoreHTTPSErrors: true, acceptDownloads: true })));
  const [a, b, c, publicPage] = await Promise.all([one, two, other, guest].map(context => context.newPage()));
  for (const page of [a, b, c, publicPage]) {
    page.setDefaultTimeout(20000);
    await page.clock.install({ time: clock() });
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

  async function api(context, path, method = 'GET', data, token) {
    const response = await context.request.fetch(base + '/api' + path, {
      method, data, headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
    return { status: response.status(), body: await response.json() };
  }
  async function login(page, credentials) {
    const response = await page.goto(base, { waitUntil: 'domcontentloaded' });
    const heading = production ? '家长私库' : '家长私库 · 本机合成';
    const markup = await response.text();
    assert.ok(markup.includes('<title>' + heading + '</title>'));
    assert.ok(markup.includes('<h1>' + heading + '</h1>'));
    assert.equal(await page.title(), heading);
    assert.equal(await page.locator('h1').innerText(), heading);
    assert.ok(await page.locator('#parent').isHidden());
    await page.locator('[name=username]').fill(credentials.username);
    await page.locator('[name=password]').fill(credentials.password);
    await button(page, '登录').click();
    await page.locator('#parent').waitFor();
    await button(page, production ? '删除档案' : '删除合成档案').waitFor();
  }
  async function enter(page) {
    await page.locator('#parent:not([aria-busy])').waitFor();
    await button(page, '进入家庭游戏').click();
    await page.locator('#private-shell').waitFor();
    await accountStatus(page);
  }
  function waitSave(page, game, condition) {
    return page.waitForFunction(({ game, condition }) => {
      const snapshot = JSON.parse(syntheticGame.storage.getItem());
      const round = snapshot.protection.rounds.findLast(row => row.game === game);
      return round && (condition === 'end' ? round.end_reason === 'completed' : Boolean(round.snapshot));
    }, { game, condition });
  }

  // Generate the old packet with the exact public bundle of the requested base.
  const staticFiles = new Map();
  async function serveStatic(route, revision) {
    const name = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    if (!/^[\w./-]+$/.test(name)) return route.abort();
    try {
      const key = revision + ':dist/' + name;
      if (!staticFiles.has(key)) staticFiles.set(key, execFileSync('git', ['show', key],
        { maxBuffer: 10_000_000, stdio: ['ignore', 'pipe', 'ignore'] }));
      const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html';
      await route.fulfill({ body: staticFiles.get(key), contentType: type });
    } catch { await route.fulfill({ status: 404 }); }
  }
  await guest.route(origin + '/**', route => serveStatic(route, baseline));
  await guest.route(publishedOrigin + '/**', route => serveStatic(route, published));
  await publicPage.goto(origin, { waitUntil: 'domcontentloaded' });
  await open(publicPage, 'sudoku');
  // The public page serves the baseline release, which still has its start button.
  await publicPage.locator('#sudoku-start').click();
  await publicPage.locator('#board .cell:not(.fixed)').first().waitFor();
  const packet = await publicPage.evaluate(async () => {
    const { exportPlaySave, readFamily, FAMILY_SAVE_KEY } = await import('/family.js');
    const { applyDraw } = await import('/dino-album.js');
    const { redemptionOffer, monthlyProgress, redeemGift, setGift, recordCompletion } = await import('/rewards.js');
    const family = readFamily(localStorage.getItem(FAMILY_SAVE_KEY), false);
    family.score = 45;
    const at = Date.now();
    recordCompletion(family.rewards, 'synthetic-old-earned', 900, at, 'sudoku');
    for (const name of ['合成旧礼物', '合成新礼物']) setGift(family.rewards, null, name, 100);
    const offer = redemptionOffer(monthlyProgress(family.rewards, at), family.rewards.gifts[0]);
    redeemGift(family.rewards, offer, at, 'redeem:synthetic-old');
    family.dino.album = applyDraw(family.dino.album, 'synthetic-old-draw', 2, [0, 0]).album;
    family.dino.settings.seconds = 95;
    family.protection.settings['number-detective'] = { paused: false, dailyLimit: 2 };
    return exportPlaySave(family);
  });
  assert.equal((await api(guest, '/game/play-state')).status, 401);
  assert.equal((await api(guest, '/game/play-state', 'PUT', {})).status, 401);
  assert.equal((await api(guest, '/profiles')).status, 401);
  assert.equal(await publicPage.evaluate(() => typeof globalThis.syntheticGame), 'undefined');
  await Promise.all([login(a, roles[0]), login(b, roles[0]), login(c, roles[1])]);
  const parent = (await api(one, '/login', 'POST', roles[0])).body.token;
  const outsider = (await api(other, '/login', 'POST', roles[1])).body.token;
  const optionsFor = page => page.locator('select[aria-label="切换家庭档案"] option').evaluateAll(items => items.map(item => item.value));
  const ids = await optionsFor(a);
  assert.deepEqual(await optionsFor(b), ids);
  assert.equal(ids.length, 2);
  const [profile, alt] = ids;
  const [foreign] = await optionsFor(c);
  assert.ok(!ids.includes(foreign));
  const path = '/profiles/' + profile;
  const range = '?from=2026-12-05&to=2026-12-06';
  assert.equal((await api(guest, path + '/export' + range)).status, 401);
  assert.equal((await api(guest, path, 'DELETE')).status, 401);
  assert.equal((await api(other, path + '/export' + range, 'GET', undefined, outsider)).status, 404);
  assert.equal((await api(other, path, 'DELETE', undefined, outsider)).status, 404);
  assert.equal((await api(other, path + '/account-session', 'POST', {}, outsider)).status, 404);
  assert.equal((await api(other, path + '/play-state', 'GET', undefined, outsider)).status, 404);
  const oldPage = await guest.newPage();
  await oldPage.clock.install({ time: clock() });
  await oldPage.goto(publishedOrigin, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await oldPage.locator('#board .cell:not(.fixed)').first().click();
  await oldPage.locator('#keypad button').first().click();
  const officialRaw = await oldPage.evaluate(async () => {
    const { applyDraw } = await import('/dino-album.js');
    const { pinDigest } = await import('/family.js');
    const { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } = await import('/rewards.js');
    const save = JSON.parse(localStorage.getItem('sudoku-star-garden-v6'));
    const at = Date.now();
    const salt = '169acd5a1cf0299de15c9e481fd302da';
    save.parent = { pin: { salt, digest: await pinDigest('317925', salt) }, failures: 4, retryAt: at + 60000, attempt: null };
    save.score = 63;
    save.dino.settings.seconds = 91;
    save.dino.usage = { day: '2026-12-05', questions: 10, starts: 2, completes: 1 };
    save.dino.album = applyDraw(save.dino.album, 'published-synthetic-draw', 2, [0, 0]).album;
    recordCompletion(save.rewards, 'published-synthetic-earn', 900, at, 'sudoku');
    setGift(save.rewards, null, '旧站合成兑换', 100);
    redeemGift(save.rewards, redemptionOffer(monthlyProgress(save.rewards, at), save.rewards.gifts[0]), at, 'published-redeem');
    return save;
  });
  assert.equal((await api(other, '/profiles/' + foreign + '/play-import', 'POST', officialRaw, outsider)).status, 200);
  await enter(c);
  assert.equal((await state(c)).score, 63);
  assert.deepEqual((await state(c)).parent, { pin: null, failures: 0, retryAt: 0, attempt: null });
  assert.equal((await state(c)).dino.settings.seconds, 91);
  assert.equal((await state(c)).protection.rounds.filter(row => row.game === 'dino-ten').length, 2);
  assert.equal(Object.keys((await state(c)).dino.album.counts).length, 1);
  assert.equal(monthlyProgress((await state(c)).rewards, clock()).available, 800);
  assert.equal((await api(other, '/game/limits', 'GET', undefined, (await grant(c)).token)).body.games['dino-ten'].remaining.total, 1);
  assert.ok(Object.values((await state(c)).rounds).some(round => round?.undo.length > 0));
  await a.locator('input[type=file]').setInputFiles({ name: 'synthetic-old.json', mimeType: 'application/json', buffer: Buffer.from(packet) });
  await a.locator('#status').getByText('普通玩法存档已迁入家庭档案。').waitFor();
  const duplicate = await api(two, path + '/play-import', 'POST', JSON.parse(packet), parent);
  assert.equal(duplicate.body.duplicate, true);
  const competing = JSON.parse(packet);
  competing.save.score++;
  assert.equal((await api(two, path + '/play-import', 'POST', competing, parent)).body.error, 'profile_save_exists');
  await Promise.all([enter(a), enter(b)]);
  assert.equal((await grant(a)).collect, false);
  assert.deepEqual((await state(b)).parent, { pin: null, failures: 0, retryAt: 0, attempt: null });
  assert.notEqual((await grant(a)).token, (await grant(b)).token);
  assert.equal((await state(b)).score, 45);
  assert.equal((await state(b)).dino.settings.seconds, 95);
  assert.equal((await state(b)).protection.settings['number-detective'].dailyLimit, 2);
  assert.equal(Object.keys((await state(b)).dino.album.counts).length, 1);
  assert.equal(monthlyProgress((await state(b)).rewards, clock()).available, 800);
  const game = (await grant(b)).token;
  for (const endpoint of [path + '/events?from=2026-12-05&to=2026-12-06', '/profiles', path + '/play-state']) {
    assert.equal((await api(two, endpoint, 'GET', undefined, game)).status, 403);
  }
  assert.equal((await api(two, path + '/consent', 'PUT', { enabled: true }, game)).status, 403);
  await open(b, 'sudoku');
  await b.locator('#board .cell:not(.fixed)').first().waitFor();
  await b.locator('#board .cell:not(.fixed)').first().click();
  await b.locator('#keypad button').first().click();
  assert.ok(await sync(b));
  assert.equal((await api(one, path + '/events?from=2026-12-05&to=2026-12-06', 'GET', undefined, parent)).body.events.length, 0);

  // Two devices issue independent starts on the alternate profile at a hard cap of one.
  const altPath = '/profiles/' + alt;
  const firstGrant = (await api(one, altPath + '/account-session', 'POST', {}, parent)).body;
  const secondGrant = (await api(two, altPath + '/account-session', 'POST', {}, parent)).body;
  await api(one, altPath + '/limits/sudoku', 'PUT', { daily_limit: 1, observation_limit: 0, paused: false }, parent);
  const tickets = [{ round_id: 'ui-concurrent-a', game: 'sudoku', mode: 'play' },
    { round_id: 'ui-concurrent-b', game: 'sudoku', mode: 'play' }];
  const races = await Promise.all([one, two].map((context, index) =>
    api(context, '/game/rounds', 'POST', tickets[index], [firstGrant, secondGrant][index].token)));
  assert.deepEqual(races.map(result => result.status).sort(), [200, 409]);
  const winner = races.findIndex(result => result.status === 200);
  const retry = await api(two, '/game/rounds', 'POST', tickets[winner], secondGrant.token);
  assert.equal(retry.body.resumed, true);
  await login(a, roles[0]);
  await a.getByRole('combobox', { name: '切换家庭档案' }).selectOption(alt);
  await enter(a);
  assert.equal((await grant(a)).profile, alt);
  assert.equal((await state(a)).score, 0);
  await login(a, roles[0]);
  await a.getByRole('combobox', { name: '切换家庭档案' }).selectOption(profile);
  await a.locator('#parent:not([aria-busy])').waitFor();
  await button(a, '同意采集').click();
  await a.locator('#profile').getByText(/已同意/).waitFor();
  await enter(a);
  await login(b, roles[0]);
  await enter(b);
  assert.equal((await grant(a)).collect, true);
  const activeToken = (await grant(a)).token;
  let sudokuSettlement;
  a.on('request', request => {
    if (request.method() !== 'PUT' || !request.url().endsWith('/api/game/play-state')) return;
    const payload = request.postDataJSON();
    if (!sudokuSettlement && payload.snapshot.score > 45) sudokuSettlement = payload;
  });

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
    await page.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'preview');
    // The family server clock runs in real time, so wait out the 6-second preview.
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

  // Use a fresh Sudoku puzzle to ensure this round was opened after consent.
  await open(a, 'sudoku');
  await a.locator('#modes button', { hasText: '6×6' }).click();
  await a.locator('#board .cell:not(.fixed)').first().waitFor();
  await back(a);
  const detective = await playDay(a, { finishSudoku: true });
  assert.ok(sudokuSettlement);
  assert.equal((await api(one, '/game/play-state', 'PUT', sudokuSettlement, activeToken)).body.duplicate, true);
  const altered = { ...sudokuSettlement, snapshot: { ...sudokuSettlement.snapshot, score: 999 } };
  assert.equal((await api(one, '/game/play-state', 'PUT', altered, activeToken)).body.error, 'operation_conflict');
  await sync(b);
  await open(b, 'number-detective');
  await b.locator('#new-game-notice').getByText('已继续上一局。', { exact: true }).waitFor();
  assert.equal((await state(b)).protection.rounds.findLast(row => row.game === 'number-detective').round_id, detective.round_id);
  await two.setOffline(true);
  await b.locator('#private-status').getByText(/设备离线/).waitFor();
  const answer = String(detective.plan.questions[1].answer);
  await button(b, answer).click();
  const pending = await b.waitForFunction(() => Object.keys(localStorage).filter(key => key.startsWith('private-synthetic-v1:'))
    .map(key => JSON.parse(localStorage.getItem(key)).event).find(event => event.event_type === 'answer'));
  const queued = await pending.jsonValue();
  assert.equal((await api(one, path + '/events?from=2026-12-05&to=2026-12-06', 'GET', undefined, parent)).body.events
    .some(event => event.event_id === queued.event_id), false);
  const freshBefore = (await state(b)).protection.rounds.filter(row => row.game === 'sudoku').length;
  await back(b);
  await open(b, 'sudoku');
  await b.locator('#modes button', { hasText: '9×9' }).click();
  // The constellation board has no start button: offline, the fresh puzzle stays locked.
  await b.locator('#sudoku-blocked:not([hidden])').waitFor();
  assert.ok(await b.locator('#board').evaluate(node => node.inert));
  assert.equal((await state(b)).protection.rounds.filter(row => row.game === 'sudoku').length, freshBefore);
  let discardReceipts = true;
  const replayEvidence = { committed: false, duplicate: false };
  const interceptReceipt = (request, response) => {
    if (request.method !== 'POST' || request.url !== '/api/game/events') return;
    const end = response.end.bind(response);
    // The handler ends the response only after its SQLite transaction commits.
    response.end = raw => {
      const receipt = JSON.parse(raw).receipts?.find(item => item.event_id === queued.event_id);
      if (receipt && discardReceipts) {
        replayEvidence.committed ||= !receipt.duplicate;
        response.statusCode = 503;
        return end(JSON.stringify({ error: 'fixture_receipt_lost' }));
      }
      replayEvidence.duplicate ||= Boolean(receipt?.duplicate);
      return end(raw);
    };
  };
  server.prependListener('request', interceptReceipt);
  await two.setOffline(false);
  await b.evaluate(() => dispatchEvent(new Event('online')));
  const eventQuery = path + '/events' + range;
  await b.waitForFunction(id => Object.keys(localStorage).some(key => key.endsWith(':' + id)), queued.event_id);
  await b.locator('#private-status').getByText(/同步失败/).waitFor();
  assert.equal(replayEvidence.committed, true);
  assert.equal((await api(one, eventQuery, 'GET', undefined, parent)).body.events.filter(row => row.event_id === queued.event_id).length, 1);
  assert.ok(await b.evaluate(id => Object.keys(localStorage).some(key => key.endsWith(':' + id)), queued.event_id));
  discardReceipts = false;
  await b.evaluate(() => dispatchEvent(new Event('online')));
  await accountStatus(b);
  await b.waitForFunction(id => !Object.keys(localStorage).some(key => key.endsWith(':' + id)), queued.event_id);
  assert.deepEqual(replayEvidence, { committed: true, duplicate: true });
  server.off('request', interceptReceipt);
  const replay = await api(two, '/game/events', 'POST', [queued], (await grant(b)).token);
  assert.equal(replay.body.receipts[0].duplicate, true);
  await a.screenshot({ path: new URL(driver + '-' + engine + '-device-a.png', evidence).pathname });
  await b.screenshot({ path: new URL(driver + '-' + engine + '-device-b.png', evidence).pathname });

  // Move both server and browser time across Shanghai midnight.
  shanghaiToday += 86400000;
  await Promise.all([a, b].map(page => page.clock.fastForward(86400000)));
  await Promise.all([login(a, roles[0]), login(b, roles[0])]);
  const renewed = (await api(one, '/login', 'POST', roles[0])).body.token;
  await enter(a);
  const newDayGame = (await grant(a)).token;
  assert.equal((await api(one, '/game/limits', 'GET', undefined, newDayGame)).body.shanghai_date, '2026-12-06');
  await open(a, 'sudoku');
  await a.locator('#modes button', { hasText: '9×9' }).click();
  await a.locator('#board .cell:not(.fixed)').first().waitFor();
  await back(a);
  await playDay(a);
  const query = path + '/events?from=2026-12-05&to=2026-12-06&limit=200';
  await a.waitForFunction(() => !Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:')));
  const rows = (await api(one, query, 'GET', undefined, renewed)).body.events;
  let readOnlySqlCount;
  if (databaseUrl) {
    const { default: pg } = await import('pg');
    const { postgresConnection } = await import('../private/postgres-connection.js');
    const connection = new pg.Client(postgresConnection(process.env.PRIVATE_TEST_PG_OWNER_URL, 'synthetic reader',
      { caFile: process.env.PRIVATE_TEST_PG_CA_FILE }));
    try {
      await connection.connect();
      const sql = await readFile(new URL('../docs/account-event-read.sql', import.meta.url), 'utf8');
      const result = await connection.query(sql.replaceAll('family_direct.', 'family_private_account.')
        .replace('REPLACE_WITH_AUTHORIZED_PROFILE_ID', profile));
      readOnlySqlCount = result.find(statement => statement.command === 'SELECT').rowCount;
      assert.equal(readOnlySqlCount, rows.length);
    } finally { await connection.end(); }
  }
  const counts = Object.fromEntries(['2026-12-05', '2026-12-06'].map(day => [day, Object.fromEntries(
    ['sudoku', 'dino-ten', 'egg-delivery', 'insect-light', 'number-detective'].map(game => [game,
      rows.filter(row => row.shanghai_date === day && row.game === game).length]))]));
  for (const group of Object.values(counts)) for (const count of Object.values(group)) assert.ok(count > 0, JSON.stringify(counts));
  assert.equal(rows.filter(event => event.event_id === queued.event_id).length, 1);
  await login(a, roles[0]);
  const versioned = rows.find(row => row.bank_version && row.condition && row.occurred_at_utc);
  assert.ok(versioned);
  for (const [name, value] of Object.entries({ from: versioned.shanghai_date, to: versioned.shanghai_date,
    bank_version: versioned.bank_version, condition: versioned.condition })) {
    await a.locator('[name=' + name + ']').fill(value);
  }
  await a.locator('[name=game]').selectOption(versioned.game);
  await a.locator('[name=schema_version]').selectOption(String(versioned.schema_version));
  await button(a, '查询流水').click();
  await a.waitForFunction(() => document.querySelector('#results').textContent.includes('event_id'));
  const filtered = JSON.parse(await a.locator('#results').innerText());
  assert.deepEqual(filtered.events, rows.filter(row => ['shanghai_date', 'game', 'bank_version', 'condition', 'schema_version']
    .every(key => row[key] === versioned[key])));
  const exportDownload = a.waitForEvent('download');
  await button(a, '下载当前页 JSON').click();
  assert.deepEqual(JSON.parse(await readFile(await (await exportDownload).path())), filtered);
  await enter(a);
  assert.equal((await api(one, '/game/check', 'POST', {}, activeToken)).status, 401);
  const latest = (await api(one, path + '/play-state', 'GET', undefined, renewed)).body;
  assert.ok(latest.snapshot.score > 45);
  assert.ok(monthlyProgress(latest.snapshot.rewards, clock()).available > 800);
  await a.locator('#gifts').click();
  await button(a, '兑换 合成新礼物').click();
  await button(a, '确认兑换').click();
  await a.locator('#reward-message').getByText('已兑换「合成新礼物」！', { exact: true }).waitFor();
  const afterGift = (await api(one, path + '/play-state', 'GET', undefined, renewed)).body;
  assert.equal(monthlyProgress(afterGift.snapshot.rewards, clock()).available,
    monthlyProgress(latest.snapshot.rewards, clock()).available - 100);
  assert.equal((await api(one, path + '/consent', 'PUT', { enabled: false }, renewed)).status, 200);
  assert.equal((await api(one, '/game/events', 'POST', [queued], newDayGame)).status, 403);
  assert.equal((await api(one, '/game/play-state', 'PUT', {
    operation_id: 'revoked-pending', revision: latest.revision, snapshot: latest.snapshot,
  }, newDayGame)).status, 403);
  const postRevoke = (await api(one, path + '/account-session', 'POST', {}, renewed)).body;
  assert.equal(postRevoke.collect, false);
  assert.equal((await api(one, '/game/play-state', 'GET', undefined, postRevoke.token)).body.revision, afterGift.revision);
  await login(a, roles[0]);
  await a.getByRole('combobox', { name: '切换家庭档案' }).selectOption(profile);
  await a.locator('#parent:not([aria-busy])').waitFor();
  const deleting = a.waitForResponse(response => response.url() === base + '/api' + path && response.request().method() === 'DELETE');
  const confirmDelete = a.waitForEvent('dialog');
  const clickDelete = button(a, production ? '删除档案' : '删除合成档案').click();
  const prompt = await confirmDelete;
  const promptText = prompt.message();
  await prompt.accept();
  await clickDelete;
  assert.equal(promptText, production ? '永久删除这个档案及其流水？' : '永久删除这个合成档案及其流水？');
  assert.equal((await deleting).status(), 200);
  await a.locator('#parent:not([aria-busy])').waitFor();
  assert.deepEqual(await optionsFor(a), [alt]);
  assert.equal((await api(one, '/game/play-state', 'GET', undefined, postRevoke.token)).status, 401);
  assert.equal((await store.sql.get('SELECT COUNT(*) AS n FROM events WHERE profile_id = ?', profile)).n, 0);
  const summary = { driver, browser: 'headless ' + engine, transport: transport.protocol, production, retentionDays: transport.retentionDays,
    baseline, publishedSaveFixture: published,
    independentContexts: 4, authorizedProfiles: 2, concurrencyStatuses: [200, 409],
    duplicateImport: true, competingImport: 409, anonReadWrite: 401, gameParentRoutes: 403, swappedDevices: true,
    noCollectionBeforeConsent: true, accountOfflineNewRoundDisabled: true,
    parentExportMatchesTimeGameVersionConditionFilter: filtered.events.length, anonymousExportDelete: 401, crossFamilyExportDelete: 404,
    sameOfflineEventIdExactlyOnce: true, receiptLostAfterCommitAndReplayed: replayEvidence,
    repeatedSettlement: true, redeemedGift: true, shanghaiDates: counts,
    revokedQueuesRejected: true, deleteFromParentPage: true, deleteCascades: true,
    pairedDeviceCount: (await store.sql.get('SELECT COUNT(*) AS n FROM paired_devices')).n };
  if (databaseUrl) {
    summary.databaseTls = (await store.sql.get('SELECT version FROM pg_stat_ssl WHERE pid = pg_backend_pid()')).version;
    summary.readOnlySqlCount = readOnlySqlCount;
  }
  await writeFile(new URL(driver + '-' + engine + '.json', evidence), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary, null, 2));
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
