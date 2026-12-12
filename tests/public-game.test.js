import assert from 'node:assert/strict';
import test from 'node:test';
import { publicGame } from '../private/public-game.js';
import { routes } from '../private/routes.js';
import { RequestError } from '../private/events.js';

const id = 'known-synthetic-profile';
const origin = 'https://synthetic.example.test';
const deniedRoutes = routes.filter(([, , role]) => role !== 'game');
function concrete(pattern) {
  return pattern.source.slice(6, -1)
    .replaceAll('\\/', '/')
    .replace('(events|export)', 'events')
    .replaceAll('([\\w.-]+)', id)
    .replace('[a-f0-9]{64}', 'a'.repeat(64))
    .replace('(' + 'a'.repeat(64) + ')', 'a'.repeat(64));
}

test('public Edge rejects all LAN and legacy parent routes before Auth and DB', async () => {
  const unexpected = () => assert.fail('Parent route touched Auth or DB');
  const handle = publicGame({ allowedOrigin: origin, identity: unexpected, usingStore: unexpected, logError: unexpected });
  for (const [method, path] of [
    ...deniedRoutes.map(([verb, pattern]) => [verb, concrete(pattern)]),
    ['GET', '/profiles/' + id + '/export'], ['GET', '/profiles/' + id + '/game-access'],
    ['PUT', '/profiles/' + id + '/game-access'], ['GET', '/policy'],
  ]) {
    assert.match(path, /^\/(profiles|policy|login)/);
    for (const credentials of [{ Authorization: 'Bearer synthetic.parent.jwt' },
      { 'X-Sudoku-Game-Grant': 'a'.repeat(64) }, {}]) {
      for (const verb of [method, 'OPTIONS']) {
        const response = await handle(new Request('https://api.test/functions/v1/family' + path,
          { method: verb, headers: { origin, ...credentials } }));
        assert.equal(response.status, 404, method + ' ' + path);
      }
    }
  }
});

test('loopback trial pages may call the family API', async () => {
  const handle = publicGame({ allowedOrigin: origin, identity: () => assert.fail(), usingStore: () => assert.fail() });
  const local = 'http://127.0.0.1:8765';
  const response = await handle(new Request('https://api.test/functions/v1/family/game/check', {
    method: 'OPTIONS', headers: { origin: local },
  }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), local);
  const blocked = await handle(new Request('https://api.test/functions/v1/family/game/check', {
    method: 'OPTIONS', headers: { origin: 'http://127.0.0.1.evil.test' },
  }));
  assert.equal(blocked.status, 403);
  assert.equal(await blocked.json().then(body => body.error), 'origin_denied');
});

test('guest and LAN/paired game grants do not authorize public gameplay', async () => {
  const handle = publicGame({
    allowedOrigin: origin, identity: () => assert.fail(),
    usingStore: (clock, work) => work({ auth: () => ({ account: true }) }, { get: () => undefined }),
  });
  const url = 'https://api.test/functions/v1/family/game/check';
  for (const [headers, status] of [[{}, 401], [{ Authorization: 'Bearer parent.jwt.synthetic' }, 401],
    [{ 'X-Sudoku-Game-Grant': 'a'.repeat(64) }, 403], [{ Origin: 'https://wrong.test' }, 403]]) {
    assert.equal((await handle(new Request(url, { method: 'POST', headers }))).status, status);
  }
});

const emptyStream = () => new ReadableStream({ start(controller) { controller.close(); } });
const hosted = (url, method, headers, body) => new Request(url, body === undefined ? { method, headers }
  : { method, headers, body, duplex: 'half' });

