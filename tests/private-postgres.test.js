import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { privateApi } from '../private/client.js';
import { dayMs, games, shanghaiDate } from '../private/events.js';
import { postgresConnection } from '../private/postgres-connection.js';
import { migratePostgres } from '../private/postgres-migrate.js';
import { roles } from '../private/seed.js';
import { privateServer } from '../private/server.js';
import { openPostgresStore } from '../private/store.js';

const databaseUrl = process.env.PRIVATE_TEST_PG_URL;
const migrationUrl = process.env.PRIVATE_TEST_PG_OWNER_URL;
const appRole = process.env.PRIVATE_TEST_PG_APP_ROLE;
const caFile = process.env.PRIVATE_TEST_PG_CA_FILE;
const adminUrl = process.env.PRIVATE_TEST_PG_ADMIN_URL;
const skip = !databaseUrl && 'run npm run private:test:postgres for a disposable local cluster';
const startTime = Date.parse('2026-12-05T15:58:00.000Z');
const parentPath = profile => '/profiles/' + profile;
const timeline = '?from=2026-12-05&to=2026-12-06';
const migrate = schema => migratePostgres({ migrationUrl, appRole, schema, caFile });
const secret = value => value.repeat(64);
const event = (round_id, event_id, seq, occurred_at_utc, extra = {}) => ({
  round_id, event_id, seq, occurred_at_utc, phase: 'practice', category: 'play',
  bank_version: 'pg-synthetic', schema_version: 1, event_type: 'answer', outcome: 'correct', ...extra,
});

async function listen(t, store) {
  const server = privateServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  return token => privateApi({ base, token });
}

