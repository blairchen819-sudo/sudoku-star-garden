import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import playwright from 'playwright';
import { applyDraw } from '../dist/dino-album.js';
import { exportPlaySave, FAMILY_SAVE_KEY, readFamily, serializeFamily } from '../dist/family.js';
import { PUBLIC_STAR_ASSETS } from '../dist/games-common.js';
import { loadLibrary } from '../dist/library.js';
import { awardCompletion, editCell, ensureRound, newRound, puzzleForRound } from '../dist/progress.js';
import { STAR_CARD_IDS, STAR_WEIGHTS, starCardFor, starResultFor } from '../dist/star-album.js';
import { routes } from '../private/routes.js';
import { flow } from '../private/sql-flow.js';
import { openStore } from '../private/store.js';
import { stageLocalSite } from './local-staged-site.mjs';

const engine = process.argv[2] ?? 'webkit';
const upgradeRace = process.argv.includes('--race');
const base = '28c1b5b575f2dac72b63bb46fb7cde520e1b2934';
const directory = await mkdtemp(join(tmpdir(), 'family-stars-ipad-'));
const evidence = 'output/evidence/ipad-old-art/revision-1/' + (upgradeRace ? 'race-' : '') + engine;
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp',
  json: 'application/json', txt: 'text/plain', mp3: 'audio/mpeg' };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const ids = (await loadLibrary('warmup')).slice(0, 4).map(([id]) => id);
await loadLibrary('easy');
const seeds = Array.from({ length: 65536 }, (_, i) => i.toString(16).padStart(32, '0'));
const rare = new Set(STAR_WEIGHTS.filter(card => card.weight === 5).map(card => card.id));
const familySeed = seeds.find(seed => {
  const id = starResultFor(seed, ids[0]);
  return id && rare.has(id) && STAR_CARD_IDS.indexOf(id) >= 12 &&
    !starResultFor(seed, ids[1]) && starResultFor(seed, ids[2]) === id;
});
const publicSeed = seeds.find(seed => !starResultFor(seed, ids[0]));
assert.ok(familySeed && publicSeed && familySeed !== publicSeed);
const initial = (seed, count) => {
  const family = readFamily(null, true);
  const round = family.rounds.easy = newRound('easy');
  const solution = puzzleForRound('easy', round).solution;
  round.values = [...solution];
  assert.ok(awardCompletion(family, 'easy', solution));
  ensureRound(family, 'warmup');
  const warmup = family.rounds.warmup;
  const warmupPuzzle = puzzleForRound('warmup', warmup);
  editCell(warmup, warmup.values.indexOf(0), 0, 1 << (warmupPuzzle.solution[warmup.values.indexOf(0)] - 1));
  family.dino.album = applyDraw(family.dino.album, 'synthetic-older-dino-card', 2, [1]).album;
  family.dino.settings.seconds = 48;
  family.constellations = { seed, counts: Object.fromEntries(STAR_CARD_IDS.slice(0, 12)
    .map((id, i) => [id, i === 0 ? count : 1])), pending: [round.id] };
  return family;
};
const oldFamily = initial(familySeed, 3);
const oldPublic = initial(publicSeed, 6);
oldPublic.parent.pin = '7491';
assert.equal(oldFamily.rounds.warmup.id, ids[0]);
const oldPending = oldFamily.rounds.easy.id;
const collectedBefore = STAR_CARD_IDS[0];

