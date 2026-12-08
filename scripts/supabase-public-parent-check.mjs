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
import { stageLocalSite } from './local-staged-site.mjs';
import { readFamily, exportPlaySave, reserveStart } from '../dist/family.js';
import { applyDraw } from '../dist/dino-album.js';
import { editCell, ensureRound, puzzleForRound } from '../dist/progress.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';

const { PRIVATE_TEST_PG_ADMIN_URL: adminUrl, PRIVATE_TEST_PG_CA_FILE: caFile } = process.env;
const legacyOnly = process.env.PRIVATE_TEST_LEGACY_PARENT === '1';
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
// While set, server time runs with the wall clock from simulatedTime, like the browser's installed clock.
let flowingFrom = null;
const readClock = () => flowingFrom ? simulatedTime + Date.now() - flowingFrom : simulatedTime;
const dayOne = Date.parse('2026-12-05T15:50:00.000Z');
const dayTwo = Date.parse('2026-12-05T16:05:00.000Z');
let simulatedTime = dayOne;
let edgeActivation;
const useActivation = () => edgeActivation;
let serverErrors = 0;
check: try {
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
    ['synthetic-alt', 'synthetic-one'], ['synthetic-legacy', 'synthetic-one'], ['synthetic-other', 'synthetic-two'], ['synthetic-dual', 'synthetic-two']]) {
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
  const legacyProfile = 'synthetic-legacy';
  const legacyPath = '/profiles/' + legacyProfile;
  const legacySnapshot = async () => {
    const { rows: [row] } = await admin.query(`SELECT a.user_id, p.family_id, p.id AS profile, p.consent, p.epoch,
      s.revision::integer, s.snapshot::jsonb AS progress, s.import_hash,
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.round_id) FROM family_direct.play_rounds r WHERE r.profile_id = p.id) AS rounds
      FROM family_direct.parent_accounts a
      JOIN family_direct.profiles p USING (family_id) JOIN family_direct.play_state s ON s.profile_id = p.id
      WHERE a.user_id = $1 AND p.id = $2`, [parent.id, legacyProfile]);
    return row;
  };
  function archiveSource(ref, destination, paths) {
    const archive = execFileSync('git', ['archive', ref, ...paths], { maxBuffer: 50_000_000 });
    assert.equal(spawnSync('tar', ['-x', '-C', destination], { input: archive }).status, 0);
  }
  // Run the archived v4 handler with the old restricted role and verified
  // PostgreSQL TLS. Only the runtime adapters and loopback host check differ.
  const archiveV4 = join(staging, 'v4');
  await mkdir(archiveV4);
  archiveSource('e03640d', archiveV4, ['package.json', 'private', 'dist', 'scripts/stage-supabase-direct.mjs',
    'supabase/functions/family/index.ts']);
  execFileSync(process.execPath, ['scripts/stage-supabase-direct.mjs'], { cwd: archiveV4 });
  const oldEdgeFile = join(archiveV4, 'supabase/functions/family/index.ts');
  const oldSource = (await readFile(oldEdgeFile, 'utf8'))
    .replace('npm:pg@8.23.1', import.meta.resolve('pg'))
    .replace('const directDatabase = ', 'const directDatabase = database.hostname === "127.0.0.1" && database.username === "sudoku_family_edge" || ');
  const oldUrl = new URL(await role('sudoku_family_edge'));
  oldUrl.search = '';
  const oldSettings = {
    SUDOKU_EDGE_DATABASE_URL: oldUrl.href, SUDOKU_SITE_ORIGIN: apiOrigin, SUPABASE_URL: apiOrigin,
    SUPABASE_ANON_KEY: key, SUDOKU_DB_CA_PEM: tls.cert.toString(),
  };
  globalThis.legacyParentFixture = {
    env: { get: name => oldSettings[name] },
    serve: handler => { edge = handler; },
    fetch: async (url, options) => {
      const result = await call(apiOrigin, url.slice(apiOrigin.length), { headers: options.headers });
      return Response.json(result.body, { status: result.status });
    },
  };
  await writeFile(oldEdgeFile, 'const { fetch, ...Deno } = globalThis.legacyParentFixture;\n' + oldSource + '\nexport { pool };');
  const { pool: v4Pool } = await import(pathToFileURL(oldEdgeFile));
  let legacy;
  let snapshotBefore;
  try {
    const old = readFamily(null, true);
    old.score = 75;
    old.dino.settings.seconds = 91;
    recordCompletion(old.rewards, 'synthetic-legacy-earn', 900, dayOne, 'sudoku');
    setGift(old.rewards, null, '合成旧礼物', 100);
    redeemGift(old.rewards, redemptionOffer(monthlyProgress(old.rewards, dayOne), old.rewards.gifts[0]), dayOne, 'synthetic-legacy-redeem');
    const board = ensureRound(old, 'warmup');
    const puzzle = puzzleForRound('warmup', board);
    const index = puzzle.clues.indexOf(0);
    assert.equal(editCell(board, index, puzzle.solution[index]), true);
    assert.ok(reserveStart(old, 'sudoku', 'practice', dayOne, board.id, { level: 'warmup' }));
    const v4 = (suffix, method, body, headers) => call(apiOrigin, '/functions/v1/family' + suffix, { method, body, headers });
    const parentHeader = { Authorization: 'Bearer ' + authToken(parent) };
    const imported = await v4(legacyPath + '/play-import', 'POST', JSON.parse(exportPlaySave(old)), parentHeader);
    assert.equal(imported.status, 200, JSON.stringify(imported.body));
    const ticket = await v4(legacyPath + '/account-session', 'POST', undefined, parentHeader);
    assert.equal(ticket.status, 200, JSON.stringify(ticket.body));
    legacy = ticket.body;
    const prior = await v4('/game/play-state', 'GET', undefined, { 'X-Sudoku-Game-Grant': legacy.token });
    assert.equal(prior.status, 200);
    assert.equal(prior.body.snapshot.score, 75);
    assert.equal(monthlyProgress(prior.body.snapshot.rewards, dayOne).available, 800);
    snapshotBefore = await legacySnapshot();
    assert.equal(snapshotBefore.rounds.length, 1);
    console.log('Archived v4 over TLS imported, signed and read existing parent play on ledger 00001–00004');
  } finally {
    await v4Pool.end();
    delete globalThis.legacyParentFixture;
    edge = () => new Response(null, { status: 503 });
  }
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

  const siteDirectory = join(staging, 'site');
  const serverRoot = pathToFileURL(siteDirectory + '/');
  const siteOrigin = await listen(createServer(tls, async (req, res) => {
    const url = new URL(req.url, 'https://localhost');
    const path = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    if (path === '/index.html' && req.url === '/index.html') return res.writeHead(307, { Location: '/' }).end();
    const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg', svg: 'image/svg+xml', txt: 'text/plain' };
    try {
      assert.match(path, /^\/[\w./-]+$/);
      const raw = await readFile(new URL(path.slice(1), serverRoot));
      res.writeHead(200, { 'Content-Type': types[path.split('.').at(-1)], 'Cache-Control': 'no-store' }).end(raw);
    } catch { res.writeHead(404).end(); }
  })).then(origin => origin.replace('127.0.0.1', 'localhost'));
  const config = join(staging, 'config.json');
  await writeFile(config, JSON.stringify({ url: apiOrigin, key }), { mode: 0o600 });
  archiveSource('f2e578f3247036ff0ab99d8dc33479204049d958', staging, ['dist']);
  const stage = (target, source) => execFileSync(process.execPath,
    ['scripts/stage-supabase-direct.mjs', '--site', config, ...(source ? [source] : [])],
    { stdio: 'inherit', env: { ...process.env, SUDOKU_STAGE_SITE_DIRECTORY: target } });
  stage(join(staging, 'v15-site'), join(staging, 'dist'));
  // dist/ is the staged Sites tree; serve it as published, wired to the synthetic API.
  await stageLocalSite(siteDirectory, { url: apiOrigin, key });
  for (const target of [siteDirectory, join(staging, 'v15-site')]) {
    const html = await readFile(join(target, 'parent/index.html'), 'utf8');
    assert.match(html, /type="module" src="\/parent-entry.js"/);
    assert.doesNotMatch(html, /已配对设备入口/);
    const manifest = await readFile(join(target, 'play/offline-worker.js'), 'utf8');
    assert.doesNotMatch(manifest.split('\n')[0], /\/parent|\/portal/);
    const config = await readFile(join(target, 'family-config.js'), 'utf8');
    assert.doesNotMatch(config, /postgres|service_role|SUDOKU_.*_DATABASE_URL/i);
  }
  for (const file of ['star-album.js', 'star-view.js', 'star-cards.css']) {
    assert.deepEqual(await readFile(join(siteDirectory, file)), await readFile(new URL('../dist/' + file, import.meta.url)));
  }
  console.log('Clean public v15 and candidate staging passed; candidate root keeps the constellation files');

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
  for (const suffix of ['/paired-device', '/game-session']) {
    assert.equal((await parentCall(primaryPath + suffix, 'POST')).status, 404);
  }
  const fromOutside = await call(apiOrigin, '/functions/v1/family/profiles', { headers: {
    Authorization: 'Bearer ' + authToken(parent), Host: 'edge.example.test', 'Sec-Fetch-Site': 'cross-site',
  } });
  assert.equal(fromOutside.status, 200);
  console.log('Anonymous, game JWT, second family, dual role and preflight checks passed');

  if (legacyOnly) {
    const snapshotAfter = await legacySnapshot();
    assert.deepEqual(snapshotAfter, snapshotBefore);
    assert.equal((await admin.query('SELECT count(*)::int AS count FROM family_direct.game_accounts WHERE profile_id=$1',
      [legacyProfile])).rows[0].count, 0);
    console.log(JSON.stringify({
      upgrade: 'all mapped persisted fields equal', profile: snapshotAfter.profile, parentMapping: 'same Auth UUID and family',
      family: snapshotAfter.family_id, consent: snapshotAfter.consent, epoch: snapshotAfter.epoch,
      revision: snapshotAfter.revision, score: snapshotAfter.progress.score,
      balance: monthlyProgress(snapshotAfter.progress.rewards, dayOne).available, rounds: snapshotAfter.rounds,
      unchanged: ['snapshot (all fields)', 'import_hash'],
    }));

    const issuance = legacyPath + '/account-session';
    const launchAccess = legacyPath + '/parent-play';
    const issue = () => parentCall(issuance, 'POST');
    const game = (grant, path = '/game/play-state', method = 'GET', body) => edgeCall(path, method, body, grant.token, true);
    const issued = await issue();
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    const ticket = issued.body;
    const life = Date.parse(ticket.expires_at) - Date.now();
    assert.ok(life > 3_590_000 && life <= 3_600_000, 'expected one hour');
    assert.equal(ticket.profile, legacyProfile);
    assert.equal(ticket.collect, false);
    assert.equal(ticket.epoch, snapshotBefore.epoch);
    const firstRead = await game(ticket);
    assert.equal(firstRead.status, 200);
    assert.equal(firstRead.body.revision, snapshotBefore.revision);
    assert.equal(firstRead.body.collect, false);
    const bootstrap = await edgeCall('/policy');
    assert.deepEqual(bootstrap.body, { accountSync: true, production: true, collectionEnabled: false, retentionDays: null });
    assert.equal((await game(ticket, '/policy')).status, 401);
    const priorSave = structuredClone(firstRead.body.snapshot);
    priorSave.protection.settings = snapshotBefore.progress.protection.settings;
    assert.deepEqual(priorSave, snapshotBefore.progress);

    for (const [path, method, body] of [[issuance, 'POST'], [launchAccess, 'GET'],
      [launchAccess, 'PUT', { enabled: false }], ['/profiles', 'GET'],
      [legacyPath + '/consent', 'PUT', { enabled: true }], [legacyPath, 'DELETE']]) {
      assert.equal((await game(ticket, path, method, body)).status, 401);
      assert.equal((await edgeCall(path, method, body, authToken(primary))).status, 403);
      assert.equal((await edgeCall(path, method, body)).status, 401);
    }
    assert.equal((await parentCall(issuance, 'POST', undefined, otherParent)).status, 404);
    assert.equal((await game(ticket, '/game/play-state', 'PUT', {
      revision: firstRead.body.revision, snapshot: firstRead.body.snapshot, operation_id: 'wrong-epoch', epoch: ticket.epoch + 1,
    })).status, 409);
    const v4Write = await game(ticket, '/game/play-state', 'PUT', {
      revision: firstRead.body.revision, snapshot: firstRead.body.snapshot, operation_id: 'legacy-client-sync',
    });
    assert.equal(v4Write.status, 200, JSON.stringify(v4Write.body));
    assert.equal(v4Write.body.revision, snapshotBefore.revision + 1);
    assert.equal((await game(ticket, '/game/events', 'POST', [{}])).status, 403);
    simulatedTime = Date.parse(ticket.expires_at);
    assert.equal((await game(ticket)).status, 401);
    simulatedTime = dayOne;
    for (const query of [
      'SELECT * FROM family_direct.parent_play_sessions',
      'INSERT INTO family_direct.sessions (token_hash) VALUES (NULL)',
      'INSERT INTO family_direct.account_sessions (token_hash) VALUES (NULL)',
      'INSERT INTO family_direct.parent_play_sessions (token_hash) VALUES (NULL)',
    ]) await assert.rejects(parentPool.query(query), { code: '42501' });
    for (const pool of [edgePool, admin]) {
      if (pool === admin) await admin.query('SET ROLE anon');
      try {
        await assert.rejects(pool.query("SELECT * FROM family_direct.issue_parent_play(NULL,NULL,NULL)"), { code: '42501' });
      } finally {
        if (pool === admin) await admin.query('RESET ROLE');
      }
    }
    assert.equal((await parentPool.query('SELECT * FROM family_direct.issue_parent_play($1,$2,$3)',
      [otherParent.id, legacyProfile, 'a'.repeat(64)])).rowCount, 0);
    const beforeDisable = (await issue()).body;
    assert.equal((await parentCall(launchAccess, 'PUT', { enabled: false })).status, 200);
    assert.equal((await issue()).status, 403);
    assert.equal((await game(beforeDisable)).status, 403);
    await parentCall(launchAccess, 'PUT', { enabled: true });
    assert.equal((await game(beforeDisable)).status, 403);

    const activation = randomUUID();
    await admin.query('INSERT INTO family_direct.retention_policy (singleton, approved_days, collection_activation) VALUES (1, 14, $1)',
      [activation]);
    assert.equal((await issue()).body.collect, false);
    edgeActivation = activation;
    assert.equal((await issue()).body.collect, false);
    assert.equal((await parentCall(legacyPath + '/consent', 'PUT', { enabled: true })).status, 200);
    const consented = (await issue()).body;
    assert.equal(consented.collect, true);
    assert.equal((await parentCall(legacyPath + '/consent', 'PUT', { enabled: false })).status, 200);
    assert.equal((await game(consented)).status, 403);
    assert.equal((await issue()).body.collect, false);
    edgeActivation = undefined;

    const active = (await issue()).body;
    await admin.query('INSERT INTO family_direct.game_accounts VALUES ($1,$2,false)', [parent.id, 'synthetic-dual']);
    assert.equal((await issue()).status, 403);
    assert.equal((await roleLogin(parent)).status, 403);
    assert.equal((await game(active)).status, 403);
    await admin.query('DELETE FROM family_direct.game_accounts WHERE user_id=$1', [parent.id]);
    console.log('Parent ticket expiry, authorization, old client compatibility, raw ACL, collection and epoch rejection matrix passed');

    for (const [name, launcher] of Object.entries({ chromium, webkit })) {
      const browser = await launcher.launch({ headless: true });
      try {
        const page = await browser.newPage({ ignoreHTTPSErrors: true });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.clock.install({ time: dayOne });
        await page.goto(siteOrigin + '/parent/');
        await page.locator('[name=username]').fill(parent.username);
        await page.locator('[name=password]').fill(parent.password);
        await page.getByRole('button', { name: '登录', exact: true }).click();
        await page.locator('#parent:not([aria-busy])').waitFor();
        await page.getByRole('combobox', { name: '切换家庭档案' }).selectOption(legacyProfile);
        await page.locator('#parent:not([aria-busy])').waitFor();
        await page.getByRole('button', { name: '进入家庭游戏', exact: true }).click();
        await page.waitForURL(siteOrigin + '/play/');
        await page.locator('#private-shell').waitFor();
        const state = () => page.evaluate(() => JSON.parse(syntheticGame.storage.getItem()));
        const grant = await page.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')));
        assert.equal(grant.profile, legacyProfile);
        assert.equal(grant.collect, false);
        assert.equal(await page.locator('#game-login').isVisible(), false);
        const beforePlay = await legacySnapshot();
        const browserRead = await state();
        assert.equal(browserRead.score, 75);
        assert.equal(browserRead.dino.settings.seconds, 91);
        assert.equal(monthlyProgress(browserRead.rewards, dayOne).available, 800);
        const board = browserRead.rounds.warmup;
        assert.equal(board.id, snapshotBefore.progress.rounds.warmup.id);
        assert.deepEqual(board.values, beforePlay.progress.rounds.warmup.values);
        const puzzle = puzzleForRound('warmup', board);
        const index = board.values.indexOf(0);
        await page.locator('#lobby a[href="#sudoku"]').click();
        await page.locator('#board .cell').nth(index).click();
        await page.locator('#keypad').getByRole('button', { name: String(puzzle.solution[index]), exact: true }).click();
        assert.equal(await page.evaluate(() => syntheticGame.sync()), true);
        const afterPlay = await legacySnapshot();
        assert.ok(afterPlay.revision > beforePlay.revision);
        assert.equal(afterPlay.profile, beforePlay.profile);
        assert.equal(afterPlay.user_id, beforePlay.user_id);
        assert.deepEqual(afterPlay.rounds, snapshotBefore.rounds);
        assert.equal(afterPlay.progress.rounds.warmup.id, board.id);
        const expectedValues = [...board.values];
        expectedValues[index] = puzzle.solution[index];
        assert.deepEqual(afterPlay.progress.rounds.warmup.values, expectedValues);
        assert.equal(monthlyProgress(afterPlay.progress.rewards, dayOne).available, 800);
        assert.deepEqual(errors, []);
        console.log(name + ' candidate HTTPS parent login → same profile → play → sync, revision ' +
          beforePlay.revision + ' → ' + afterPlay.revision);
      } finally { await browser.close(); }
    }

    // Normal Dino on the same old profile: timeouts after two finished rounds leave a retry start.
    simulatedTime = Date.parse('2026-12-06T02:00:00.000Z');
    flowingFrom = Date.now();
    {
      const browser = await chromium.launch({ headless: true });
      try {
        const page = await browser.newPage({ ignoreHTTPSErrors: true });
        page.setDefaultTimeout(20_000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.clock.install({ time: readClock() });
        const advance = async ms => {
          simulatedTime += ms;
          await page.clock.fastForward(ms);
        };
        const button = name => page.getByRole('button', { name, exact: true });
        const waitText = (id, pattern) => page.waitForFunction(({ id, source }) =>
          new RegExp(source).test(document.getElementById(id)?.textContent ?? ''), { id, source: pattern.source }, { polling: 100 });
        const waitQuota = count => page.waitForFunction(expected =>
          document.querySelector('[data-quota="dino-ten"]')?.textContent === `今日剩余 ${expected} 次开局`, count, { polling: 100 });
        const openDino = async () => {
          await page.locator('#private-shell').waitFor();
          await page.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
          if (await page.locator('#dino').isHidden()) await page.locator('#lobby a[href="#dino"]').click();
          await page.locator('#dino:not([hidden])').waitFor();
        };
        await page.goto(siteOrigin + '/parent/');
        await page.locator('[name=username]').fill(parent.username);
        await page.locator('[name=password]').fill(parent.password);
        await button('登录').click();
        await page.locator('#parent:not([aria-busy])').waitFor();
        await page.getByRole('combobox', { name: '切换家庭档案' }).selectOption(legacyProfile);
        await page.locator('#parent:not([aria-busy])').waitFor();
        await button('进入家庭游戏').click();
        await page.waitForURL(siteOrigin + '/play/');
        await openDino();
        const grant = await page.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')));
        assert.equal(grant.profile, legacyProfile);
        assert.equal(grant.collect, false);
        const remaining = async () => (await game(grant, '/game/limits')).body.games['dino-ten'].remaining.total;
        const waitRemaining = async expected => {
          for (let attempt = 0; attempt < 50 && await remaining() !== expected; attempt++) await page.waitForTimeout(200);
          assert.equal(await remaining(), expected);
        };
        const sync = () => page.evaluate(() => syntheticGame.sync());
        const dinoLedger = snapshot => Object.values(snapshot.rewards.months).flatMap(month => month.completions)
          .filter(row => row.source === 'dino');
        const cardTotal = snapshot => Object.values(snapshot.dino.album.counts).reduce((sum, value) => sum + value, 0);
        const combos = async () => {
          const cards = await page.$$eval('#dino-cards button', nodes => nodes.map(node => Number(node.textContent)));
          const count = Number(/选 (\d) 张/.exec(await page.locator('#dino-position').innerText())[1]);
          const found = new Map();
          (function walk(start, picked) {
            if (picked.length === count) {
              const values = picked.map(index => cards[index]);
              const key = [...values].sort((x, y) => x - y).join('+');
              if (values.reduce((sum, value) => sum + value, 0) === 10 && !found.has(key)) found.set(key, picked);
              return;
            }
            for (let index = start; index < cards.length; index++) walk(index + 1, [...picked, index]);
          })(0, []);
          return [...found.values()];
        };
        const submit = async indexes => {
          for (const index of indexes) {
            await page.locator('#dino-cards button').nth(index).click();
            await page.locator(`#dino-cards button:nth-child(${index + 1})[aria-pressed="true"]`).waitFor();
          }
          await page.locator('#dino-submit:not([disabled])').click();
        };
        const begin = async () => {
          await page.locator('#dino-two:not([disabled])').click();
          await page.locator('#dino-play:not([hidden])').waitFor();
          await waitText('dino-position', /第 1 题 · 已完成 0 \/ 10/);
          await waitText('dino-time', /^20$/);
        };
        const balance = snapshot => monthlyProgress(snapshot.rewards, readClock()).available;
        const complete = async ({ ninth } = {}) => {
          await begin();
          await waitText('dino-score', /^做满 10 题得 5 分$/);
          for (let number = 1; number <= 10; number++) {
            const [first, second] = await combos();
            await submit(first);
            await waitText('dino-position', /本题已找到 1 \/ 2 组/);
            await submit(second);
            if (number < 10) await waitText('dino-position', new RegExp(`第 ${number + 1} 题`));
            if (number === 9 && ninth) await ninth();
          }
          await page.locator('#dino-lobby:not([hidden])').waitFor();
          await waitText('dino-result-text', /这局完成啦/);
          await waitText('dino-result-text', /本局 5 分，已记入 12 月积分/);
          assert.doesNotMatch(await page.locator('#dino-result-text').innerText(), /速度/);
          assert.equal(await sync(), true);
        };
        const timeOut = async () => {
          await begin();
          await advance(21_000);
          await page.locator('#dino-lobby:not([hidden])').waitFor();
          await waitText('dino-result-text', /20 秒到了，还没找齐两组不同的组合，这局未完成/);
        };

        const before = await legacySnapshot();
        await waitRemaining(3);
        await waitQuota(3);
        await complete({ ninth: async () => {
          assert.equal(await sync(), true);
          const ninth = await legacySnapshot();
          assert.equal(balance(ninth.progress), balance(before.progress));
          assert.equal(dinoLedger(ninth.progress).length, dinoLedger(before.progress).length);
          assert.equal(cardTotal(ninth.progress), cardTotal(before.progress));
        } });
        const first = await legacySnapshot();
        assert.equal(balance(first.progress) - balance(before.progress), 5);
        assert.equal(dinoLedger(first.progress).at(-1).points, 5);
        assert.equal(cardTotal(first.progress) - cardTotal(before.progress), 1);
        console.log('Dino: on the old profile the Edge balance is unchanged after question 9 and rises by exactly 5 with one card after question 10');
        await complete();
        await waitRemaining(1);
        await waitQuota(1);
        for (let attempt = 1; attempt <= 4; attempt++) {
          await timeOut();
          await waitRemaining(1);
          await waitQuota(1);
          assert.equal(await page.locator('#dino-two').isEnabled(), true);
          if (attempt === 2) {
            await page.reload();
            await openDino();
            await waitQuota(1);
          }
        }
        assert.equal(await sync(), true);
        const afterTimeouts = await legacySnapshot();
        const today = afterTimeouts.progress.protection.rounds.filter(row => row.game === 'dino-ten' &&
          row.started_shanghai_date === '2026-12-06');
        assert.deepEqual(today.map(row => row.end_reason), ['completed', 'completed', 'time', 'time', 'time', 'time']);
        assert.equal(dinoLedger(afterTimeouts.progress).length - dinoLedger(before.progress).length, 2);
        assert.equal(cardTotal(afterTimeouts.progress) - cardTotal(before.progress), 2);
        for (let repeat = 0; repeat < 3; repeat++) assert.equal(await sync(), true);
        assert.equal((await legacySnapshot()).revision, afterTimeouts.revision);
        console.log('Dino: two finished rounds and four timeouts on the old profile keep one Edge start; repeated syncs keep revision ' +
          afterTimeouts.revision);

        await complete();
        await waitRemaining(0);
        await waitQuota(0);
        const settled = await legacySnapshot();
        assert.equal(dinoLedger(settled.progress).length - dinoLedger(before.progress).length, 3);
        assert.equal(cardTotal(settled.progress) - cardTotal(before.progress), 3);
        const retry = dinoLedger(settled.progress).at(-1);
        assert.equal(retry.points, settled.progress.dino.last.score);
        assert.deepEqual([retry.points, settled.progress.dino.last.base, settled.progress.dino.last.bonus], [5, 5, 0]);
        assert.equal(balance(settled.progress) - balance(before.progress), 15);
        const ledger = snapshot => Object.values(snapshot.rewards.months).flatMap(month => [...month.completions, ...month.redemptions]);
        const earlier = new Map(ledger(before.progress).map(row => [row.id, row]));
        assert.ok(earlier.size > 0);
        for (const [id, row] of earlier) assert.deepEqual(ledger(settled.progress).find(entry => entry.id === id), row);
        for (const [id, count] of Object.entries(before.progress.dino.album.counts)) assert.ok(settled.progress.dino.album.counts[id] >= count);
        assert.equal(new Set(dinoLedger(settled.progress).map(row => row.roundId)).size, dinoLedger(settled.progress).length);
        await page.locator('#dino-two[disabled]').waitFor({ state: 'attached' });
        assert.equal(await page.locator('#dino-three').isDisabled(), true);
        const direct = await game(grant, '/game/rounds', 'POST',
          { round_id: 'ui-synthetic-dino-blocked', game: 'dino-ten', mode: 'play', duration_ms: 200_000 });
        assert.equal(direct.status, 409);
        assert.equal(direct.body.error, 'daily_limit');
        await page.reload();
        await openDino();
        await waitQuota(0);
        assert.equal(await sync(), true);
        assert.deepEqual(await legacySnapshot(), settled);
        assert.equal((await admin.query('SELECT count(*)::int AS count FROM family_direct.events WHERE profile_id=$1',
          [legacyProfile])).rows[0].count, 0);
        assert.deepEqual(errors, []);
        console.log(`Dino: the retry settles once (${retry.points} points, one card), the Edge balance is zero and blocks a direct start; reload and resync change nothing`);

        for (let index = 1; index <= 3; index++) {
          assert.equal((await game(grant, '/game/rounds', 'POST',
            { round_id: 'ui-synthetic-insect-' + index, game: 'insect-light', mode: 'play' })).status, 200);
        }
        const fourth = await game(grant, '/game/rounds', 'POST', { round_id: 'ui-synthetic-insect-4', game: 'insect-light', mode: 'play' });
        assert.equal(fourth.status, 409);
        assert.equal(fourth.body.error, 'daily_limit');
        console.log('Other games keep their limit on the Edge: three insect-light starts, the fourth refused');
      } finally { await browser.close(); }
    }
    simulatedTime = readClock();
    flowingFrom = null;

    const beforeRollback = await legacySnapshot();
    const finalTicket = (await issue()).body;
    const currentEdge = edge;
    const fallback = join(staging, 'rollback');
    await mkdir(fallback);
    archiveSource('0c171d7', fallback, ['dist', 'private', 'package.json']);
    const { publicGame: gameOnly } = await import(pathToFileURL(join(fallback, 'private/public-game.js')));
    const { edgePostgres: rollbackStore } = await import(pathToFileURL(join(fallback, 'private/edge-postgres.js')));
    await setAccess(primary, true);
    const optionalTicket = (await roleLogin(primary)).body;
    edge = gameOnly({ allowedOrigin: siteOrigin, identity: auth.identity, clockFor: () => readClock, usingStore: rollbackStore(edgePool, { collectionActivation: useActivation }) });
    assert.equal((await issue()).status, 404);
    assert.equal((await game(finalTicket)).status, 403);
    assert.equal((await game(optionalTicket)).status, 200);
    assert.deepEqual(await legacySnapshot(), beforeRollback);
    assert.equal((await admin.query(`SELECT has_table_privilege(
      'sudoku_family_edge', 'family_direct.parent_accounts', 'SELECT') AS old_acl`)).rows[0].old_acl, false);
    edge = currentEdge;
    assert.equal((await game((await issue()).body)).body.revision, beforeRollback.revision);
    assert.deepEqual(await legacySnapshot(), beforeRollback);
    assert.equal((await admin.query('SELECT count(*)::int AS count FROM family_direct.events WHERE profile_id=$1',
      [legacyProfile])).rows[0].count, 0);
    assert.equal(serverErrors, 0);
    console.log('Safe game-only Edge rollback and roll-forward preserved all account/profile/progress fields; parent-only access paused during rollback');
    break check;
  }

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

      // Normal Dino rounds use the fixed per-question clock; the saved seconds only reach old in-flight saves.
      await parentPage.getByText(/恐龙凑十：.*固定规则，没有可调时长。/).waitFor();
      assert.equal(await parentPage.getByLabel('恐龙凑十每局秒数').count(), 0);
      assert.equal((await parentCall(profilePath(imported) + '/play-settings', 'PUT', { seconds: 97 })).status, 200);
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
      await player.locator('.detective-shell').waitFor();
      await player.locator('button.detective-primary', { hasText: '开始看线索' }).click();
      await player.waitForFunction(() => JSON.parse(syntheticGame.storage.getItem()).protection.rounds
        .some(row => row.game === 'number-detective' && !row.end_reason));
      const detective = (await state(player)).protection.rounds.findLast(row => row.game === 'number-detective');
      // Cover the first watch so a comparable tray event exists without solving the whole round.
      await player.waitForTimeout(50);
      assert.ok(await sync(player));
      assert.ok(await sync(peer));
      await peer.waitForFunction(id => JSON.parse(syntheticGame.storage.getItem()).protection.rounds
        .some(round => round.round_id === id), detective.round_id);
      const ordinary = await query({ mode: 'play', game: 'number-detective' });
      assert.equal(ordinary.events.length, 0);
      assert.equal(ordinary.play_rounds.length, 1);
      assert.deepEqual(await download('下载当前页 JSON'), ordinary);

      // Parent credit and a per-game reset go through the parent Edge role only.
      const creditPath = profilePath(imported) + '/play-credit';
      const resetPath = profilePath(imported) + '/limits/number-detective/reset';
      assert.equal((await edgeCall(creditPath, 'POST', { credit_id: 'synthetic-game-credit', points: 5 }, ticket.token, true)).status, 401);
      assert.equal((await edgeCall(resetPath, 'POST', { reset_id: 'synthetic-game-reset', day: '2026-12-05' }, ticket.token, true)).status, 401);
      const balance = monthlyProgress((await parentCall(profilePath(imported) + '/play-state')).body.snapshot.rewards, dayOne).available;
      await parentPage.locator('[name=points]').fill('5');
      await button(parentPage, '给孩子加积分').click();
      await parentPage.getByText(`：可兑换 ${balance} + 5 = ${balance + 5} 分。确认加分？`).waitFor();
      await button(parentPage, '确认加分').click();
      await status(`已到账：${balance} + 5 = ${balance + 5} 分（2026-12）。`);
      await idle();
      await parentPage.getByText('家长加分 +5 分').waitFor();
      const direct = { credit_id: 'synthetic-direct-credit', points: 3 };
      const credited = await Promise.all([parentCall(creditPath, 'POST', direct), parentCall(creditPath, 'POST', direct)]);
      assert.deepEqual(credited.map(result => result.status), [200, 200]);
      assert.deepEqual(credited.map(result => result.body.duplicate).sort(), [false, true]);
      for (const page of [player, peer]) {
        assert.ok(await sync(page));
        await page.waitForFunction(() => syntheticGame.storage.getItem().includes('parent-credit:synthetic-direct-credit'));
        assert.equal(monthlyProgress((await state(page)).rewards, dayOne).available, balance + 8);
        assert.equal((await state(page)).score, 63);
      }
      const used = (await edgeCall('/game/limits', 'GET', undefined, ticket.token, true)).body.games['number-detective'];
      assert.equal(used.remaining.total, used.daily_limit - 1);
      simulatedTime += 1000;
      const resetRow = parentPage.locator('form[data-game=number-detective]');
      await resetRow.getByRole('button', { name: '重置今日次数' }).click();
      await parentPage.getByText(/的「数字小侦探」2026-12-05 的次数恢复到每日 \d+ 次？/).waitFor();
      await button(parentPage, '确认重置').click();
      await status(`已重置「数字小侦探」今天的次数。现在剩余 ${used.daily_limit} 次。`);
      await idle();
      const reopened = (await edgeCall('/game/limits', 'GET', undefined, ticket.token, true)).body.games['number-detective'];
      assert.equal(reopened.remaining.total, used.daily_limit);
      assert.equal((await parentCall(profilePath(imported) + '/limits')).body.games.sudoku.daily_limit, 8);
      assert.equal(await parentPage.getByText('家长加分 +3 分').count(), 0);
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
      console.log(engine + ' HTTPS parent login, settings, import, cross-device play, parent credit, per-game reset, filters, export, opt-in, stale batch and deletion passed');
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
