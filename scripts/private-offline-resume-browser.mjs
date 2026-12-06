import assert from 'node:assert/strict';
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { checkServerIdentity } from 'node:tls';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { privateApi } from '../private/client.js';
import { privateServer } from '../private/server.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { openStore } from '../private/store.js';
import { solutions } from '../dist/dino.js';
import { V2_SAVE_KEY } from '../dist/progress.js';

const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const directory = new URL(process.env.PRIVATE_OFFLINE_OUTPUT ?? '../output/evidence/offline-resume/', import.meta.url);
const bindHost = process.env.PRIVATE_STORE_HOST ?? '127.0.0.1';
const tls = process.env.PRIVATE_STORE_TLS_CERT ? {
  cert: await readFile(process.env.PRIVATE_STORE_TLS_CERT),
  key: await readFile(process.env.PRIVATE_STORE_TLS_KEY),
} : undefined;
const fixedTime = Date.parse('2026-12-05T15:55:00Z');
const date = '?from=2026-12-05&to=2026-12-06';
const game = 'number-detective';
const saveKey = 'sudoku-star-garden-v6';
await mkdir(directory, { recursive: true });

async function verify(engine) {
  let serverTime = fixedTime;
  const store = openStore(':memory:', () => serverTime);
  seedSynthetic(store, fixedTime);
  const originalSubmit = store.submit;
  let loseReceipt = false;
  const replayed = new Set();
  store.submit = (...args) => {
    const receipts = originalSubmit(...args);
    if (loseReceipt) throw new Error('test: committed but receipt lost');
    for (const row of receipts) if (row.duplicate) replayed.add(row.event_id);
    return receipts;
  };
  const server = privateServer(store, { host: bindHost, tls });
  async function listen(port) {
    server.listen(port, bindHost);
    await once(server, 'listening');
  }
  async function stop() {
    if (!server.listening) return;
    const done = new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    server.closeAllConnections();
    await done;
  }
  await listen(0);
  const { port } = server.address();
  const base = (tls ? 'https://' : 'http://') + bindHost + ':' + port;
  const spki = process.env.PRIVATE_TEST_TLS_SPKI;
  const browser = await playwright[engine].launch({
    headless: true,
    ...(spki && engine === 'chromium' ? { args: ['--ignore-certificate-errors-spki-list=' + spki] } : {}),
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  const offlineDiagnostics = [];
  const requests = [];
  context.on('request', request => requests.push({
    url: request.url(), method: request.method(), hasAuthorization: Boolean(request.headers().authorization),
  }));
  page.on('pageerror', error => {
    // WebKit can report a failed offline fetch after the listener restarts.
    if (engine === 'webkit' &&
        /\/api\/game\/(limits|check|dino-seen) due to access control checks\.$/.test(error.message)) {
      offlineDiagnostics.push(error.message.split('/api/')[1]);
    } else {
      errors.push(error.message);
    }
  });
  await page.clock.install({ time: fixedTime });
  const api = privateApi({ base });
  const parents = await Promise.all(roles.map(async role =>
    privateApi({ base, token: (await api('/login', 'POST', role)).token })));
  const profiles = await Promise.all(parents.map(async parent => (await parent('/profiles'))[0].id));
  const profile = index => '/profiles/' + profiles[index];
  const status = page.locator('#private-status');
  const play = page.locator('#new-game-play');
  const notice = page.locator('#new-game-notice');
  const button = name => page.getByRole('button', { name, exact: true });
  const open = route => page.locator('#lobby a[href="#' + route + '"]').click();
  const online = () => page.waitForFunction(() =>
    document.querySelector('#private-status')?.textContent === '私库已连接 · 流水已同步' &&
    !Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:')));
  const save = () => page.evaluate(key => JSON.parse(localStorage.getItem(syntheticGame.savePrefix + key)), saveKey);
  const rows = async () => (await save()).protection.rounds.filter(row => row.game === game);
  const detective = async () => (await rows()).at(-1);
  const waitForDetective = (field, value) => page.waitForFunction(({ key, game, field, value }) => {
    if (!globalThis.syntheticGame) return false;
    const save = JSON.parse(localStorage.getItem(syntheticGame.savePrefix + key));
    const round = save?.protection.rounds.findLast(row => row.game === game);
    return (field === 'index' ? round?.snapshot?.index : round?.[field]) === value;
  }, { key: saveKey, game, field, value });
  const answer = async index => {
    const round = await detective();
    await play.getByRole('button', { name: String(round.plan.questions[index].answer), exact: true }).click();
    await waitForDetective('index', index + 1);
  };
  const pending = () => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('private-synthetic-v1:'))
    .map(k => JSON.parse(localStorage.getItem(k)).event));
  const events = async () => (await parents[0](profile(0) + '/events' + date)).events;
  async function enter(index) {
    await page.goto(base);
    await page.locator('[name=username]').fill(roles[index].username);
    await page.locator('[name=password]').fill(roles[index].password);
    await button('登录').click();
    if (!(await parents[index]('/profiles'))[0].consent) await button('同意采集').click();
    await button('发游戏会话并进入大厅').click();
    await online();
  }
  async function disconnect({ internet = false } = {}) {
    if (!internet && engine === 'chromium') await context.setOffline(true);
    await stop();
    await assert.rejects(fetch(base + '/play/'));
  }
  async function reconnect() {
    await listen(port);
    if (engine === 'chromium') await context.setOffline(false);
  }
  async function startDetective() {
    await open(game);
    await page.locator('#new-game-mode').selectOption('observation');
    await page.locator('#new-game-options button').click();
    await play.locator('h3').waitFor();
  }
  async function replayPending() {
    const queued = await pending();
    assert.ok(queued.length);
    const ids = new Set(queued.map(row => row.event_id));
    await reconnect();
    await online();
    const delivered = (await events()).filter(row => ids.has(row.event_id));
    assert.equal(delivered.length, queued.length);
    for (const row of delivered) {
      const original = queued.find(event => event.event_id === row.event_id);
      assert.equal(row.round_id, original.round_id);
      assert.equal(row.seq, original.seq);
      assert.equal(row.gap_before, 0);
    }
    return delivered;
  }
  try {
    await enter(0);
    assert.equal(await page.evaluate(() => isSecureContext), true);
    for (const headers of [{ Host: 'outside.invalid:' + port }, { Origin: 'https://outside.invalid' },
      { 'Sec-Fetch-Site': 'cross-site' }, { Origin: (tls ? 'http://' : 'https://') + bindHost + ':' + port }]) {
      const response = await new Promise((resolve, reject) => {
        (tls ? httpsGet : httpGet)(base, { headers,
          ...(tls ? { checkServerIdentity: (_, cert) => checkServerIdentity(bindHost, cert) } : {}),
        }, result => {
          result.resume();
          resolve(result.statusCode);
        }).on("error", reject);
      });
      assert.equal(response, 403, JSON.stringify(headers));
    }
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const cached = await page.evaluate(async () => {
      const keys = await caches.keys();
      const names = keys.filter(key => key.startsWith('star-garden-private-shell:'));
      if (names.length !== 1) throw new Error('Expected exactly one versioned cache');
      return (await (await caches.open(names[0])).keys()).map(request => new URL(request.url).pathname);
    });
    assert.ok(cached.includes('/play/') && cached.includes('/play/game.js') && cached.includes('/play/style.css'));
    assert.ok(cached.every(path => ['/play/', '/game-link.js', '/account-sync.js', '/sudoku-observation.js', '/events.js', '/client.js']
      .includes(path) || /^\/play\/(?:library\/[\w-]+\.js|media\/insect\/[\w-]+\.svg|[\w-]+\.(js|css))$/.test(path)));
    await startDetective();
    await answer(0);
    await online();
    const original = await detective();
    const stream = 'ui-' + original.round_id;
    assert.equal(original.snapshot.index, 1);
    const serverRound = store.db.prepare('SELECT deadline_utc FROM rounds WHERE round_id = ?').get(stream);
    assert.equal(original.deadline, Date.parse(serverRound.deadline_utc));
    await disconnect({ internet: true });
    assert.equal(await page.evaluate(() => navigator.onLine), true);
    const publicUrl = 'https://nx-public.test/';
    await context.route(publicUrl + '**', async route => {
      const path = new URL(route.request().url()).pathname.slice(1) || 'index.html';
      await route.fulfill({ path: new URL('../dist/' + path, import.meta.url).pathname });
    });
    const publicPage = await context.newPage();
    const requestStart = requests.length;
    await publicPage.goto(publicUrl);
    await publicPage.locator('#lobby a[href="#sudoku"]').click();
    await publicPage.locator('#board .cell:not(.fixed)').first().waitFor();
    assert.deepEqual(await publicPage.evaluate(() => ({
      grant: sessionStorage.getItem('synthetic-game-grant'),
      hasPrivateQueue: Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:')),
    })), { grant: null, hasPrivateQueue: false });
    assert.ok(requests.slice(requestStart).filter(row => row.url.startsWith(publicUrl)).length > 4);
    await publicPage.waitForLoadState('networkidle');
    await context.unrouteAll({ behavior: 'wait' });
    await publicPage.close();
    await disconnect();
    await page.reload();
    if (engine === 'chromium') assert.equal(await page.evaluate(() => navigator.onLine), false);
    await notice.getByText('已继续上一局。', { exact: true }).waitFor();
    const resumed = await detective();
    for (const field of ['round_id', 'deadline', 'plan', 'snapshot', 'condition', 'events']) {
      assert.deepEqual(resumed[field], original[field], field);
    }
    await page.locator('#choose-lobby').click();
    await open('egg-delivery');
    await page.locator('#new-game-quota').getByText('请联网后开新局。').waitFor();
    assert.equal(await page.locator('#new-game-options button').isDisabled(), true);
    await page.locator('#choose-lobby').click();
    await open(game);
    await notice.getByText('已继续上一局。', { exact: true }).waitFor();
    await answer(1);
    const offlineEvents = await pending();
    assert.equal((await rows()).length, 1);
    assert.equal((await detective()).snapshot.index, 2);
    assert.deepEqual(offlineEvents.map(event => event.event_type).sort(), ['answer', 'present']);
    await page.reload();
    await notice.getByText('已继续上一局。', { exact: true }).waitFor();
    assert.deepEqual(await pending(), offlineEvents);
    await page.screenshot({ path: new URL(engine + '-resumed.png', directory).pathname });
    const anonymous = await context.newPage();
    await anonymous.goto(base + '/play/');
    await anonymous.locator('#private-status').getByText('请从家长私库发游戏会话。').waitFor();
    assert.equal(await anonymous.locator('#private-shell').isHidden(), true);
    await assert.rejects(anonymous.goto(base + '/'));
    await anonymous.close();

    // Reconnect after a server-side commit whose receipt cannot be used.
    loseReceipt = true;
    await reconnect();
    await status.getByText(/同步失败/).waitFor();
    assert.deepEqual(await pending(), offlineEvents);
    assert.equal((await events()).filter(row => offlineEvents.some(event => event.event_id === row.event_id)).length, 2);
    loseReceipt = false;
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await online();
    assert.equal((await pending()).length, 0);
    assert.deepEqual([...replayed].sort(), offlineEvents.map(event => event.event_id).sort());
    assert.equal((await events()).filter(row => row.round_id === stream && row.event_type === 'present').length, 3);
    const sequence = (await events()).filter(row => row.round_id === stream).map(row => row.seq).sort((a, b) => a - b);
    assert.deepEqual(sequence, sequence.map((_, index) => index + 1));

    await disconnect();
    await page.clock.fastForward(121000);
    serverTime = await page.evaluate(() => Date.now());
    await page.reload();
    await waitForDetective('end_reason', 'timeout');
    await play.locator('h3').waitFor({ state: 'hidden' });
    const expired = await detective();
    assert.equal(expired.end_reason, 'timeout');
    assert.equal(expired.events, undefined);
    await replayPending();
    const settled = (await events()).filter(row => row.round_id === stream);
    assert.equal(settled.filter(row => row.event_type === 'end' && row.end_reason === 'timeout').length, 1);
    assert.equal(settled.filter(row => row.outcome === 'interrupted' && row.event_type === 'answer').length, 1);

    await parents[0](profile(0) + '/limits/egg-delivery', 'PUT', {
      daily_limit: 3, observation_limit: 2, paused: false,
    });
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await page.locator('#choose-lobby').click();
    await open('egg-delivery');
    await page.locator('#new-game-mode').selectOption('observation');
    const start = page.locator('#new-game-options button');
    await start.click();
    await play.getByRole('button', { name: '结束本局', exact: true }).click();
    await play.getByText('这局已结束。', { exact: true }).waitFor();
    const nextDay = Date.parse('2026-12-05T16:00:01Z');
    await page.clock.fastForward(nextDay - await page.evaluate(() => Date.now()));
    serverTime = await page.evaluate(() => Date.now());
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await start.click();
    const card = play.locator('.edu-egg-card');
    await play.getByText(/路线卡：/).waitFor();
    await page.clock.fastForward(6100);
    serverTime = await page.evaluate(() => Date.now());
    await play.getByText('路线卡已收起。', { exact: true }).waitFor();
    const egg = async () => (await save()).protection.rounds.findLast(row => row.game === 'egg-delivery');
    const hiddenRoute = await egg();
    assert.equal(hiddenRoute.plan.condition, 'preview-hidden');
    await online();
    await disconnect();
    await page.reload();
    await notice.getByText('已继续上一局。', { exact: true }).waitFor();
    assert.equal(await card.textContent(), '路线卡已收起。');
    assert.equal(await play.locator('.edu-route-cell').count(), 0);
    assert.deepEqual((await egg()).events, hiddenRoute.events);
    assert.equal((await egg()).deadline, hiddenRoute.deadline);
    const direction = { up: '↑ 向上', right: '→ 向右', down: '↓ 向下', left: '← 向左' };
    await play.getByRole('button', { name: direction[hiddenRoute.plan.route.steps[0]], exact: true }).click();
    await play.getByText('走对一步。', { exact: true }).waitFor();
    assert.equal(await play.locator('.edu-route-cell').count(), 0);
    const eggRows = await replayPending();
    assert.ok(eggRows.some(row => row.game === 'egg-delivery' && row.shanghai_date === '2026-12-06'));

    await page.locator('#choose-lobby').click();
    await open('sudoku');
    await page.locator('#sudoku-observation').click();
    const observation = page.locator('#sudoku-observation-dialog');
    await observation.waitFor();
    const getBoard = () => page.evaluate(() => JSON.parse(sessionStorage.getItem(syntheticGame.observationSaveKey)));
    const editable = observation.locator('.cell:not(.fixed)');
    await editable.first().click();
    await observation.getByRole('button', { name: '1', exact: true }).click();
    const observedBoard = await getBoard();
    await online();
    await disconnect();
    await page.reload();
    await observation.waitFor();
    assert.deepEqual(await getBoard(), observedBoard);
    assert.equal(await editable.first().getAttribute('aria-pressed'), 'true');
    await observation.getByRole('button', { name: '2', exact: true }).click();
    assert.equal((await pending()).filter(event => event.event_type === 'edit').length, 1);
    await observation.getByRole('button', { name: '结束观察', exact: true }).click();
    await reconnect();
    await online();
    const sudokuStream = (await events()).filter(row => row.round_id === 'ui-' + observedBoard.id);
    assert.equal(sudokuStream.filter(row => row.event_type === 'present').length, 1);
    assert.equal(sudokuStream.filter(row => row.event_type === 'edit').length, 2);

    await page.locator('#choose-lobby').click();
    await open('insect-light');
    await button('家长观察').click();
    await button('进入观察').click();
    await play.getByRole('button', { name: '开始', exact: true }).click();
    await play.locator('.insect-target[data-signal="go"][data-live]').waitFor();
    await page.clock.pauseAt(100 + await page.evaluate(() => Date.now()));
    await online();
    await disconnect();
    await play.locator('.insect-target').dispatchEvent('click');
    // Wait for the tap's save transaction while the page clock is paused.
    // The privacy projection keeps only the active trial identity, so the
    // clicked answer is verified in the replayed event below.
    await page.evaluate(key => navigator.locks.request(key, () => {}), V2_SAVE_KEY);
    await page.clock.resume();
    await play.locator('.insect-target:not([data-signal])').waitFor();
    await button('暂停').click();
    await button('结束这次').click();
    await play.locator('dialog.insect-sheet').getByRole('button', { name: '结束这次', exact: true }).click();
    await play.getByText('观察结束', { exact: true }).waitFor();
    const insectRows = await replayPending();
    assert.ok(insectRows.some(row => row.event_type === 'answer' && row.details?.clicked && row.details?.opportunity),
      JSON.stringify(insectRows.map(row => ({ type: row.event_type, outcome: row.outcome, details: row.details }))));

    await page.locator('#choose-lobby').click();
    await open('dino');
    await page.locator('#dino-variant').selectOption('observation');
    await page.locator('#dino-two').click();
    await page.locator('#dino-submit').waitFor();
    const initialDino = (await save()).dino.run;
    assert.ok(initialDino);
    await online();
    await disconnect();
    await page.reload();
    await page.locator('#dino-submit').waitFor();
    assert.deepEqual((await save()).dino.run, initialDino);
    const cards = initialDino.questions[0].cards;
    const [combination] = solutions(cards, initialDino.count);
    const solution = combination.split('+').map(Number);
    const picks = [];
    for (const value of solution) {
      const index = cards.findIndex((card, i) => card === value && !picks.includes(i));
      assert.notEqual(index, -1);
      picks.push(index);
      await button(value + '，第 ' + (index + 1) + ' 张牌').click();
    }
    await page.locator('#dino-submit').click();
    await page.locator('#dino-next').click();
    await page.getByText('请联网后继续分配未见观察题。', { exact: true }).waitFor();
    assert.equal((await save()).dino.run.questions.length, 1);
    assert.equal((await pending()).filter(event => event.event_type === 'answer').length, 1);
    const dinoRows = await replayPending();
    assert.ok(dinoRows.some(row => row.game === 'dino-ten' && row.event_type === 'answer'));
    await disconnect();
    await page.locator('#dino-finish').click();
    await page.waitForFunction(() => Object.keys(localStorage).some(key =>
      key.startsWith('private-synthetic-v1:') && JSON.parse(localStorage.getItem(key)).event.event_type === 'end'));
    await listen(port);
    // Withdraw while the game still has undelivered actions.
    await parents[0](profile(0) + '/consent', 'PUT', { enabled: false });
    if (engine === 'chromium') await context.setOffline(false);
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await status.getByText('会话已失效，请返回家长私库。', { exact: true }).waitFor();
    assert.equal(await page.locator('#private-shell').isHidden(), true);
    assert.deepEqual(await pending(), []);
    await disconnect();
    await page.reload();
    await status.getByText('请从家长私库发游戏会话。').waitFor();
    assert.equal(await page.locator('#private-shell').isHidden(), true);
    await reconnect();

    await enter(1);
    const betaGrant = await parents[1](profile(1) + '/game-session', 'POST');
    const beta = privateApi({ base, token: betaGrant.token });
    await assert.rejects(beta('/game/rounds/' + stream + '/attach', 'POST'), { status: 404 });
    await assert.rejects(parents[1](profile(0) + '/events' + date), { status: 404 });
    assert.ok((await rows()).length === 0);
    await disconnect();
    await page.clock.fastForward(24 * 60 * 60 * 1000 + 1000);
    await status.getByText('会话已失效，请返回家长私库。', { exact: true }).waitFor();
    await page.reload();
    await status.getByText('请从家长私库发游戏会话。').waitFor();
    assert.equal(await page.locator('#private-shell').isHidden(), true);
    await reconnect();
    await page.clock.setSystemTime(serverTime + 1000);
    await enter(1);
    await disconnect();
    assert.equal(await page.evaluate(async () => {
      const [key] = (await caches.keys()).filter(name => name.startsWith('star-garden-private-shell:'));
      return (await caches.open(key)).delete('/play/game.js');
    }), true);
    await page.reload();
    await status.getByText('游戏资源暂不可用，请联网后刷新。', { exact: true }).waitFor();
    assert.equal(await page.locator('#private-shell').isHidden(), true);
    await reconnect();
    await page.reload();
    await online();
    // A browser may satisfy the module import from its own module cache.
    assert.equal(await page.evaluate(async () => (await fetch('/play/game.js')).ok), true);
    assert.equal(await page.evaluate(async () => {
      const [key] = (await caches.keys()).filter(name => name.startsWith('star-garden-private-shell:'));
      return (await (await caches.open(key)).match('/play/game.js'))?.ok;
    }), true);
    await startDetective();
    await online();
    await disconnect();
    await answer(0);
    assert.ok((await pending()).length > 0);
    await listen(port);
    await parents[1](profile(1), 'DELETE');
    if (engine === 'chromium') await context.setOffline(false);
    await status.getByText('会话已失效，请返回家长私库。', { exact: true }).waitFor();
    assert.deepEqual(await pending(), []);
    assert.ok(requests.every(row => row.url.startsWith(base + '/') || row.url.startsWith(publicUrl)));
    const authorized = requests.filter(row => row.hasAuthorization);
    assert.ok(authorized.length && authorized.every(row => row.url.startsWith(base + '/api/')));
    assert.ok(requests.every(row => !new URL(row.url).searchParams.has('token')));
    assert.deepEqual(errors, []);
    const dates = [...new Set((await events()).map(row => row.shanghai_date))].sort();
    assert.deepEqual(dates, ['2026-12-05', '2026-12-06']);
    const evidence = {
      engine, origin: base, publicPlayableWithoutPrivateOrigin: true,
      disconnection: 'Private listener stopped while browser online, then full browser offline in Chromium',
      cachedPaths: cached, sameRoundQuestionConditionDeadline: true, noAnonymousAccess: true, noOfflineNewRound: true,
      offlineEventIds: offlineEvents.map(event => event.event_id), replayedDuplicateIds: [...replayed],
      timeoutInterruptionDelivered: true, hiddenRouteStaysHidden: true, dinoAnsweredOfflineAndNextBlocked: true,
      sudokuObservationResumedWithoutDuplicatePresentation: true,
      offlineReplayAcrossFiveGames: true, insectOfflineEvents: insectRows.length, dinoOfflineEvents: dinoRows.length,
      dates,
      deletedGrantAndQueueCleared: true, credentialsSameOriginOnly: true,
      expiredGrantDenied: true, revokedGrantAndQueueCleared: true, crossFamilyAttachAndQuery: 404,
      missingRequiredAssetWaitsForNetworkAndRecovers: true,
      offlineDiagnostics,
    };
    await writeFile(new URL(engine + '.json', directory), JSON.stringify(evidence, null, 2) + '\n');
    console.log('PASS ' + engine + ' · full disconnect, same round, queue dedupe, timeout, Dino, withdrawal and household isolation');
  } catch (error) {
    console.error(engine, await status.textContent().catch(() => ''), await notice.textContent().catch(() => ''), errors);
    throw error;
  } finally {
    await browser.close();
    await stop();
    store.db.close();
  }
}

for (const engine of process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'webkit']) {
  await verify(engine);
}
