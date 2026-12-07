import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import playwright from 'playwright';
import { applyDraw } from '../dist/dino-album.js';
import { rollEggDaily, settleEggDaily, startEggLevel, syncEggPreview, walkEggStep } from '../dist/egg-delivery.js';
import { exportPlaySave, FAMILY_SAVE_KEY, readFamily, serializeFamily } from '../dist/family.js';
import { PUBLIC_STAR_ASSETS } from '../dist/games-common.js';
import { loadLibrary } from '../dist/library.js';
import { awardCompletion, editCell, ensureRound, newRound, puzzleForRound, V2_SAVE_KEY } from '../dist/progress.js';
import { STAR_CARD_IDS, STAR_WEIGHTS, starCardFor, starResultFor } from '../dist/star-album.js';
import { routes } from '../private/routes.js';
import { flow } from '../private/sql-flow.js';
import { openStore } from '../private/store.js';
import { stageLocalSite } from './local-staged-site.mjs';

const engine = process.argv[2] ?? 'webkit';
const upgradeRace = process.argv.includes('--race');
const portalEntry = process.argv.includes('--portal') || process.argv.includes('--parent-first');
const parentFirst = process.argv.includes('--parent-first');
const bookmark = process.argv.includes('--bookmark');
const publicLink = process.argv.includes('--public-link');
const equalProbe = process.argv.includes('--equal');
const revokeResponseProbe = process.argv.includes('--revocation-response');
const reloginProbe = process.argv.includes('--api-relogin');
const nullResponseProbe = process.argv.includes('--null-response');
const tracing = upgradeRace || bookmark || publicLink || portalEntry || equalProbe;
const oldRelease = process.argv.includes('--v21') ? 'v21' : 'v22';
const baselineOnly = process.argv.includes('--baseline-only');
if (baselineOnly) assert.ok(oldRelease === 'v22' && (upgradeRace || equalProbe) && !portalEntry && !bookmark && !publicLink);
const base = oldRelease === 'v21' ? '22456caa6f9c716a9c6bed8a24d8c24c53e0fec5' : 'c09cd7f3fa34b11cb6fc3bf7c88b0a7f418a5ec2';
const rootCache = oldRelease === 'v21' ? 'v17-insect-light:' : 'v18-egg-insect:';
const directory = await mkdtemp(join(tmpdir(), 'family-stars-ipad-'));
const evidence = 'output/evidence/ipad-old-art/revision-6/' + oldRelease + (baselineOnly ? '-only-' : '-') +
  (portalEntry ? (parentFirst ? 'parent-first-' : 'portal-') : upgradeRace ? 'race-' : bookmark ? 'bookmark-' : publicLink ? 'public-link-' : equalProbe ? 'equal-' : revokeResponseProbe ? 'revocation-response-' : reloginProbe ? 'api-relogin-' : nullResponseProbe ? 'null-response-' : '') + engine;
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp',
  json: 'application/json', txt: 'text/plain', mp3: 'audio/mpeg', svg: 'image/svg+xml' };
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
const observedEgg = 'egg-obs-07';
const preserveLocalEgg = tracing && oldRelease === 'v22';
if (tracing) {
  const now = Date.now();
  for (const daysAgo of [2, 1]) {
    const at = now - daysAgo * 86400000;
    const { route } = startEggLevel(oldFamily, at, { roundId: 'synthetic-egg-day-' + daysAgo });
    syncEggPreview(oldFamily, at + 12000);
    for (const [i, cell] of route.cells.slice(1).entries()) walkEggStep(oldFamily, cell, at + 12000 + i * 400);
    assert.equal(settleEggDaily(oldFamily, at + 14000).points, 3);
  }
  rollEggDaily(oldFamily, now);
  assert.equal(oldFamily.egg.seen['3'].length, 2);
  if (preserveLocalEgg) oldFamily.egg.obsSeen = [observedEgg];
}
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
const localEpoch = preserveLocalEgg ? (await store.consent(parent, profile, { enabled: true })).epoch : 0;
const oldRemote = await store.parentPlay(parent, profile);
oldFamily.protection = oldRemote.snapshot.protection;
const stableSaveKey = 'synthetic-profile:' + profile + ':account:' + FAMILY_SAVE_KEY;
const albumKey = stableSaveKey + ':constellations';
const backupKey = stableSaveKey + ':constellation-backup';
const older = join(directory, 'released');
await mkdir(older);
execFileSync('tar', ['-x', '-C', older], { input: execFileSync('git', ['archive', base, 'dist'], { maxBuffer: 1 << 25 }) });
const releasedFamily = await import(pathToFileURL(join(older, 'dist/play/family.js')));
const releasedProjection = JSON.parse(releasedFamily.exportPlaySave(
  releasedFamily.readFamily(JSON.stringify(oldRemote.snapshot), false), { includeOnline: true })).save;

