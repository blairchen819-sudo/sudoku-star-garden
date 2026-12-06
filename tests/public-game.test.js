import assert from 'node:assert/strict';
import test from 'node:test';
import { publicGame } from '../private/public-game.js';
import { routes } from '../private/routes.js';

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
