import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import playwright from 'playwright';
import { applyDraw } from '../dist/dino-album.js';
import { rollEggDaily, settleEggDaily, startEggLevel, syncEggPreview, walkEggStep } from '../dist/egg-delivery.js';
import { exportPlaySave, FAMILY_SAVE_KEY, readFamily, reserveStart, serializeFamily } from '../dist/family.js';
import { PUBLIC_STAR_ASSETS } from '../dist/games-common.js';
import { loadLibrary } from '../dist/library.js';
import { awardCompletion, editCell, ensureRound, newRound, puzzleForRound, V2_SAVE_KEY } from '../dist/progress.js';
import { STAR_CARD_IDS, STAR_WEIGHTS, starCardFor, starResultFor } from '../dist/star-album.js';
import { routes } from '../private/routes.js';
import { publicGame } from '../private/public-game.js';
import { flow } from '../private/sql-flow.js';
import { openStore } from '../private/store.js';
import { stageLocalSite } from './local-staged-site.mjs';

const engine = process.argv[2] ?? 'webkit';
const holdProbe = process.argv.find(arg => arg.startsWith('--hold='))?.slice(7);
const migratedExpiry = process.argv.includes('--migrated-expiry');
const epochRelogin = process.argv.includes('--epoch-relogin');
if (epochRelogin) assert.ok(migratedExpiry);
const profileClose = process.argv.find(arg => arg.startsWith('--profile-close='))?.slice(16);
const homescreen = holdProbe === 'homescreen';
const bareEntry = ['refresh-lobby', 'bookmark-lobby', 'homescreen'].includes(holdProbe);
const upgradeRace = process.argv.includes('--race') || Boolean(holdProbe);
const portalEntry = process.argv.includes('--portal') || process.argv.includes('--parent-first');
const parentFirst = process.argv.includes('--parent-first');
const bookmark = process.argv.includes('--bookmark') || ['bookmark', 'bookmark-lobby'].includes(holdProbe);
const publicLink = process.argv.includes('--public-link') || holdProbe === 'public-link';
const equalProbe = process.argv.includes('--equal');
const revokeResponseProbe = process.argv.includes('--revocation-response');
const reloginProbe = process.argv.includes('--api-relogin');
const nullResponseProbe = process.argv.includes('--null-response');
const tracing = upgradeRace || bookmark || publicLink || portalEntry || equalProbe;
const oldRelease = process.argv.includes('--v20') ? 'v20' : process.argv.includes('--v21') ? 'v21' : 'v22';
const baselineOnly = process.argv.includes('--baseline-only');
if (baselineOnly) assert.ok(oldRelease === 'v22' && (upgradeRace || equalProbe) && !portalEntry && !bookmark && !publicLink);
const { base, rootCache } = {
  v20: { base: '28c1b5b575f2dac72b63bb46fb7cde520e1b2934', rootCache: 'v16-dino-fixed-score:' },
  v21: { base: '22456caa6f9c716a9c6bed8a24d8c24c53e0fec5', rootCache: 'v17-insect-light:' },
  v22: { base: 'c09cd7f3fa34b11cb6fc3bf7c88b0a7f418a5ec2', rootCache: 'v18-egg-insect:' },
}[oldRelease];
const directory = await mkdtemp(join(tmpdir(), 'family-stars-ipad-'));
const evidence = 'output/evidence/ipad-old-art/revision-9/' + oldRelease + (baselineOnly ? '-only-' : '-') +
  (holdProbe ? 'hold-' + holdProbe + '-' : epochRelogin ? 'epoch-relogin-' : migratedExpiry ? 'migrated-expiry-' : profileClose ? profileClose + '-' : portalEntry ? (parentFirst ? 'parent-first-' : 'portal-') : bookmark ? 'bookmark-' : publicLink ? 'public-link-' : equalProbe ? 'equal-' : upgradeRace ? 'race-' : revokeResponseProbe ? 'revocation-response-' : reloginProbe ? 'api-relogin-' : nullResponseProbe ? 'null-response-' : '') + engine;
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
const insectHistory = { insectTrained: true, insectSeen: { 1: ['GGRGG'] } };
if (holdProbe === 'offline') {
  assert.ok(reserveStart(oldFamily, 'sudoku', 'practice', Date.now(), oldFamily.rounds.warmup.id, { level: 'warmup' }));
  Object.assign(oldFamily.protection, insectHistory);
}
if (migratedExpiry) assert.ok(reserveStart(oldFamily, 'sudoku', 'practice', Date.now(), oldFamily.rounds.warmup.id, { level: 'warmup' }));
const oldPublic = initial(publicSeed, 6);
const observedEgg = 'egg-obs-07';
const preserveLocalEgg = (tracing || migratedExpiry) && oldRelease === 'v22';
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

