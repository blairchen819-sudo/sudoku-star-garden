import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { once } from 'node:events';
import { createGameQueue, privateApi } from '../private/client.js';
import { dayMs } from '../private/events.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { privateServer } from '../private/server.js';
import { openPostgresStore, openStore } from '../private/store.js';
import { migratePostgres } from '../private/postgres-migrate.js';

const databaseUrl = process.env.PRIVATE_TEST_PG_URL;
let fixtureNumber = 0;

async function fixture(t) {
  const directory = databaseUrl ? null : mkdtempSync(join(tmpdir(), 'private-synthetic-'));
  const config = databaseUrl && { databaseUrl, caFile: process.env.PRIVATE_TEST_PG_CA_FILE, schema: 'family_private_contract_' + ++fixtureNumber };
  const file = directory && join(directory, 'test.sqlite');
  if (config) await migratePostgres({
    appRole: process.env.PRIVATE_TEST_PG_APP_ROLE,
    migrationUrl: process.env.PRIVATE_TEST_PG_OWNER_URL,
    caFile: process.env.PRIVATE_TEST_PG_CA_FILE,
    schema: config.schema,
  });
  let now = Date.parse('2026-12-05T15:59:00.000Z');
  const reopen = () => config ? openPostgresStore(config, () => now) : openStore(file, () => now);
  const store = await reopen();
  await seedSynthetic(store, now);
  const server = privateServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await store.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const client = token => privateApi({ base, token });
  const anonymous = client();
  const parents = await Promise.all(roles.map(async role => client((await anonymous('/login', 'POST', role)).token)));
  const profiles = await Promise.all(parents.map(async parent => (await parent('/profiles'))[0]));
  return { client, anonymous, parents, profiles, store, reopen, base, advance: ms => { now += ms; }, clock: () => now };
}

const denied = (action, status, message) => assert.rejects(action, { status, message });
const route = profile => '/profiles/' + profile.id;
const range = '?from=2026-12-03&to=2026-12-06';
const roundInput = { round_id: 'local-round', game: 'sudoku', mode: 'play', duration_ms: 180000 };
function event(seq, overrides = {}) {
  return { round_id: roundInput.round_id, event_id: 'synthetic-event-' + seq, seq, phase: 'practice', category: 'play',
    bank_version: 'fixture-live', schema_version: 1, event_type: 'answer', outcome: 'correct', ...overrides };
}
async function grant(parent, path, client) {
  await parent(path + '/consent', 'PUT', { enabled: true });
  const credentials = await parent(path + '/game-session', 'POST');
  return { ...credentials, request: client(credentials.token) };
}

test('default off, role separation, family isolation and loopback host/origin', async t => {
  const { parents: [alpha, beta], profiles: [a, b], client, anonymous, base } = await fixture(t);
  assert.equal(a.consent, 0);
  assert.equal(b.consent, 0);
  await denied(anonymous('/login', 'POST', { ...roles[0], password: 'invalid' }), 401, 'invalid_credentials');
  await denied(anonymous(route(a) + '/events' + range), 401, 'unauthenticated');
  await denied(anonymous('/game/events', 'POST', [event(1)]), 401, 'unauthenticated');
  await denied(alpha(route(a) + '/game-session', 'POST'), 403, 'consent_required');
  await denied(alpha('/game/events', 'POST', [event(1)]), 403, 'wrong_role');
  await denied(alpha(route(b) + '/events' + range), 404, 'profile_not_found');
  await denied(beta(route(a) + '/export' + range), 404, 'profile_not_found');
  await denied(alpha(route(b) + '/consent', 'PUT', { enabled: true }), 404, 'profile_not_found');
  await denied(alpha(route(b), 'DELETE'), 404, 'profile_not_found');
  const { request: game } = await grant(alpha, route(a), client);
  for (const suffix of ['/events', '/export']) {
    await denied(game(route(a) + suffix + range), 403, 'wrong_role');
  }
  await denied(game(route(a), 'DELETE'), 403, 'wrong_role');
  await denied(game(route(a) + '/consent', 'PUT', { enabled: false }), 403, 'wrong_role');
  const publicOrigin = await fetch(base + '/', { headers: { Origin: 'https://example.invalid' } });
  assert.equal(publicOrigin.status, 403);
  assert.match(await (await fetch(base + '/')).text(), /本机合成/);
});

