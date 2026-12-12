import assert from 'node:assert/strict';
import { once } from 'node:events';
import { privateApi } from '../private/client.js';
import { shanghaiDate } from '../private/events.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { privateServer } from '../private/server.js';
import { openStore } from '../private/store.js';

const { chromium } = await import(process.env.PRIVATE_PLAYWRIGHT_MODULE ?? 'playwright');
const store = openStore(':memory:');
seedSynthetic(store);
const server = privateServer(store);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  const anonymous = privateApi({ base });
  const parent = privateApi({ base, token: (await anonymous('/login', 'POST', roles[0])).token });
  const [{ id }] = await parent('/profiles');
  const path = '/profiles/' + id;
  await parent(path + '/consent', 'PUT', { enabled: true });
  const grant = await parent(path + '/game-session', 'POST');
  const game = privateApi({ base, token: grant.token });
  const round = await game('/game/rounds', 'POST', { round_id: 'browser-round', game: 'sudoku', mode: 'play' });
  browser = await chromium.launch({ headless: true, executablePath: process.env.PRIVATE_CHROMIUM });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(base);
  assert.match(await page.title(), /本机合成/);
  await page.evaluate(async ({ grant, round }) => {
    const { createGameQueue, privateApi } = await import('/private-client.js');
    window.queue = createGameQueue({
      request: privateApi({ token: grant.token }), storage: localStorage, scope: grant.queue_scope, expiresAt: grant.expires_at,
    });
    window.makeEvent = seq => ({
      round_id: round.round_id, event_id: 'browser-event-' + seq, seq, phase: 'formal', category: 'play',
      bank_version: 'browser-fixture', schema_version: 1, event_type: 'answer', outcome: 'correct',
    });
  }, { grant, round });
  await context.setOffline(true);
  await page.evaluate(round => {
    window.queue.enqueue(window.makeEvent(2), round);
    window.queue.enqueue(window.makeEvent(1), round);
  }, round);
  assert.equal(await page.evaluate(() => window.queue.flush().then(() => false, () => true)), true);
  assert.equal(await page.evaluate(() => window.queue.pending()), 2);
  await context.setOffline(false);
  await page.reload();
  const result = await page.evaluate(async grant => {
    const { createGameQueue, privateApi } = await import('/private-client.js');
    window.queue = createGameQueue({
      request: privateApi({ token: grant.token }), storage: localStorage, scope: grant.queue_scope, expiresAt: grant.expires_at,
    });
    return { pending: window.queue.pending(), replay: await window.queue.flush(), remaining: window.queue.pending() };
  }, grant);
  assert.deepEqual(result, { pending: 2, replay: { sent: 2, revoked: false }, remaining: 0 });
  await page.evaluate(round => {
    window.queue.enqueue({ round_id: round.round_id, event_id: 'browser-event-3', seq: 3, phase: 'formal',
      category: 'play', bank_version: 'browser-fixture', schema_version: 1, event_type: 'answer' }, round);
  }, round);
  await parent(path + '/consent', 'PUT', { enabled: false });
  assert.deepEqual(await page.evaluate(() => window.queue.flush()), { sent: 0, revoked: true });
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  const date = shanghaiDate(new Date().toISOString());
  const query = '?from=' + date + '&to=' + date + '&bank_version=browser-fixture';
  const rows = (await parent(path + '/events' + query)).events;
  assert.deepEqual(rows.map(event => event.seq), [1, 2]);
  await parent(path, 'DELETE');
  await assert.rejects(parent(path + '/events' + query), { status: 404 });
  console.log('PASS headless Chromium: same-origin module, offline and reload, ordered replay 1/2, revoked queue discarded, profile deletion.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  store.db.close();
}