test('PostgreSQL migration is repeatable and API roles have no private schema access', { skip }, async () => {
  const { default: pg } = await import('pg');
  const schema = 'family_private_acl';
  await assert.rejects(migrate('public'), /dedicated private/);
  await assert.rejects(migratePostgres({ migrationUrl, appRole: 'anon', schema, caFile }), /dedicated server-only role/);
  await migrate(schema);
  const config = { databaseUrl, schema, caFile };
  await assert.rejects(openPostgresStore({ databaseUrl: migrationUrl, schema, caFile }), /dedicated restricted/);
  const store = await openPostgresStore(config);
  try {
    const first = await store.createFamily(roles[0].username, roles[0].password);
    await migrate(schema);
    assert.equal((await store.sql.get('SELECT id FROM profiles')).id, first.profile);
    await assert.rejects(store.sql.exec('CREATE TABLE ' + schema + '.disallowed (id integer)'), { code: '42501' });
    await assert.rejects(store.sql.exec('DELETE FROM families'), { code: '42501' });
  } finally { await store.close(); }

  const owner = new pg.Client(postgresConnection(adminUrl, 'test admin', { caFile }));

  await owner.connect();
  try {
    const { rows } = await owner.query('SELECT version FROM ' + schema + '.schema_migrations ORDER BY version');
    assert.deepEqual(rows, [{ version: '001-initial.sql' }, { version: '002-play-state.sql' },
      { version: '003-parent-controls.sql' }]);
    const { rows: [tls] } = await owner.query('SELECT ssl, version FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
    assert.equal(tls.ssl, true);
    assert.match(tls.version, /^TLSv1\.[23]$/);
    for (const role of ['anon', 'authenticated', 'authenticator', 'service_role']) {
      await owner.query('SET ROLE ' + role);
      const { rows: [rights] } = await owner.query('SELECT has_schema_privilege($1, $2) AS usage', [schema, 'USAGE']);
      assert.equal(rights.usage, false);
      await assert.rejects(owner.query('SELECT * FROM ' + schema + '.families'), { code: '42501' });
      await assert.rejects(owner.query('INSERT INTO ' + schema + ".families VALUES ('x', 'x', 'x', 'x')"), { code: '42501' });
      await owner.query('RESET ROLE');
    }
  } finally { await owner.end(); }
});

test('paired devices return original IDs for all five games on two Shanghai days', { skip }, async t => {
  const schema = 'family_private_pairing';
  await migrate(schema);
  let now = startTime;
  const store = await openPostgresStore({ databaseUrl, schema, caFile }, () => now);
  t.after(() => store.close());
  const [alpha, beta] = await Promise.all(roles.map(role => store.createFamily(role.username, role.password)));
  const client = await listen(t, store);
  const anonymous = client();
  const [parentA, parentB] = await Promise.all(roles.map(async role => client((await anonymous('/login', 'POST', role)).token)));
  const a = parentPath(alpha.profile);
  const b = parentPath(beta.profile);
  assert.deepEqual(await parentA('/profiles'), [{ id: alpha.profile, consent: 0 }]);
  assert.deepEqual(await parentB('/profiles'), [{ id: beta.profile, consent: 0 }]);
  const grantA = async profile => parentA(profile + '/paired-device', 'POST', { device_secret: secret('a') });
  await assert.rejects(grantA(a), { message: 'consent_required' });
  await assert.rejects(grantA(b), { message: 'profile_not_found' });
  await parentA(a + '/consent', 'PUT', { enabled: true });
  await parentB(b + '/consent', 'PUT', { enabled: true });
  const grant = await grantA(a);
  assert.deepEqual(await grantA(a), grant);
  const gameA = client(grant.token);
  const gameB = client((await parentB(b + '/paired-device', 'POST', { device_secret: secret('b') })).token);
  const slots = await gameA('/game/away-slots', 'POST');
  const expected = [];
  for (const date of ['2026-12-05', '2026-12-06']) {
    const at = new Date(now).toISOString();
    assert.equal(shanghaiDate(at), date);
    for (const game of games) {
      const slot_id = slots.find(slot => slot.day === date && slot.game === game).slot_id;
      const round_id = `ui-${date}-${game}`;
      const ticket = { slot_id, round_id, started_at: at, duration_ms: 180000 };
      const row = event(round_id, `event-${date}-${game}`, 1, at);
      await assert.rejects(gameB('/game/away-rounds', 'POST', ticket), { message: 'away_slot_unknown' });
      await assert.rejects(gameB('/game/events', 'POST', [row]), { message: 'round_not_found' });
      const receipts = await Promise.all([gameA('/game/away-rounds', 'POST', ticket), gameA('/game/away-rounds', 'POST', ticket)]);
      assert.deepEqual(receipts, [{ round_id }, { round_id }]);
      const results = await Promise.all([gameA('/game/events', 'POST', [row]), gameA('/game/events', 'POST', [row])]);
      assert.deepEqual(results.map(result => result.receipts[0].duplicate).sort(), [false, true]);
      await assert.rejects(gameA('/game/events', 'POST', [{ ...row, event_id: row.event_id + '-conflict' }]), { message: 'sequence_conflict' });
      expected.push([date, game, round_id, row.event_id]);
    }
    now += 3 * 60_000;
  }
  const exported = await parentA(a + '/export' + timeline);
  assert.deepEqual(exported.events.map(r => [r.shanghai_date, r.game, r.round_id, r.event_id]).sort(), expected.sort());
  assert.deepEqual((await parentB(b + '/export' + timeline)).events, []);
  await assert.rejects(gameB(a + '/export' + timeline), { message: 'wrong_role' });
  now = startTime + 7 * dayMs + 1;
  await assert.rejects(gameA('/game/away-rounds', 'POST', {
    slot_id: slots.find(slot => slot.day === '2026-12-05').slot_id, round_id: 'ui-expired',
    started_at: new Date(startTime).toISOString(),
  }), { message: 'away_window_expired' });
  now = startTime + 90 * dayMs;
  await assert.rejects(gameA('/game/check', 'POST'), { status: 401 });
});

test('independent pools serialize quotas and rollback event batches', { skip }, async t => {
  const schema = 'family_private_concurrency';
  await migrate(schema);
  const config = { databaseUrl, schema, caFile };
  const [left, right] = await Promise.all([openPostgresStore(config, () => startTime), openPostgresStore(config, () => startTime)]);
  t.after(() => Promise.all([left.close(), right.close()]));
  const a = await listen(t, left);
  const b = await listen(t, right);
  const { profile } = await left.createFamily(roles[0].username, roles[0].password);
  const parent = a((await a()('/login', 'POST', roles[0])).token);
  const path = parentPath(profile);
  await parent(path + '/consent', 'PUT', { enabled: true });
  await parent(path + '/limits/sudoku', 'PUT', { daily_limit: 1, observation_limit: 1, paused: false });
  const { token } = await parent(path + '/game-session', 'POST');
  const start = (client, round_id) => client(token)('/game/rounds', 'POST', { round_id, game: 'sudoku', mode: 'play' });
  const results = await Promise.allSettled([start(a, 'left'), start(b, 'right')]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.message, 'daily_limit');
  const { round_id, ended } = results.find(result => result.status === 'fulfilled').value;
  assert.equal(ended, 0);
  const row = event(round_id, 'first', 1, new Date(startTime).toISOString());
  await assert.rejects(a(token)('/game/events', 'POST', [row, { ...row, event_id: 'conflict' }]), { message: 'sequence_conflict' });
  assert.deepEqual((await parent(path + '/events' + timeline)).events, []);
  assert.equal((await b(token)('/game/events', 'POST', [row])).receipts[0].duplicate, false);
});

test('production flags persist approved retention across restarts and keep observation markers until deletion', { skip }, async t => {
  const schema = 'family_private_policy';
  await migrate(schema);
  const config = { databaseUrl, schema, caFile };
  let now = startTime;
  let store = await openPostgresStore(config, () => now, { production: true, retentionDays: 8 });
  t.after(() => store?.close());
  const { profile } = await store.createFamily(roles[0].username, roles[0].password);
  const parent = await store.auth((await store.login(roles[0])).token, 'parent');
  await store.consent(parent, profile, { enabled: true });
  const grant = await store.bindDevice(parent, profile, { device_secret: secret('c') });
  const game = await store.auth(grant.token, 'game');
  const round = await store.start(game, { round_id: 'ui-sudoku', game: 'sudoku', mode: 'observation', difficulty: 'easy' });
  const { plan } = round;
  const observation = event(round.round_id, 'observation-first', 1, round.started_at_utc, {
    phase: 'formal', category: 'observation', event_type: 'present', item_id: plan.item_id,
    difficulty: plan.difficulty, bank_version: plan.bank_version, condition: plan.condition,
    presentation_order: plan.presentation_order, frozen_ref: plan.item_id,
  });
  await store.submit(game, [observation]);
  const query = new URLSearchParams(timeline + '&bank_version=' + plan.bank_version);
  assert.equal((await store.query(parent, profile, query)).assignments[0].presentation_order, 1);
  assert.equal((await store.query(parent, profile, query)).assignments[0].evidence_state, 'missing_terminal');
  await store.close();
  store = null;
  now += 9 * dayMs;
  store = await openPostgresStore(config, () => now, { production: true });
  assert.deepEqual(store.policy, { production: true, collectionEnabled: false, retentionDays: 8 });
  await assert.rejects(store.auth(grant.token, 'game'), { message: 'collection_disabled' });
  await store.prune();
  const loggedIn = await store.auth((await store.login(roles[0])).token, 'parent');
  const exported = await store.query(loggedIn, profile, query);
  assert.deepEqual(exported.events, []);
  assert.equal(exported.assignments[0].evidence_state, 'history_expired');
  await store.deleteProfile(loggedIn, profile);
  await assert.rejects(store.auth(grant.token, 'game'), { status: 401 });
  assert.equal((await store.sql.get('SELECT COUNT(*) AS n FROM observation_assignments')).n, 0);
});

async function startPrivateDev(t, env) {
  const child = spawn(process.execPath, ['scripts/private-dev.mjs'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  const done = once(child, 'exit');
  t.after(async () => { child.kill(); await done; });
  const lines = createInterface({ input: child.stdout });
  const address = await Promise.race([
    once(lines, 'line').then(([line]) => line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]),
    delay(15_000, undefined, { ref: false }),
    done.then(() => undefined),
  ]);
  assert.ok(address, 'private:dev did not start its loopback server');
  return new URL(address).origin;
}

test('private:dev migrates and seeds synthetic mode only', { skip }, async t => {
  const env = { ...process.env, PRIVATE_STORE_DRIVER: 'postgres', PRIVATE_STORE_PG_SCHEMA: 'family_private_dev',
    PRIVATE_STORE_HOST: '127.0.0.1', PRIVATE_STORE_PORT: '0', PRIVATE_STORE_DATABASE_URL: databaseUrl,
    PRIVATE_STORE_PG_MIGRATION_URL: migrationUrl, PRIVATE_STORE_MODE: 'synthetic', PRIVATE_STORE_PG_CA_FILE: caFile };
  delete env.PRIVATE_STORE_INIT_PARENT_FILE;
  delete env.PRIVATE_STORE_APPROVED_RETENTION_DAYS;
  delete env.PRIVATE_STORE_TLS_CERT;
  delete env.PRIVATE_STORE_TLS_KEY;
  const base = await startPrivateDev(t, env);
  const grant = await privateApi({ base })('/login', 'POST', roles[0]);
  const parent = privateApi({ base, token: grant.token });
  assert.equal((await parent('/profiles'))[0].consent, 0);

});

function productionEnv(schema) {
  const env = {
    ...process.env, PRIVATE_STORE_DRIVER: 'postgres', PRIVATE_STORE_MODE: 'production',
    PRIVATE_STORE_PG_SCHEMA: schema, PRIVATE_STORE_HOST: '127.0.0.1', PRIVATE_STORE_PORT: '0',
    PRIVATE_STORE_DATABASE_URL: databaseUrl.replace('@127.0.0.1:', '@localhost:') + '?sslmode=verify-full',
    PRIVATE_STORE_PG_CA_FILE: caFile, PGSSLMODE: 'disable',
  };
  for (const key of ['PRIVATE_STORE_PG_MIGRATION_URL', 'PRIVATE_STORE_APPROVED_RETENTION_DAYS',
    'PRIVATE_STORE_TLS_CERT', 'PRIVATE_STORE_TLS_KEY', 'PRIVATE_STORE_INIT_PARENT_FILE']) delete env[key];
  return env;
}

async function rejectedStartup(env, reason) {
  const child = spawn(process.execPath, ['--no-warnings', 'scripts/private-dev.mjs'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', text => stdout += text);
  child.stderr.setEncoding('utf8').on('data', text => stderr += text);
  const timeout = setTimeout(() => child.kill(), 10_000);
  try {
    const [code] = await once(child, 'close');
    assert.equal(code, 1, 'startup must fail before opening a listener');
    assert.equal(stdout, '');
    assert.equal(stderr, 'Private PostgreSQL startup failed: ' + reason + '\n');
  } finally { clearTimeout(timeout); }
}

test('production PostgreSQL bootstraps one mode-0600 parent and keeps collection off', { skip }, async t => {
  const schema = 'family_private_initial_parent';
  await migrate(schema);
  const env = productionEnv(schema);
  const directory = await mkdtemp(join(tmpdir(), 'sudoku-first-parent-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'parent.json');
  const first = { username: 'fixture-parent', password: 'Fixture-Only-Setup-Password' };
  const initEnv = { ...env, PRIVATE_STORE_INIT_PARENT_FILE: file };
  const modeError = 'Provide a regular mode-0600 PRIVATE_STORE_INIT_PARENT_FILE for first setup';
  await rejectedStartup(env, modeError);
  await writeFile(file, JSON.stringify(first), { mode: 0o640 });
  await chmod(file, 0o640);
  await rejectedStartup(initEnv, modeError);
  await chmod(file, 0o600);
  await writeFile(file, JSON.stringify({ ...first, username: 'synthetic-disallowed' }));
  await rejectedStartup(initEnv, 'Invalid first parent credentials');
  await writeFile(file, JSON.stringify({ ...first, password: 'too-short' }));
  await rejectedStartup(initEnv, 'Invalid first parent credentials');
  await writeFile(file, JSON.stringify(first));

  const base = await startPrivateDev(t, initEnv);
  const api = privateApi({ base });
  assert.deepEqual(await api('/policy'), { production: true, retentionDays: null, collectionEnabled: false });
  await assert.rejects(api('/profiles'), { status: 401 });
  await assert.rejects(api('/login', 'POST', roles[0]), { message: 'invalid_credentials' });
  const session = await api('/login', 'POST', first);
  const parent = privateApi({ base, token: session.token });
  const profiles = await parent('/profiles');
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].consent, 0);
  const path = parentPath(profiles[0].id);
  await assert.rejects(parent(path + '/consent', 'PUT', { enabled: true }), { message: 'collection_disabled' });
  await assert.rejects(parent(path + '/game-session', 'POST'), { message: 'collection_disabled' });
  await assert.rejects(parent(path + '/paired-device', 'POST', { device_secret: secret('f') }),
    { message: 'collection_disabled' });
  await rejectedStartup(initEnv, 'Remove PRIVATE_STORE_INIT_PARENT_FILE after first setup');

  await rm(file);
  const restart = privateApi({ base: await startPrivateDev(t, env) });
  assert.ok((await restart('/login', 'POST', first)).token);
});

test('production startup rejects TLS, authentication, application privilege and exposure failures', { skip }, async t => {
  const schema = 'family_private_startup_checks';
  await migrate(schema);
  const env = productionEnv(schema);
  for (const mode of ['disable', 'no-verify', 'require', 'verify-ca']) {
    await rejectedStartup({ ...env, PRIVATE_STORE_DATABASE_URL: databaseUrl + '?sslmode=' + mode },
      'PRIVATE_STORE_DATABASE_URL requires a PostgreSQL URL with user, password, host and database (only sslmode=verify-full is allowed)');
  }
  await rejectedStartup({ ...env, PRIVATE_STORE_PG_CA_FILE: '' }, 'PostgreSQL TLS certificate trust verification failed');
  await rejectedStartup({ ...env, PRIVATE_STORE_DATABASE_URL: databaseUrl.replace('@127.0.0.1:', '@[::1]:') },
    'PostgreSQL TLS hostname verification failed');
  const wrong = new URL(databaseUrl);
  wrong.password = 'incorrect-synthetic-password';
  await rejectedStartup({ ...env, PRIVATE_STORE_DATABASE_URL: wrong.href }, 'PostgreSQL authentication failed');
  await rejectedStartup({ ...env, PRIVATE_STORE_DATABASE_URL: adminUrl }, 'Use the dedicated restricted PostgreSQL application role');

  const { default: pg } = await import('pg');
  const admin = new pg.Client(postgresConnection(adminUrl, 'test admin', { caFile }));
  await admin.connect();
  t.after(() => admin.end());
  const families = schema + '.families';
  await admin.query(`GRANT DELETE ON ${families} TO ${appRole}`);
  await rejectedStartup(env, 'The PostgreSQL application role has incorrect private table privileges');
  await admin.query(`REVOKE DELETE ON ${families} FROM ${appRole}`);
  await admin.query(`GRANT SELECT (username) ON ${families} TO authenticated`);
  await rejectedStartup(env, 'Public or Data API roles have private schema or object privileges');
  await migrate(schema);
  await admin.query(`GRANT USAGE ON SCHEMA ${schema} TO PUBLIC`);
  await rejectedStartup(env, 'Public or Data API roles have private schema or object privileges');
  await migrate(schema);
  await admin.query(`ALTER ROLE anon NOINHERIT; GRANT ${appRole} TO anon`);
  try {
    await rejectedStartup(env, 'Public or Data API roles have private schema or object privileges');
  } finally { await admin.query(`REVOKE ${appRole} FROM anon`); }
  await admin.query(`ALTER ROLE authenticator SET pgrst.db_schemas = 'public, ${schema}'`);
  try {
    await rejectedStartup(env, 'Remove the private schema from PostgREST Exposed schemas');
    await assert.rejects(migrate(schema), /Remove the private schema/);
  } finally {
    await admin.query('ALTER ROLE authenticator RESET pgrst.db_schemas');
  }
});

test('parent credit and per-game reset on two pools: once only, rebased device save, families kept apart', { skip }, async t => {
  const schema = 'family_private_parent_controls';
  await migrate(schema);
  const config = { databaseUrl, schema, caFile };
  let now = Date.parse('2026-12-07T02:00:00.000Z');
  const [left, right] = await Promise.all([openPostgresStore(config, () => now, { accountSync: true }),
    openPostgresStore(config, () => now, { accountSync: true })]);
  t.after(() => Promise.all([left.close(), right.close()]));
  const { profile } = await left.createFamily(roles[0].username, roles[0].password);
  await left.createFamily(roles[1].username, roles[1].password);
  const parentA = await left.auth((await left.login(roles[0])).token, 'parent');
  const parentB = await right.auth((await right.login(roles[0])).token, 'parent');
  const stranger = await left.auth((await left.login(roles[1])).token, 'parent');
  await assert.rejects(left.playCredit(parentA, profile, { credit_id: 'pg-empty', points: 5 }), { message: 'play_state_missing' });
  await left.playSettings(parentA, profile, { gift_id: null, name: 'pg-gift', cost: 3 });
  const { token } = await left.accountSession(parentA, profile);
  await assert.rejects(left.auth(token, 'parent'), { message: 'wrong_role' });
  const game = await left.auth(token, 'game');
  const base = await left.accountRead(game);

  const body = { credit_id: 'pg-credit-1', points: 5 };
  const twice = await Promise.all([left.playCredit(parentA, profile, body), right.playCredit(parentB, profile, body)]);
  assert.deepEqual(twice.map(receipt => receipt.duplicate).sort(), [false, true]);
  assert.deepEqual(twice.map(receipt => receipt.available_after), [5, 5]);
  const both = await Promise.all([left.playCredit(parentA, profile, { credit_id: 'pg-credit-2', points: 2 }),
    right.playCredit(parentB, profile, { credit_id: 'pg-credit-3', points: 3 })]);
  assert.deepEqual(both.map(receipt => receipt.duplicate), [false, false]);
  await assert.rejects(left.playCredit(parentA, profile, { credit_id: 'pg-credit-1', points: 6 }), { message: 'operation_conflict' });
  await assert.rejects(left.playCredit(stranger, profile, { credit_id: 'pg-x', points: 5 }), { message: 'profile_not_found' });

  // The device read before all three credits; its save is rebased and keeps them.
  const pending = structuredClone(base.snapshot);
  pending.clockFloor = 1;
  const saved = await right.accountWrite(game, { operation_id: 'pg-device', revision: base.revision, snapshot: pending });
  const after = await right.parentPlay(parentB, profile);
  assert.equal(saved.revision, base.revision + 3 + 2);
  assert.equal(after.revision, saved.revision);
  const credits = Object.values(after.snapshot.rewards.months).flatMap(month => month.completions)
    .filter(entry => entry.source === 'parent');
  assert.deepEqual(credits.map(entry => entry.points).sort(), [2, 3, 5]);
  assert.equal(after.snapshot.clockFloor, 1);

  await left.setLimit(parentA, profile, 'number-detective', { daily_limit: 3, observation_limit: 1, paused: false });
  for (const round_id of ['ui-pg-nd-1', 'ui-pg-nd-2', 'ui-pg-nd-3']) {
    await left.start(game, { round_id, game: 'number-detective', mode: 'play' });
  }
  now += 1000;
  const reset = { reset_id: 'pg-reset-1', day: '2026-12-07' };
  const resets = await Promise.all([left.resetLimit(parentA, profile, 'number-detective', reset),
    right.resetLimit(parentB, profile, 'number-detective', reset)]);
  assert.deepEqual(resets.map(result => result.reset.duplicate).sort(), [false, true]);
  assert.equal((await left.gameLimits(game)).games['number-detective'].remaining.total, 3);
  await right.start(game, { round_id: 'ui-pg-nd-4', game: 'number-detective', mode: 'play' });
  const limits = await right.parentLimits(parentB, profile);
  assert.equal(limits.games['number-detective'].remaining.total, 2);
  assert.equal(limits.games.sudoku.reset_at, null);
  await assert.rejects(left.resetLimit(stranger, profile, 'sudoku', { reset_id: 'pg-s', day: '2026-12-07' }),
    { message: 'profile_not_found' });
  now = Date.parse('2026-12-07T16:00:00.000Z');
  await assert.rejects(left.resetLimit(parentA, profile, 'sudoku', { reset_id: 'pg-late', day: '2026-12-07' }),
    { message: 'reset_day_changed' });
});
