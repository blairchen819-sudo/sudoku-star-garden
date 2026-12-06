import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import playwright from 'playwright';

const engine = process.argv[2] ?? 'webkit';
const dist = new URL('../dist/', import.meta.url);
const html = await readFile(new URL('play/index.html', dist), 'utf8');
const dialogs = /<div class="star-dialogs">[\s\S]*?<\/dialog>\s*<\/div>/.exec(html)[0];
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  if (path === '/fixture') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
      .end('<button id="star-album-open">星座</button>' + dialogs);
    return;
  }
  if (!/^\/[\w/-]+\.js$/.test(path)) return response.writeHead(404).end();
  try {
    const source = await readFile(new URL(path.slice(1), dist));
    response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(source);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    response.writeHead(404).end();
  }
}).listen(0, '127.0.0.1');

let browser;
try {
  await once(server, 'listening');
  browser = await playwright[engine].launch({ headless: true });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/fixture');
  const outcome = await page.evaluate(async () => {
    const { createAccountSync } = await import('/account-sync.js');
    const { clearProfileQueues, localGrantClosed, profilePrefix } = await import('/client.js');
    const { readFamily, serializeFamily } = await import('/play/family.js');
    const { setupFamilyStars } = await import('/play/family-stars.js');
    const healthy = readFamily(null, true);
    const snapshot = JSON.parse(serializeFamily(healthy));
    const key = profile => profilePrefix(profile) + 'account:sudoku-star-garden-v6';
    const a = key('synthetic-alpha');
    const b = key('synthetic-beta');
    const album = a + ':constellations';
    const sibling = b + ':constellations';
    const oldGrant = { profile: 'synthetic-alpha', epoch: 3 };
    const newGrant = { ...oldGrant, epoch: 4 };
    const siblingData = JSON.stringify({ epoch: 3, base: { counts: { 'constellation-cas': 2 } } });
    const previousSeed = '1'.repeat(32);
    const previousAlbum = { epoch: 3, base: { counts: { 'constellation-ori': 3 } }, seed: previousSeed };
    const oldRecord = JSON.stringify({ epoch: 3, revision: 7, local: '{broken json' });
    const calls = [];
    const notices = [];
    const adopt = [];
    function sync(key, grant) {
      return createAccountSync({ key, grant,
        request: async (path, method, body) => { calls.push([path, method, body]); return { revision: 7, snapshot }; },
        beforeAdopt: async save => { adopt.push(save.version); },
        changed: () => notices.push('view'),
      });
    }
    localStorage.setItem(a, oldRecord);
    localStorage.setItem(b, oldRecord);
    localStorage.setItem(sibling, siblingData);
    const old = sync(a, oldGrant);
    const beforeRepair = old.readStars();
    const recovered = await old.sync();
    const local = JSON.parse(old.storage.getItem());
    localStorage.setItem(album, JSON.stringify(previousAlbum));
    const fresh = sync(a, newGrant);
    const view = setupFamilyStars(a, { account: true, accountEpoch: 4, readStars: fresh.readStars }, () => {});
    view.refresh(healthy);
    const rendered = document.getElementById('star-album-progress').textContent;
    const newAlbum = JSON.parse(localStorage.getItem(album));
    old.clear();
    const oldClosePreservesNew = localStorage.getItem(album) === JSON.stringify(newAlbum);

    localStorage.setItem(a, oldRecord);
    localStorage.setItem(album, JSON.stringify(previousAlbum));
    clearProfileQueues(localStorage, oldGrant.profile, { epoch: newGrant.epoch });
    const epochCleared = localStorage.getItem(a) === null && localStorage.getItem(album) === null;
    const oldClosed = localGrantClosed(localStorage, oldGrant);
    const newOpen = !localGrantClosed(localStorage, newGrant);
    view.refresh(healthy);
    fresh.clear();
    const revokeCleared = localStorage.getItem(album) === null;
    localStorage.setItem(album, JSON.stringify({ base: previousAlbum.base, seed: previousSeed }));
    clearProfileQueues(localStorage, oldGrant.profile, { epoch: newGrant.epoch });
    const unversionedCleared = localStorage.getItem(album) === null;
    localStorage.setItem(album, JSON.stringify({ seed: previousSeed }));
    fresh.clear();
    const unversionedRevokeCleared = localStorage.getItem(album) === null;
    const siblingUntouched = localStorage.getItem(sibling) === siblingData && localStorage.getItem(b) === oldRecord;
    return {
      beforeRepair, recovered, local, snapshot, calls, notices, adopt, rendered, newEpoch: newAlbum.epoch,
      discardedSeed: newAlbum.seed !== previousSeed, oldClosePreservesNew, epochCleared, oldClosed, newOpen,
      revokeCleared, unversionedCleared, unversionedRevokeCleared, siblingUntouched,
    };
  });
  assert.deepEqual(outcome.beforeRepair, { legacy: undefined, confirmed: {}, pending: {} });
  assert.equal(outcome.recovered, true);
  assert.deepEqual(outcome.local, outcome.snapshot);
  assert.deepEqual(outcome.calls, [['/game/play-state', undefined, undefined]]);
  assert.deepEqual(outcome.notices, ['view']);
  assert.deepEqual(outcome.adopt, [4]);
  assert.equal(outcome.rendered, '已收集 0 / 36');
  assert.equal(outcome.newEpoch, 4);
  for (const field of ['discardedSeed', 'oldClosePreservesNew', 'epochCleared', 'oldClosed', 'newOpen',
    'revokeCleared', 'unversionedCleared', 'unversionedRevokeCleared', 'siblingUntouched']) assert.equal(outcome[field], true, field);
  console.log(engine + ': malformed inner JSON recovered at the same remote revision without a write');
  console.log(engine + ': new epoch hides old cards and seed, epoch change and revocation remove the copy, other profile untouched');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
