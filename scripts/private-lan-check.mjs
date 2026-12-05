import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { privateApi } from '../private/client.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { privateServer } from '../private/server.js';
import { openStore } from '../private/store.js';

const host = process.env.PRIVATE_STORE_HOST ?? '127.0.0.1';
const store = openStore(':memory:');
seedSynthetic(store);
assert.throws(() => privateServer(store, { host: '0.0.0.0' }), /assigned private IPv4/);
assert.throws(() => privateServer(store, { host: '8.8.8.8' }), /assigned private IPv4/);
const server = privateServer(store, { host }).listen(0, host);
await once(server, 'listening');
const port = server.address().port;
const base = 'http://' + host + ':' + port;
const path = profile => '/profiles/' + profile;
const api = privateApi({ base });
const response = (headers, localAddress) => new Promise((resolve, reject) => {
  get(base, { headers, localAddress }, result => {
    result.resume();
    resolve(result.statusCode);
  }).on('error', reject);
});
try {
  assert.equal(server.address().address, host);
  assert.equal(await response({ Origin: base }), 200);
  const hostRejected = await response({ Host: 'outside.invalid:' + port });
  const originRejected = await response({ Origin: 'https://outside.invalid' });
  assert.equal(hostRejected, 403);
  assert.equal(originRejected, 403);
  let otherSource = 'not applicable to loopback mode';
  if (host !== '127.0.0.1') {
    assert.equal(await response({}, '127.0.0.1'), 403);
    await assert.rejects(fetch('http://127.0.0.1:' + port + '/'));
    otherSource = 'off-subnet source 127.0.0.1 rejected with 403 and no loopback listener';
  }

  const parents = await Promise.all(roles.map(async role => {
    const login = await fetch(base + '/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(role),
    });
    assert.equal(login.status, 200);
    assert.equal(login.headers.get('cache-control'), 'no-store');
    assert.equal(login.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(login.headers.get('set-cookie'), null);
    assert.equal(login.headers.get('access-control-allow-origin'), null);
    return privateApi({ base, token: (await login.json()).token });
  }));
  const [a, b] = await Promise.all(parents.map(async parent => (await parent('/profiles'))[0].id));
  await assert.rejects(api('/profiles'), { status: 401 });
  await assert.rejects(parents[0](path(b) + '/consent', 'PUT', { enabled: true }), { status: 404 });
  await assert.rejects(parents[1](path(a) + '/limits'), { status: 404 });
  await assert.rejects(parents[0](path(a) + '/game-session', 'POST'), { status: 403, message: 'consent_required' });
  await parents[0](path(a) + '/consent', 'PUT', { enabled: true });
  const play = privateApi({ base, token: (await parents[0](path(a) + '/game-session', 'POST')).token });
  await play('/game/check', 'POST');
  await assert.rejects(play('/profiles'), { status: 403, message: 'wrong_role' });
  await parents[0](path(a) + '/limits/sudoku', 'PUT', { daily_limit: 1, observation_limit: 1, paused: false });
  const secondDevice = privateApi({ base, token: (await parents[0](path(a) + '/game-session', 'POST')).token });
  const reservation = { round_id: 'lan-test-round', game: 'sudoku', mode: 'play' };
  assert.equal((await play('/game/rounds', 'POST', reservation)).remaining.total, 0);
  assert.equal((await play('/game/rounds', 'POST', reservation)).resumed, true);
  assert.equal((await secondDevice('/game/limits')).games.sudoku.remaining.total, 0);
  await assert.rejects(secondDevice('/game/rounds', 'POST', { ...reservation, round_id: 'second-device-round' }),
    { status: 409, message: 'daily_limit' });
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM rounds WHERE round_id = ?").get(reservation.round_id).count, 1);

  const directory = new URL('../output/evidence/home-private-lan/', import.meta.url);
  await mkdir(directory, { recursive: true });
  await writeFile(new URL('lan-http.json', directory), JSON.stringify({
    bind: host, hostRejected, originRejected, otherSource, twoFamilies: true, noConsent: 403,
    credentialsInResponsesNoStore: true, cookiesOrCORS: false, repeatedReservationCount: 1, secondDeviceOverQuota: 409,
  }, null, 2) + '\n');
  console.log('PASS HTTP synthetic LAN · binding, off-origin requests, household separation and consent');
} finally {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  store.db.close();
}
