import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHmac, timingSafeEqual, X509Certificate } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, readdir, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createServer, request } from 'node:https';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { chromium, webkit } from 'playwright';
import { postgresConnection } from '../private/postgres-connection.js';
import { assertPrivateSchema } from '../private/postgres-policy.js';
import { supabaseAuth } from '../private/supabase-auth.js';
import { publicGame } from '../private/public-game.js';
import { edgePostgres } from '../private/edge-postgres.js';
import { readFamily, exportPlaySave } from '../dist/family.js';
import { applyDraw } from '../dist/dino-album.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';

const { PRIVATE_TEST_PG_ADMIN_URL: adminUrl, PRIVATE_TEST_PG_CA_FILE: caFile } = process.env;
const base = new URL(adminUrl);
assert.equal(base.hostname, '127.0.0.1');
assert.match(base.pathname, /^\/sudoku_private_synthetic_[\w-]+$/);
const tls = { cert: await readFile(caFile), key: await readFile(join(caFile, '../key.pem')) };
const pinnedCert = new X509Certificate(tls.cert);
const secret = () => randomBytes(24).toString('hex');
const key = 'sb_publishable_synthetic_' + secret();
const jwtKey = secret();
const sign = payload => createHmac('sha256', jwtKey).update(payload).digest('base64url');
const accounts = new Map();
const authToken = user => {
  const payload = 'eyJhbGciOiJIUzI1NiJ9.' + Buffer.from(JSON.stringify({ sub: user.id })).toString('base64url');
  return payload + '.' + sign(payload);
};
const identity = header => {
  const [alg, claims, signature = ''] = (header ?? '').replace(/^Bearer /, '').split('.');
  const expected = sign(alg + '.' + claims);
  if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return;
  const userId = JSON.parse(Buffer.from(claims, 'base64url')).sub;
  return [...accounts.values()].find(user => user.id === userId);
};
function call(origin, path, { method = 'GET', body, headers = {}, localAddress } = {}) {
  const data = body === undefined ? null : JSON.stringify(body);
  if (data !== null) headers = { ...headers, 'Content-Type': 'application/json' };
  return new Promise((resolve, reject) => {
    const req = request(origin + path, { method, headers, localAddress, ca: tls.cert,
      checkServerIdentity: (_, cert) => cert.raw.equals(pinnedCert.raw) ? undefined : new Error('Unexpected fixture certificate') }, res => {
      const proto = res.socket.getProtocol();
      let payload = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { payload += chunk; });
      res.on('end', () => {
        const content = res.headers['content-type']?.includes('application/json') && payload ? JSON.parse(payload) : payload;
        resolve({ status: res.statusCode, body: content, proto, headers: res.headers });
      });
    });
    req.setTimeout(12_000, () => req.destroy(new Error('Synthetic HTTP timeout')));
    req.on('error', reject);
    req.end(data);
  });
}
async function readRequest(req) {
  const chunks = [];
  try {
    for await (const chunk of req) chunks.push(chunk);
  } catch (error) {
    if (error.code === 'ECONNRESET' && req.aborted) return;
    throw error;
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
}

const admin = new pg.Client(postgresConnection(adminUrl, 'admin', { production: true, caFile }));
await admin.connect();
const servers = [];
async function listen(server, host = '127.0.0.1', scheme = 'https') {
  servers.push(server);
  server.listen(0, host);
  await once(server, 'listening');
  return scheme + '://' + host + ':' + server.address().port;
}
async function role(name) {
  const password = secret();
  await admin.query('ALTER ROLE ' + name + " LOGIN PASSWORD '" + password + "'");
  await admin.query('GRANT CONNECT ON DATABASE ' + base.pathname.slice(1) + ' TO ' + name);
  const url = new URL(adminUrl);
  url.username = name;
  url.password = password;
  return url.href + '?sslmode=verify-full';
}
const migrations = (await readdir('supabase/migrations')).filter(name => name.endsWith('.sql')).sort();
let parentPool;
let edgePool;
const staging = await mkdtemp(join(tmpdir(), 'sudoku-public-config-'));
const readClock = () => simulatedTime;
const dayOne = Date.parse('2026-12-05T15:50:00.000Z');
const dayTwo = Date.parse('2026-12-05T16:05:00.000Z');
let simulatedTime = dayOne;
let edgeActivation;
const useActivation = () => edgeActivation;
let serverErrors = 0;
try {
  await admin.query('CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY)');
  // Apply the deployed baseline first and front-load a legacy grant for the upgrade check.
  const lanMigration = migrations.indexOf('20261206000005_lan_parent.sql');
  for (const name of migrations.slice(0, lanMigration)) await admin.query(await readFile('supabase/migrations/' + name, 'utf8'));
  async function user(prefix, family, profile) {
    const account = { id: randomUUID(), username: prefix + '@example.test', password: secret(), family, profile };
    accounts.set(account.username, account);
    await admin.query('INSERT INTO auth.users VALUES ($1)', [account.id]);
    return account;
  }
  await admin.query(`INSERT INTO family_direct.families VALUES
    ('synthetic-one','synthetic-one','',''), ('synthetic-two','synthetic-two','','')`);
  for (const [id, family] of [['synthetic-empty', 'synthetic-one'], ['synthetic-import', 'synthetic-one'],
    ['synthetic-alt', 'synthetic-one'], ['synthetic-other', 'synthetic-two'], ['synthetic-dual', 'synthetic-two']]) {
    await admin.query('INSERT INTO family_direct.profiles(id, family_id) VALUES ($1,$2)', [id, family]);
  }
  const parent = await user('synthetic-parent', 'synthetic-one');
  const otherParent = await user('synthetic-other-parent', 'synthetic-two');
  const primary = await user('synthetic-primary', parent.family, 'synthetic-empty');
  const imported = await user('synthetic-import', parent.family, 'synthetic-import');
  const alt = await user('synthetic-alt', parent.family, 'synthetic-alt');
  const other = await user('synthetic-other', otherParent.family, 'synthetic-other');
  const oldAccount = await user('synthetic-old-unassigned');
  for (const account of [parent, otherParent]) {
    await admin.query('INSERT INTO family_direct.parent_accounts VALUES ($1,$2)', [account.id, account.family]);
  }
  const before = new pg.Pool({
    ...postgresConnection(adminUrl, 'fixture', { production: true, caFile }),
    options: '-c search_path=family_direct',
  });
  const legacy = await edgePostgres(before)(readClock, store =>
    store.accountSession({ family_id: primary.family }, primary.profile));
  await before.end();
  const candidate = await readFile('supabase/migrations/' + migrations[lanMigration], 'utf8');
  await admin.query(candidate.replace(/COMMIT;\s*$/, 'ROLLBACK;'));
  const { rows: [rolledBack] } = await admin.query(`SELECT
    to_regclass('family_direct.game_accounts') IS NULL AS no_mapping,
    has_table_privilege('sudoku_family_edge', 'family_direct.parent_accounts', 'SELECT') AS old_acl`);
  assert.deepEqual(rolledBack, { no_mapping: true, old_acl: true });
  await admin.query(candidate);
  const publicParentMigration = '20261206070000_public_parent.sql';
  const publicParentSql = await readFile('supabase/migrations/' + publicParentMigration, 'utf8');
  await admin.query(publicParentSql.replace(/COMMIT;\s*$/, 'ROLLBACK;'));
  const noParentObjects = await admin.query(`SELECT
    to_regclass('family_direct.public_parent_accounts') IS NULL AS no_view,
    to_regrole('sudoku_family_parent_edge') IS NULL AS no_role`);
  assert.deepEqual(noParentObjects.rows[0], { no_view: true, no_role: true });
  // Build a previously consenting grant and verify the activation migration
  // requires fresh consent before any account can collect.
  await admin.query('UPDATE family_direct.profiles SET consent=1 WHERE id=$1', [alt.profile]);
  for (const name of migrations.slice(lanMigration + 1)) {
    await admin.query(await readFile('supabase/migrations/' + name, 'utf8'));
  }
  assert.deepEqual((await admin.query('SELECT consent, epoch FROM family_direct.profiles WHERE id=$1', [alt.profile])).rows,
    [{ consent: 0, epoch: 1 }]);
  await assertPrivateSchema(admin, 'family_direct');
  for (const name of ['anon', 'authenticated', 'authenticator', 'service_role']) {
    await admin.query('SET ROLE ' + name);
    try {
      for (const query of [
        'SELECT * FROM family_direct.parent_accounts',
        'SELECT * FROM family_direct.game_accounts',
        'SELECT * FROM family_direct.public_game_accounts',
        'SELECT * FROM family_direct.play_state',
        'SELECT family_direct.prune_expired_family_data()',
      ]) await assert.rejects(admin.query(query), { code: '42501' });
    } finally { await admin.query('RESET ROLE'); }
  }
  for (const account of [primary, imported, alt, other]) {
    await admin.query('INSERT INTO family_direct.game_accounts(user_id,profile_id) VALUES ($1,$2)', [account.id, account.profile]);
  }
  const edgeUrl = await role('sudoku_family_edge');
  const parentUrl = await role('sudoku_family_parent_edge');
  edgePool = new pg.Pool({ ...postgresConnection(edgeUrl, 'edge', { production: true, caFile }),
    types: { getTypeParser: (oid, format) => oid === 20 ? Number : pg.types.getTypeParser(oid, format) } });
  for (const query of [
    'SELECT * FROM family_direct.parent_accounts',
    'SELECT * FROM family_direct.game_accounts',
    'UPDATE family_direct.profiles SET consent=0',
    'DELETE FROM family_direct.profiles',
    "UPDATE family_direct.game_limits SET paused=1",
    'UPDATE family_direct.retention_policy SET collection_activation=NULL',
    'SELECT family_direct.prune_expired_family_data()',
  ]) await assert.rejects(edgePool.query(query), { code: '42501' });
  const { rows: [ssl] } = await edgePool.query('SELECT ssl, version FROM pg_stat_ssl WHERE pid=pg_backend_pid()');
  assert.equal(ssl.ssl, true);
  parentPool = new pg.Pool({ ...postgresConnection(parentUrl, 'parent', { production: true, caFile }),
    types: { getTypeParser: (oid, format) => oid === 20 ? Number : pg.types.getTypeParser(oid, format) } });
  for (const query of [
    'SELECT * FROM family_direct.parent_accounts',
    'SELECT user_id FROM family_direct.game_accounts',
    "UPDATE family_direct.game_accounts SET profile_id='synthetic-alt'",
    "UPDATE family_direct.profiles SET family_id='synthetic-two'",
    "INSERT INTO family_direct.events (profile_id) VALUES ('synthetic-alt')",
    'UPDATE family_direct.retention_policy SET collection_activation=NULL',
    'SELECT family_direct.prune_expired_family_data()',
    'SET ROLE sudoku_family_edge',
  ]) await assert.rejects(parentPool.query(query), { code: '42501' });
  assert.equal((await parentPool.query('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0].ssl, true);
  const portAcl = await admin.query(`SELECT
    has_table_privilege('sudoku_family_edge','family_direct.public_parent_accounts','SELECT') AS game_read,
    has_table_privilege('sudoku_family_lan','family_direct.public_parent_accounts','SELECT') AS lan_read,
    has_table_privilege('anon','family_direct.public_parent_accounts','SELECT') AS anon_read`);
  assert.deepEqual(portAcl.rows[0], { game_read: false, lan_read: false, anon_read: false });
  console.log('Migration, role isolation and PostgreSQL ' + ssl.version + ' passed');

  let edge;
  const apiOrigin = await listen(createServer(tls, async (req, res) => {
    const url = new URL(req.url, 'https://localhost');
    if (url.pathname.startsWith('/auth/v1/')) {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'apikey, content-type',
        'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
      const reply = (status, value) => res.writeHead(status, headers).end(JSON.stringify(value));
      if (req.headers.apikey !== key && req.method !== 'OPTIONS') return reply(401, {});
      if (req.method === 'OPTIONS') return reply(204, null);
      if (req.method === 'POST' && url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
        const credentials = await readRequest(req);
        if (credentials === undefined) return;
        const account = accounts.get(credentials.email);
        if (!account || account.password !== credentials.password) return reply(401, {});
        return reply(200, { access_token: authToken(account) });
      }
      if (req.method === 'GET' && url.pathname === '/auth/v1/user') {
        const user = identity(req.headers.authorization);
        return user ? reply(200, { id: user.id, is_anonymous: false }) : reply(401, {});
      }
      return reply(404, {});
    }
    const body = await readRequest(req);
    if (body === undefined) return;
    const response = await edge(new Request(apiOrigin + req.url, {
      method: req.method, headers: req.headers, ...(body === null ? {} : { body: JSON.stringify(body) }),
    }));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  }));
  const auth = supabaseAuth({ url: apiOrigin, key, fetcher: async (url, options) => {
    const result = await call(apiOrigin, url.slice(apiOrigin.length), {
      method: options.method, headers: options.headers, body: options.body && JSON.parse(options.body),
    });
    return Response.json(result.body, { status: result.status });
  } });
  const siteDirectory = join(staging, 'site');
  const serverRoot = pathToFileURL(siteDirectory + '/');
  const siteOrigin = await listen(createServer(tls, async (req, res) => {
    const url = new URL(req.url, 'https://localhost');
    const path = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    if (path === '/index.html' && req.url === '/index.html') return res.writeHead(307, { Location: '/' }).end();
    const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg' };
    try {
      assert.match(path, /^\/[\w./-]+$/);
      const raw = await readFile(new URL(path.slice(1), serverRoot));
      res.writeHead(200, { 'Content-Type': types[path.split('.').at(-1)], 'Cache-Control': 'no-store' }).end(raw);
    } catch { res.writeHead(404).end(); }
  })).then(origin => origin.replace('127.0.0.1', 'localhost'));
  const config = join(staging, 'config.json');
  await writeFile(config, JSON.stringify({ url: apiOrigin, key }), { mode: 0o600 });
  const v14 = '6240dd68cc98b863f01d49e1ce3e2f02c365adba';
  const archive = execFileSync('git', ['archive', v14, 'dist'], { maxBuffer: 50_000_000 });
  assert.equal(spawnSync('tar', ['-x', '-C', staging], { input: archive }).status, 0);
  const stage = (target, source) => execFileSync(process.execPath,
    ['scripts/stage-supabase-direct.mjs', '--site', config, ...(source ? [source] : [])],
    { stdio: 'inherit', env: { ...process.env, SUDOKU_STAGE_SITE_DIRECTORY: target } });
  stage(join(staging, 'v12-site'));
  stage(siteDirectory, join(staging, 'dist'));
  for (const target of [siteDirectory, join(staging, 'v12-site')]) {
    const html = await readFile(join(target, 'parent/index.html'), 'utf8');
    assert.match(html, /type="module" src="\/parent-entry.js"/);
    assert.doesNotMatch(html, /已配对设备入口/);
    const manifest = await readFile(join(target, 'play/offline-worker.js'), 'utf8');
    assert.doesNotMatch(manifest.split('\n')[0], /\/parent|\/portal/);
    const config = await readFile(join(target, 'family-config.js'), 'utf8');
    assert.doesNotMatch(config, /postgres|service_role|SUDOKU_.*_DATABASE_URL/i);
  }
  console.log('v12 and clean public v14 staging passed');

  edge = publicGame({ allowedOrigin: siteOrigin, identity: auth.identity, clockFor: () => readClock,
    usingStore: edgePostgres(edgePool, { collectionActivation: useActivation }),
    usingParentStore: edgePostgres(parentPool, { publicParent: true, production: false, collectionActivation: useActivation }),
    logError: error => { serverErrors++; console.error('Synthetic Edge error', error.name, error.code); } });
  const edgeCall = (path, method = 'GET', body, credential, isGrant = false) => call(apiOrigin, '/functions/v1/family' + path, {
    method, body, headers: { origin: siteOrigin,
      ...(credential && (isGrant ? { 'X-Sudoku-Game-Grant': credential } : { Authorization: 'Bearer ' + credential })) },
  });
  const parentCall = (path, method = 'GET', body, who = parent) => edgeCall(path, method, body, authToken(who));
  const profilePath = who => '/profiles/' + who.profile;
  const setAccess = (who, enabled) => parentCall(profilePath(who) + '/game-access', 'PUT', { enabled });
  const roleLogin = who => edgeCall('/game/login', 'POST', undefined, authToken(who));
  const range = '?from=2026-12-05&to=2026-12-06';
  assert.equal((await parentCall('/policy')).body.collectionEnabled, false);
  assert.equal((await edgeCall('/game/check', 'POST', undefined, legacy.token, true)).status, 403);
  assert.equal((await roleLogin(oldAccount)).status, 403);
  assert.equal((await roleLogin(parent)).status, 403);
  assert.equal((await roleLogin(primary)).status, 403);
  await admin.query('INSERT INTO family_direct.game_accounts VALUES ($1,$2,false)', [parent.id, 'synthetic-dual']);
  assert.equal((await parentCall('/profiles')).status, 403);
  assert.equal((await roleLogin(parent)).status, 403);
  await admin.query('DELETE FROM family_direct.game_accounts WHERE user_id=$1', [parent.id]);
  assert.deepEqual((await parentCall('/profiles', 'GET', undefined, otherParent)).body.map(row => row.id),
    ['synthetic-dual', 'synthetic-other']);
  const primaryPath = profilePath(primary);
  for (const [method, path, body] of [
    ['GET', primaryPath + '/events' + range], ['GET', primaryPath + '/export' + range],
    ['GET', primaryPath + '/play-state'], ['PUT', primaryPath + '/consent', { enabled: false }],
    ['PUT', primaryPath + '/play-settings', { seconds: 77 }], ['DELETE', primaryPath],
  ]) {
    assert.equal((await edgeCall(path, method, body)).status, 401);
    assert.equal((await parentCall(path, method, body, primary)).status, 403);
    assert.equal((await parentCall(path, method, body, otherParent)).status, 404);
    const options = await edgeCall(path, 'OPTIONS', undefined, authToken(otherParent));
    assert.equal(options.status, 204);
    assert.equal(options.body, '');
    assert.equal(options.headers['cache-control'], 'no-store');
  }
  assert.equal((await edgeCall('/profiles', 'OPTIONS')).body, '');
  for (const suffix of ['/paired-device', '/game-session', '/account-session']) {
    assert.equal((await parentCall(primaryPath + suffix, 'POST')).status, 404);
  }
  const fromOutside = await call(apiOrigin, '/functions/v1/family/profiles', { headers: {
    Authorization: 'Bearer ' + authToken(parent), Host: 'edge.example.test', 'Sec-Fetch-Site': 'cross-site',
  } });
  assert.equal(fromOutside.status, 200);
  console.log('Anonymous, game JWT, second family, dual role and preflight checks passed');

  const observe = alt;
  const observedPath = profilePath(observe);
  assert.equal((await setAccess(observe, true)).status, 200);
  const consentPath = observedPath + '/consent';
  const askConsent = () => parentCall(consentPath, 'PUT', { enabled: true });
  const activation = randomUUID();
  const setActivation = value => admin.query('UPDATE family_direct.retention_policy SET collection_activation=$1 WHERE singleton=1', [value]);
  const assertClosed = async () => {
    assert.equal((await parentCall('/policy')).body.collectionEnabled, false);
    assert.equal((await askConsent()).status, 403);
    assert.equal((await roleLogin(observe)).body.collect, false);
  };
  edgeActivation = activation;
  await assertClosed(); // no approved retention
  await assert.rejects(admin.query('INSERT INTO family_direct.retention_policy VALUES (1, 7)'), { code: '23514' });
  await admin.query('INSERT INTO family_direct.retention_policy (singleton, approved_days, collection_activation) VALUES (1, 14, $1)', [activation]);
  edgeActivation = undefined;
  await assertClosed(); // valid database policy without server configuration
  edgeActivation = 'true';
  await assertClosed();
  edgeActivation = randomUUID();
  await assertClosed();
  edgeActivation = activation;
  assert.equal((await parentCall('/policy')).body.collectionEnabled, true);
  const preConsent = (await roleLogin(observe)).body;
  assert.equal(preConsent.collect, false);
  assert.equal((await edgeCall('/game/rounds', 'POST',
    { round_id: 'opt-in-required', game: 'sudoku', mode: 'observation', difficulty: 'warmup' }, preConsent.token, true)).status, 403);
  assert.equal((await parentCall(profilePath(other) + '/consent', 'PUT', { enabled: true })).status, 404);
  // Each browser opts in through the parent page before generating events.
  async function observation() {
    simulatedTime = dayOne;
    const first = (await roleLogin(observe)).body;
    assert.equal(first.collect, true);
    await parentCall(observedPath + '/limits/sudoku', 'PUT', { daily_limit: 6, observation_limit: 2, paused: false });
    const roundId = 'ui-observe-' + randomUUID();
    const started = await edgeCall('/game/rounds', 'POST', { round_id: roundId, game: 'sudoku', mode: 'observation',
      difficulty: 'warmup' }, first.token, true);
    assert.equal(started.status, 200);
    const { plan } = started.body;
    const described = {
      round_id: roundId, phase: 'formal', category: 'observation', bank_version: plan.bank_version,
      item_id: plan.item_id, difficulty: plan.difficulty, condition: plan.condition, frozen_ref: plan.item_id,
      presentation_order: plan.presentation_order, schema_version: 2,
    };
    const input = [{ ...described, event_id: 'synthetic-second', seq: 1, event_type: 'present',
      occurred_at_utc: '2026-12-05T16:00:01.000Z' }, { ...described, event_id: 'synthetic-first', seq: 2, event_type: 'present',
      occurred_at_utc: '2026-12-05T15:59:59.000Z' }];
    simulatedTime = dayTwo;
    const sent = await edgeCall('/game/events', 'POST', input, first.token, true);
    assert.equal(sent.status, 200);
    assert.deepEqual(sent.body.receipts.map(r => r.duplicate), [false, false]);
    const retried = await edgeCall('/game/events', 'POST', input, first.token, true);
    assert.deepEqual(retried.body.receipts.map(r => r.duplicate), [true, true]);
    const eventQuery = range + '&mode=observation&game=sudoku&schema_version=2&bank_version=' + plan.bank_version +
      '&condition=' + plan.condition;
    const detailed = (await parentCall(observedPath + '/events' + eventQuery)).body;
    assert.deepEqual(detailed.events.map(row => row.shanghai_date), ['2026-12-05', '2026-12-06']);
    assert.equal(detailed.events.every(row => row.mode === 'observation'), true);
    const stale = [{ ...input[0], event_id: 'queued-after-revoke', seq: 3 }];
    return { first, stale, plan, detailed, eventQuery };
  }

  for (const [engine, launcher] of Object.entries({ chromium, webkit })) {
    simulatedTime = dayOne;
    edgeActivation = undefined;
    const browser = await launcher.launch({ headless: true });
    try {
      const contexts = await Promise.all([1, 2, 3].map(() =>
        browser.newContext({ ignoreHTTPSErrors: true, acceptDownloads: true })));
      const [parentPage, player, peer] = await Promise.all(contexts.map(context => context.newPage()));
      const errors = [];
      for (const page of [parentPage, player, peer]) {
        page.on('pageerror', error => errors.push({ path: new URL(page.url()).pathname, message: error.message }));
        await page.clock.install({ time: dayOne });
      }
      const button = (page, name) => page.getByRole('button', { name, exact: true });
      async function login(page, account, label) {
        await page.locator('[name=username]').fill(account.username);
        await page.locator('[name=password]').fill(account.password);
        await button(page, label).click();
      }
      const picker = parentPage.getByRole('combobox', { name: '切换家庭档案' });
      const idle = () => parentPage.locator('#parent:not([aria-busy])').waitFor();
      const pick = async account => {
        await idle();
        await picker.selectOption(account.profile);
        await idle();
      };
      const download = async label => {
        const [file] = await Promise.all([parentPage.waitForEvent('download'), button(parentPage, label).click()]);
        return JSON.parse(await readFile(await file.path()));
      };
      const state = page => page.evaluate(() => JSON.parse(syntheticGame.storage.getItem()));
      const grant = page => page.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')));
      const sync = page => page.evaluate(() => syntheticGame.sync());
      const status = message => parentPage.locator('#status').getByText(message).waitFor();
      const query = async ({ mode, game, bank = '', condition = '', schema = '', from = '2026-12-05', to = '2026-12-06' }) => {
        const filters = parentPage.locator('#filters');
        await filters.locator('[name=from]').fill(from);
        await filters.locator('[name=to]').fill(to);
        await filters.locator('[name=mode]').selectOption(mode);
        await filters.locator('[name=game]').selectOption(game);
        await filters.locator('[name=bank_version]').fill(bank);
        await filters.locator('[name=condition]').fill(condition);
        await filters.locator('[name=schema_version]').selectOption(schema);
        await button(parentPage, '查询流水').click();
        await idle();
        return JSON.parse(await parentPage.locator('#results').innerText());
      };

      for (const account of [imported, alt]) {
        await admin.query('DELETE FROM family_direct.profiles WHERE id=$1', [account.profile]);
        await admin.query('INSERT INTO family_direct.profiles (id,family_id) VALUES ($1,$2)', [account.profile, account.family]);
        await admin.query('INSERT INTO family_direct.game_accounts VALUES ($1,$2,false)', [account.id, account.profile]);
      }
      assert.equal((await setAccess(alt, true)).status, 200);
      await parentPage.goto(siteOrigin + '/parent/');
      assert.equal(await parentPage.evaluate(() => isSecureContext), true);
      assert.equal(await parentPage.locator('#parent').isVisible(), false);
      await login(parentPage, imported, '登录');
      await status('family_not_assigned');
      assert.equal(await parentPage.locator('#parent').isVisible(), false);
      await login(parentPage, parent, '登录');
      await idle();
      assert.equal(await picker.locator('option[value=synthetic-other]').count(), 0);
      await pick(imported);
      await parentPage.getByText(/采集已关闭/).waitFor();
      assert.equal(await parentPage.locator('#consent').isVisible(), false);
      await button(parentPage, '授权此玩法账号同步').click();
      await button(parentPage, '关闭账号同步').waitFor();

      const old = readFamily(null, true);
      old.score = 63;
      old.dino.settings.seconds = 91;
      old.dino.album = applyDraw(old.dino.album, 'synthetic-draw', 2, [0, 0]).album;
      recordCompletion(old.rewards, 'synthetic-earn', 900, dayOne, 'sudoku');
      setGift(old.rewards, null, '合成旧礼物', 100);
      redeemGift(old.rewards, redemptionOffer(monthlyProgress(old.rewards, dayOne), old.rewards.gifts[0]), dayOne, 'synthetic-redeem');
      const oldRaw = JSON.parse(exportPlaySave(old));
      oldRaw.save.parent.pin = { salt: 'synthetic', digest: 'a'.repeat(64) };
      const oldFile = { name: 'synthetic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(oldRaw)) };
      await parentPage.locator('input[type=file]').setInputFiles(oldFile);
      await status('普通玩法存档已迁入家庭档案。');
      await idle();
      const exported = await download('下载普通玩法档案');
      assert.equal(exported.save.parent.pin, null);
      assert.equal(exported.save.dino.settings.seconds, 91);
      assert.equal(exported.save.score, 63);
      assert.equal(Object.keys(exported.save.dino.album.counts).length, 1);
      assert.equal(monthlyProgress(exported.save.rewards, dayOne).available, 800);
      await parentPage.locator('input[type=file]').setInputFiles(oldFile);
      await status('此存档已迁入。');
      await idle();
      const different = structuredClone(oldRaw);
      different.save.score += 1;
      await parentPage.locator('input[type=file]').setInputFiles({
        ...oldFile, name: 'synthetic-different.json', buffer: Buffer.from(JSON.stringify(different)),
      });
      await status('此档案已有进度，无法覆盖或合并。');
      await idle();

      const timer = parentPage.getByLabel('恐龙凑十每局秒数');
      await timer.fill('97');
      await timer.locator('xpath=ancestor::form').getByRole('button', { name: '保存', exact: true }).click();
      await status('设置已同步。');
      const limit = parentPage.locator('form[data-game=sudoku]');
      await limit.locator('[name=daily_limit]').fill('8');
      await limit.getByRole('button', { name: '保存' }).click();
      await status('私库限额已保存。');
      assert.equal((await parentCall(profilePath(imported) + '/limits')).body.games.sudoku.daily_limit, 8);

      for (const page of [player, peer]) {
        await page.goto(siteOrigin + '/play/');
        await login(page, imported, '登录玩法账号');
        await page.locator('#private-shell').waitFor();
        assert.ok(await sync(page));
        assert.equal((await state(page)).score, 63);
        assert.equal((await state(page)).dino.settings.seconds, 97);
      }
      const ticket = await grant(player);
      assert.notEqual(ticket.token, (await grant(peer)).token);
      assert.equal(ticket.collect, false);
      assert.equal((await edgeCall(profilePath(imported) + '/limits', 'GET', undefined, ticket.token, true)).status, 401);
      assert.equal((await edgeCall(profilePath(imported) + '/play-settings', 'PUT', { seconds: 10 }, ticket.token, true)).status, 401);
      const { revision, snapshot } = (await edgeCall('/game/play-state', 'GET', undefined, ticket.token, true)).body;
      snapshot.dino.settings.seconds = 10;
      const forgedSetting = await edgeCall('/game/play-state', 'PUT', { revision, snapshot, operation_id: 'synthetic-forged-setting',
        epoch: ticket.epoch }, ticket.token, true);
      assert.equal(forgedSetting.body.error, 'parent_settings_required');

      await player.locator('#lobby a[href="#number-detective"]').click();
      await player.locator('#new-game-options button').click();
      await player.locator('#new-game-play h3').waitFor();
      const detective = (await state(player)).protection.rounds.findLast(row => row.game === 'number-detective');
      await button(player, String(detective.plan.questions[0].answer)).click();
      assert.ok(await sync(player));
      assert.ok(await sync(peer));
      await peer.waitForFunction(id => JSON.parse(syntheticGame.storage.getItem()).protection.rounds
        .some(round => round.round_id === id), detective.round_id);
      const ordinary = await query({ mode: 'play', game: 'number-detective' });
      assert.equal(ordinary.events.length, 0);
      assert.equal(ordinary.play_rounds.length, 1);
      assert.deepEqual(await download('下载当前页 JSON'), ordinary);
      await peer.locator('#gifts').click();
      await button(peer, '家长设置').click();
      await peer.waitForURL(siteOrigin + '/parent/');
      await button(peer, '登录').waitFor();
      await peer.waitForFunction(() => !document.querySelector('#login button').disabled);
      assert.equal(await peer.locator('#parent').isVisible(), false);
      await peer.goto(siteOrigin + '/');
      await peer.locator('#gifts').click();
      await button(peer, '家长设置').click();
      await peer.getByRole('heading', { name: '家长首次设置 PIN' }).waitFor();

      edgeActivation = activation;
      await parentPage.reload();
      await login(parentPage, parent, '登录');
      await pick(alt);
      const beforeOptIn = (await roleLogin(alt)).body;
      await button(parentPage, '同意采集').click();
      await button(parentPage, '撤回同意').waitFor();
      assert.equal((await edgeCall('/game/check', 'POST', undefined, beforeOptIn.token, true)).status, 403);
      assert.equal((await roleLogin(imported)).body.collect, false);
      const { first, stale, plan, detailed, eventQuery } = await observation();
      const observed = await query({ mode: 'observation', game: 'sudoku', bank: plan.bank_version,
        condition: plan.condition, schema: '2' });
      assert.equal(observed.assignments.length, 1);
      assert.deepEqual(observed, detailed);
      assert.deepEqual(await download('下载当前页 JSON'), observed);
      assert.equal((await query({ mode: 'observation', game: 'sudoku', bank: 'no-such-bank', condition: plan.condition })).events.length, 0);
      assert.equal((await query({ mode: 'observation', game: 'sudoku', condition: 'no-such-condition' })).events.length, 0);
      assert.equal((await query({ mode: 'observation', game: 'sudoku', from: '2026-12-06' })).events.length, 1);
      assert.equal((await query({ mode: 'play', game: 'sudoku' })).events.length, 0);
      const dashboardSql = (await readFile('docs/account-event-read.sql', 'utf8'))
        .replace('REPLACE_WITH_AUTHORIZED_PROFILE_ID', alt.profile)
        .replace('NULL::text AS mode', "'observation'::text AS mode");
      const dashboardResults = await admin.query(dashboardSql);
      assert.deepEqual(dashboardResults.map(result => result.command), ['BEGIN', 'SELECT', 'ROLLBACK']);
      assert.equal(dashboardResults[1].rowCount, 2);
      await button(parentPage, '撤回同意').click();
      await idle();
      assert.equal((await edgeCall('/game/events', 'POST', stale, first.token, true)).status, 403);
      assert.equal((await roleLogin(alt)).body.collect, false);
      await button(parentPage, '同意采集').click();
      await button(parentPage, '撤回同意').waitFor();
      const renewed = (await roleLogin(alt)).body;
      assert.equal(renewed.collect, true);
      assert.equal((await edgeCall('/game/events', 'POST', stale, renewed.token, true)).status, 404);
      assert.equal((await parentCall(observedPath + '/events' + eventQuery)).body.events.length, 2);
      parentPage.once('dialog', dialog => void dialog.accept());
      await button(parentPage, '删除档案').click();
      await picker.locator('option[value=synthetic-alt]').waitFor({ state: 'detached' });
      assert.equal((await parentCall(observedPath + '/events' + eventQuery)).status, 404);
      assert.equal((await roleLogin(alt)).status, 403);
      const deleted = await admin.query(`SELECT
        (SELECT COUNT(*) FROM family_direct.events WHERE profile_id=$1)::int AS events,
        (SELECT COUNT(*) FROM family_direct.observation_assignments WHERE profile_id=$1)::int AS assignments`, [alt.profile]);
      assert.deepEqual(deleted.rows, [{ events: 0, assignments: 0 }]);
      await pick(imported);
      await button(parentPage, '关闭账号同步').click();
      await button(parentPage, '授权此玩法账号同步').waitFor();
      assert.equal((await edgeCall('/game/check', 'POST', undefined, ticket.token, true)).status, 403);
      parentPage.once('dialog', dialog => void dialog.accept());
      await button(parentPage, '删除档案').click();
      await picker.locator('option[value=synthetic-import]').waitFor({ state: 'detached' });
      const deletedSave = await admin.query(`SELECT
        (SELECT COUNT(*) FROM family_direct.play_state WHERE profile_id=$1)::int AS saves,
        (SELECT COUNT(*) FROM family_direct.play_rounds WHERE profile_id=$1)::int AS play_rounds`, [imported.profile]);
      assert.deepEqual(deletedSave.rows, [{ saves: 0, play_rounds: 0 }]);
      assert.deepEqual(errors, []);
      console.log(engine + ' HTTPS parent login, settings, import, cross-device play, filters, export, opt-in, stale batch and deletion passed');
    } finally { await browser.close(); }
  }
  await setActivation(null);
  assert.equal((await parentCall('/policy')).body.collectionEnabled, false);
  assert.equal(serverErrors, 0);
} finally {
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  await edgePool?.end();
  await parentPool?.end();
  await admin.end();
  await rm(staging, { recursive: true, force: true });
}
