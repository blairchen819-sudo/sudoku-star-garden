import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { privateApi } from '../private/client.js';
import { privateServer } from '../private/server.js';
import { openPostgresStore, openStore } from '../private/store.js';
import { solutions } from '../dist/dino.js';

const databaseUrl = process.env.PRIVATE_TEST_PG_URL;
const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const output = new URL(process.env.PRIVATE_AWAY_OUTPUT ?? '../output/evidence/expiry-retention/', import.meta.url);
await mkdir(output, { recursive: true });

async function verify(engine) {
  const date = Date.parse('2026-12-05T15:50:00Z');
  let dayOffset = 0;
  const started = Date.now();
  const clock = () => date + Date.now() - started + dayOffset;
  const store = databaseUrl ? await openPostgresStore({ databaseUrl, schema: 'family_private_browser', caFile: process.env.PRIVATE_TEST_PG_CA_FILE }, clock)
    : openStore(':memory:', clock);
  const { profile } = await store.createFamily('synthetic-home', 'test-fixture');
  const server = privateServer(store);
  async function listen(port) {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  }
  async function stop() {
    if (!server.listening) return;
    const done = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await done;
  }
  await listen(0);
  const { port } = server.address();
  const base = 'http://127.0.0.1:' + port;
  const api = privateApi({ base });
  const credentials = { username: 'synthetic-home', password: 'test-fixture' };
  const parent = privateApi({ base, token: (await api('/login', 'POST', credentials)).token });
  const path = '/profiles/' + profile;
  const browser = await playwright[engine].launch({ headless: true });
  const context = await browser.newContext();
  let page;
  async function newPage() {
    page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.clock.install({ time: date + Date.now() - started + dayOffset - 1000 });
  }
  await newPage();
  const status = () => page.locator('#private-status');
  const button = name => page.getByRole('button', { name, exact: true });
  const play = () => page.locator('#new-game-play');
  const open = route => page.locator('#lobby a[href="#' + route + '"]').click();
  const lobby = () => page.locator('#choose-lobby').click();
  const online = () => status().getByText('私库已连接 · 流水已同步', { exact: true }).waitFor();
  const offline = () => status().getByText(/私库离线/).waitFor();
  const pending = () => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('private-synthetic-v1:'))
    .map(k => JSON.parse(localStorage.getItem(k)).event).sort((a, b) => a.event_id.localeCompare(b.event_id)));
  const save = () => page.evaluate(() => JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'sudoku-star-garden-v6')));
  const dbRounds = () => store.sql.all('SELECT * FROM rounds WHERE profile_id = ?', profile);
  const query = () => parent(path + '/events?from=2026-12-05&to=2026-12-06&limit=200');
  const games = new Map();
  const start = () => page.locator('#new-game-options button').click();
  async function record(game, type, { presented = true } = {}) {
    await page.waitForFunction(({ game, type }) => {
      const save = JSON.parse(localStorage.getItem(syntheticGame.savePrefix + 'sudoku-star-garden-v6'));
      const round = save?.protection.rounds.findLast(row => row.game === game);
      return round && Object.keys(localStorage).some(key => {
        if (!key.startsWith('private-synthetic-v1:')) return false;
        const { event } = JSON.parse(localStorage.getItem(key));
        return event.round_id === 'ui-' + round.round_id.replaceAll(':', '-') && event.event_type === type;
      });
    }, { game, type });
    const row = (await save()).protection.rounds.findLast(row => row.game === game);
    const id = 'ui-' + row.round_id.replaceAll(':', '-');
    const proof = (await pending()).filter(event => event.round_id === id);
    assert.ok(proof.some(event => event.event_type === 'start'));
    assert.equal(proof.some(event => event.event_type === 'present'), presented);
    if (!games.has(game)) games.set(game, { id, proof });
  }
  try {
    await assert.rejects(parent(path + '/paired-device', 'POST', { device_secret: '0'.repeat(64) }), { status: 403 });
    await page.goto(base);
    await page.locator('[name=username]').fill(credentials.username);
    await page.locator('[name=password]').fill(credentials.password);
    await button('登录').click();
    await page.locator('#profile').getByText(/未同意/).waitFor();
    assert.ok(await button('授权此浏览器离家开局').isDisabled());
    await page.goto(base + '/play/');
    assert.equal(await page.locator('#private-shell').isHidden(), true);
    assert.deepEqual(await pending(), []);
    await page.goto(base);
    await page.locator('[name=username]').fill(credentials.username);
    await page.locator('[name=password]').fill(credentials.password);
    await button('登录').click();
    await button('同意采集').click();
    await button('授权此浏览器离家开局').click();
    await online();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const entry = new URL(await page.locator('#paired-entry').getAttribute('href'), base).href;
    const grant = await page.evaluate(() => JSON.parse(localStorage.getItem('synthetic-paired-device')));
    const gameApi = privateApi({ base, token: grant.token });
    assert.deepEqual(await parent(path + '/paired-device', 'POST', { device_secret: grant.token }), grant);
    assert.equal((await store.sql.get('SELECT COUNT(*) AS n FROM paired_devices')).n, 1);
    assert.deepEqual((await dbRounds()), []);
    await stop();
    await assert.rejects(fetch(base));
    // Browser can still use an independent public origin during the LAN outage.
    const publicUrl = 'https://nx-public.test/';
    await context.route(publicUrl + '**', route => {
      const filename = new URL(route.request().url()).pathname.slice(1) || 'index.html';
      return route.fulfill({ path: new URL('../dist/' + filename, import.meta.url).pathname });
    });
    const guest = await context.newPage();
    await guest.goto(publicUrl);
    await guest.locator('#lobby a[href="#sudoku"]').click();
    await guest.locator('#board .cell:not(.fixed)').first().waitFor();
    assert.ok(await guest.evaluate(() => !Object.keys(localStorage).some(key => /synthetic-paired|private-synthetic/.test(key))));
    await guest.close();
    await page.close();
    await newPage();
    await page.goto(entry);
    await offline();
    assert.equal(await page.evaluate(() => navigator.onLine), true);

    await open('sudoku');
    await page.locator('#board .cell:not(.fixed)').first().click();
    await page.locator('#keypad button').first().click();
    await record('sudoku', 'edit');
    await lobby();

    await open('dino');
    await page.locator('#dino-two').click();
    await page.locator('#dino-submit').waitFor();
    const run = (await save()).dino.run;
    const cards = run.questions[0].cards;
    const picks = [];
    for (const value of [...solutions(cards, run.count)][0].split('+').map(Number)) {
      const index = cards.findIndex((card, i) => card === value && !picks.includes(i));
      picks.push(index);
      await button(value + '，第 ' + (index + 1) + ' 张牌').click();
    }
    await page.locator('#dino-submit').click();
    await record('dino-ten', 'answer');
    await lobby();

    await open('egg-delivery');
    await page.locator('#egg-primary', { hasText: '今日挑战' }).click();
    await page.locator('#egg-primary', { hasText: '开始看路线' }).click();
    // The paired server clock runs in real time, so wait out the 6-second preview.
    await page.waitForFunction(() => document.querySelector('#egg-board')?.dataset.phase === 'walk', null, { timeout: 15000 });
    const route = (await save()).egg.daily.route;
    const miss = [route[0] + 1, route[0] - 1, route[0] + 5, route[0] - 5].find(cell => cell >= 0 && cell < 25 &&
      Math.abs(cell % 5 - route[0] % 5) + Math.abs(Math.floor(cell / 5) - Math.floor(route[0] / 5)) === 1 && cell !== route[1]);
    for (let step = 0; step < 3; step++) {
      await page.locator(`#egg-board .tile[data-cell="${step % 2 ? route[0] : miss}"]`).click();
    }
    // The daily challenge reports only its start and its settlement.
    await record('egg-delivery', 'end', { presented: false });
    await lobby();

    await open('insect-light');
    await button('今日挑战').click();
    if (await button('开始练习').isVisible()) {
      await button('开始练习').click();
      await play().locator('.insect-target[data-signal="go"][data-live]').waitFor();
      await play().locator('.insect-target').click();
      await button('练习等一等').click();
      await play().locator('.insect-target[data-signal="stop"][data-live]').waitFor();
      await button('回到今日挑战').click();
      await button('今日挑战').click();
    }
    await button('开始').click();
    await play().locator('.insect-target[data-signal="go"][data-live]').waitFor();
    await play().locator('.insect-target').click();
    await record('insect-light', 'answer');
    await lobby();

    await open('number-detective');
    await start();
    await play().locator('h3').waitFor();
    const detective = () => save().then(value => value.protection.rounds.findLast(row => row.game === 'number-detective'));
    const answer = async index => play().getByRole('button', { name: String((await detective()).plan.questions[index].answer), exact: true }).click();
    await answer(0);
    await record('number-detective', 'answer');
    await status().getByText(/\d+ 条事件待送/).waitFor();
    assert.deepEqual((await dbRounds()), []);
    const before = await pending();
    const snapshot = await detective();
    await page.screenshot({ path: new URL(engine + '-queued.png', output).pathname });
    if (engine === "chromium") await context.setOffline(true);
    await page.close();
    await newPage();
    await page.goto(entry + '#number-detective');
    await page.locator('#new-game-notice').getByText('已继续上一局。', { exact: true }).waitFor();
    assert.deepEqual(await detective().then(({ resume_owner, ...row }) => row), (({ resume_owner, ...row }) => row)(snapshot));
    assert.deepEqual(await pending(), before);
    await answer(1);
    await page.waitForFunction(id => Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:') &&
      JSON.parse(localStorage.getItem(key)).event.round_id === id &&
      JSON.parse(localStorage.getItem(key)).event.presentation_order === 2 &&
      JSON.parse(localStorage.getItem(key)).event.event_type === 'answer'), games.get('number-detective').id);
    const queued = await pending();
    await button('结束本局').click();
    await page.locator('#new-game-quota').getByText('请联网后开新局。').waitFor();
    assert.ok(await page.locator('#new-game-options button').isDisabled());

    if (databaseUrl) {
      await listen(port);
      await context.setOffline(false);
      await page.evaluate(() => dispatchEvent(new Event('online')));
      await online();
      assert.deepEqual(await pending(), []);
      const rows = (await query()).events;
      assert.equal((await dbRounds()).length, 5);
      for (const { id } of games.values()) assert.ok(rows.some(row => row.round_id === id));
      for (const event of queued) {
        const matching = rows.filter(row => row.event_id === event.event_id);
        assert.equal(matching.length, 1);
        assert.equal(matching[0].round_id, event.round_id);
        assert.equal(matching[0].seq, event.seq);
        assert.equal(matching[0].shanghai_date, '2026-12-05');
      }
      for (let index = 0; index < queued.length; index += 50) {
        const duplicates = (await gameApi('/game/events', 'POST', queued.slice(index, index + 50))).receipts;
        assert.ok(duplicates.every(row => row.duplicate));
      }
      const final = (await query()).events;
      assert.deepEqual(final, rows);
      const transport = await store.sql.get('SELECT ssl, version FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
      if (process.env.PRIVATE_TEST_PG_CA_FILE) assert.equal(transport.ssl, true);
      await writeFile(new URL('postgres-' + engine + '.json', output), JSON.stringify({
        engine, database: 'local synthetic PostgreSQL', databaseTls: transport.ssl ? transport.version : null, parentLogin: true, consent: true, paired: true,
        privateListenerStopped: true, publicGameOfflineFromPrivateServer: true,
        reconnectedAndDrained: true, checkedIdempotentEvents: queued.length, games: [...games.keys()],
      }, null, 2) + '\n');
      console.log('PASS PostgreSQL ' + engine);
      return;
    }

    let loseRound = true;
    let lostRoundId;
    const redeem = store.redeemAway;
    store.redeemAway = (...args) => {
      const receipt = redeem(...args);
      if (loseRound) {
        lostRoundId = receipt.round_id;
        throw new Error('synthetic lost round receipt after commit');
      }
      return receipt;
    };
    let lose = true;
    const duplicateIds = new Set();
    const submit = store.submit;
    store.submit = (...args) => {
      const rows = submit(...args);
      if (lose) throw new Error('synthetic lost receipt after commit');
      for (const row of rows) if (row.duplicate) duplicateIds.add(row.event_id);
      return rows;
    };
    await listen(port);
    if (engine === "chromium") await context.setOffline(false);
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await status().getByText(/同步失败/).waitFor();
    assert.ok(lostRoundId);
    assert.equal((await dbRounds()).filter(row => row.round_id === lostRoundId).length, 1);
    loseRound = false;
    await page.evaluate(() => dispatchEvent(new Event('online')));
    for (let attempt = 0; attempt < 70 && !(await query()).events.length; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok((await query()).events.length > 0);
    assert.ok((await pending()).length >= queued.length);
    lose = false;
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await online();
    const rows = (await query()).events;
    assert.equal((await dbRounds()).length, 5);
    assert.ok(duplicateIds.size);
    for (const event of queued) {
      const matching = rows.filter(row => row.event_id === event.event_id);
      assert.equal(matching.length, 1);
      assert.equal(matching[0].round_id, event.round_id);
      assert.equal(matching[0].seq, event.seq);
      assert.equal(matching[0].gap_before, 0);
      assert.equal(matching[0].shanghai_date, '2026-12-05');
    }

    const slots = await gameApi('/game/away-slots', 'POST');
    const next = slots.find(slot => slot.day === '2026-12-06' && slot.game === 'sudoku');
    assert.ok(next);
    const fakeTicket = { slot_id: next.slot_id, round_id: 'ui-too-early', started_at: new Date(date).toISOString() };
    await assert.rejects(gameApi('/game/away-rounds', 'POST', fakeTicket), { status: 409 });
    await lobby();
    await stop();
    dayOffset = 15 * 60_000;
    await page.clock.fastForward(dayOffset);
    await offline();
    await open('number-detective');
    await start();
    await play().locator('h3').waitFor();
    await page.clock.fastForward(60_000);
    dayOffset += 60_000;
    await answer(0);
    await record('number-detective', 'answer');
    const late = (await pending()).find(event => event.event_type === 'answer');
    assert.ok(late);
    assert.equal(late.occurred_at_utc.slice(11, 13), '16');
    const lateTicket = await page.evaluate(id => JSON.parse(localStorage.getItem(
      Object.keys(localStorage).find(key => key.endsWith(':ticket:' + id)))), late.round_id);
    const day = 86400000;
    // Reproduce legacy entries whose queue TTL was based on the answer time.
    await page.evaluate(({ id, day }) => {
      for (const key of Object.keys(localStorage).filter(key => key.startsWith("private-synthetic-v1:"))) {
        const entry = JSON.parse(localStorage.getItem(key));
        if (entry.event.round_id !== id) continue;
        delete entry.keepUntil;
        entry.expires = Date.parse(entry.event.occurred_at_utc) + 7 * day;
        localStorage.setItem(key, JSON.stringify(entry));
      }
    }, { id: late.round_id, day });
    await lobby();
    dayOffset += day;
    await page.clock.fastForward(day);
    await open("number-detective");
    await start();
    await play().locator("h3").waitFor();
    await answer(0);
    await record("number-detective", "answer");
    const newRoundId = "ui-" + (await detective()).round_id.replaceAll(":", "-");
    assert.notEqual(newRoundId, late.round_id);
    const valid = (await pending()).filter(event => event.round_id === newRoundId);
    assert.ok(valid.some(event => event.event_type === "answer"));
    await lobby();
    const cutoff = Date.parse(lateTicket.started_at) + 7 * day;
    let oldRedeemError;
    const redeemWithLostReceipt = store.redeemAway;
    store.redeemAway = (session, ticket) => {
      try { return redeemWithLostReceipt(session, ticket); }
      catch (error) {
        if (ticket.round_id === late.round_id) oldRedeemError = error.message;
        throw error;
      }
    };
    dayOffset = cutoff + 30_000 - date - (Date.now() - started);
    // Chromium proves legacy local expiry. WebKit leaves the client clock
    // inside the window so it must handle the server-confirmed 409.
    await page.clock.setSystemTime(cutoff + (engine === "chromium" ? 30_000 : -60_000));
    await listen(port);
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await status().getByText(/流水已同步.*1 局离家待送已过期，已丢弃/).waitFor();
    assert.equal(oldRedeemError, engine === 'webkit' ? 'away_window_expired' : undefined);
    assert.deepEqual(await pending(), []);
    assert.ok(!(await dbRounds()).some(row => row.round_id === late.round_id));
    assert.equal((await dbRounds()).filter(row => row.round_id === newRoundId).length, 1);
    assert.equal(await page.evaluate(id => {
      const key = Object.keys(localStorage).find(name => name.includes(':synthetic-rounds:'));
      const [localId] = JSON.parse(localStorage.getItem(key)).find(([, state]) => state.round.round_id === id);
      return syntheticGame.canResume(localId);
    }, late.round_id), false);
    assert.ok(await page.evaluate(id => Object.keys(localStorage).every(key => !key.endsWith(":ticket:" + id)), late.round_id));
    const savedEvents = store.db.prepare("SELECT event_id, seq FROM events WHERE profile_id = ? AND round_id = ?").all(profile, newRoundId);
    for (const event of valid) assert.equal(savedEvents.filter(row => row.event_id === event.event_id && row.seq === event.seq).length, 1);

    const relogged = privateApi({ base, token: (await api("/login", "POST", credentials)).token });
    await relogged(path + "/consent", "PUT", { enabled: false });
    await assert.rejects(gameApi("/game/away-rounds", "POST", lateTicket), { status: 403 });
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await status().getByText(/会话已失效/).waitFor();
    assert.deepEqual(await pending(), []);
    await relogged(path + "/consent", "PUT", { enabled: true });
    const replacement = await relogged(path + "/paired-device", "POST", { device_secret: "a".repeat(64) });
    const paired = privateApi({ base, token: replacement.token });
    const spare = await relogged(path + '/paired-device', 'POST', { device_secret: 'c'.repeat(64) });
    await relogged(path + '/paired-device/' + spare.queue_scope, 'DELETE');
    await assert.rejects(privateApi({ base, token: spare.token })('/game/check', 'POST'), { status: 401 });
    await assert.rejects(relogged(path + '/paired-device', 'POST', { device_secret: spare.token }),
      { status: 409, message: 'device_revoked' });
    assert.equal((await paired('/game/check', 'POST')).authorized, true);
    dayOffset = 100 * 86400000;
    await assert.rejects(paired('/game/away-rounds', 'POST', fakeTicket), { status: 401 });
    const newParent = privateApi({ base, token: (await api('/login', 'POST', credentials)).token });
    const current = await newParent(path + '/paired-device', 'POST', { device_secret: 'b'.repeat(64) });
    await newParent(path, 'DELETE');
    await assert.rejects(privateApi({ base, token: current.token })('/game/away-rounds', 'POST', fakeTicket), { status: 401 });
    await writeFile(new URL(engine + '.json', output), JSON.stringify({
      engine, outageEvidence: engine === "chromium" ? "stopped listener and browser offline" : "stopped listener only", zeroConsent: true, anonymousPublicIsolated: true, privateListenerStopped: true,
      allFiveStartedWithoutServerRounds: true, matchedEvents: rows.length, duplicateIds: [...duplicateIds],
      sameSaveAfterNewTabAndFullOffline: true, secondDetectiveAnswerQueued: true,
      sameDayLimitReached: true, openedOnNextShanghaiDayOffline: true, lostRoundId, wrongDayRejected: true, repeatedBindingSameGrant: true,
      mixedExpiry: { source: engine === "chromium" ? "legacy local deadline" : "server 409",
        expiredRound: late.round_id, validRound: newRoundId, validEvents: valid.length },
      revoked: 403, deleted: 401, expired: 401, deviceRotation: { revokedDevice: 401, reuse: 409, otherDevice: 200 },
      games: Object.fromEntries(games),
    }, null, 2) + '\n');
    console.log('PASS ' + engine);
  } catch (error) {
    console.error(engine, await status().textContent().catch(() => ''), await page.locator('#new-game-notice').textContent().catch(() => ''));
    throw error;
  } finally {
    await browser.close();
    await stop();
    await store.close();
  }
}
for (const engine of process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'webkit']) await verify(engine);
