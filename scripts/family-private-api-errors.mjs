import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import playwright from 'playwright';
import { exportPlaySave, readFamily } from '../dist/play/family.js';

const engine = process.argv[2] ?? 'webkit';
const base = 'c09cd7f3fa34b11cb6fc3bf7c88b0a7f418a5ec2';
const dist = new URL('../dist/', import.meta.url);
const archived = new Map(['client.js', 'account-sync.js', 'events.js'].map(file => [file,
  execFileSync('git', ['show', base + ':dist/' + file], { cwd: new URL('../', import.meta.url) })]));
const json = 'application/json';
const text = 'text/plain';
const faults = {
  json401: [401, json, { error: 'unauthenticated' }],
  plainJson401: [401, text, { error: 'unauthenticated' }],
  gateway401: [401, json, { code: 'INVALID_JWT', message: 'Invalid JWT' }],
  gateway401Message: [401, json, { message: 'Unauthorized' }],
  json403: [403, json, { error: 'origin_denied' }],
  gateway403: [403, json, { message: 'Forbidden' }],
  gateway403Code: [403, json, { code: 'NO_ACCESS', message: 'Forbidden' }],
  json409: [409, json, { error: 'save_conflict' }],
  plainJson409: [409, text, { error: 'save_conflict' }],
  rateLimit: [429, json, { error: 'login_limited' }],
  dailyLimit: [409, json, { error: 'daily_limit' }],
  json500: [500, json, { error: 'internal_error' }],
  plain502: [502, text, 'Bad Gateway'],
  gateway503: [503, json, { message: 'Service Unavailable' }],
  slow401: [401, json, { error: 'unauthenticated' }, 'Unauthorized'],
  slow403: [403, json, { error: 'session_revoked' }, 'session_revoked'],
  slowWithoutReason: [503, json, { error: 'store_busy' }, ''],
  jsonRevoked: [403, json + '; charset=utf-8', { error: 'session_revoked' }],
  plainJsonRevoked: [403, text, { error: 'session_revoked' }],
  malformedRevoked: [403, json, '{'],
  emptyError: [403, json, { error: '' }],
  null401: [401, json, null],
  null403: [403, json, null],
  null500: [500, json, null],
};

const authority = JSON.parse(exportPlaySave(readFamily(null, true), { includeOnline: true })).save;
const server = createServer(async (request, response) => {
  const { pathname: path } = new URL(request.url, 'http://127.0.0.1');
  if (path === '/fixture') return response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>API fixture</title>');
  if (path === '/null-auth/auth/v1/token') return response.writeHead(401, { 'Content-Type': json }).end('null');
  if (path === '/auth/v1/token') {
    return response.writeHead(401, { 'Content-Type': json })
      .end(JSON.stringify({ error_code: 'invalid_credentials', message: 'Invalid credentials' }));
  }
  if (path === '/api/authoritative') {
    return response.writeHead(200, { 'Content-Type': json }).end(JSON.stringify({ revision: 2, snapshot: authority }));
  }
  if (path.startsWith('/api/')) {
    const fixture = faults[path.slice('/api/'.length)];
    if (!fixture) return response.writeHead(404).end();
    const [status, type, value, delayReason] = fixture;
    const raw = typeof value === 'string' ? value : JSON.stringify(value);
    if (delayReason !== undefined) {
      response.writeHead(status, delayReason, { 'Content-Type': type });
      response.write(raw[0]);
      const timer = setTimeout(() => response.end(raw.slice(1)), 2200);
      response.once('close', () => clearTimeout(timer));
      return;
    }
    return response.writeHead(status, { 'Content-Type': type }).end(raw);
  }
  if (!/^\/[\w./-]+\.js$/.test(path) || path.includes('..')) return response.writeHead(404).end();
  const useArchive = path.startsWith('/v22/');
  const file = path.slice(useArchive ? '/v22/'.length : 1);
  try {
    const source = useArchive ? archived.get(file) : await readFile(new URL(file, dist));
    if (!source) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(source);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    response.writeHead(404).end();
  }
}).listen(0, '127.0.0.1');