test('two-day timeline, filter combinations, page boundaries and opportunity denominators', async t => {
  const { parents: [alpha, beta], profiles: [a, b] } = await fixture(t);
  const result = await alpha(route(a) + '/events' + range);
  assert.equal(result.events.length, 32);
  assert.equal(new Set(result.events.map(row => row.game)).size, 5);
  assert.deepEqual([...new Set(result.events.map(row => row.shanghai_date))], ['2026-12-03', '2026-12-04']);
  assert.deepEqual(result.events.slice(0, 3).map(row => row.seq), [1, 2, 4]);
  assert.equal(result.events[2].gap_before, 1);
  assert.equal(result.events[2].occurred_at_utc, null);
  assert.equal(result.events[2].time_source, 'missing');
  assert.equal(result.events[2].outcome, 'interrupted');
  assert.equal((await beta(route(b) + '/events' + range)).events.every(row => row.profile_id === b.id), true);
  const filters = range + '&game=insect-light&mode=observation&category=observation&bank_version=fixture-v2&condition=condition-2&schema_version=2';
  const first = await alpha(route(a) + '/events' + filters + '&limit=2');
  assert.equal(first.events.length, 2);
  assert.equal(first.next_offset, 2);
  assert.equal(first.groups[0].go_opportunities, 1);
  assert.equal(first.groups[0].misses, 1);
  assert.equal(first.groups[0].interrupted, 1);
  const last = await alpha(route(a) + '/export' + filters + '&limit=2&offset=2');
  assert.equal(last.events.length, 1);
  assert.equal(last.next_offset, null);
  assert.deepEqual(first.groups, last.groups);
  const other = await alpha(route(a) + '/events' + range + '&game=insect-light&condition=condition-1');
  assert.equal(other.groups[0].no_go_opportunities, 1);
  assert.equal(other.groups[0].false_alarms, 1);
  const reward = await alpha(route(a) + '/events' + range + '&category=reward');
  assert.deepEqual(reward.events.map(row => row.mode), ['play']);
  const instruction = await alpha(route(a) + '/events' + range + '&category=instruction');
  assert.deepEqual(instruction.events.map(row => row.mode), ['teaching']);
  await denied(alpha(route(a) + '/events?from=2026-01-01&to=2026-12-06'), 400, 'invalid_range_or_page');
  await denied(alpha(route(a) + '/events' + range + '&family_id=someone'), 400, 'invalid_field');
});

test('atomic start, refresh, multi-tab quota, Shanghai midnight and idempotent ordered replay', async t => {
  const { parents: [alpha], profiles: [a], client, advance, clock } = await fixture(t);
  const { request: game } = await grant(alpha, route(a), client);
  const start = id => game('/game/rounds', 'POST', { ...roundInput, round_id: id });
  const starts = await Promise.all([start('local-round'), start('local-round')]);
  assert.equal(starts.filter(row => row.resumed).length, 1);
  assert.equal(starts[0].deadline_utc, starts[1].deadline_utc);
  assert.equal(starts[0].remaining.total, 2);
  const otherGrant = await alpha(route(a) + '/game-session', 'POST');
  const otherGame = client(otherGrant.token);
  await denied(otherGame('/game/events', 'POST', [event(1)]), 404, 'round_not_found');
  const valid = await Promise.allSettled([start('second'), start('third'), start('fourth')]);
  assert.deepEqual(valid.map(row => row.status).sort(), ['fulfilled', 'fulfilled', 'rejected']);
  assert.equal(valid.find(row => row.status === 'rejected').reason.message, 'daily_limit');
  const playAt = new Date(clock()).toISOString();
  const first = event(1, { occurred_at_utc: playAt });
  const replays = await Promise.all([game('/game/events', 'POST', [first]), game('/game/events', 'POST', [first])]);
  assert.equal(replays.filter(row => row.receipts[0].duplicate).length, 1);
  const conflict = event(1, { outcome: 'incorrect' });
  await denied(game('/game/events', 'POST', [event(2), conflict]), 409, 'event_conflict');
  await denied(game('/game/events', 'POST', [event(1, { event_id: 'another' })]), 409, 'sequence_conflict');
  await denied(game('/game/events', 'POST', [event(2, { details: { device_fingerprint: 'forbidden' } })]), 400, 'invalid_field');
  advance(120000);
  const endTime = new Date(clock()).toISOString();
  await game('/game/events', 'POST', [event(4, { event_type: 'end', end_reason: 'manual', occurred_at_utc: endTime })]);
  assert.equal((await start('local-round')).start_shanghai_date, '2026-12-05');
  assert.equal((await start('new-day')).start_shanghai_date, '2026-12-06');
  advance(120000);
  await denied(game('/game/events', 'POST', [event(5)]), 409, 'round_expired');
  const timeline = await alpha(route(a) + '/events' + range + '&bank_version=fixture-live');
  assert.deepEqual(timeline.events.map(row => [row.seq, row.gap_before, row.shanghai_date]), [
    [1, 0, '2026-12-05'], [4, 2, '2026-12-06'],
  ]);
});

function memoryStorage() {
  const items = new Map();
  return {
    get length() { return items.size; },
    key: index => [...items.keys()][index],
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: key => items.delete(key),
  };
}