const store = openStore(':memory:', Date.now, { accountSync: true, atomicSudoku: true });
const credential = { username: 'synth-ipad', password: 'LoopbackFixtureOnly' };
const { profile } = await store.access(() => store.createFamily(credential.username, credential.password));
const parent = await store.access(flow(function* () {
  const login = yield store.login(credential);
  return yield store.auth(login.token, 'parent');
}));
await store.importPlay(parent, profile, JSON.parse(exportPlaySave(oldFamily)));
await store.setLimit(parent, profile, 'sudoku', { daily_limit: 10, observation_limit: 0, paused: false });
const oldRemote = await store.parentPlay(parent, profile);
oldFamily.protection = oldRemote.snapshot.protection;
const stableSaveKey = 'synthetic-profile:' + profile + ':account:' + FAMILY_SAVE_KEY;
const albumKey = stableSaveKey + ':constellations';
const older = join(directory, 'released');
await mkdir(older);
execFileSync('tar', ['-x', '-C', older], { input: execFileSync('git', ['archive', base, 'dist'], { maxBuffer: 1 << 25 }) });

let origin;
let side = 'old';
let offline = false;
let redirectMode = 'canonical';
let loginRequests = 0;
let holdRound;
let release;
let heldRequest;
let refuseRound;
let loseReceipt;
const writes = [];
const faults = [];
const familyCredits = '/play/media/constellations/credits';
const publicCredits = '/media/constellations/credits';
const json = (response, value, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' })
  .end(JSON.stringify(value));

const server = createServer(async (request, response) => {
  const { pathname: path } = new URL(request.url, origin);
  try {
    if (offline) return response.destroy();
    if (upgradeRace && side === 'new') {
      if (path === '/play/offline-worker.js' || path.endsWith('/game/play-state')) {
        console.log('network', Date.now(), request.method, path);
      }
      if (path === familyCredits + '.html') await new Promise(resolve => setTimeout(resolve, 1800));
    }
    if (path === '/fixture') return response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Synthetic iPad fixture</title>');
    if (path.startsWith('/auth/v1/') || path.startsWith('/functions/v1/family')) {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString();
      const body = raw ? JSON.parse(raw) : undefined;
      assert.doesNotMatch(raw, /constellation|starRound|starPending|starConfirmed|starHistory|star-seed/i);
      assert.ok(!raw.includes(familySeed) && !raw.includes(publicSeed));
      if (path === '/auth/v1/token') {
        loginRequests++;
        const login = await store.access(() => store.login({ username: body.email.split('@')[0], password: body.password }));
        return json(response, { access_token: login.token });
      }
      const tail = path.slice('/functions/v1/family'.length);
      if (tail === '/game/login') {
        const grant = await store.access(flow(function* () {
          const session = yield store.auth(request.headers['x-sudoku-game-grant'], 'parent');
          return yield store.accountSession(session, profile);
        }));
        return json(response, grant);
      }
      const route = routes.find(([method, pattern]) => method === request.method && pattern.test('/api' + tail));
      assert.ok(route, tail);
      const [, pattern, role, handler] = route;
      const match = pattern.exec('/api' + tail);
      if (tail === '/game/play-state' && request.method === 'PUT') {
        writes.push(body.snapshot.completed);
        if (holdRound && body.snapshot.completed.includes(holdRound)) {
          heldRequest?.();
          await new Promise(resolve => { release = resolve; });
          holdRound = undefined;
        }
        if (refuseRound && body.snapshot.completed.includes(refuseRound)) {
          return json(response, { error: 'game_paused' }, 409);
        }
      }
      const result = await store.transaction(flow(function* () {
        const session = yield store.auth(request.headers['x-sudoku-game-grant'], role);
        if (body?.epoch !== undefined) {
          assert.equal(body.epoch, session.epoch);
          delete body.epoch;
        }
        return yield handler(store, session, match[1], body);
      }));
      if (loseReceipt && tail === '/game/play-state' && body?.snapshot.completed.includes(loseReceipt)) {
        loseReceipt = undefined;
        faults.push('lost-response-after-commit');
        return response.destroy();
      }
      if (result.duplicate && tail === '/game/play-state') faults.push('duplicate-receipt');
      return json(response, result);
    }

    if (path === '/index.html') return response.writeHead(307, { Location: '/' }).end();
    if (path === familyCredits + '.html' || path === publicCredits + '.html') {
      if (redirectMode === 'invalid-credits' && path === familyCredits + '.html') {
        return response.writeHead(307, { Location: '/play/media/constellations/other-credits' }).end();
      }
      return response.writeHead(307, { Location: path.slice(0, -5) }).end();
    }
    if (redirectMode === 'invalid-library' && path === '/play/library/warmup.js') {
      return response.writeHead(307, { Location: '/play/library/easy.js' }).end();
    }
    const urlPath = [familyCredits, publicCredits].includes(path) ? path + '.html' : path;
    assert.match(urlPath, /^\/[\w./-]*$/);
    const file = urlPath.endsWith('/') ? urlPath + 'index.html' : urlPath;
    const bytes = await readFile(join(directory, side, file));
    response.writeHead(200, { 'Content-Type': types[file.split('.').at(-1)], 'Cache-Control': 'no-store' }).end(bytes);
  } catch (error) {
    if (!error.status && error.code !== 'ENOENT') throw error;
    json(response, { error: error.message }, error.status ?? 404);
  }
}).listen(0, '127.0.0.1');

let browser;
try {
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  const api = { url: origin, key: 'sb_publishable_loopback_fixture' };
  await stageLocalSite(join(directory, 'old'), { ...api, source: join(older, 'dist') });
  await stageLocalSite(join(directory, 'new'), api);
  for (const asset of PUBLIC_STAR_ASSETS) {
    const [root, play] = await Promise.all(['new', 'new/play'].map(path => readFile(join(directory, path, asset))));
    assert.equal(hash(root), hash(play), asset);
  }
  console.log('all 43 shared star modules, stylesheet, images and references match the public bytes');
  await mkdir(evidence, { recursive: true });
  browser = await playwright[engine].launch({ headless: true });
  const portrait = playwright.devices['iPad Mini'];
  const context = await browser.newContext(portrait);
  assert.ok(portrait.viewport.width < portrait.viewport.height);
  console.log(engine, 'iPad Mini portrait', portrait.viewport);
  await context.route(url => /^https?:$/.test(url.protocol) && url.origin !== origin, route => route.abort());
  if (upgradeRace) {
    await context.addInitScript(key => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key) {
          const record = JSON.parse(value);
          console.log('account write', Date.now(), record.revision,
            Boolean(JSON.parse(record.local ?? 'null')?.constellations), Boolean(record.starHistory));
        }
        return setItem.call(this, name, value);
      };
    }, stableSaveKey);
  }
  const root = await context.newPage();
  const family = await context.newPage();
  if (upgradeRace) family.on('console', message => {
    if (message.text().startsWith('account write ')) console.log(message.text());
  });
  for (const page of [root, family]) page.setDefaultTimeout(18000);
  const errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  for (const page of [root, family]) page.on('pageerror', error => errors.push(error.message));
  const cached = page => page.evaluate(async () => ({
    controller: navigator.serviceWorker.controller?.scriptURL ?? null,
    caches: await caches.keys(),
  }));
  const waitForCache = (page, suffix, version) => page.waitForFunction(async ({ suffix, version }) =>
    navigator.serviceWorker.controller?.scriptURL.endsWith(suffix) &&
    (await caches.keys()).some(name => name.includes(version)), { suffix, version });
  const read = (page, key) => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
  const getFamily = async page => JSON.parse((await read(page, stableSaveKey)).local);
  const waitFamily = page => page.locator('#private-shell:not([hidden]) #board[data-puzzle-id]').waitFor();
  const waitBoard = page => page.locator('#board[data-puzzle-id]').waitFor();
  const startAlbum = page => page.locator('#star-album-open[data-ready]').tap();
  const closeAlbum = page => page.locator('#star-album-close').tap();
  const tiles = page => page.locator('#star-album-grid .star-tile');
  const waitForAlbumArt = page => page.waitForFunction(() => {
    const visible = [...document.querySelectorAll('#star-album-grid img')].slice(0, 8);
    return visible.length === 8 && visible.every(image => image.complete && image.naturalWidth === 432);
  });
  const shot = (page, name) => page.screenshot({ path: evidence + '/' + name + '.png' });
  const ledger = page => read(page, albumKey);
  const db = page => page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('sudoku-star-garden-writes', 1);
    request.onerror = reject;
    request.onsuccess = () => {
      const connection = request.result;
      const txn = connection.transaction('writes', 'readonly');
      const store = txn.objectStore('writes');
      const keys = store.getAllKeys();
      const values = store.getAll();
      txn.oncomplete = () => { connection.close(); resolve(Object.fromEntries(keys.result.map((key, i) => [key, values.result[i]]))); };
      txn.onerror = reject;
    };
  }));
  const version = async name => /"version":"([0-9a-f]{64})"/.exec(
    await readFile(join(directory, name, 'play/offline-worker.js'), 'utf8'))[1];
  const browserAssetHash = async (page, path) => hash(Buffer.from(await page.evaluate(async path => {
    const response = await fetch(path);
    if (!response.ok) throw new Error('Invalid asset ' + path);
    return Array.from(new Uint8Array(await response.arrayBuffer()));
  }, path)));
  const healthy = (page, id, field) => page.waitForFunction(({ albumKey, id, field }) => {
    const result = JSON.parse(localStorage.getItem(albumKey))?.ledger?.draws[id];
    return result && (field === undefined || result.id === field);
  }, { albumKey, id, field });
  const art = '/media/constellations/constellation-ori.webp';
  const pin = '/play' + art;

  await root.goto(origin + '/fixture');
  await root.evaluate(({ family, familyKey, publicSave }) => {
    localStorage.setItem(familyKey, JSON.stringify(family));
    localStorage.setItem('sudoku-star-garden-v6', publicSave);
  }, { family: { epoch: 0, ...oldRemote, local: serializeFamily(oldFamily), draft: null, pending: null,
      projection: JSON.stringify(oldRemote.snapshot) }, familyKey: stableSaveKey, publicSave: serializeFamily(oldPublic) });
  await root.goto(origin + '/#sudoku');
  await waitBoard(root);
  await waitForCache(root, '/games-common.js', 'v16-dino-fixed-score:');
  await root.waitForFunction(id => JSON.parse(localStorage.getItem('sudoku-star-garden-v6')).constellations.draws?.[id], oldPending);
  await startAlbum(root);
  assert.equal(await tiles(root).count(), 36);
  await closeAlbum(root);
  assert.equal(loginRequests, 0);

  await family.goto(origin + '/play/#sudoku');
  await family.locator('[name=username]').fill(credential.username + '@example.test');
  await family.locator('[name=password]').fill(credential.password);
  await family.locator('#game-login button').click();
  await waitFamily(family);
  const oldVersion = await version('old');
  await waitForCache(family, '/play/offline-worker.js', oldVersion);
  assert.equal(await family.evaluate(() => !!globalThis.syntheticGame), true);
  assert.equal(await family.locator('#star-album-open').isVisible(), false);
  const oldArt = await browserAssetHash(family, pin);
  const rootArt = hash(Buffer.from(await root.evaluate(async path => {
    const response = await caches.match(path);
    return Array.from(new Uint8Array(await response.arrayBuffer()));
  }, art)));
  assert.equal(oldArt.slice(0, 16), '5029484fd792df4a');
  assert.equal(rootArt.slice(0, 16), '27ee4bfeb8b2bb4c');
  assert.equal((await context.request.get(origin + '/play/star-album.js')).status(), 404);
  await shot(family, 'v20-family-sudoku');
  console.log('v20 family controller and caches:', JSON.stringify(await cached(family)));
  console.log('v20 root controller and caches:', JSON.stringify(await cached(root)));
  console.log('v20 Orion hashes family=' + oldArt + ' public=' + rootArt);
  assert.equal((await getFamily(family)).constellations.seed, familySeed);

  const grant = await family.evaluate(() => sessionStorage.getItem('synthetic-game-grant'));
  const peer = await context.newPage();
  peer.setDefaultTimeout(18000);
  await peer.goto(origin + '/fixture');
  await peer.evaluate(grant => sessionStorage.setItem('synthetic-game-grant', grant), grant);
  await peer.goto(origin + '/play/#sudoku');
  await waitFamily(peer);
  const before = await getFamily(family);
  const rootBefore = await read(root, FAMILY_SAVE_KEY);
  const dbBefore = await db(root);
  assert.equal(dbBefore['star-seed'], publicSeed);
  assert.equal(before.score, oldFamily.score);
  assert.deepEqual(before.rounds.warmup, oldFamily.rounds.warmup);
  assert.ok(before.rounds.warmup.marks.some(Boolean));
  assert.equal(loginRequests, 1);

  if (upgradeRace) {
    const remote = await store.playSettings(parent, profile, { seconds: 48 });
    assert.ok(remote.revision > (await read(family, stableSaveKey)).revision);
    console.log('remote ahead before ordinary refresh:', remote.revision);
  }
  side = 'new';
  const newVersion = await version('new');
  const changes = [];
  family.on('framenavigated', frame => { if (frame === family.mainFrame()) changes.push(frame.url()); });
  await family.reload({ waitUntil: 'domcontentloaded' });
  await waitForCache(family, '/play/offline-worker.js', newVersion);
  await family.waitForFunction(async version => !(await caches.keys()).some(name => name.includes(version)), oldVersion);
  await waitFamily(family);
  await family.locator('#star-album-open[data-ready]:visible').waitFor();
  if (upgradeRace) {
    await family.waitForFunction(key => Boolean(localStorage.getItem(key)), albumKey);
    const migrated = await ledger(family);
    await startAlbum(family);
    await waitForAlbumArt(family);
    assert.equal(await tiles(family).count(), 36);
    assert.equal(await browserAssetHash(family, pin), rootArt);
    const retained = {
      cards: Object.keys(migrated.base.counts).length,
      repeats: migrated.base.counts[collectedBefore] ?? 0,
      seed: migrated.seed === familySeed,
      pending: migrated.ledger.draws[oldPending]?.id === starCardFor(familySeed, oldPending),
      inFlight: JSON.stringify((await getFamily(family)).rounds.warmup) === JSON.stringify(before.rounds.warmup),
      loginRequests,
    };
    console.log('first refresh with newer server', JSON.stringify({
      visibleCards: 36, artworkMatchesPublic: true, retained, ...await cached(family),
    }));
    await closeAlbum(family);
    assert.deepEqual(retained, { cards: 12, repeats: 3, seed: true, pending: true, inFlight: true, loginRequests: 1 });
  }
  await healthy(family, oldPending, starCardFor(familySeed, oldPending));
  await peer.locator('#star-album-open[data-ready]:visible').waitFor();
  assert.equal(changes.filter(url => new URL(url).searchParams.has('shell')).length, 1,
    'one ordinary refresh triggers exactly one worker-directed document load');
  console.log('one ordinary refresh plus worker handoff:', changes.map(url => new URL(url).href.slice(origin.length)));
  assert.equal(await family.evaluate(() => sessionStorage.getItem('synthetic-game-grant')), grant);
  assert.equal(loginRequests, 1);
  assert.equal(new URL(family.url()).search, '');
  assert.ok(!(await cached(family)).caches.some(cache => cache.includes(oldVersion)));
  // A remote revision after the upgrade exercises the new adapter's local archive.
  assert.ok((await store.playSettings(parent, profile, { seconds: 48 })).revision > oldRemote.revision);
  assert.ok(await family.evaluate(() => syntheticGame.sync()));
  assert.ok((await read(family, stableSaveKey)).starHistory?.counts);
  assert.equal((await getFamily(family)).constellations, undefined);
  const current = await getFamily(family);
  for (const field of ['score', 'wins', 'completed', 'rounds', 'queuedRounds', 'rewards', 'dino', 'parent', 'protection']) {
    assert.deepEqual(current[field], before[field], field);
  }
  assert.equal(await browserAssetHash(family, pin), rootArt);
  console.log('candidate family controller and caches:', JSON.stringify(await cached(family)));
  console.log('candidate Orion uses public SHA-256 after one normal reload; v20 grant and operational save preserved');

  await startAlbum(family);
  assert.equal(await tiles(family).count(), 36);
  assert.equal(await tiles(family).filter({ hasText: '未解锁' }).count(), 24);
  const initialLedger = await ledger(family);
  assert.equal(initialLedger.seed, familySeed);
  assert.equal(initialLedger.base.counts[collectedBefore], 3);
  assert.equal(initialLedger.ledger.draws[oldPending].rule, 'legacy');
  await waitForAlbumArt(family);
  await shot(family, 'family-album-front');
  await tiles(family).first().tap();
  assert.ok(await family.locator('#star-card-body [lang=en]').count() >= 3);
  assert.ok(await family.locator('#star-card-body svg[role=img]').count());
  assert.ok(await family.locator('#star-card-dialog').evaluate(node => node.scrollWidth <= node.clientWidth + 2));
  await shot(family, 'family-bilingual-back');
  await family.getByRole('button', { name: '翻到正面' }).focus();
  await family.keyboard.press('Space');
  await family.getByRole('button', { name: '翻到背面', exact: true }).waitFor();
  await family.locator('#star-card-close').tap();

  // The exact credits destination alone may redirect. Verify the active worker can serve it with the origin down.
  const creditsLink = family.locator('#star-album').getByRole('link', { name: '来源与许可' });
  assert.equal(await creditsLink.getAttribute('href'), './media/constellations/credits.html');
  offline = true;
  const [credits] = await Promise.all([family.waitForEvent('popup'), creditsLink.tap()]);
  await credits.locator('h1').getByText('星座图鉴 · 来源与许可').waitFor();
  assert.equal(new URL(credits.url()).pathname, familyCredits + '.html');
  assert.equal(await credits.evaluate(() => document.styleSheets.length), 1);
  await credits.close();
  assert.equal(await browserAssetHash(family, pin), rootArt);
  offline = false;
  await closeAlbum(family);
  console.log('family: 12 old IDs and repeat counts, 24 locked, bilingual flip, legacy pending and offline 307 credits verified');

  await root.reload();
  await waitBoard(root);
  await startAlbum(root);
  assert.equal(await tiles(root).count(), 36);
  await waitForAlbumArt(root);
  await shot(root, 'root-after-refresh');
  await closeAlbum(root);
  assert.deepEqual(await read(root, FAMILY_SAVE_KEY), rootBefore);
  assert.deepEqual(await db(root), dbBefore);
  console.log('candidate root controller and caches:', JSON.stringify(await cached(root)));

  async function entries(page, privateSave) {
    const save = privateSave ? await getFamily(page) : await read(page, FAMILY_SAVE_KEY);
    const round = save.rounds[save.level];
    const { solution, clues } = puzzleForRound(save.level, round);
    return round.values.flatMap((value, i) => !clues[i] && value !== solution[i] ? [[i, solution[i]]] : []);
  }
  async function tap(page, [index, digit]) {
    await page.locator('#board [data-index="' + index + '"]').tap();
    await page.locator('#keypad button').getByText(String(digit), { exact: true }).tap();
  }
  async function enter(page, entry, privateSave) {
    await tap(page, entry);
    await page.waitForFunction(({ index, digit, key, privateSave }) => {
      const parsed = JSON.parse(localStorage.getItem(key));
      const saved = privateSave ? JSON.parse(parsed.local) : parsed;
      return saved.rounds[saved.level].values[index] === digit;
    }, { index: entry[0], digit: entry[1], key: privateSave ? stableSaveKey : FAMILY_SAVE_KEY, privateSave });
  }
  async function next(page, id) {
    await page.locator('#new').tap();
    await page.locator('#board[data-puzzle-id="' + id + '"]').waitFor();
  }
  async function dismissedDraw(page) {
    if (await page.locator('#star-card-dialog').evaluate(node => node.open)) await page.locator('#star-card-close').tap();
  }

  const first = await entries(family, true);
  for (const entry of first.slice(0, -1)) await enter(family, entry, true);
  assert.equal(Object.keys((await ledger(family)).ledger.draws).length, 1);
  const [lastIndex, lastDigit] = first.at(-1);
  await enter(family, [lastIndex, lastDigit % 4 + 1], true);
  assert.equal((await getFamily(family)).rounds.warmup.award, 0);
  assert.equal(Object.keys((await ledger(family)).ledger.draws).length, 1);
  assert.equal(await family.evaluate(() => syntheticGame.sync()), true);
  holdRound = ids[0];
  loseReceipt = ids[0];
  const reached = new Promise(resolve => { heldRequest = resolve; });
  await enter(family, [lastIndex, lastDigit], true);
  await Promise.race([reached, new Promise((_, reject) => {
    setTimeout(() => reject(new Error('Winning save did not reach the local service')), 18000).unref();
  })]);
  assert.equal((await ledger(family)).ledger.draws[ids[0]], undefined);
  assert.equal((await store.parentPlay(parent, profile)).snapshot.score, before.score);
  assert.ok((await read(family, stableSaveKey)).pending);
  release();
  await family.evaluate(async () => {
    await syntheticGame.sync().catch(() => {});
    await syntheticGame.sync();
  });
  const firstCard = starResultFor(familySeed, ids[0]);
  await healthy(family, ids[0], firstCard);
  assert.deepEqual(faults, ['lost-response-after-commit', 'duplicate-receipt']);
  await dismissedDraw(family);
  await peer.reload();
  await waitFamily(peer);
  await healthy(peer, ids[0], firstCard);
  assert.equal(await peer.locator('#star-card-dialog').evaluate(node => node.open), false);
  assert.equal((await ledger(peer)).ledger.counts[firstCard], 1);
  assert.deepEqual(await db(root), dbBefore, 'family does not change public IDB keys or values');
  assert.deepEqual(await read(root, FAMILY_SAVE_KEY), rootBefore);

  for (const id of ids.slice(1, 3)) {
    await next(family, id);
    for (const entry of await entries(family, true)) await enter(family, entry, true);
    await healthy(family, id, starResultFor(familySeed, id));
    await dismissedDraw(family);
  }
  const settled = await ledger(family);
  assert.equal(settled.ledger.draws[ids[1]].id, null);
  assert.equal(settled.ledger.draws[ids[2]].count, 2);
  assert.equal(settled.ledger.counts[firstCard], 2);
  await family.reload();
  await waitFamily(family);
  await family.locator('#star-album-open[data-ready]').waitFor();
  assert.deepEqual(await ledger(family), settled);
  assert.equal(await family.locator('#star-card-dialog').evaluate(node => node.open), false);
  const accepted = await store.parentPlay(parent, profile);
  assert.equal(accepted.snapshot.score, before.score + 3 * (await getFamily(family)).rounds.warmup.award);
  assert.equal(accepted.snapshot.completed.filter(id => ids.includes(id)).length, 3);
  assert.doesNotMatch(JSON.stringify(accepted.snapshot), /constellation|starRound|starPending|starConfirmed|starHistory|star-seed/i);
  assert.ok(writes.length > 3);
  console.log('family: wrong/incomplete boards gave nothing; accepted rare, no-card and repeated rare; lost receipt and peer reload deduplicated');

  await next(family, ids[3]);
  const refused = await entries(family, true);
  for (const entry of refused.slice(0, -1)) await enter(family, entry, true);
  await family.evaluate(() => syntheticGame.sync());
  refuseRound = ids[3];
  await tap(family, refused.at(-1));
  await family.locator('#private-status').getByText(/家长已暂停/).waitFor();
  assert.deepEqual(await ledger(family), settled);
  assert.equal((await store.parentPlay(parent, profile)).snapshot.score, accepted.snapshot.score);
  console.log('family: server rejection rolled back the score and issued no card');

  for (const entry of await entries(root, false)) await enter(root, entry, false);
  await root.waitForFunction(id => Object.hasOwn(
    JSON.parse(localStorage.getItem('sudoku-star-garden-v6')).constellationsV2?.draws ?? {}, id), ids[0]);
  const currentDb = await db(root);
  assert.equal(currentDb['star-seed'], publicSeed);
  assert.equal(currentDb['star-results'].draws[ids[0]].id, null);
  assert.deepEqual(await ledger(family), settled);
  assert.equal((await getFamily(family)).completed.filter(id => ids.includes(id)).length, 3);
  assert.deepEqual((await read(root, FAMILY_SAVE_KEY)).parent, rootBefore.parent);
  assert.equal(loginRequests, 1);
  assert.deepEqual(errors, []);
  console.log('shared origin: the same roundId produced different scoped results; root seed/save and family seed/ledger stayed independent');
  await startAlbum(family);
  await tiles(family).first().tap();
  await family.locator('#star-card-dialog[open]').waitFor();
  await root.evaluate(async ({ profile, epoch }) => {
    const { clearProfileQueues } = await import('/client.js');
    clearProfileQueues(localStorage, profile, { epoch: epoch + 1 });
  }, JSON.parse(grant));
  await family.locator('#private-shell').waitFor({ state: 'hidden' });
  assert.equal(await family.locator('#star-card-dialog[open], #star-album[open]').count(), 0);
  assert.equal(await ledger(family), null);
  console.log('family: live revocation dismisses an already open card and clears the local album');
  await context.close();

  for (const mode of ['invalid-credits', 'invalid-library']) {
    redirectMode = mode;
    const negative = await browser.newContext(portrait);
    const test = await negative.newPage();
    await test.goto(origin + '/fixture');
    const state = await test.evaluate(async () => {
      const registration = await navigator.serviceWorker.register('/play/offline-worker.js', { updateViaCache: 'none' });
      const worker = registration.installing ?? registration.waiting ?? registration.active;
      await new Promise(resolve => {
        const finish = () => { if (['redundant', 'activated'].includes(worker.state)) resolve(); };
        worker.addEventListener('statechange', finish);
        finish();
      });
      return { state: worker.state, caches: await caches.keys() };
    });
    assert.deepEqual(state, { state: 'redundant', caches: [] });
    await negative.close();
    console.log('family worker refuses ' + mode + ' and clears the incomplete cache');
  }

  // Reproduce the old sync behavior in a separate context that stays on v20.
  side = 'old';
  redirectMode = 'canonical';
  const staleContext = await browser.newContext(portrait);
  const stale = await staleContext.newPage();
  await stale.goto(origin + '/fixture');
  await stale.evaluate(({ key, oldLocal, grant, revision }) => {
    localStorage.setItem(key, JSON.stringify({ epoch: 0, revision, local: oldLocal, draft: null, pending: null }));
    sessionStorage.setItem('synthetic-game-grant', grant);
  }, { key: stableSaveKey, oldLocal: serializeFamily(oldFamily), grant, revision: oldRemote.revision });
  await stale.goto(origin + '/play/#sudoku');
  await waitFamily(stale);
  assert.equal((await getFamily(stale)).constellations, undefined);
  assert.ok((await read(stale, stableSaveKey)).revision > oldRemote.revision);
  console.log('v20-only limitation reproduced: a newer remote revision could replace synthetic legacy star fields before any upgrade code runs');
  await staleContext.close();
} finally {
  release?.();
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await store.close();
  await rm(directory, { recursive: true, force: true });
}