let browser;
try {
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await playwright[engine].launch({ headless: true });
  const page = await browser.newPage({ ...playwright.devices['iPad Mini'] });
  await page.goto(origin + '/fixture');
  const compare = (prefix) => page.evaluate(async ({ names, prefix, authority }) => {
    const { configurePrivateApi, privateApi, PrivateStoreError } = await import(prefix + '/client.js');
    const { createAccountSync } = await import(prefix + '/account-sync.js');
    const request = privateApi({ timeout: 500 });
    async function shape(call) {
      try {
        await call();
        throw new Error('The test endpoint unexpectedly succeeded');
      } catch (error) {
        return { name: error.name, status: error.status ?? null, message: error.message,
          typed: error instanceof PrivateStoreError, apiCode: error.apiCode ?? null };
      }
    }
    const errors = {};
    for (const name of names) errors[name] = await shape(() => request('/' + name));
    const conflicts = {};
    for (const name of ['json409', 'plainJson409']) {
      const key = 'fixture-account-' + name;
      localStorage.setItem(key, JSON.stringify({ epoch: 7, revision: 1, local: JSON.stringify(authority),
        pending: { operation_id: 'fixture', revision: 1, snapshot: { ...authority, score: 99 } } }));
      const seen = [];
      const sync = createAccountSync({ key, grant: { epoch: 7 }, async request(_path, method, body) {
        seen.push(method ?? 'GET');
        return request(method === 'PUT' ? '/' + name : '/authoritative', method, body);
      }, beforeAdopt: async () => {}, changed: () => {} });
      const completed = await sync.sync();
      const adopted = JSON.parse(localStorage.getItem(key));
      conflicts[name] = { seen, completed, outbox: sync.pending(), notice: sync.notice(),
        revision: adopted.revision, saved: JSON.parse(sync.storage.getItem()) };
    }
    configurePrivateApi({ url: location.origin, key: 'synthetic-probe' });
    errors.directLogin = await shape(() => privateApi()('/login', 'POST', { username: 'fixture', password: 'fixture' }));
    configurePrivateApi({ url: location.origin + '/null-auth', key: 'synthetic-probe' });
    errors.directLoginNull = await shape(() => privateApi()('/login', 'POST', { username: 'fixture', password: 'fixture' }));
    return { errors, conflicts };
  }, { names: Object.keys(faults), prefix, authority });

  const before = await compare('/v22');
  const after = await compare('');
  for (const [name, actual] of Object.entries(after.errors)) {
    const { apiCode, ...shape } = actual;
    const { apiCode: oldCode, ...baseline } = before.errors[name];
    assert.equal(oldCode, null, name);
    assert.deepEqual(shape, baseline, name);
    const [status, type, value, delayReason] = faults[name] ?? [401, json];
    const expectedCode = delayReason === undefined && type.startsWith(json) && typeof value?.error === 'string' && value.error
      ? value.error : null;
    assert.equal(apiCode, expectedCode, name);
    if (value === null) {
      assert.equal(shape.name, 'TypeError');
      assert.equal(shape.status, null);
    } else if (['plain502', 'malformedRevoked'].includes(name)) {
      assert.equal(shape.name, 'SyntaxError');
      assert.equal(shape.status, null);
    } else {
      assert.equal(shape.typed, true);
      assert.equal(shape.status, status);
    }
    console.log(engine, name, 'matches v22', JSON.stringify(actual));
  }
  assert.equal(after.errors.slowWithoutReason.message, 'http_error');
  assert.deepEqual(after.errors.directLoginNull, after.errors.directLogin);
  assert.deepEqual(after.conflicts, before.conflicts);
  for (const [name, conflict] of Object.entries(after.conflicts)) {
    assert.deepEqual(conflict.seen, ['PUT', 'GET']);
    assert.equal(conflict.completed, false);
    assert.equal(conflict.outbox, false);
    assert.equal(conflict.revision, 2);
    assert.match(conflict.notice, /其他设备或家长先更新/);
    assert.deepEqual(conflict.saved, authority);
    console.log(engine, name, 'conflict PUT → GET adopted authoritative revision 2 and emptied outbox');
  }
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