test('away expiry uses the original start, includes the exact deadline and preserves later events on retry', async () => {
  const started = Date.parse('2026-12-05T15:00:00Z');
  const deadline = started + 7 * dayMs;
  let now = started + 60_000;
  const storage = memoryStorage();
  const scope = 'a'.repeat(64);
  const deadlines = new Map([['legacy', deadline]]);
  const discarded = [];
  const sent = [];
  let lose = true;
  const queue = createGameQueue({ storage, scope, expiresAt: new Date(started + 90 * dayMs).toISOString(),
    clock: () => now, roundKeepUntil: id => deadlines.get(id), onExpiredRound: id => discarded.push(id),
    async request(path, _, batch) {
      if (path !== '/game/events') return;
      sent.push(batch.map(event => event.round_id));
      if (lose) throw new TypeError('receipt_lost');
      return { receipts: batch };
    },
  });
  function enqueue(id, keepUntil) {
    const payload = event(1, { round_id: id, event_id: id });
    queue.enqueue(payload, { ...roundInput, round_id: id }, { keepUntil });
  }
  enqueue('current', deadline);
  enqueue('legacy');
  assert.equal(JSON.parse(storage.getItem(storage.key(0))).expires, deadline);
  now += dayMs;
  enqueue('new', deadline + dayMs);
  now = deadline;
  await assert.rejects(queue.flush(), /receipt_lost/);
  assert.deepEqual(sent, [['current', 'legacy', 'new']]);
  assert.equal(queue.pending(), 3);
  assert.deepEqual(discarded, []);
  now++;
  lose = false;
  assert.deepEqual(await queue.flush(), { sent: 1, revoked: false });
  assert.deepEqual(sent.at(-1), ['new']);
  assert.deepEqual(discarded, ['current', 'legacy']);
  assert.equal(queue.pending(), 0);
});

test('offline recovery, lost receipt, consent revocation, profile deletion and restart', async t => {
  const { parents: [alpha, beta], profiles: [a, b], client, store, reopen, clock } = await fixture(t);
  const path = route(a);
  const { request, queue_scope: scope, expires_at: expiresAt } = await grant(alpha, path, client);
  const round = await request('/game/rounds', 'POST', roundInput);
  const storage = memoryStorage();
  let offline = true;
  let loseReceipt = true;
  const seen = [];
  const transport = async (path, method, body) => {
    if (offline) throw new TypeError('offline');
    const response = await request(path, method, body);
    if (path === '/game/events') {
      seen.push(body.map(row => row.seq));
      if (loseReceipt) throw new TypeError('receipt_lost');
    }
    return response;
  };
  const options = { request: transport, storage, scope, expiresAt, clock };
  const firstPage = createGameQueue(options);
  firstPage.enqueue(event(2), round);
  firstPage.enqueue(event(1), round);
  await assert.rejects(firstPage.flush(), /offline/);
  const refreshed = createGameQueue(options);
  offline = false;
  await assert.rejects(refreshed.flush(), /receipt_lost/);
  assert.equal(refreshed.pending(), 2);
  loseReceipt = false;
  assert.deepEqual(await refreshed.flush(), { sent: 2, revoked: false });
  assert.deepEqual(seen, [[1, 2], [1, 2]]);
  assert.equal(refreshed.pending(), 0);
  const count = async () => (await alpha(path + '/events' + range + '&bank_version=fixture-live')).events.length;
  assert.equal(await count(), 2);
  refreshed.enqueue(event(3), round);
  await alpha(path + '/consent', 'PUT', { enabled: false });
  await denied(request('/game/events', 'POST', [event(3)]), 403, 'consent_revoked');
  const newGrant = await grant(alpha, path, client);
  await denied(newGrant.request('/game/rounds', 'POST', roundInput), 403, 'round_revoked');
  assert.deepEqual(await refreshed.flush(), { sent: 0, revoked: true });
  assert.equal(storage.length, 0);
  assert.equal(await count(), 2);
  const deletionQueue = createGameQueue({ request: newGrant.request, expiresAt: newGrant.expires_at,
    scope: newGrant.queue_scope, storage, clock });
  const deletionRound = await newGrant.request('/game/rounds', 'POST', { ...roundInput, round_id: 'deleted-round' });
  deletionQueue.enqueue(event(1, { round_id: 'deleted-round' }), deletionRound);
  await alpha(path, 'DELETE');
  assert.deepEqual(await deletionQueue.flush(), { sent: 0, revoked: true });
  await denied(alpha(path + '/events' + range), 404, 'profile_not_found');
  await denied(alpha(path + '/export' + range), 404, 'profile_not_found');
  assert.equal((await store.sql.get('SELECT COUNT(*) AS n FROM events WHERE profile_id = ?', a.id)).n, 0);
  assert.equal((await beta(route(b) + '/events' + range)).events.length, 32);
  const reopened = await reopen();
  try {
    await seedSynthetic(reopened, clock());
    assert.equal((await reopened.sql.get('SELECT COUNT(*) AS n FROM profiles WHERE id = ?', a.id)).n, 0);
    assert.equal((await reopened.sql.get('SELECT COUNT(*) AS n FROM events')).n, 32);
  } finally {
    await reopened.close();
  }
});

test('retention removes expired grants and fixture rounds', async t => {
  const { parents: [alpha], profiles: [a], store, advance, client } = await fixture(t);
  const { request } = await grant(alpha, route(a), client);
  advance(15 * dayMs);
  await denied(request('/game/check', 'POST'), 401, 'unauthenticated');
  assert.equal((await store.sql.get('SELECT COUNT(*) AS n FROM sessions')).n, 0);
  assert.equal((await store.sql.get('SELECT COUNT(*) AS n FROM events')).n, 0);
});