test('the legacy shell hold is opt-in and only stops authenticated account reads', async () => {
  let hold = false;
  let authorized = true;
  let account = true;
  let revoked = false;
  let reads = 0;
  const authority = { revision: 8, snapshot: { score: 40 } };
  const handle = publicGame({
    allowedOrigin: origin, identity: async () => 'synthetic-parent',
    legacyStarHold: () => hold,
    usingStore: (_, work) => work({
      auth: () => {
        if (revoked) throw new RequestError(403, 'session_revoked');
        return { account, paired: !account, epoch: 2 };
      },
      accountRead: () => { reads++; return authority; },
      accountWrite: (_, body) => ({ revision: body.revision + 1 }),
    }, { get: sql => authorized && sql.includes('public_game_sessions') }),
    usingParentStore: (_, work) => work({ parentPlay: () => authority }, { get: () => ({ family_id: 'synthetic-family' }) }),
  });
  const path = 'http://127.0.0.1/functions/v1/family/game/play-state';
  const headers = { origin, 'X-Sudoku-Game-Grant': 'a'.repeat(64) };
  const request = (query = '', options = {}) => handle(new Request(path + query, { headers, ...options }));
  assert.deepEqual(await (await request()).json(), authority);
  hold = true;
  const denied = await request();
  assert.equal(denied.status, 503);
  assert.equal(denied.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await denied.json(), { error: 'shell_upgrade_required' });
  assert.equal((await request('?stars=v1')).status, 503);
  assert.equal(reads, 1);
  assert.deepEqual(await (await request('?stars=v2')).json(), authority);
  assert.equal((await request('', { headers: { ...headers, origin: 'https://wrong.test' } })).status, 403);
  assert.equal((await request('?stars=v2', { headers: { origin } })).status, 401);
  const options = await request('?stars=v2', { method: 'OPTIONS' });
  assert.equal(options.status, 204);
  assert.equal(options.headers.get('access-control-allow-headers'), 'authorization, apikey, content-type, x-sudoku-game-grant, x-sudoku-parent-grant');
  const put = epoch => request('', { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 8, epoch }) });
  assert.deepEqual(await (await put(2)).json(), { revision: 9 });
  assert.equal((await put(1)).status, 409);
  revoked = true;
  assert.deepEqual(await (await request()).json(), { error: 'session_revoked' });
  revoked = false;
  authorized = false;
  assert.equal((await request('?stars=v2')).status, 403);
  authorized = true;
  account = false;
  assert.equal((await request()).status, 403);
  const parent = await handle(new Request('http://127.0.0.1/functions/v1/family/profiles/' + id + '/play-state', {
    headers: { origin, authorization: 'Bearer parent.token.synthetic' },
  }));
  assert.deepEqual(await parent.json(), authority);
  account = true;
  hold = false;
  assert.deepEqual(await (await request()).json(), authority);
  assert.deepEqual(await (await request('?stars=v2')).json(), authority);
  assert.equal(reads, 4);
});

test('bodyless POSTs accept the hosted Deno empty stream; JSON routes stay strict', async () => {
  const { requireThat } = await import('../private/events.js');
  const users = { 'parent.one.jwt': 'parent-1', 'parent.two.jwt': 'parent-2' };
  const parentSql = {
    get: async (query, ...args) => {
      if (query.includes('public_parent_accounts')) return { family_id: args[0] === 'parent-1' ? 'fam-1' : 'fam-2' };
      if (query.includes('parent_play_enabled')) return args[0] === 'fam-1' && args[1] === id ? { enabled: true, epoch: 0 } : undefined;
      if (query.includes('issue_parent_play')) return { epoch: 0, expires_at: '2026-12-06T10:00:00.000Z', consent: 0 };
      assert.fail(query);
    },
  };
  const store = { policy: { accountSync: true, collectionEnabled: false } };
  const handle = publicGame({
    allowedOrigin: origin,
    identity: async token => { requireThat(users[token], 'unauthenticated', 401); return users[token]; },
    usingParentStore: (clock, work) => work(store, parentSql),
    usingStore: (clock, work) => work({
      auth: async () => ({ account: true, token_hash: 'h', profile_id: id, family_id: 'fam-1', epoch: 0 }),
    }, { get: async () => ({ 1: 1 }) }),
  });
  const base = 'https://api.test/functions/v1/family';
  const ticket = base + '/profiles/' + id + '/account-session';
  const parentOne = { origin, Authorization: 'Bearer parent.one.jwt' };
  for (const [headers, body, status] of [
    [parentOne, emptyStream(), 200],
    [parentOne, undefined, 200],
    [{ ...parentOne, 'Content-Type': 'application/json' }, '{}', 200],
    [{ origin }, emptyStream(), 401],
    [{ origin, Authorization: 'Bearer parent.two.jwt' }, emptyStream(), 404],
    [{ ...parentOne, 'Content-Type': 'text/plain' }, 'x', 415],
  ]) {
    const response = await handle(hosted(ticket, 'POST', headers, body));
    assert.equal(response.status, status, JSON.stringify([headers, body && typeof body]));
    if (status === 200) assert.match((await response.json()).token, /^[a-f0-9]{64}$/);
  }
  assert.equal((await handle(hosted(base + '/profiles/' + id + '/parent-play', 'PUT', parentOne, emptyStream()))).status, 415);

  const game = { origin, 'X-Sudoku-Game-Grant': 'a'.repeat(64) };
  for (const [path, method, body, status] of [
    ['/game/check', 'POST', emptyStream(), 200],
    ['/game/check', 'POST', 'x', 415],
    ['/game/rounds/' + id + '/attach', 'POST', emptyStream(), null],
    ['/game/play-state', 'PUT', emptyStream(), 415],
  ]) {
    const response = await handle(hosted(base + path, method, game, body));
    if (status === null) assert.notEqual(response.status, 415, path);
    else assert.equal(response.status, status, path);
  }
});