let origin;
let side = 'old';
let observeNavigation = false;
let offline = false;
let redirectMode = 'canonical';
let loginRequests = 0;
let holdRound;
let release;
let heldRequest;
let refuseRound;
let loseReceipt;
let denyNextPlayRead = false;
let deniedPlayReads = 0;
let nextErrorResponse;
let nextReloginResponse;
const handledErrorResponses = [];
let allowPrecache;
const precacheGate = new Promise(resolve => { allowPrecache = resolve; });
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
    if (observeNavigation) {
      if (path === '/play/offline-worker.js' || path.endsWith('/game/play-state') || path === familyCredits + '.html' ||
          ['/parent/', '/family/', '/parent-entry.js'].includes(path)) {
        console.log('network', Date.now(), request.method, path);
      }
      if (side === 'new' && path === familyCredits + '.html') {
        if (portalEntry) await precacheGate;
        else await new Promise(resolve => setTimeout(resolve, 1800));
      }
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
      if (nextReloginResponse && tail === '/game/play-state' && request.method === 'GET') {
        const { status, type, value } = nextReloginResponse;
        nextReloginResponse = undefined;
        return response.writeHead(status, { 'Content-Type': type }).end(JSON.stringify(value));
      }
      if (nextErrorResponse && tail === '/game/play-state' && request.method === 'GET') {
        const fault = nextErrorResponse;
        nextErrorResponse = undefined;
        handledErrorResponses.push(fault);
        response.writeHead(403, 'session_revoked', { 'Content-Type': fault === 'plain' ? 'text/plain' : 'application/json' });
        if (fault === 'timeout') {
          response.write('{');
          const timer = setTimeout(() => response.end('"error":"session_revoked"}'), 6500);
          response.once('close', () => clearTimeout(timer));
          return;
        }
        return response.end(fault === 'malformed' ? '{' : '{"error":"session_revoked"}');
      }
      if (denyNextPlayRead && tail === '/game/play-state' && request.method === 'GET') {
        denyNextPlayRead = false;
        deniedPlayReads++;
        return json(response, { error: 'session_revoked' }, 403);
      }
      if (tail === '/policy') return json(response, { accountSync: true, production: true, collectionEnabled: false });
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
run: try {
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  const api = { url: origin, key: 'sb_publishable_loopback_fixture' };
  await stageLocalSite(join(directory, 'old'), { ...api, source: join(older, 'dist') });
  if (!baselineOnly) {
    await stageLocalSite(join(directory, 'new'), api);
    for (const asset of PUBLIC_STAR_ASSETS) {
      const [root, play] = await Promise.all(['new', 'new/play'].map(path => readFile(join(directory, path, asset))));
      assert.equal(hash(root), hash(play), asset);
    }
    console.log('all 43 shared star modules, stylesheet, images and references match the public bytes');
  }
  await mkdir(evidence, { recursive: true });
  browser = await playwright[engine].launch({ headless: true });
  const portrait = playwright.devices['iPad Mini'];
  const context = await browser.newContext(portrait);
  assert.ok(portrait.viewport.width < portrait.viewport.height);
  console.log(engine, 'iPad Mini portrait', portrait.viewport);
  await context.route(url => /^https?:$/.test(url.protocol) && url.origin !== origin, route => route.abort());
  if (tracing) {
    await context.addInitScript(key => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key) {
          const record = JSON.parse(value);
          const local = JSON.parse(record.local ?? 'null');
          console.log('account write', Date.now(), record.revision,
            Boolean(local?.constellations), Boolean(record.starHistory), 'egg', local?.egg?.seen?.['3']?.length ?? 0,
            'observation', local?.egg?.obsSeen?.length ?? 0);
        }
        return setItem.call(this, name, value);
      };
    }, stableSaveKey);
  }
  const root = await context.newPage();
  const family = await context.newPage();
  if (tracing) family.on('console', message => {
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
  async function waitForCache(page, suffix, version, retired) {
    const deadline = Date.now() + 18000;
    let state;
    while (Date.now() < deadline) {
      state = await cached(page).catch(() => null);
      if (state?.controller?.endsWith(suffix) && state.caches.some(name => name.includes(version)) &&
          (!retired || !state.caches.some(name => name.includes(retired)))) return state;
      await new Promise(resolve => setTimeout(resolve, 35));
    }
    throw new Error('Worker and cache did not settle: ' + JSON.stringify(state));
  }
  const read = (page, key) => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
  const getFamily = async page => JSON.parse((await read(page, stableSaveKey)).local);
  const eggProgress = ({ egg }) => ({ last: egg?.last, seen: egg?.seen?.['3'] ?? [], observation: egg?.obsSeen ?? [] });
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
  }, { family: { epoch: localEpoch, ...oldRemote, local: serializeFamily(oldFamily), draft: null, pending: null,
      ...(oldRelease === 'v22' ? { base: oldRemote.snapshot } : {}), projection: JSON.stringify(releasedProjection) },
    familyKey: stableSaveKey, publicSave: serializeFamily(oldPublic) });
  if (!parentFirst) {
    await root.goto(origin + '/#sudoku');
    await waitBoard(root);
    await waitForCache(root, '/games-common.js', rootCache);
    await root.waitForFunction(id => JSON.parse(localStorage.getItem('sudoku-star-garden-v6')).constellations.draws?.[id], oldPending);
    await startAlbum(root);
    assert.equal(await tiles(root).count(), 36);
    await closeAlbum(root);
  }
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
  const rootArt = parentFirst ? hash(await readFile(join(directory, 'old', art))) : hash(Buffer.from(await root.evaluate(async path => {
    const response = await caches.match(path);
    return Array.from(new Uint8Array(await response.arrayBuffer()));
  }, art)));
  assert.equal(oldArt.slice(0, 16), '5029484fd792df4a');
  assert.equal(rootArt.slice(0, 16), '27ee4bfeb8b2bb4c');
  assert.equal((await context.request.get(origin + '/play/star-album.js')).status(), 404);
  await shot(family, oldRelease + '-family-sudoku');
  console.log(oldRelease + ' family controller and caches:', JSON.stringify(await cached(family)));
  console.log(oldRelease + ' root controller and caches:', JSON.stringify(await cached(root)));
  console.log(oldRelease + ' Orion hashes family=' + oldArt + ' public=' + rootArt);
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
  const dbBefore = parentFirst ? {} : await db(root);
  assert.equal(dbBefore['star-seed'], parentFirst ? undefined : publicSeed);
  assert.equal(before.score, oldFamily.score);
  assert.deepEqual(before.rounds.warmup, oldFamily.rounds.warmup);
  assert.ok(before.rounds.warmup.marks.some(Boolean));
  assert.equal(loginRequests, 1);
  if (tracing) {
    assert.deepEqual(eggProgress(before), eggProgress(oldFamily));
    console.log('egg fixture before navigation:', JSON.stringify(eggProgress(before)));
  }

  if (tracing) {
    root.on('console', message => {
      if (message.text().startsWith('family worker ')) console.log(message.text());
    });
    await root.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration('/play/');
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        if (!worker) return;
        const log = () => console.log('family worker', Date.now(), worker.state);
        worker.addEventListener('statechange', log);
        log();
      });
    });
    const localRevision = (await read(family, stableSaveKey)).revision;
    if (equalProbe) {
      assert.equal((await store.parentPlay(parent, profile)).revision, localRevision);
      console.log('remote revision equals cached account:', localRevision);
    } else {
      const remote = await store.playSettings(parent, profile, { seconds: 48 });
      assert.ok(remote.revision > localRevision);
      console.log('remote ahead before ordinary refresh:', remote.revision);
    }
  }
  observeNavigation = tracing;
  if (!baselineOnly) side = 'new';
  const newVersion = baselineOnly ? oldVersion : await version('new');
  const changes = [];
  family.on('framenavigated', frame => { if (frame === family.mainFrame()) changes.push(frame.url()); });
  if (portalEntry) {
    const door = parentFirst ? '/family/' : '/parent/';
    if (parentFirst) await family.goto(origin + door, { waitUntil: 'commit' });
    else {
      await family.goto(origin + '/', { waitUntil: 'commit' });
      assert.equal((await cached(family)).controller, origin + '/games-common.js');
      assert.equal(await read(family, backupKey), null);
      await family.locator('a[href="/parent/"]').tap();
      await family.waitForURL(origin + door);
    }
    await family.waitForFunction(key => Boolean(localStorage.getItem(key)), backupKey);
    const staged = await read(family, backupKey);
    assert.equal(Object.keys(staged.legacy.counts).length, 12);
    assert.equal(staged.legacy.counts[collectedBefore], 3);
    assert.equal(staged.legacy.seed, familySeed);
    assert.deepEqual(staged.legacy.pending, [oldPending]);
    assert.equal(staged.epoch, JSON.parse(grant).epoch);
    assert.equal((await cached(family)).controller, parentFirst ? null : origin + '/games-common.js');
    assert.equal(await family.evaluate(() => caches.match(location.pathname).then(Boolean)), false);
    console.log('normal portal saved 12 cards, repeats, seed and pending before entering family; controller:',
      JSON.stringify(await cached(family)));
    // The still-running sibling adopts the newer remote while installation is held.
    assert.ok(await peer.evaluate(() => syntheticGame.sync()));
    assert.equal((await getFamily(peer)).constellations, undefined);
    assert.ok(await read(family, backupKey));
    assert.deepEqual(eggProgress(await getFamily(peer)), eggProgress(before));
    console.log(oldRelease + ' sibling replaced the account cache after portal backup, before worker activation');
    allowPrecache();
    await family.locator('#family-play-entry').waitFor();
    await waitForCache(peer, '/play/offline-worker.js', newVersion, oldVersion);
    await peer.locator('#star-album-open[data-ready]:visible').waitFor();
    const nav = await family.evaluate(() => performance.getEntriesByType('navigation')[0]?.name);
    assert.equal(new URL(nav).pathname, door);
    await family.locator('#family-play-entry').tap();
    await family.waitForURL(origin + '/play/');
    await family.locator('#private-shell:not([hidden])').waitFor();
    if (new URL(family.url()).hash !== '#sudoku') await family.locator('#lobby a[href="#sudoku"]').tap();
  } else if (publicLink) {
    await family.goto(origin + '/', { waitUntil: 'commit' });
    assert.equal(await read(family, backupKey), null);
    await family.locator('a[href="/play/"]').tap();
    await family.waitForURL(origin + '/play/');
  } else if (bookmark) {
    await family.goto(origin + '/fixture');
    await family.goto(origin + '/play/#sudoku', { waitUntil: 'domcontentloaded' });
  } else {
    await family.reload({ waitUntil: 'domcontentloaded' });
  }
  if (baselineOnly) {
    await waitFamily(family);
    assert.ok(await family.evaluate(() => syntheticGame.sync()));
    const refreshed = await getFamily(family);
    const retained = refreshed.constellations;
    assert.deepEqual(eggProgress(refreshed), eggProgress(before));
    assert.deepEqual(refreshed.rounds.warmup, before.rounds.warmup);
    assert.deepEqual(retained, equalProbe ? before.constellations : undefined);
    assert.equal(await ledger(family), null);
    assert.equal(await family.locator('#star-album-open').isVisible(), false);
    assert.equal(await family.evaluate(() => sessionStorage.getItem('synthetic-game-grant')), grant);
    assert.equal(loginRequests, 1);
    console.log('v22-only refresh', Date.now(), JSON.stringify({
      oldStarsRetained: Boolean(retained), egg: eggProgress(refreshed), v22FamilyOnly: true,
      ...await waitForCache(family, '/play/offline-worker.js', oldVersion),
    }));
    break run;
  }
  const handoff = await waitForCache(family, '/play/offline-worker.js', newVersion, oldVersion);
  console.log('controller and candidate cache observed', Date.now(), JSON.stringify(handoff));
  if (publicLink) {
    await family.locator('#private-shell:not([hidden])').waitFor();
    if (new URL(family.url()).hash !== '#sudoku') await family.locator('#lobby a[href="#sudoku"]').tap();
  }
  await waitFamily(family);
  await family.locator('#star-album-open[data-ready]:visible').waitFor();
  if (tracing) {
    await family.waitForFunction(key => Boolean(localStorage.getItem(key)), albumKey);
    const migrated = await ledger(family);
    assert.deepEqual(eggProgress(await getFamily(family)), eggProgress(before));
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
    console.log('upgrade retention readback', Date.now(), JSON.stringify({
      visibleCards: 36, artworkMatchesPublic: true, retained, egg: eggProgress(await getFamily(family)), ...await cached(family),
    }));
    if (portalEntry) await shot(family, 'protected-album');
    await closeAlbum(family);
    const kept = { cards: 12, repeats: 3, seed: true, pending: true, inFlight: true, loginRequests: 1 };
    if (portalEntry) {
      assert.deepEqual(retained, kept);
      assert.equal(await read(family, backupKey), null);
      await family.reload();
      await waitFamily(family);
      await healthy(family, oldPending, starCardFor(familySeed, oldPending));
      assert.deepEqual(await ledger(family), migrated);
      assert.equal(await read(family, backupKey), null);
      assert.equal(loginRequests, 1);
      console.log('portal: same URL, no new sign-in, old pending settled once and backup consumed once');
      if (!parentFirst) {
        const offlinePortal = await context.newPage();
        offline = true;
        await assert.rejects(offlinePortal.goto(origin + '/parent/'));
        offline = false;
        await offlinePortal.close();
        console.log('offline: root cache has no parent HTML, so a cold portal cannot run the backup');
      }
      break run;
    }
    if (equalProbe) {
      assert.deepEqual(retained, kept);
      assert.equal(await read(family, backupKey), null);
      console.log('PASS: direct ordinary refresh with equal revisions preserves old stars and the in-flight board');
      break run;
    }
    assert.deepEqual(retained, { cards: 0, repeats: 0, seed: false, pending: false, inFlight: true, loginRequests: 1 });
    console.log('BLOCKED: direct /play/ with a newer server revision loses unarchived local stars');
    break run;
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
  console.log('candidate Orion uses public SHA-256 after one normal reload; ' + oldRelease + ' grant and operational save preserved');

  if (reloginProbe) {
    const marker = 'synthetic-profile:' + profile + ':revocation';
    const originalMarker = await read(family, marker);
    const failures = [
      { name: 'mislabeled JSON', status: 401, type: 'text/plain', value: { error: 'unauthenticated' } },
      { name: 'gateway code/message', status: 401, type: 'application/json', value: { code: 'INVALID_JWT', message: 'Invalid JWT' } },
      { name: 'gateway message', status: 403, type: 'application/json', value: { message: 'Forbidden' } },
      { name: 'status phrase with unfinished body' },
    ];
    for (const [index, fault] of failures.entries()) {
      assert.ok(await family.evaluate(() => syntheticGame.sync()));
      if (fault.status) nextReloginResponse = fault;
      else nextErrorResponse = 'timeout';
      await family.evaluate(() => window.dispatchEvent(new Event('focus')));
      await family.locator('#private-shell').waitFor({ state: 'hidden' });
      assert.equal(await read(family, marker), originalMarker);
      assert.equal(await peer.locator('#private-shell:not([hidden])').count(), 1);
      await family.reload();
      await family.locator('#game-login').waitFor();
      assert.equal(await family.evaluate(() => sessionStorage.getItem('synthetic-game-grant')), null);
      console.log(fault.name + ' · original local relogin flow · sibling open and epoch still unchanged');
      if (index === failures.length - 1) break;
      await family.locator('[name=username]').fill(credential.username + '@example.test');
      await family.locator('[name=password]').fill(credential.password);
      await family.locator('#game-login button').click();
      await waitFamily(family);
    }
    assert.deepEqual(await db(root), dbBefore);
    break run;
  }
  await startAlbum(family);
  assert.equal(await tiles(family).count(), 36);
  assert.equal(await tiles(family).filter({ hasText: '未解锁' }).count(), 24);
  const initialLedger = await ledger(family);
  assert.equal(initialLedger.seed, familySeed);
  assert.equal(initialLedger.base.counts[collectedBefore], 3);
  assert.equal(initialLedger.ledger.draws[oldPending].rule, 'legacy');
  if (nullResponseProbe) {
    await dismissedDraw(peer);
    await startAlbum(peer);
    for (const tab of [family, peer]) {
      assert.equal(await tiles(tab).filter({ hasText: '未解锁' }).count(), 24);
      await tiles(tab).first().tap();
      await tab.locator('#star-card-dialog[open]').waitFor();
    }
    assert.ok(await family.evaluate(() => syntheticGame.sync()));
    const marker = 'synthetic-profile:' + profile + ':revocation';
    const backup = { epoch: JSON.parse(grant).epoch, legacy: oldFamily.constellations };
    await family.evaluate(({ key, backup }) => localStorage.setItem(key, JSON.stringify(backup)), { key: backupKey, backup });
    const snapshot = tab => tab.evaluate(keys => ({
      grant: sessionStorage.getItem('synthetic-game-grant'),
      records: keys.map(key => localStorage.getItem(key)),
    }), [stableSaveKey, albumKey, backupKey, marker]);
    const before = await Promise.all([family, peer].map(snapshot));
    assert.ok(before.every(state => state.grant === grant && state.records.slice(0, 3).every(Boolean)));
    nextReloginResponse = { status: 403, type: 'application/json', value: null };
    await family.evaluate(() => window.dispatchEvent(new Event('online')));
    await family.waitForFunction(() => document.getElementById('private-shell').hidden ||
      document.getElementById('private-status').textContent.includes('私库同步失败'));
    const after = await Promise.all([family, peer].map(snapshot));
    const retained = JSON.stringify(after) === JSON.stringify(before);
    if (!retained) {
      console.log('403 JSON null changed local state:', JSON.stringify(after.map(state => ({
        grant: Boolean(state.grant), save: Boolean(state.records[0]), album: Boolean(state.records[1]), backup: Boolean(state.records[2]),
      }))));
    }
    assert.ok(retained, '403 JSON null must preserve both grants and byte-identical save, ledger, backup and marker');
    for (const tab of [family, peer]) {
      assert.equal(await tab.locator('#private-shell:not([hidden]) #star-card-dialog[open]').count(), 1);
      assert.equal(await tiles(tab).count(), 36);
      assert.equal(await tiles(tab).filter({ hasText: '未解锁' }).count(), 24);
      assert.equal((await ledger(tab)).seed, familySeed);
    }
    assert.deepEqual(await db(root), dbBefore);
    console.log('403 JSON null during reconnect sync: 12 cards and original seed retained in both tabs; grants, shared save, ledger, backup and marker byte-identical');
    break run;
  }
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
    const close = page.locator('#star-card-dialog[open] #star-card-close');
    if (await close.isVisible()) await close.tap();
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
  await dismissedDraw(peer);
  await startAlbum(peer);
  await tiles(peer).first().tap();
  await peer.locator('#star-card-dialog[open]').waitFor();
  const beforeRevoke = await store.parentPlay(parent, profile);
  const { epoch } = JSON.parse(grant);
  const backup = { epoch, legacy: { seed: familySeed, counts: { [collectedBefore]: 3 } } };
  await family.evaluate(({ lock, key, backup }) => navigator.locks.request(lock, () =>
    localStorage.setItem(key, JSON.stringify(backup))), { lock: V2_SAVE_KEY, key: backupKey, backup });
  assert.deepEqual(await read(family, backupKey), backup);
  if (revokeResponseProbe) {
    const marker = 'synthetic-profile:' + profile + ':revocation';
    const originalMarker = await read(family, marker);
    const originalAccount = await read(family, stableSaveKey);
    const faultModes = ['timeout', 'malformed', 'plain'];
    for (const fault of faultModes) {
      nextErrorResponse = fault;
      const start = Date.now();
      await family.evaluate(() => syntheticGame.refreshQuota());
      const elapsed = Date.now() - start;
      assert.equal(handledErrorResponses.at(-1), fault);
      if (fault === 'timeout') assert.ok(elapsed >= 4900, 'body remained incomplete past the actual request timeout');
      for (const tab of [family, peer]) {
        assert.equal(await read(tab, marker), originalMarker);
        assert.deepEqual(await ledger(tab), settled);
        assert.deepEqual(await read(tab, backupKey), backup);
        assert.deepEqual(await read(tab, stableSaveKey), originalAccount);
        assert.equal(await tab.locator('#private-shell:not([hidden]) #star-card-dialog[open]').count(), 1);
      }
      console.log(fault + ' · status line 403 session_revoked · original epoch, two open cards, album and backup retained · ' + elapsed + ' ms');
    }
    assert.deepEqual(handledErrorResponses, faultModes);
    assert.deepEqual(await store.parentPlay(parent, profile), beforeRevoke);
    assert.deepEqual(await db(root), currentDb);
    break run;
  }
  denyNextPlayRead = true;
  await family.evaluate(() => window.dispatchEvent(new Event('online')));
  for (const tab of [family, peer]) {
    await tab.locator('#private-shell').waitFor({ state: 'hidden' });
    assert.equal(await tab.locator('#star-card-dialog[open], #star-album[open]').count(), 0);
    assert.equal(await ledger(tab), null);
    assert.equal(await read(tab, stableSaveKey), null);
    assert.equal(await read(tab, backupKey), null);
    await tab.evaluate(() => window.dispatchEvent(new Event('focus')));
  }
  assert.equal(deniedPlayReads, 1);
  assert.equal(await ledger(family), null);
  assert.deepEqual(await store.parentPlay(parent, profile), beforeRevoke);
  assert.deepEqual(await db(root), currentDb);
  console.log('one remote 403 session_revoked closes both open tabs, clears shared save and backup, and blocks the old epoch from recreating stars');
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
  console.log(oldRelease + '-only limitation reproduced: a newer remote revision could replace synthetic legacy star fields before any upgrade code runs');
  await staleContext.close();
} finally {
  allowPrecache();
  release?.();
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await store.close();
  await rm(directory, { recursive: true, force: true });
}
