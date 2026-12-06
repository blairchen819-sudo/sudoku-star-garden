import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHmac, timingSafeEqual, X509Certificate } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, readdir, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createServer, request } from 'node:https';
import { createServer as createHttpServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { chromium, webkit } from 'playwright';
import { postgresConnection } from '../private/postgres-connection.js';
import { assertPrivateSchema } from '../private/postgres-policy.js';
import { postgresSession } from '../private/sql-session.js';
import { privateServer } from '../private/server.js';
import { supabaseAuth } from '../private/supabase-auth.js';
import { lanParentService, lanPrivileges } from '../private/lan-parent.js';
import { publicGame } from '../private/public-game.js';
import { collectionBrowserCheck } from './supabase-collection-browser.mjs';
import { edgePostgres } from '../private/edge-postgres.js';
import { eventRow, games, shanghaiDate } from '../private/events.js';
import { readFamily, exportPlaySave } from '../dist/family.js';
import { applyDraw } from '../dist/dino-album.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';

const dir = 'output/evidence/supabase-lan-parent/c3-evidence/';
await mkdir(dir, { recursive: true });
const raceOnly = process.env.PRIVATE_TEST_HOSTED_RACE_ONLY === '1';
const collectionOnly = process.env.PRIVATE_TEST_HOSTED_COLLECTION_ONLY === '1';
const loopbackOnly = process.env.PRIVATE_TEST_HOSTED_LOOPBACK_ONLY === '1' || collectionOnly;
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
let lanSql;
let edgePool;
const staging = await mkdtemp(join(tmpdir(), 'sudoku-public-config-'));
const readClock = () => simulatedTime;
const dayOne = Date.parse('2026-12-05T15:50:00.000Z');
const dayTwo = Date.parse('2026-12-05T16:05:00.000Z');
let simulatedTime = dayOne;
let edgeActivation;
let lanActivation;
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
  const lanUrl = await role('sudoku_family_lan');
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
  lanSql = await postgresSession({ databaseUrl: lanUrl, schema: 'family_direct', production: true, caFile,
    expectedRole: 'sudoku_family_lan', privileges: lanPrivileges, columnPrivileges: { game_accounts: ['enabled'] } });
  await assert.rejects(lanSql.run("UPDATE game_accounts SET profile_id='synthetic-alt'"), { code: '42501' });
  await assert.rejects(lanSql.run("INSERT INTO events (profile_id) VALUES ('synthetic-alt')"), { code: '42501' });
  await assert.rejects(lanSql.get('SELECT prune_expired_family_data()'), { code: '42501' });
  await assert.rejects(lanSql.run('UPDATE retention_policy SET collection_activation=NULL'), { code: '42501' });
  console.log('Migrations and role ACLs passed in real PostgreSQL protocol over ' + ssl.version);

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
  let siteEnabled = true;
  const siteDirectory = join(staging, 'site');
  const serverRoot = pathToFileURL(siteDirectory + '/');
  const siteOrigin = await listen(createHttpServer(async (req, res) => {
    if (!siteEnabled) return req.socket.destroy();
    const url = new URL(req.url, 'https://localhost');
    const path = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    if (path === '/index.html' && req.url === '/index.html') return res.writeHead(307, { Location: '/' }).end();
    const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg' };
    try {
      assert.match(path, /^\/[\w./-]+$/);
      const raw = await readFile(new URL(path.slice(1), serverRoot));
      res.writeHead(200, { 'Content-Type': types[path.split('.').at(-1)], 'Cache-Control': 'no-store' }).end(raw);
    } catch { res.writeHead(404).end(); }
  }), '127.0.0.1', 'http');
  const config = join(staging, 'config.json');
  await writeFile(config, JSON.stringify({ url: apiOrigin, key }), { mode: 0o600 });
  execFileSync(process.execPath, ['scripts/stage-supabase-direct.mjs', '--site', config], { stdio: 'inherit', env: { ...process.env, SUDOKU_STAGE_SITE_DIRECTORY: siteDirectory } });

  edge = publicGame({ allowedOrigin: siteOrigin, identity: auth.identity, clockFor: () => readClock,
    usingStore: edgePostgres(edgePool, { collectionActivation: useActivation }),
    logError: error => { serverErrors++; console.error('Synthetic Edge error', error.name, error.code); } });
  const newLan = async ({ host } = {}) => {
    const lanParent = await lanParentService(lanSql, auth, { clock: readClock, production: false, collectionActivation: () => lanActivation });
    return listen(privateServer(lanParent.store, { tls, lanParent, ...(host && { host }) }), host);
  };
  const lanOrigin = await newLan();
  const edgeCall = (path, method = 'GET', body, credential, isGrant = false) => call(apiOrigin, '/functions/v1/family' + path, {
    method, body, headers: { origin: siteOrigin,
      ...(credential && (isGrant ? { 'X-Sudoku-Game-Grant': credential } : { Authorization: 'Bearer ' + credential })) },
  });
  const lanCall = (path, method = 'GET', body, who = parent) => call(lanOrigin, '/api' + path, {
    method, body, headers: { Authorization: 'Bearer ' + authToken(who) },
  });
  const profilePath = who => '/profiles/' + who.profile;
  const setAccess = (who, enabled, guardian) =>
    lanCall(profilePath(who) + '/game-access', 'PUT', { enabled }, guardian);
  const roleLogin = who => edgeCall('/game/login', 'POST', undefined, authToken(who));
  const range = '?from=2026-12-05&to=2026-12-06';
  assert.equal((await lanCall('/policy')).body.collectionEnabled, false);
  assert.equal((await call(lanOrigin, '/api/profiles')).status, 401);
  assert.equal((await lanCall('/profiles', 'GET', undefined, primary)).status, 403);
  assert.equal((await lanCall(profilePath(other) + '/play-state')).status, 404);
  assert.equal((await lanCall(profilePath(primary) + '/consent', 'PUT', { enabled: true })).status, 403);
  assert.equal((await edgeCall('/game/check', 'POST', undefined, legacy.token, true)).status, 403);
  assert.equal((await roleLogin(oldAccount)).status, 403);
  assert.equal((await roleLogin(parent)).status, 403);
  assert.equal((await roleLogin(primary)).status, 403);
  assert.equal((await call(apiOrigin, '/auth/v1/signup', { method: 'POST', body: {}, headers: { apikey: key } })).status, 404);
  for (const [path, method] of [[profilePath(primary) + '/events' + range, 'GET'],
    [profilePath(primary) + '/export' + range, 'GET'], [profilePath(primary), 'DELETE']]) {
    const cases = [[authToken(primary), false], [authToken(parent), false], [legacy.token, true], [undefined, false]];
    for (const [token, asGrant] of cases) assert.equal((await edgeCall(path, method, undefined, token, asGrant)).status, 404);
  }
  const nonLanHeaders = [{ Host: 'outside.example.test' }, { Origin: siteOrigin }, { 'Sec-Fetch-Site': 'cross-site' }];
  for (const headers of nonLanHeaders) assert.equal((await call(lanOrigin, '/api/profiles', { headers })).status, 403);
  assert.throws(() => privateServer({ policy: {} }, { tls, lanParent: {}, publicOrigin: siteOrigin }), /direct HTTPS/);
  const interfaceAddress = !loopbackOnly && Object.values(networkInterfaces()).flat().find(row => row.family === 'IPv4' &&
    !row.internal && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(row.address));
  let nonSubnet;
  if (interfaceAddress) {
    const privateOrigin = await newLan({ host: interfaceAddress.address });
    for (const headers of [...nonLanHeaders, {}]) {
      const result = await call(privateOrigin, '/api/policy', { headers });
      assert.equal(result.status, Object.keys(headers).length ? 403 : 200);
    }
    try {
      nonSubnet = (await call(privateOrigin, '/api/policy', { localAddress: '127.0.0.1' })).status;
      assert.equal(nonSubnet, 403);
    } catch (error) {
      if (!['EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL', 'EINVAL'].includes(error.code)) throw error;
      nonSubnet = 'routing rejected TCP';
    }
  }
  console.log('Public role isolation, legacy denial and LAN Host/Origin passed');

  const results = [];
  for (const [engine, launcher] of (raceOnly || collectionOnly ? [] : Object.entries({ chromium, webkit }))) {
    simulatedTime = dayOne;
    const browser = await launcher.launch({ headless: true });
    try {
      results.push(await browserCheck(browser, engine));
      console.log(engine + ' external account and LAN browser flow passed');
    } finally { await browser.close(); }
  }
  assert.equal(serverErrors, 0);


  async function browserCheck(browser, engine) {
    const contexts = await Promise.all([
      browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 430, height: 930 } }),
      browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1024, height: 768 } }),
      browser.newContext({ ignoreHTTPSErrors: true, acceptDownloads: true }),
      browser.newContext({ ignoreHTTPSErrors: true }),
    ]);
    const [mobile, tablet, home, anonymous] = await Promise.all(contexts.map(context => context.newPage()));
    const [mobileContext, tabletContext] = contexts;
    const launch = (page, label) => page.getByRole('button', { name: label, exact: true });
    const state = page => page.evaluate(() => JSON.parse(syntheticGame.storage.getItem()));
    const grant = page => page.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')));
    const sync = page => page.evaluate(() => syntheticGame.sync());
    const accountStatus = page => page.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    const open = (page, name) => page.locator('#lobby a[href="#' + name + '"]').click();
    const back = page => page.locator('#choose-lobby').click();
    const start = page => page.locator('#new-game-options button').click();
    const idle = () => home.locator('#parent:not([aria-busy])').waitFor();
    const faults = [];
    for (const page of [mobile, tablet, home, anonymous]) {
      await page.clock.install({ time: dayOne });
      page.on('pageerror', error => {
        // WebKit reports the deliberately disconnected fetch as a CORS
        // diagnostic as well as rejecting fetch. Capture real page errors.
        if (engine !== 'webkit' || !/^\/127\.0\.0\.1:\d+\/functions\/v1\/family\/game\/limits due to access control checks\.$/.test(error.message)) {
          faults.push(error.message);
        }
      });
    }
    await tablet.addInitScript(apiOrigin => {
      const fetcher = window.fetch;
      window.fetch = async (url, options) => {
        const response = await fetcher(url, options);
        const fault = window.sudokuFault;
        if (fault && String(url) === apiOrigin + '/functions/v1/family/game/play-state' &&
            options?.method === 'PUT' && JSON.parse(options.body).operation_id === fault.operation) {
          fault.receipts.push([response.status, (await response.clone().json()).duplicate]);
          if (fault.receipts.length === 1) throw new TypeError('Synthetic lost receipt');
        }
        return response;
      };
    }, apiOrigin);

    for (const account of [primary, imported, alt]) {
      await admin.query('DELETE FROM family_direct.profiles WHERE id=$1', [account.profile]);
      await admin.query('INSERT INTO family_direct.profiles (id, family_id) VALUES ($1,$2)', [account.profile, account.family]);
      await admin.query('INSERT INTO family_direct.game_accounts (user_id, profile_id) VALUES ($1,$2)', [account.id, account.profile]);
    }
    // An accidental dual assignment remains unusable as a public game identity.
    await admin.query('INSERT INTO family_direct.game_accounts VALUES ($1,$2,true)', [parent.id, 'synthetic-dual']);
    assert.equal((await roleLogin(parent)).status, 403);
    await admin.query('DELETE FROM family_direct.game_accounts WHERE user_id=$1', [parent.id]);
    async function form(page, account, name) {
      await page.locator('[name=username]').fill(account.username);
      await page.locator('[name=password]').fill(account.password);
      await launch(page, name).click();
    }
    async function playLogin(page, account) {
      await form(page, account, '登录玩法账号');
      await page.locator('#private-shell').waitFor();
      assert.ok(await sync(page));
      await page.evaluate(() => dispatchEvent(new Event('online')));
      try { await accountStatus(page); }
      catch (error) {
        console.error('Account status at timeout:', await page.locator('#private-status').innerText());
        throw error;
      }
      assert.equal((await grant(page)).profile, account.profile);
    }
    async function pick(account) {
      await idle();
      await home.getByRole('combobox', { name: '切换家庭档案' }).selectOption(account.profile);
      await idle();
    }
    async function download(name) {
      const [file] = await Promise.all([home.waitForEvent('download'), launch(home, name).click()]);
      return JSON.parse(await readFile(await file.path()));
    }
    try {
      const anonymousRequests = [];
      anonymous.on('request', req => {
        if (req.url().startsWith(apiOrigin)) anonymousRequests.push(new URL(req.url()).pathname);
      });
      assert.equal((await anonymous.goto(siteOrigin + '/index.html')).url(), siteOrigin + '/');
      await anonymous.waitForFunction(() => document.querySelector('#public-offline-status').textContent.includes('已就绪'));
      assert.equal(await anonymous.getByRole('link', { name: '使用家庭玩法账号' }).count(), 1);
      try {
        siteEnabled = false;
        await anonymous.reload();
        assert.equal(await anonymous.getByRole('link', { name: '使用家庭玩法账号' }).count(), 1);
        assert.equal(await anonymous.evaluate(() => typeof globalThis.syntheticGame), 'undefined');
        assert.deepEqual(anonymousRequests, []);
      } finally { siteEnabled = true; }
      assert.equal((await fetch(siteOrigin + '/family/')).status, 404);
      console.log(engine + ' anonymous root cache passed');
      await mobile.goto(siteOrigin + '/play/');
      await form(mobile, primary, '登录玩法账号');
      await mobile.locator('#private-status').getByText('此玩法账号尚未获家长授权。').waitFor();

      await home.goto(lanOrigin);
      await form(home, parent, '登录');
      await idle();
      await pick(primary);
      await launch(home, '授权此玩法账号同步').click();
      await launch(home, '关闭账号同步').waitFor();
      await pick(imported);

      const old = readFamily(null, true);
      old.score = 63;
      old.parent.pin = { salt: 'synthetic', digest: 'a'.repeat(64) };
      old.dino.settings.seconds = 91;
      old.dino.album = applyDraw(old.dino.album, 'synthetic-draw', 2, [0, 0]).album;
      recordCompletion(old.rewards, 'synthetic-earn', 900, dayOne, 'sudoku');
      for (const name of ['旧站合成兑换', '合成新礼物']) setGift(old.rewards, null, name, 100);
      redeemGift(old.rewards, redemptionOffer(monthlyProgress(old.rewards, dayOne), old.rewards.gifts[0]), dayOne, 'synthetic-redeem');
      const oldRaw = JSON.parse(exportPlaySave(old));
      oldRaw.save.parent.pin = { salt: 'synthetic', digest: 'a'.repeat(64) };
      await home.locator('input[type=file]').setInputFiles({ name: 'synthetic.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(oldRaw)) });
      await home.locator('#status').getByText('普通玩法存档已迁入家庭档案。').waitFor();
      const exported = await download('下载普通玩法档案');
      assert.equal(exported.save.parent.pin, null);
      assert.equal(exported.save.dino.settings.seconds, 91);
      assert.equal(exported.save.score, 63);
      assert.equal(Object.keys(exported.save.dino.album.counts).length, 1);
      assert.equal(monthlyProgress(exported.save.rewards, dayOne).available, 800);
      assert.equal((await setAccess(imported, true)).status, 200);

      console.log(engine + ' LAN authorization and legacy import passed');
      await tablet.goto(siteOrigin + '/play/');
      await Promise.all([playLogin(mobile, primary), playLogin(tablet, primary)]);
      assert.notEqual((await grant(mobile)).token, (await grant(tablet)).token);
      assert.equal((await state(mobile)).protection.rounds.length, 0);
      const aGrant = (await grant(mobile)).token;
      const bGrant = (await grant(tablet)).token;
      for (const [path, method] of [[profilePath(primary) + '/events' + range, 'GET'],
        [profilePath(primary) + '/export' + range, 'GET'], [profilePath(primary), 'DELETE']]) {
        for (const [credential, isGrant] of [[aGrant, true], [authToken(primary), false], [authToken(parent), false]]) {
          assert.equal((await edgeCall(path, method, undefined, credential, isGrant)).status, 404);
        }
      }
      assert.equal((await edgeCall('/game/play-state')).status, 401);

      async function playDay(page) {
        await page.bringToFront();
        await open(page, 'sudoku');
        const begin = page.locator('#sudoku-start');
        await begin.or(page.locator('#board')).filter({ visible: true }).waitFor();
        if (await begin.isVisible()) await begin.click();
        const digit = await page.evaluate(async () => {
          const { puzzleForRound } = await import('/play/progress.js');
          const family = JSON.parse(syntheticGame.storage.getItem());
          const puzzle = puzzleForRound(family.level, family.rounds[family.level]);
          return puzzle.solution[puzzle.clues.findIndex(clue => !clue)];
        });
        await page.locator('#board .cell:not(.fixed)').first().click();
        await launch(page, String(digit)).click();
        await back(page);
        await open(page, 'dino');
        await page.locator('#dino-two').click();
        await page.locator('#dino-submit').waitFor();
        await back(page);
        await open(page, 'egg-delivery');
        await start(page);
        await page.locator('#new-game-play').getByRole('button', { name: '↑ 向上' }).waitFor();
        const egg = (await state(page)).protection.rounds.findLast(row => row.game === 'egg-delivery');
        const direction = { up: '↑ 向上', right: '→ 向右', down: '↓ 向下', left: '← 向左' };
        for (const step of egg.plan.route.steps) await launch(page, direction[step]).click();
        await back(page);
        await open(page, 'insect-light');
        await start(page);
        await launch(page, '点昆虫').click();
        await launch(page, '我会等一等').click();
        await launch(page, '开始正式一局').click();
        await page.waitForFunction(day => JSON.parse(syntheticGame.storage.getItem()).protection.rounds
          .some(row => row.game === 'insect-light' && row.plan && row.started_shanghai_date === day),
        shanghaiDate(new Date(simulatedTime).toISOString()));
        await back(page);
        await open(page, 'number-detective');
        await start(page);
        await page.locator('#new-game-play h3').waitFor();
        const detective = (await state(page)).protection.rounds.findLast(row => row.game === 'number-detective');
        await launch(page, String(detective.plan.questions[0].answer)).click();
        assert.ok(await sync(page));
        return detective;
      }
      console.log(engine + ' isolated public account login passed');
      const detective = await playDay(mobile);
      await back(mobile);
      assert.ok(await sync(mobile));
      assert.ok(await sync(tablet));
      await open(tablet, 'number-detective');
      await tablet.locator('#new-game-notice').getByText('已继续上一局。', { exact: true }).waitFor();

      async function pending(page) {
        const pendingSave = () => Object.keys(localStorage).filter(key => key.startsWith('synthetic-profile:') && key.includes(':account:'))
          .map(key => JSON.parse(localStorage.getItem(key))).find(record => record.pending)?.pending;
        await page.waitForFunction(pendingSave);
        return page.evaluate(pendingSave);
      }
      const operationCount = async operation => Number((await admin.query(
        'SELECT COUNT(*) FROM family_direct.play_operations WHERE profile_id=$1 AND operation_id=$2',
        [primary.profile, operation])).rows[0].count);
      await tabletContext.setOffline(true);
      await launch(tablet, String(detective.plan.questions[1].answer)).click();
      const pendingSave = await pending(tablet);
      assert.equal(await operationCount(pendingSave.operation_id), 0);
      await tablet.evaluate(operation => { window.sudokuFault = { operation, receipts: [] }; }, pendingSave.operation_id);
      await tabletContext.setOffline(false);
      await tablet.evaluate(() => dispatchEvent(new Event('online')));
      await tablet.waitForFunction(() => window.sudokuFault.receipts.length >= 2);
      const receipts = await tablet.evaluate(() => window.sudokuFault.receipts.slice(0, 2));
      assert.deepEqual(receipts, [[200, false], [200, true]]);
      assert.equal(await operationCount(pendingSave.operation_id), 1);
      assert.ok(await sync(tablet));
      await back(tablet);
      await sync(tablet);

      console.log(engine + ' first Shanghai day and lost receipt replay passed');
      simulatedTime = dayTwo;
      await Promise.all([mobile, tablet, home].map(page => page.clock.setSystemTime(dayTwo)));
      await mobile.reload();
      await mobile.locator('#private-shell').waitFor();
      assert.ok(await sync(mobile));
      await open(mobile, 'sudoku');
      await mobile.locator('#modes button', { hasText: '9×9' }).click();
      await mobile.locator('#levels [data-level=medium]').click();
      await mobile.locator('#sudoku-start').waitFor();
      await back(mobile);
      await playDay(mobile);
      const history = (await lanCall(profilePath(primary) + '/events' + range)).body;
      assert.equal(history.events.length, 0);
      assert.equal(history.play_rounds.length, 10);
      for (const day of ['2026-12-05', '2026-12-06']) {
        assert.deepEqual([...new Set(history.play_rounds.filter(row => row.start_shanghai_date === day).map(row => row.game))].sort(),
          [...games].sort());
      }
      await pick(primary);
      await home.locator('[name=from]').fill('2026-12-05');
      await home.locator('[name=to]').fill('2026-12-06');
      await launch(home, '查询流水').click();
      await home.locator('#results').getByText(/play_rounds/).waitFor();
      assert.deepEqual(await download('下载当前页 JSON'), history);

      await launch(tablet, '切换玩法账号').click();
      await playLogin(tablet, imported);
      assert.equal((await state(tablet)).score, 63);
      assert.equal((await state(tablet)).parent.pin, null);
      assert.equal((await state(tablet)).dino.settings.seconds, 91);
      assert.equal((await grant(mobile)).profile, primary.profile);
      await launch(tablet, '切换玩法账号').click();
      await playLogin(tablet, primary);
      assert.equal((await state(tablet)).score, (await state(mobile)).score);

      assert.equal((await setAccess(other, true)).status, 404);
      assert.equal((await setAccess(other, true, otherParent)).status, 200);
      const otherGrant = (await roleLogin(other)).body;
      const otherSnapshot = await edgeCall('/game/play-state', 'GET', undefined, otherGrant.token, true);
      assert.equal(otherSnapshot.body.snapshot.protection.rounds.length, 0);
      assert.equal((await edgeCall('/game/rounds/' + history.play_rounds[0].round_id + '/attach',
        'POST', undefined, otherGrant.token, true)).status, 404);
      assert.equal((await setAccess(other, false, otherParent)).status, 200);
      assert.equal((await setAccess(alt, true)).status, 200);
      await lanCall(profilePath(alt) + '/limits/egg-delivery', 'PUT', { daily_limit: 1, observation_limit: 0, paused: false });
      const raceGrants = await Promise.all([roleLogin(alt), roleLogin(alt)]);
      const concurrent = await Promise.all(raceGrants.map(({ body }, index) =>
        edgeCall('/game/rounds', 'POST', { round_id: 'ui-race-' + index, game: 'egg-delivery', mode: 'play' }, body.token, true)));
      assert.deepEqual(concurrent.map(row => row.status).sort(), [200, 409]);

      await mobileContext.setOffline(true);
      const row = (await state(mobile)).protection.rounds.findLast(item => item.game === 'number-detective');
      await launch(mobile, String(row.plan.questions[1].answer)).click();
      const stale = await pending(mobile);
      const staleGrant = await grant(mobile);
      await launch(home, '关闭账号同步').click();
      await launch(home, '授权此玩法账号同步').waitFor();
      assert.equal((await edgeCall('/game/play-state', 'PUT', { ...stale, epoch: staleGrant.epoch }, staleGrant.token, true)).status, 403);
      await launch(home, '授权此玩法账号同步').click();
      await launch(home, '关闭账号同步').waitFor();
      const newGame = (await roleLogin(primary)).body;
      assert.equal((await edgeCall('/game/play-state', 'PUT', { ...stale, epoch: staleGrant.epoch }, newGame.token, true)).status, 409);
      await mobileContext.setOffline(false);
      await mobile.evaluate(() => dispatchEvent(new Event('online')));
      await mobile.locator('#private-status').getByText(/会话已失效/).waitFor();
      assert.equal(await operationCount(stale.operation_id), 0);
      home.once('dialog', dialog => void dialog.accept());
      await launch(home, '删除合成档案').click();
      await home.getByRole('combobox', { name: '切换家庭档案' }).locator('option[value=synthetic-empty]').waitFor({ state: 'detached' });
      assert.equal((await edgeCall('/game/play-state', 'PUT', { ...stale, epoch: newGame.epoch }, newGame.token, true)).status, 401);
      assert.equal((await roleLogin(primary)).status, 403);
      assert.equal((await lanCall(profilePath(primary) + '/events' + range)).status, 404);
      assert.equal(await operationCount(pendingSave.operation_id), 0);
      assert.deepEqual(faults, []);
      return { engine, cleanStart: true, browserScopes: ['phone viewport', 'tablet viewport', 'LAN parent', 'anonymous'],
        fiveGamesBothShanghaiDays: true, anonymousRootOffline: true, receipts, concurrent: [200, 409],
        migration: ['score', 'reward redemption', 'dinosaur album', 'settings', 'PIN stripped'],
        accountSwitch: true, crossHouseholdGameDenied: true, staleEpochRejected: true, deletionVerified: true, operationalRowCount: history.play_rounds.length };
    } finally {
      await Promise.all(contexts.map(context => context.close()));
    }
  }

  // A separate synthetic policy exercises the original event dictionary and
  // distinguishes detailed events from the ordinary play history above.
  simulatedTime = dayOne;
  const observe = alt;
  const observedPath = profilePath(observe);
  assert.equal((await setAccess(observe, true)).status, 200);
  const consentPath = observedPath + '/consent';
  const askConsent = () => lanCall(consentPath, 'PUT', { enabled: true });
  const activation = randomUUID();
  const setActivation = value => admin.query('UPDATE family_direct.retention_policy SET collection_activation=$1 WHERE singleton=1', [value]);
  const assertClosed = async () => {
    assert.equal((await lanCall('/policy')).body.collectionEnabled, false);
    assert.equal((await askConsent()).status, 403);
    assert.equal((await roleLogin(observe)).body.collect, false);
  };
  edgeActivation = lanActivation = activation;
  await assertClosed(); // no approved retention
  await assert.rejects(admin.query('INSERT INTO family_direct.retention_policy VALUES (1, 7)'), { code: '23514' });
  await admin.query('INSERT INTO family_direct.retention_policy (singleton, approved_days, collection_activation) VALUES (1, 14, $1)', [activation]);
  edgeActivation = lanActivation = undefined;
  await assertClosed(); // valid database policy without server configuration
  edgeActivation = lanActivation = 'true';
  await assertClosed();
  edgeActivation = lanActivation = randomUUID();
  await assertClosed();
  edgeActivation = lanActivation = activation;
  assert.equal((await lanCall('/policy')).body.collectionEnabled, true);
  const preConsent = (await roleLogin(observe)).body;
  assert.equal(preConsent.collect, false);
  assert.equal((await edgeCall('/game/rounds', 'POST',
    { round_id: 'opt-in-required', game: 'sudoku', mode: 'observation', difficulty: 'warmup' }, preConsent.token, true)).status, 403);
  assert.equal((await lanCall(profilePath(other) + '/consent', 'PUT', { enabled: true })).status, 404);
  assert.equal((await lanCall(observedPath + '/consent', 'PUT', { enabled: true })).status, 200);
  assert.equal((await edgeCall('/game/check', 'POST', undefined, preConsent.token, true)).status, 403);
  const first = (await roleLogin(observe)).body;
  assert.equal(first.collect, true);
  await lanCall(observedPath + '/limits/sudoku', 'PUT', { daily_limit: 6, observation_limit: 2, paused: false });
  const roundId = 'ui-observe-test';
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
  const detailed = (await lanCall(observedPath + '/events' + eventQuery)).body;
  const expected = input.map(event => eventRow(event, { profile_id: observe.profile, game: 'sudoku', mode: 'observation' },
    new Date(dayTwo).toISOString())).reverse();
  assert.equal(detailed.assignments.length, 1);
  assert.equal(detailed.play_rounds.length, 0);
  const asExported = row => Object.fromEntries(Object.entries(row).map(([name, value]) =>
    [name, ['response', 'hint', 'feedback', 'details'].includes(name) ? JSON.parse(value) : value]));
  assert.deepEqual(detailed.events.map(({ gap_before, start_shanghai_date, ...row }) => row), expected.map(asExported));
  assert.deepEqual((await lanCall(observedPath + '/export' + eventQuery)).body, detailed);
  assert.equal((await lanCall(observedPath + '/events' + range + '&mode=play')).body.events.length, 0);
  assert.equal((await lanCall(observedPath + '/consent', 'PUT', { enabled: false })).status, 200);
  assert.equal((await edgeCall('/game/events', 'POST', input, first.token, true)).status, 403);
  assert.equal((await lanCall(observedPath + '/events' + eventQuery)).body.events.length, 2);
  assert.equal((await setAccess(imported, true)).status, 200);
  const reservationChecks = [];
  const phaseOne = '8f305a6d20aa646c54e97c00f4c8a78c5e0042d4';
  const archive = execFileSync('git', ['archive', phaseOne, 'dist'], { maxBuffer: 50_000_000 });
  assert.equal(spawnSync('tar', ['-x', '-C', staging], { input: archive }).status, 0);
  const v14 = '6240dd68cc98b863f01d49e1ce3e2f02c365adba';
  const publicV14 = join(staging, 'public-v14');
  await mkdir(publicV14);
  const v14Archive = execFileSync('git', ['archive', v14, 'dist'], { maxBuffer: 50_000_000 });
  assert.equal(spawnSync('tar', ['-x', '-C', publicV14], { input: v14Archive }).status, 0);
  const stage = source => execFileSync(process.execPath,
    ['scripts/stage-supabase-direct.mjs', '--site', config, ...(source ? [source] : [])],
    { stdio: 'inherit', env: { ...process.env, SUDOKU_STAGE_SITE_DIRECTORY: siteDirectory } });
  for (const [version, source] of (collectionOnly ? [] : [['v12', undefined], ['board-first-edit', join(staging, 'dist')]])) {
    stage(source);
    for (const [engine, launcher] of Object.entries({ chromium, webkit })) {
      const browser = await launcher.launch({ headless: true });
      try { reservationChecks.push(await sudokuReservationCheck(browser, engine, version)); }
      finally { await browser.close(); }
      console.log(engine + ' ' + version + ' Sudoku first-move reservation race passed');
    }
  }
  const collectionRuns = [];
  const deletedAccounts = [];
  const v14Dist = join(publicV14, 'dist');
  stage(v14Dist);
  const rootCss = await readFile(join(v14Dist, 'style.css'));
  assert.ok(rootCss.equals(await readFile(join(siteDirectory, 'style.css'))));
  assert.ok(rootCss.equals(await readFile(join(siteDirectory, 'play/style.css'))));
  for (const path of ['game.js', 'play/game.js']) {
    assert.match(await readFile(join(siteDirectory, path), 'utf8'), /board\.classList\.toggle\('complete', Boolean\(award\)\)/);
  }
  if (!raceOnly) {
    assert.equal((await setAccess(other, true, otherParent)).status, 200);
    for (const [engine, launcher] of Object.entries({ chromium, webkit })) {
      const account = await user('synthetic-collection-' + engine, parent.family, 'synthetic-collection-' + engine);
      await admin.query('INSERT INTO family_direct.profiles (id,family_id) VALUES ($1,$2)', [account.profile, account.family]);
      await admin.query('INSERT INTO family_direct.game_accounts VALUES ($1,$2,true)', [account.id, account.profile]);
      const browser = await launcher.launch({ headless: true });
      try {
        const data = await collectionBrowserCheck({ browser, engine, account, parent, other, otherParent, apiOrigin, siteOrigin,
          lanOrigin, lanCall, edgeCall, roleLogin, dayOne, dayTwo, setClock: time => { simulatedTime = time; } });
        const deleted = await admin.query(`SELECT (SELECT COUNT(*) FROM family_direct.events WHERE profile_id=$1)::int AS events,
          (SELECT COUNT(*) FROM family_direct.observation_assignments WHERE profile_id=$1)::int AS assignments,
          (SELECT COUNT(*) FROM family_direct.play_rounds WHERE profile_id=$1)::int AS play_rounds`, [account.profile]);
        assert.deepEqual(deleted.rows, [{ events: 0, assignments: 0, play_rounds: 0 }]);
        deletedAccounts.push(account);
        data.deletion.databaseRows = deleted.rows[0];
        await writeFile(dir + engine + '-events.json', JSON.stringify(data, null, 2) + '\n');
        collectionRuns.push({ engine, baseline: v14, totals: data.totals, replay: data.replay, deletion: data.deletion });
      } finally { await browser.close(); }
      console.log(engine + ' v14 five-game collection and replay passed');
    }
  }

  // Exercise the database kill switch even with process environments unchanged.
  assert.equal((await askConsent()).status, 200);
  const active = (await roleLogin(observe)).body;
  const staleRound = { round_id: 'before-operational-off', game: 'sudoku', mode: 'observation', difficulty: 'easy' };
  const staleStarted = await edgeCall('/game/rounds', 'POST', staleRound, active.token, true);
  assert.equal(staleStarted.status, 200);
  const stalePlan = staleStarted.body.plan;
  const staleBatch = [{ ...input[0], round_id: staleRound.round_id, event_id: 'queued-before-off',
    item_id: stalePlan.item_id, frozen_ref: stalePlan.item_id, difficulty: stalePlan.difficulty,
    bank_version: stalePlan.bank_version, condition: stalePlan.condition, presentation_order: stalePlan.presentation_order }];
  edgeActivation = lanActivation = undefined;
  await assertClosed();
  assert.equal((await edgeCall('/game/events', 'POST', staleBatch, active.token, true)).body.error, 'collection_disabled');
  edgeActivation = lanActivation = activation;
  await setActivation(null);
  await assertClosed();
  assert.equal((await edgeCall('/game/events', 'POST', staleBatch, active.token, true)).body.error, 'session_revoked');
  assert.equal((await edgeCall('/game/rounds', 'POST', staleRound, active.token, true)).status, 403);
  edgeActivation = lanActivation = randomUUID();
  await setActivation(edgeActivation);
  assert.equal((await roleLogin(observe)).body.collect, false);
  assert.equal((await askConsent()).status, 200);
  const resumed = (await roleLogin(observe)).body;
  assert.equal(resumed.collect, true);
  assert.equal((await edgeCall('/game/events', 'POST', staleBatch, resumed.token, true)).status, 404);
  assert.equal((await edgeCall('/game/rounds', 'POST', staleRound, resumed.token, true)).body.error, 'round_revoked');
  assert.equal((await lanCall(observedPath + '/events' + eventQuery)).body.events.length, 2);
  await setActivation(null);
  const rollback = join(staging, 'rollback-code');
  await mkdir(rollback);
  const previousCode = execFileSync('git',
    ['archive', '5686610e1c4eaff44de99acc136d45b45bd31ba3', 'private', 'dist', 'package.json'],
    { maxBuffer: 50_000_000 });
  assert.equal(spawnSync('tar', ['-x', '-C', rollback], { input: previousCode }).status, 0);
  const oldEdge = (await import(pathToFileURL(join(rollback, 'private/edge-postgres.js')))).edgePostgres;
  const oldPublicGame = (await import(pathToFileURL(join(rollback, 'private/public-game.js')))).publicGame;
  edge = oldPublicGame({ allowedOrigin: siteOrigin, identity: auth.identity, clockFor: () => readClock,
    usingStore: oldEdge(edgePool), logError: error => { serverErrors++; console.error('Rollback Edge error', error.name, error.code); } });
  const rollbackGrant = (await roleLogin(observe)).body;
  assert.equal(rollbackGrant.collect, false);
  assert.equal((await edgeCall('/game/events', 'POST', staleBatch, rollbackGrant.token, true)).body.error, 'collection_disabled');
  const oldLanParent = (await import(pathToFileURL(join(rollback, 'private/lan-parent.js')))).lanParentService;
  const oldServer = (await import(pathToFileURL(join(rollback, 'private/server.js')))).privateServer;
  const rollbackLan = await oldLanParent(lanSql, auth, { clock: readClock, allowCollection: false });
  const rollbackLanOrigin = await listen(oldServer(rollbackLan.store, { tls, lanParent: rollbackLan }));
  const rollbackConsent = await call(rollbackLanOrigin, '/api' + observedPath + '/consent', {
    method: 'PUT', body: { enabled: true }, headers: { Authorization: 'Bearer ' + authToken(parent) },
  });
  assert.equal(rollbackConsent.body.error, 'collection_disabled');
  for (const account of deletedAccounts) assert.equal((await roleLogin(account)).status, 403);
  console.log('Shared activation, invalid/missing configuration, rollback and stale batch fences passed');

  async function sudokuReservationCheck(browser, engine, version) {
    simulatedTime = dayOne;
    const account = await user('synthetic-race-' + engine + '-' + version, parent.family, 'synthetic-race-' + engine + '-' + version);
    await admin.query('INSERT INTO family_direct.profiles (id,family_id) VALUES ($1,$2)', [account.profile, account.family]);
    await admin.query('INSERT INTO family_direct.game_accounts VALUES ($1,$2,true)', [account.id, account.profile]);
    const path = profilePath(account);
    assert.equal((await lanCall(path + '/consent', 'PUT', { enabled: true })).status, 200);
    assert.equal((await lanCall(path + '/limits/sudoku', 'PUT', { daily_limit: 1, observation_limit: 0, paused: false })).status, 200);
    const contexts = await Promise.all([1, 2].map(() => browser.newContext({ ignoreHTTPSErrors: true })));
    const [page, peer] = await Promise.all(contexts.map(context => context.newPage()));
    const boardState = p => p.evaluate(() => {
      const raw = JSON.parse(syntheticGame.storage.getItem());
      return { values: raw.rounds[raw.level].values, protection: raw.protection.rounds };
    });
    const button = (p, name) => p.getByRole('button', { name, exact: true });
    const grant = p => p.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')));
    const apiGame = async (p, endpoint, method = 'GET', body) => edgeCall(endpoint, method, body, (await grant(p)).token, true);
    const rights = async () => (await lanCall(path + '/limits')).body.games.sudoku.remaining.total;
    const history = async () => (await lanCall(path + '/events' + range + '&game=sudoku')).body;
    const board = p => p.locator('#board');
    const cell = p => p.locator('#board .cell:not(.fixed)').first();
    async function login(p, identity = account) {
      await p.locator('[name=username]').fill(identity.username);
      await p.locator('[name=password]').fill(identity.password);
      await button(p, '登录玩法账号').click();
      await p.locator('#private-shell').waitFor();
    }
    async function enter(p) {
      if (!await p.locator('#sudoku').isVisible()) await p.locator('#lobby a[href="#sudoku"]').click();
      await p.locator('#sudoku').waitFor();
    }
    async function start(p) {
      if (version === 'v12') return p.locator('#sudoku-start').click();
      await cell(p).click();
      await button(p, '1').click();
    }
    const holds = new Map();
    async function beforeHold(p) {
      let release;
      let receipt;
      let timeout;
      const released = new Promise(resolve => { release = resolve; });
      const captured = new Promise((resolve, reject) => {
        receipt = resolve;
        timeout = setTimeout(() => reject(new Error('Timed out holding the Sudoku preview')), 15_000);
      });
      holds.set(p, async result => {
        clearTimeout(timeout);
        receipt(result);
        await released;
      });
      await p.evaluate(() => { window.holdSudokuPreview = true; });
      return { captured, async finish() {
        clearTimeout(timeout);
        holds.delete(p);
        release();
        await p.evaluate(() => { window.holdSudokuPreview = false; });
      } };
    }
    async function verifyEmpty(p, values) {
      assert.equal(await rights(), 1);
      const data = await history();
      assert.deepEqual(data.play_rounds, []);
      assert.deepEqual(data.events, []);
      assert.deepEqual(await boardState(p), { values, protection: [] });
    }
    try {
      for (const p of [page, peer]) {
        await p.exposeFunction('reportSudokuPreview', async result => holds.get(p)?.(result));
        await p.addInitScript(apiOrigin => {
          const fetcher = window.fetch;
          window.fetch = async (url, options) => {
            const response = await fetcher(url, options);
            if (window.holdSudokuPreview && String(url) === apiOrigin + '/functions/v1/family/game/rounds' &&
                options?.method === 'POST') {
              await window.reportSudokuPreview({ status: response.status, body: await response.clone().json() });
            }
            return response;
          };
        }, apiOrigin);
        await p.clock.install({ time: dayOne });
        await p.goto(siteOrigin + '/play/');
        await login(p);
      }
      const before = (await boardState(page)).values;
      for (const interruption of ['lobby', 'refresh', 'account-switch']) {
        await enter(page);
        const hold = await beforeHold(page);
        try {
          await start(page);
          const preview = await hold.captured;
          assert.equal(preview.status, 200);
          assert.equal(preview.body.provisional, true);
          await verifyEmpty(page, before);
          if (interruption === 'lobby') {
            await page.locator('#choose-lobby').click();
            await page.locator('#sudoku').waitFor({ state: 'hidden' });
          } else if (interruption === 'refresh') {
            await page.reload();
            await page.locator('#private-shell').waitFor();
            await page.locator('#choose-lobby').click();
            await page.locator('#sudoku').waitFor({ state: 'hidden' });
          } else {
            await button(page, '切换玩法账号').click();
            await login(page, imported);
            assert.notEqual((await grant(page)).profile, account.profile);
          }
        } finally { await hold.finish(); }
        if (interruption === 'account-switch') {
          await button(page, '切换玩法账号').click();
          await login(page);
        }
        await verifyEmpty(page, before);
        console.log(engine + ' ' + version + ' discarded preview during ' + interruption);
      }

      await enter(page);
      await enter(peer);
      // A second device can ask for the very same preview without claiming quota.
      const roundId = await peer.evaluate(() => {
        const family = JSON.parse(syntheticGame.storage.getItem());
        return 'ui-' + family.rounds[family.level].id.replaceAll(':', '-');
      });
      const preview = await apiGame(peer, '/game/rounds', 'POST', { round_id: roundId, game: 'sudoku', mode: 'play' });
      assert.equal(preview.body.provisional, true);
      await verifyEmpty(page, before);
      const peerAuthority = await grant(peer);
      const blankSnapshot = await peer.evaluate(() => JSON.parse(syntheticGame.storage.getItem()));
      const level = blankSnapshot.level;
      blankSnapshot.protection.rounds.push({ game: 'sudoku', mode: 'play', level,
        round_id: blankSnapshot.rounds[level].id, started_at: dayOne, started_shanghai_date: '2026-12-05', end_reason: null });
      const { revision } = (await apiGame(peer, '/game/play-state')).body;
      const forgedEmpty = await apiGame(peer, '/game/play-state', 'PUT', { operation_id: 'synthetic-empty-move',
        revision, snapshot: blankSnapshot, epoch: peerAuthority.epoch });
      assert.equal(forgedEmpty.status, 409);
      assert.equal(forgedEmpty.body.error, 'sudoku_move_required');
      await verifyEmpty(page, before);
      let firstPacket;
      let parallelReplay;
      const firstResponse = page.waitForResponse(response => {
        const request = response.request();
        return request.url() === apiOrigin + '/functions/v1/family/game/play-state' && request.method() === 'PUT' &&
          request.postDataJSON().snapshot.protection.rounds.length === 1;
      });
      page.on('request', request => {
        if (request.url() !== apiOrigin + '/functions/v1/family/game/play-state' || request.method() !== 'PUT') return;
        const packet = request.postDataJSON();
        if (!firstPacket && packet.snapshot.protection.rounds.length === 1) {
          firstPacket = packet;
          parallelReplay = apiGame(peer, '/game/play-state', 'PUT', packet);
        }
      });
      if (version === 'v12') {
        await start(page);
        await board(page).waitFor();
        await verifyEmpty(page, before);
      }
      await cell(page).click();
      await button(page, '1').dblclick();
      await page.waitForFunction(() => JSON.parse(syntheticGame.storage.getItem()).protection.rounds.length === 1);
      assert.ok(await page.evaluate(() => syntheticGame.sync()));
      const after = await boardState(page);
      assert.notDeepEqual(after.values, before);
      assert.equal(after.protection.length, 1);
      assert.equal(await rights(), 0);
      const data = await history();
      assert.equal(data.play_rounds.length, 1);
      assert.deepEqual(data.events.map(row => row.event_type), ['start', 'present', 'edit']);
      assert.equal(new Set(data.events.map(row => row.event_id)).size, 3);
      const [browserResponse, concurrentResponse] = await Promise.all([firstResponse, parallelReplay]);
      assert.equal(browserResponse.status(), 200);
      assert.equal(concurrentResponse.status, 200);
      assert.deepEqual([Number((await browserResponse.json()).duplicate), Number(concurrentResponse.body.duplicate)].sort(), [0, 1]);
      const replay = await apiGame(peer, '/game/play-state', 'PUT', firstPacket);
      assert.equal(replay.status, 200);
      assert.equal(replay.body.duplicate, true);
      // A peer's stale navigation-only draft can conflict once. The account
      // client must adopt the winning board and sync without another charge.
      await peer.evaluate(() => syntheticGame.sync());
      await peer.waitForFunction(values => {
        const remote = JSON.parse(syntheticGame.storage.getItem());
        return JSON.stringify(remote.rounds[remote.level].values) === JSON.stringify(values);
      }, after.values);
      assert.ok(await peer.evaluate(() => syntheticGame.sync()));
      assert.equal(await rights(), 0);
      assert.deepEqual(await history(), data);
      return { version, engine, discardedReadOnlyPreviews: ['lobby', 'reload', 'account switch'],
        billedOnFirstEdit: true, doubleTap: 1, simultaneousDevices: ['accepted', 'duplicate'], secondDeviceReplay: 'duplicate', events: ['start', 'present', 'edit'] };
    } finally { await Promise.all(contexts.map(context => context.close())); }
  }

  assert.equal(serverErrors, 0);
  const evidenceName = raceOnly ? 'reservation-verification.json' : collectionOnly ? 'collection-verification.json' : 'verification.json';
  await writeFile(dir + evidenceName, JSON.stringify({ postgres: ssl.version, migrations, restrictedRoles: true, transactionalMigrationRollback: true,
    acl: 'PostgreSQL role checks, no PostgREST service', auth: 'isolated signed fixture, no hosted GoTrue',
    privateInterfaceListener: Boolean(interfaceAddress), nonSubnet, disallowedHostAndOrigin: 403, publicParentRoutes: 404,
    browser: results, reservationChecks, collectionRuns, v14CompletionStylePreservedInBothBundles: true,
    collectionPolicy: { missingRetention: 'closed', invalidRetention: 'rejected', missingEnvironment: 'closed',
      invalidEnvironment: 'closed', mismatchedActivation: 'closed', beforeOptIn: 'closed', afterOptIn: 'open',
      killSwitch: 'closed', oldGrant: 403, oldBatchWithNewGrant: 404, applicationRollbackTo5686610: 'closed',
      deletedProfilesAfterRollback: 'unavailable' },
    syntheticDictionary: { count: 2, days: detailed.events.map(row => row.shanghai_date),
      ordered: true, duplicate: [true, true], equalityOfExportAndQuery: true, afterConsentRevocation: 403 } }, null, 2) + '\n');
  console.log('Synthetic dictionary ordering, Shanghai rollover, export and event deduplication passed');
} finally {
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  await edgePool?.end();
  await lanSql?.close();
  await admin.end();
  await rm(staging, { recursive: true, force: true });
}