const auditDatabase = ['draft', 'conflict', 'offline'].includes(holdProbe) ? join(directory, 'synthetic-play.sqlite') : null;
let serverTime = Date.now;
const store = openStore(auditDatabase ?? ':memory:', () => serverTime(), { accountSync: true, atomicSudoku: true });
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
execFileSync('tar', ['-x', '-C', older], { input: execFileSync('git', ['archive', base, 'dist', 'private'], { maxBuffer: 1 << 25 }) });
const releasedFamily = await import(pathToFileURL(join(older, 'dist/play/family.js')));
const releasedProjection = JSON.parse(releasedFamily.exportPlaySave(
  releasedFamily.readFamily(JSON.stringify(oldRemote.snapshot), false), { includeOnline: true })).save;

let origin;
let legacyHold = false;
let gate;
let releasedGate;
let apiFault = 0;
let rejectFirstReady = holdProbe === 'initial-401';
const responses = [];
const heldReads = [];
const readinessReads = [];
const archiveWrites = [];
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
let expireAfterWrite = false;
let acceptExpiryWrite;
let denyNextPlayRead = false;
let deniedPlayReads = 0;
let nextErrorResponse;
let nextReloginResponse;
const handledErrorResponses = [];
let allowPrecache;
const precacheGate = new Promise(resolve => { allowPrecache = resolve; });
const writes = [];
const receipts = [];
const faults = [];
const familyCredits = '/play/media/constellations/credits';
const publicCredits = '/media/constellations/credits';
const json = (response, value, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' })
  .end(JSON.stringify(value));

const server = createServer(async (request, response) => {
  const url = new URL(request.url, origin);
  const path = url.pathname;
  try {
    if (offline) return response.destroy();
    if (observeNavigation) {
      if (path === '/play/offline-worker.js' || path.endsWith('/game/play-state') || path === familyCredits + '.html' ||
          ['/parent/', '/family/', '/parent-entry.js'].includes(path)) {
        console.log('network', Date.now(), request.method, path);
      }
      if (path === '/play/offline-worker.js' && side === 'new' && holdProbe === 'retry') {
        await new Promise(resolve => setTimeout(resolve, 2400));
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
      if (holdProbe && tail === '/game/play-state') {
        const ready = url.searchParams.get('stars') === 'v2';
        if (observeNavigation && ready && request.method === 'GET') readinessReads.push(Date.now());
        if (ready && request.method === 'GET' && rejectFirstReady) {
          rejectFirstReady = false;
          console.log('first candidate GET received synthetic 401 before adoption', Date.now());
          return json(response, { error: 'unauthenticated' }, 401);
        }
        if (ready && apiFault > 0 && apiFault < 3) {
          if (apiFault++ === 1) {
            console.log('injected no-header timeout', Date.now());
            const timer = setTimeout(() => response.destroy(), 7000);
            response.once('close', () => clearTimeout(timer));
            return;
          }
          if (apiFault === 3) {
            console.log('injected retryable store_busy', Date.now());
            return json(response, { error: 'store_busy' }, 503);
          }
        }
        const handle = holdProbe === 'old-edge' || (holdProbe === 'rollback' && !legacyHold) ? releasedGate : gate;
        const answer = await handle(new Request(url, { method: request.method, headers: request.headers,
          body: request.method === 'PUT' ? raw : undefined }));
        const payload = await answer.text();
        assert.doesNotMatch(payload, /constellation|starRound|starPending|starConfirmed|starHistory|star-seed/i);
        assert.ok(!payload.includes(familySeed) && !payload.includes(publicSeed));
        if (observeNavigation) {
          responses.push({ method: request.method, ready, status: answer.status });
          if (payload.includes('shell_upgrade_required')) heldReads.push(Date.now());
          console.log('play-state', Date.now(), request.method, ready ? 'ready' : 'legacy', answer.status,
            answer.ok ? JSON.parse(payload).revision : JSON.parse(payload).error);
        }
        return response.writeHead(answer.status, Object.fromEntries(answer.headers)).end(payload);
      }
      const result = await store.transaction(flow(function* () {
        const session = yield store.auth(request.headers['x-sudoku-game-grant'], role);
        if (body?.epoch !== undefined) {
          assert.equal(body.epoch, session.epoch);
          delete body.epoch;
        }
        return yield handler(store, session, match[1], body);
      }));
      if (tail === '/game/play-state' && request.method === 'PUT') {
        receipts.push({ operation: body.operation_id, duplicate: result.duplicate, revision: result.revision });
        if (expireAfterWrite) {
          expireAfterWrite = false;
          offline = true;
          acceptExpiryWrite();
          return response.destroy();
        }
      }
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
let context;
run: try {
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  if (holdProbe) {
    const gateway = {
      allowedOrigin: origin, identity: () => assert.fail('play-state uses the game grant'),
      usingStore: (_clock, work) => store.access(() => work(store, {
        get: statement => statement.includes('FROM public_game_sessions') ? { authorized: true } : undefined,
      })),
      logError: error => { throw error; },
    };
    gate = publicGame({ ...gateway, legacyStarHold: () => legacyHold });
    if (['old-edge', 'rollback'].includes(holdProbe)) {
      const { publicGame: previous } = await import(pathToFileURL(join(older, 'private/public-game.js')));
      releasedGate = previous(gateway);
    }
  }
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
  if (!homescreen) browser = await playwright[engine].launch({ headless: true });
  const portrait = playwright.devices['iPad Mini'];
  assert.ok(portrait.viewport.width < portrait.viewport.height);
  console.log(engine, 'iPad Mini portrait', portrait.viewport);
  async function openContext() {
    const opened = homescreen
      ? await playwright[engine].launchPersistentContext(join(directory, 'homescreen-profile'), { ...portrait, headless: true })
      : await browser.newContext(portrait);
    await opened.route(url => /^https?:$/.test(url.protocol) && url.origin !== origin, route => route.abort());
    if (tracing) await opened.addInitScript(({ key, backupKey }) => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key) {
          const record = JSON.parse(value);
          const local = JSON.parse(record.local ?? 'null');
          console.log('account write', Date.now(), record.revision,
            Boolean(local?.constellations), Boolean(record.starHistory), 'egg', local?.egg?.seen?.['3']?.length ?? 0,
            'observation', local?.egg?.obsSeen?.length ?? 0);
        }
        if (name === backupKey) console.log('legacy star backup', Date.now());
        return setItem.call(this, name, value);
      };
    }, { key: stableSaveKey, backupKey });
    opened.on('page', page => {
      page.setDefaultTimeout(22000);
      page.on('pageerror', error => errors.push(error.message));
      if (tracing) page.on('console', message => {
        const line = message.text();
        if (line.startsWith('legacy star backup ')) archiveWrites.push(Number(line.split(' ').at(-1)));
        if (/^(?:account write|legacy star backup|family worker) /.test(line)) console.log(line);
      });
    });
    return opened;
  }
  const errors = [];
  context = await openContext();
  let root = await context.newPage();
  let family = await context.newPage();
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
  const readRaw = (page, key) => page.evaluate(key => localStorage.getItem(key), key);
  const getFamily = async page => JSON.parse((await read(page, stableSaveKey)).local);
  const eggProgress = ({ egg }) => ({ last: egg?.last, seen: egg?.seen?.['3'] ?? [], observation: egg?.obsSeen ?? [] });
  const waitFamily = page => page.locator('#private-shell:not([hidden]) #board[data-puzzle-id]').waitFor();
  const signIn = async page => {
    await page.locator('[name=username]').fill(credential.username + '@example.test');
    await page.locator('[name=password]').fill(credential.password);
    await page.locator('#game-login button').click();
  };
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

  const entryPath = bareEntry ? '/play/' : '/play/#sudoku';
  const waitEntry = page => page.locator('#private-shell:not([hidden])').waitFor();
  await family.goto(origin + entryPath);
  await signIn(family);
  await waitEntry(family);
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
  let peer = await context.newPage();
  peer.setDefaultTimeout(18000);
  await peer.goto(origin + '/fixture');
  await peer.evaluate(grant => sessionStorage.setItem('synthetic-game-grant', grant), grant);
  await peer.goto(origin + '/play/#sudoku');
  await waitFamily(peer);
  let before = await getFamily(family);
  const initialAccountBytes = await readRaw(family, stableSaveKey);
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

  const watchWorker = page => page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration('/play/');
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        if (!worker) return;
        const log = () => console.log('family worker', Date.now(), worker.state);
        worker.addEventListener('statechange', log);
        log();
      });
  });
  let authority;
  if (tracing) {
    await watchWorker(root);
    const localRevision = (await read(family, stableSaveKey)).revision;
    if (equalProbe || ['draft', 'offline', 'flag-off', 'old-edge'].includes(holdProbe)) {
      authority = await store.parentPlay(parent, profile);
      assert.equal(authority.revision, localRevision);
      console.log('remote revision equals cached account:', localRevision);
    } else {
      authority = await store.playSettings(parent, profile, { seconds: holdProbe ? 55 : 48 });
      assert.ok(authority.revision > localRevision);
      console.log('remote ahead before ordinary refresh:', authority.revision);
    }
  }
  observeNavigation = tracing;
  if (holdProbe) {
    legacyHold = holdProbe !== 'old-edge';
    apiFault = holdProbe === 'retry' ? 1 : 0;
    if (holdProbe === 'initial-401') await peer.close();
    if (holdProbe === 'cold') {
      const cold = await openContext();
      const page = await cold.newPage();
      await page.goto(origin + '/fixture');
      await page.evaluate(value => sessionStorage.setItem('synthetic-game-grant', value), grant);
      await page.goto(origin + '/play/#sudoku');
      await page.locator('#private-status').getByText(/shell_upgrade_required/).waitFor();
      assert.equal(await read(page, stableSaveKey), null);
      assert.equal(await read(page, backupKey), null);
      await waitForCache(page, '/play/offline-worker.js', oldVersion);
      side = 'new';
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForCache(page, '/play/offline-worker.js', await version('new'), oldVersion);
      await waitFamily(page);
      await page.waitForFunction(key => Boolean(localStorage.getItem(key)), albumKey);
      assert.deepEqual((await ledger(page)).base.counts, {});
      assert.equal((await read(page, stableSaveKey)).revision, authority.revision);
      assert.equal(await page.evaluate(() => sessionStorage.getItem('synthetic-game-grant')), grant);
      console.log('PASS empty cache: old shell receives the hold without creating a save; new shell loads authority with no inherited stars');
      await cold.close();
      break run;
    }
    if (holdProbe === 'focus') {
      await peer.evaluate(() => {
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
      });
      await peer.locator('#private-status').getByText(/shell_upgrade_required/).waitFor();
      assert.deepEqual((await getFamily(peer)).constellations, before.constellations);
      assert.equal(await peer.evaluate(() => sessionStorage.getItem('synthetic-game-grant')), grant);
      console.log('already-open legacy sibling: focus sync held, session and save preserved');
    }
    if (holdProbe === 'draft' || holdProbe === 'conflict') {
      const saved = structuredClone(before);
      const warmup = saved.rounds.warmup;
      const puzzle = puzzleForRound('warmup', warmup);
      const index = puzzle.clues.findIndex((clue, i) => !clue && !warmup.marks[i]);
      editCell(warmup, index, 0, 1 << (puzzle.solution[index] - 1));
      const snapshot = JSON.parse(releasedFamily.exportPlaySave(releasedFamily.readFamily(serializeFamily(saved), false),
        { includeOnline: true })).save;
      await family.evaluate(({ key, local, snapshot }) => {
        const record = JSON.parse(localStorage.getItem(key));
        localStorage.setItem(key, JSON.stringify({ ...record, local, draft: snapshot, projection: JSON.stringify(snapshot) }));
      }, { key: stableSaveKey, local: serializeFamily(saved), snapshot });
      if (holdProbe === 'draft') before = saved;
    }
    if (holdProbe === 'offline') {
      offline = true;
      await family.reload({ waitUntil: 'domcontentloaded' });
      await waitFamily(family);
      assert.ok(await family.evaluate(() => syntheticGame.offline()));
      const warmup = before.rounds.warmup;
      const puzzle = puzzleForRound('warmup', warmup);
      const index = puzzle.clues.findIndex((clue, i) => !clue && !warmup.marks[i]);
      await family.locator('#board [data-index="' + index + '"]').tap();
      await family.locator('#notes').tap();
      await family.locator('#keypad button').getByText(String(puzzle.solution[index]), { exact: true }).tap();
      await family.waitForFunction(({ key, index }) => Boolean(
        JSON.parse(JSON.parse(localStorage.getItem(key)).local).rounds.warmup.marks[index]), { key: stableSaveKey, index });
      before = await getFamily(family);
      console.log('old cached shell opened offline and saved an additional pencil mark', Date.now());
      offline = false;
    }
    if (holdProbe === 'gap' || holdProbe === 'flag-off') {
      const first = Date.now();
      await family.reload({ waitUntil: 'domcontentloaded' });
      await family.locator('#private-status').getByText(/shell_upgrade_required/).waitFor();
      assert.deepEqual((await getFamily(family)).constellations, before.constellations);
      assert.equal(await family.evaluate(() => sessionStorage.getItem('synthetic-game-grant')), grant);
      if (holdProbe === 'gap') {
        await new Promise(resolve => setTimeout(resolve, Math.max(0, 3000 - (Date.now() - first))));
        console.log('old static deployment gap', Date.now() - first, 'ms; new static served on the next ordinary navigation');
      } else {
        legacyHold = false;
        await family.reload({ waitUntil: 'domcontentloaded' });
        await waitFamily(family);
        assert.deepEqual((await getFamily(family)).constellations, before.constellations);
        assert.deepEqual(await store.parentPlay(parent, profile), authority);
        assert.ok(responses.some(row => row.method === 'GET' && !row.ready && row.status === 200));
        console.log('gate off: unchanged old shell and original GET restored with authoritative revision and save');
        break run;
      }
    }
    if (homescreen) {
      await context.close();
      context = await openContext();
      await context.addInitScript(value => {
        if (location.pathname === '/play/') sessionStorage.setItem('synthetic-game-grant', value);
      }, grant);
      root = await context.newPage();
      await root.goto(origin + '/fixture');
      assert.ok((await cached(root)).caches.some(name => name.includes(oldVersion)));
      assert.deepEqual((await getFamily(root)).constellations, before.constellations);
      assert.equal(await root.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration('/play/'))?.active)), true);
      await watchWorker(root);
      family = await context.newPage();
      console.log('cold browser process reopened persisted storage and SW cache; synthetic existing session restored');
    }
  }
  if (!baselineOnly) side = 'new';
  const newVersion = baselineOnly ? oldVersion : await version('new');
  const changes = [];
  family.on('framenavigated', frame => {
    if (frame === family.mainFrame()) {
      changes.push(frame.url());
      if (holdProbe) console.log('navigation', Date.now(), new URL(frame.url()).pathname + new URL(frame.url()).search + new URL(frame.url()).hash);
    }
  });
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
  } else if (homescreen) {
    await family.goto(origin + entryPath, { waitUntil: 'domcontentloaded' });
  } else if (bookmark) {
    await family.goto(origin + '/fixture');
    await family.goto(origin + entryPath, { waitUntil: 'domcontentloaded' });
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
  if (holdProbe === 'initial-401') {
    await family.locator('#private-status').getByText(/会话已失效/).waitFor();
    assert.ok(await readRaw(family, stableSaveKey) === initialAccountBytes, '401 must preserve the original account record byte-for-byte');
    const saved = await read(family, backupKey);
    assert.deepEqual(saved?.legacy, before.constellations);
    assert.equal(await ledger(family), null);
    await family.reload();
    await signIn(family);
    await waitFamily(family);
    await healthy(family, oldPending, starCardFor(familySeed, oldPending));
    const restored = await ledger(family);
    assert.deepEqual(restored.base.counts, before.constellations.counts);
    assert.equal(restored.seed, familySeed);
    assert.equal(JSON.parse(await family.evaluate(() => sessionStorage.getItem('synthetic-game-grant'))).epoch, saved.epoch);
    assert.deepEqual((await getFamily(family)).rounds.warmup, before.rounds.warmup);
    assert.deepEqual(eggProgress(await getFamily(family)), eggProgress(before));
    assert.equal(loginRequests, 2);
    console.log('PASS initial 401: original cache and backup survived; same-epoch login kept 12 old cards, seed and egg-obs-07');
    break run;
  }
  if (publicLink && !holdProbe) {
    await family.locator('#private-shell:not([hidden])').waitFor();
    if (new URL(family.url()).hash !== '#sudoku') await family.locator('#lobby a[href="#sudoku"]').tap();
  }
  if (holdProbe) await waitEntry(family);
  else await waitFamily(family);
  if (holdProbe === 'old-edge') {
    authority = await store.playSettings(parent, profile, { seconds: 55 });
    assert.ok(await family.evaluate(() => syntheticGame.sync()));
  }
  if (holdProbe && (bareEntry || publicLink)) {
    assert.equal(new URL(family.url()).hash, '');
    await family.locator('#star-album-open[data-ready]').waitFor({ state: 'attached' });
    console.log('handoff finished on the original lobby URL; opening Sudoku only to inspect the album');
    await family.locator('#lobby a[href="#sudoku"]').tap();
  }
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
    if (portalEntry || holdProbe) await shot(family, 'protected-album');
    if (holdProbe) {
      await tiles(family).first().tap();
      assert.ok(await family.locator('#star-card-body [lang=en]').count() >= 3);
      assert.ok(await family.locator('#star-card-body svg[role=img]').count());
      await family.locator('#star-card-dialog[open] #star-card-close').tap();
      const [credits] = await Promise.all([family.waitForEvent('popup'),
        family.locator('#star-album').getByRole('link', { name: '来源与许可' }).tap()]);
      await credits.getByRole('heading', { name: '星座图鉴 · 来源与许可' }).waitFor();
      await credits.close();
    }
    await closeAlbum(family);
    const kept = { cards: 12, repeats: 3, seed: true, pending: true, inFlight: true, loginRequests: 1 };
    if (holdProbe) {
      assert.deepEqual(retained, kept);
      assert.deepEqual(migrated.base.counts, before.constellations.counts);
      assert.equal(await family.evaluate(() => sessionStorage.getItem('synthetic-game-grant')), grant);
      const actual = await getFamily(family);
      for (const field of ['score', 'wins', 'completed', 'rewards', 'parent', 'queuedRounds']) {
        assert.deepEqual(actual[field], before[field], field);
      }
      const remote = await store.parentPlay(parent, profile);
      if (holdProbe === 'offline') {
        for (const key of Object.keys(insectHistory)) {
          assert.deepEqual(remote.snapshot.protection[key], insectHistory[key], 'authority ' + key);
          assert.deepEqual(actual.protection[key], insectHistory[key], 'device ' + key);
        }
        assert.deepEqual(eggProgress(remote.snapshot), { ...eggProgress(before), observation: [] });
      }
      if (auditDatabase) {
        const sqlite = new DatabaseSync(auditDatabase, { readOnly: true });
        try {
          const { snapshot } = sqlite.prepare('SELECT snapshot FROM play_state WHERE profile_id = ?').get(profile);
          assert.doesNotMatch(snapshot, /constellation|starRound|starPending|starConfirmed|starHistory|star-seed/i);
          assert.ok(!snapshot.includes(familySeed) && !snapshot.includes(publicSeed));
          if (holdProbe === 'offline') {
            const { protection, egg } = JSON.parse(snapshot);
            for (const key of Object.keys(insectHistory)) assert.deepEqual(protection[key], insectHistory[key], 'SQLite ' + key);
            assert.deepEqual(eggProgress({ egg }), { ...eggProgress(before), observation: [] });
            assert.deepEqual(JSON.parse(snapshot).rounds.warmup, actual.rounds.warmup);
            console.log('SQLite and device preserved insect training, route memory, both egg days and the new pencil mark');
          }
        } finally { sqlite.close(); }
        console.log('raw synthetic SQLite play_state snapshot contains no album, seed or backup fields');
      }
      assert.equal(actual.dino.settings.seconds, authority.snapshot.dino.settings.seconds);
      assert.equal((await read(family, stableSaveKey)).revision, remote.revision);
      if (['draft', 'offline'].includes(holdProbe)) {
        assert.ok(responses.some(row => row.method === 'PUT' && row.status === 200));
        assert.deepEqual(remote.snapshot.rounds.warmup, actual.rounds.warmup);
      }
      const firstHold = responses.findIndex(row => row.method === 'GET' && !row.ready && row.status === 503);
      if (holdProbe === 'draft') {
        assert.ok(responses.slice(0, firstHold).some(row => row.method === 'PUT' && row.status === 200));
      }
      if (holdProbe === 'conflict') {
        const conflict = row => row.method === 'PUT' && row.status === 409;
        assert.ok(responses.slice(0, firstHold).some(conflict));
        assert.ok(responses.slice(firstHold + 1).some(conflict));
        assert.deepEqual(actual.rounds.warmup, remote.snapshot.rounds.warmup);
      }
      assert.ok(responses.some(row => row.method === 'GET' && row.ready && row.status === 200));
      if (holdProbe !== 'old-edge') assert.ok(heldReads.length);
      if (holdProbe === 'retry') assert.equal(apiFault, 3);
      assert.ok(archiveWrites.length && archiveWrites[0] <= readinessReads[0]);
      assert.equal(await read(family, backupKey), null);
      assert.equal(changes.filter(url => new URL(url).searchParams.has('shell')).length, 1);
      console.log('handoff navigations', JSON.stringify(changes.map(url => url.slice(origin.length))),
        'held/readiness/backup timestamps', JSON.stringify({ heldReads, readinessReads, archiveWrites }));
      if (holdProbe === 'focus') {
        await waitForCache(peer, '/play/offline-worker.js', newVersion, oldVersion);
        await waitFamily(peer);
        assert.deepEqual(await ledger(peer), migrated);
      }
      if (holdProbe === 'rollback') {
        legacyHold = false;
        side = 'old';
        await family.reload({ waitUntil: 'domcontentloaded' });
        await waitForCache(family, '/play/offline-worker.js', oldVersion, newVersion);
        await family.reload({ waitUntil: 'domcontentloaded' });
        await waitEntry(family);
        assert.equal(await family.locator('#star-album-open[data-ready]').count(), 0);
        assert.deepEqual(await ledger(family), migrated);
        assert.deepEqual((await getFamily(family)).rounds.warmup, actual.rounds.warmup);
        console.log('full static and route rollback: v22 family loaded, same-epoch ledger and existing board unchanged');
      }
      console.log('PASS controlled handoff', holdProbe, 'all cards and progress preserved; authoritative settings applied');
      break run;
    }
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

  if (migratedExpiry) {
    await peer.close();
    const authorityBefore = await store.parentPlay(parent, profile);
    const edited = await getFamily(family);
    edited.egg.obsSeen = [observedEgg];
    const warmup = edited.rounds.warmup;
    const puzzle = puzzleForRound('warmup', warmup);
    const cells = puzzle.clues.flatMap((clue, i) => clue || warmup.marks[i] ? [] : [i]).slice(0, 2);
    assert.equal(cells.length, 2);
    const writeNote = async index => {
      editCell(warmup, index, 0, 1 << (puzzle.solution[index] - 1));
      await family.evaluate(raw => syntheticGame.storage.setItem('', raw), serializeFamily(edited));
    };
    const receiptCount = receipts.length;
    const written = new Promise(resolve => { acceptExpiryWrite = resolve; });
    if (epochRelogin) offline = true;
    else expireAfterWrite = true;
    await writeNote(cells[0]);
    if (!epochRelogin) await written;
    assert.ok(offline);
    await writeNote(cells[1]);
    await startAlbum(family);
    await tiles(family).first().tap();
    await family.locator('#star-card-dialog[open]').waitFor();
    const album = await ledger(family);
    const oldBytes = await readRaw(family, stableSaveKey);
    const oldRecord = JSON.parse(oldBytes);
    const operation = oldRecord.pending?.operation_id;
    assert.ok(oldRecord.draft || operation);
    assert.deepEqual(eggProgress(JSON.parse(oldRecord.local)).observation, [observedEgg]);
    if (!epochRelogin) {
      assert.ok(operation && oldRecord.draft);
      assert.equal(receipts.at(-1).operation, operation);
      assert.equal(receipts.at(-1).duplicate, false);
    }
    const { expires_at, epoch } = JSON.parse(grant);
    const beforeExpiry = Date.parse(expires_at) - 24 * 60 * 60 * 1000;
    assert.ok(Math.abs(beforeExpiry - Date.now()) < 60000);
    const expired = Date.parse(expires_at) + 1000;
    // Keep the expired document and its two dialogs open until the focus handler fires.
    await family.clock.setSystemTime(expired);
    serverTime = () => expired;
    const stagedBackup = { epoch, legacy: before.constellations };
    await family.evaluate(({ key, backup }) => {
      localStorage.setItem(key, JSON.stringify(backup));
      window.dispatchEvent(new Event('focus'));
    }, { key: backupKey, backup: stagedBackup });
    await family.locator('#private-shell').waitFor({ state: 'hidden' });
    assert.equal(await family.locator('#star-card-dialog[open], #star-album[open]').count(), 0);
    assert.ok(await readRaw(family, stableSaveKey) === oldBytes, 'ordinary expiry must leave the whole offline account record byte-identical');
    assert.deepEqual(await ledger(family), album);
    assert.deepEqual(await read(family, backupKey), stagedBackup);
    if (epochRelogin) assert.equal((await store.consent(parent, profile, { enabled: false })).epoch, epoch + 1);
    offline = false;
    await family.reload();
    await signIn(family);
    await waitFamily(family);
    await family.waitForFunction(key => Boolean(localStorage.getItem(key)), albumKey);
    const restored = await ledger(family);
    const fresh = JSON.parse(await family.evaluate(() => sessionStorage.getItem('synthetic-game-grant')));
    const authorityAfter = await store.parentPlay(parent, profile);
    assert.equal(loginRequests, 2);
    assert.deepEqual(authorityAfter.snapshot.rewards, authorityBefore.snapshot.rewards);
    if (epochRelogin) {
      assert.equal(fresh.epoch, epoch + 1);
      assert.equal(restored.epoch, fresh.epoch);
      assert.deepEqual(restored.base.counts, {});
      assert.notEqual(restored.seed, familySeed);
      assert.deepEqual((await getFamily(family)).rounds.warmup, authorityBefore.snapshot.rounds.warmup);
      assert.deepEqual(eggProgress(await getFamily(family)).observation, []);
      assert.equal(receipts.length, receiptCount);
      assert.equal(await read(family, backupKey), null);
      console.log('PASS higher-epoch sign-in: no retired PUT or draft adopted, old album and backup removed');
      break run;
    }
    await healthy(family, oldPending, starCardFor(familySeed, oldPending));
    assert.deepEqual(restored, album);
    assert.deepEqual(restored.base.counts, before.constellations.counts);
    assert.equal(restored.seed, familySeed);
    assert.equal(await read(family, backupKey), null);
    assert.equal(fresh.epoch, epoch);
    assert.deepEqual((await getFamily(family)).rounds.warmup, warmup);
    assert.deepEqual(authorityAfter.snapshot.rounds.warmup, warmup);
    assert.deepEqual(eggProgress(await getFamily(family)).observation, [observedEgg]);
    assert.equal((await read(family, stableSaveKey)).pending, null);
    assert.equal((await read(family, stableSaveKey)).draft, null);
    const submitted = receipts.slice(receiptCount).filter(row => row.operation === operation);
    assert.deepEqual(submitted.map(row => row.duplicate), [false, true]);
    assert.equal(submitted[0].revision, submitted[1].revision);
    console.log('PASS 24-hour resident expiry: same epoch, whole record, draft, two offline notes, observation memory and full album; frozen PUT replayed idempotently');
    break run;
  }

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
  if (profileClose) {
    await root.evaluate(async ({ profile, epoch, deleted }) => {
      const { clearProfileQueues } = await import('/client.js');
      clearProfileQueues(localStorage, profile, { epoch: epoch + 1, deleted });
    }, { profile, epoch, deleted: profileClose === 'deleted' });
  } else {
    denyNextPlayRead = true;
    await family.evaluate(() => window.dispatchEvent(new Event('online')));
  }
  for (const tab of [family, peer]) {
    await tab.locator('#private-shell').waitFor({ state: 'hidden' });
    assert.equal(await tab.locator('#star-card-dialog[open], #star-album[open]').count(), 0);
    assert.equal(await ledger(tab), null);
    assert.equal(await read(tab, stableSaveKey), null);
    assert.equal(await read(tab, backupKey), null);
    await tab.evaluate(() => window.dispatchEvent(new Event('focus')));
  }
  assert.equal(deniedPlayReads, profileClose ? 0 : 1);
  assert.equal(await ledger(family), null);
  assert.deepEqual(await store.parentPlay(parent, profile), beforeRevoke);
  assert.deepEqual(await db(root), currentDb);
  console.log((profileClose ?? 'one remote 403 session_revoked') +
    ' closes both open tabs, clears shared save and backup, and blocks the old epoch from recreating stars');
  if (profileClose) break run;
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
  await context?.close();
  await browser?.close();
  server.closeAllConnections();
  server.close();
  await store.close();
  await rm(directory, { recursive: true, force: true });
}
