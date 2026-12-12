import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { checkServerIdentity } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { shanghaiDate } from '../private/events.js';
import { openStore } from '../private/store.js';

const revision = process.argv[2];
assert.match(revision ?? '', /^[a-f0-9]{40}$/, 'Supply the verified rollback source revision');
const candidate = fileURLToPath(new URL('../', import.meta.url));
const fixture = await mkdtemp(join(tmpdir(), 'sudoku-lan-delivery-'));
const state = join(fixture, 'state');
const rollback = join(fixture, 'rollback-program');
const host = process.env.PRIVATE_TEST_LAN_HOST ?? '127.0.0.1';
const cert = join(fixture, 'cert.pem');
const key = join(fixture, 'key.pem');
const initial = join(fixture, 'init.json');
const credentials = { username: 'lan-fixture-first', password: 'Fixture-Only-First-Account!' };
const other = { username: 'lan-fixture-second', password: 'Fixture-Only-Other-Account!' };
let server;
let origin;
let ca;

async function start(source, port, config = {}) {
  server = spawn(process.execPath, ['scripts/private-dev.mjs'], {
    cwd: source, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...config, PRIVATE_STORE_DIR: state, PRIVATE_STORE_MODE: 'production', PRIVATE_STORE_DRIVER: 'sqlite',
      PRIVATE_STORE_ACCOUNT_SYNC: '1', PRIVATE_STORE_PORT: String(port), PRIVATE_STORE_HOST: host,
      PRIVATE_STORE_TLS_KEY: key, PRIVATE_STORE_TLS_CERT: cert },
  });
  let stderr = '';
  server.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const lines = createInterface({ input: server.stdout });
  try {
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) });
    const match = /^Production private store: (https:\/\/[^/]+)\/$/.exec(line);
    assert.ok(match, line);
    origin = match[1];
    return Number(new URL(origin).port);
  } catch (error) {
    throw new Error('Fixture startup failed: ' + stderr, { cause: error });
  } finally {
    lines.close();
  }
}

async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, 'exit', { signal: AbortSignal.timeout(10000) });
  assert.ok(server.kill('SIGTERM'));
  assert.deepEqual(await exited, [null, 'SIGTERM']);
}

function api(path, { method = 'GET', body, token, localAddress, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(origin + '/api' + path, {
      ca, agent: false, method, localAddress, checkServerIdentity: (_, peer) => checkServerIdentity(host, peer),
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      signal: AbortSignal.timeout(5000),
    }, response => {
      let json = '';
      response.setEncoding('utf8').on('data', chunk => { json += chunk; });
      response.on('end', () => {
        try { resolve({ status: response.statusCode, body: JSON.parse(json) }); }
        catch (error) { reject(error); }
      });
      response.on('error', reject);
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

async function expect(status, path, options) {
  const result = await api(path, options);
  assert.equal(result.status, status, path + ' ' + JSON.stringify(result.body));
  return result.body;
}
const login = body => expect(200, '/login', { method: 'POST', body });
const approved = { PRIVATE_STORE_APPROVED_RETENTION_DAYS: '8' };

try {
  execFileSync(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-days', '1', '-subj', '/CN=' + host, '-addext', 'subjectAltName=IP:' + host,
    '-keyout', key, '-out', cert], { stdio: 'ignore' });
  ca = await readFile(cert);
  await writeFile(initial, JSON.stringify(credentials), { mode: 0o600 });
  const port = await start(candidate, 0, { PRIVATE_STORE_INIT_PARENT_FILE: initial });
  assert.deepEqual(await expect(200, '/policy'), { production: true, retentionDays: null, collectionEnabled: false, accountSync: true });
  const file = join(state, 'family-production.sqlite');
  assert.equal((await stat(state)).mode & 0o777, 0o700);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const { token: firstParent } = await login(credentials);
  const [first] = await expect(200, '/profiles', { token: firstParent });
  const a = '/profiles/' + first.id;
  assert.equal(first.consent, 0);
  assert.equal((await expect(403, a + '/consent', { method: 'PUT', body: { enabled: true }, token: firstParent })).error, 'collection_disabled');
  assert.equal((await expect(403, a + '/game-session', { method: 'POST', token: firstParent })).error, 'collection_disabled');
  const before = await expect(200, a + '/account-session', { method: 'POST', token: firstParent });
  assert.equal(before.collect, false);
  await expect(200, '/game/play-state', before);
  await stop();
  await assert.rejects(api('/policy'), { code: 'ECONNREFUSED' });
  await rm(initial);

  // The second family is synthetic and inserted only in this isolated state directory.
  const store = openStore(file, Date.now, { production: true, accountSync: true });
  try { store.createFamily(other.username, other.password); } finally { await store.close(); }
  await start(candidate, port, approved);
  const { token: firstToken } = await login(credentials);
  const { token: secondToken } = await login(other);
  const [second] = await expect(200, '/profiles', { token: secondToken });
  const b = '/profiles/' + second.id;
  const day = shanghaiDate(new Date().toISOString());
  const filters = '?from=' + day + '&to=' + day;
  for (const [path, token, round_id] of [[a, firstToken, 'fixture-deleted'], [b, secondToken, 'fixture-kept']]) {
    await expect(200, path + '/consent', { method: 'PUT', body: { enabled: true }, token });
    const grant = await expect(200, path + '/account-session', { method: 'POST', token });
    const { started_at_utc } = await expect(200, '/game/rounds', { method: 'POST', token: grant.token,
      body: { round_id, game: 'sudoku', mode: 'play' } });
    const event = { event_id: round_id, round_id, seq: 1, phase: 'formal', category: 'play',
      bank_version: 'fixture', schema_version: 1, event_type: 'start', occurred_at_utc: started_at_utc };
    if (path === a) {
      const wrongHost = { Host: 'outside.invalid:' + port };
      await expect(403, path + '/events' + filters, { token, headers: wrongHost });
      await expect(403, '/game/events', { token: grant.token, method: 'POST', body: [event], headers: wrongHost });
      if (host !== '127.0.0.1') {
        await expect(403, path + '/events' + filters, { token, localAddress: '127.0.0.1' });
        await expect(403, '/game/events', { token: grant.token, method: 'POST', body: [event], localAddress: '127.0.0.1' });
      }
      assert.equal((await expect(200, path + '/events' + filters, { token })).events.length, 0);
    }
    await expect(200, '/game/events', { method: 'POST', token: grant.token, body: [event] });
  }
  const kept = await expect(200, b + '/events' + filters, { token: secondToken });
  assert.equal(kept.events.length, 1);
  const deletedGrant = await expect(200, a + '/account-session', { method: 'POST', token: firstToken });
  await expect(200, a, { method: 'DELETE', token: firstToken });
  await stop();
  await assert.rejects(api('/policy'), { code: 'ECONNREFUSED' });

  await mkdir(rollback);
  const archive = join(fixture, 'source.tar');
  execFileSync('git', ['archive', '--output=' + archive, revision], { cwd: candidate });
  assert.equal(spawnSync('tar', ['-xf', archive, '-C', rollback]).status, 0);
  for (const [source, config, collectionEnabled] of [[rollback, {}, false], [candidate, approved, true]]) {
    await start(source, port, config);
    assert.deepEqual(await expect(200, '/policy'), { production: true, retentionDays: 8, collectionEnabled, accountSync: true });
    const { token } = await login(credentials);
    assert.deepEqual(await expect(200, '/profiles', { token }), []);
    await expect(404, a + '/export' + filters, { token });
    await expect(401, '/game/check', { method: 'POST', token: deletedGrant.token });
    const renewed = await login(other);
    assert.deepEqual(await expect(200, b + '/events' + filters, renewed), kept);
    if (!collectionEnabled) {
      assert.equal((await expect(403, b + '/consent', { ...renewed, method: 'PUT', body: { enabled: true } })).error, 'collection_disabled');
      assert.equal((await expect(200, b + '/account-session', { ...renewed, method: 'POST' })).collect, false);
    }
    await stop();
  }
  const output = new URL('../output/evidence/lan-delivery/', import.meta.url);
  await mkdir(output, { recursive: true });
  const proof = { rollbackSource: revision, sqliteProductionFlags: true, initializedOnBlankDirectory: true,
    directoryMode: '0700', databaseMode: '0600', noPolicyBlocksCollection: true, retainedPolicyDays: 8,
    stopConnectionRefused: true, deletedProfile: 404, deletedGrant: 401, otherFamilyEventsPreserved: kept.events.length,
    restoredSourceOnly: true, bind: host, wrongHostReadWrite: 403,
    offSubnetReadWrite: host === '127.0.0.1' ? 'not exercised in loopback mode' : 403 };
  await writeFile(new URL('lifecycle.json', output), JSON.stringify(proof, null, 2) + '\n');
  console.log('PASS isolated SQLite launch, stop, source rollback, deletion, retained policy and Host/source checks');
} finally {
  await stop();
  await rm(fixture, { recursive: true, force: true });
}
