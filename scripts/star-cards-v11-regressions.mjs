// Regressions from the independent review of 7785c53: a slow album module must not hold the board,
// a failed family save must not show a card, and cross-tab syncs must not drop album focus.
// From the re-audit of 2094207: a tab that loses the race to settle an owed card still reads the card back,
// and a failed storage read during that settlement stays handled.
// From the review of 39858ac and 801eb23: two tabs finishing one board from stale copies, with or without a
// card seed in the save, show the same stored card first. From the C1 read-back of bfdd02f: two tabs opened for the
// first time on a seedless save, with the card drawn at once or owed until the album loads. From the reviews of
// bfdd02f and 1af726a: seed transactions that abort on an open database, and owed cards on an idle victory screen.
// Synthetic saves only. Card-positive fixtures select a deterministic seed under the weighted rule.
// STAR_ENGINE=chromium runs the same cases in Chromium (WebKit by default).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { loadLibrary } from '../dist/library.js';
import { FAMILY_SAVE_KEY, readFamily, serializeFamily } from '../dist/family.js';
import { newStarAlbum, STAR_CARD_BY_ID, STAR_CARD_IDS, starResultFor } from '../dist/star-album.js';

const require = createRequire(import.meta.url);
const engine = process.env.STAR_ENGINE || 'webkit';
const browserType = require(process.env.PLAYWRIGHT_MODULE || 'playwright')[engine];
const [[firstRoundId]] = await loadLibrary('warmup');
const candidateBytes = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0').repeat(16));
const defaultSeed = candidateBytes.find(seed => starResultFor(seed, firstRoundId));
const fixture = readFamily(null, true);
fixture.constellations = { seed: defaultSeed };
const defaultSave = serializeFamily(fixture);

const dist = new URL(process.env.STAR_DIST || '../dist/', import.meta.url);
const evidence = new URL('../output/evidence/star-cards-36/', import.meta.url);
await mkdir(evidence, { recursive: true });
const only = process.env.STAR_REGRESSION?.split(',');

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', svg: 'image/svg+xml', mp3: 'audio/mpeg', txt: 'text/plain' };
let held = null;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://loopback').pathname;
  if (path === '/index.html') return res.writeHead(307, { Location: '/' }).end();
  const file = path === '/' ? 'index.html' : path.slice(1);
  try {
    if (!/^[\w./-]+$/.test(file) || file.includes('..')) throw new Error('Invalid path');
    if (file === 'star-album.js' && held) await held.promise;
    const body = await readFile(new URL(file, dist));
    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': types[file.split('.').at(-1)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const holdAlbum = () => { held = Promise.withResolvers(); };
const releaseAlbum = () => { held?.resolve(); held = null; };

const log = [];
const note = line => { log.push(line); console.log(line); };
const errors = [];
const browser = await browserType.launch({ headless: true });

async function open(save = defaultSave) {
  const context = await browser.newContext({
    viewport: { width: 834, height: 1194 }, isMobile: true, hasTouch: true, locale: 'zh-CN',
    reducedMotion: 'reduce', serviceWorkers: 'allow',
  });
  context.setDefaultTimeout(10000);
  await context.addInitScript(({ key, save }) => {
    if (save && !localStorage.getItem('fixture-seeded')) {
      localStorage.setItem(key, save);
      localStorage.setItem('fixture-seeded', '1');
    }
  }, { key: FAMILY_SAVE_KEY, save });
  return context;
}

async function tab(context, path = '#sudoku') {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + path);
  await page.waitForFunction(() => document.getElementById('board').dataset.puzzleId);
  return page;
}

const save = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), FAMILY_SAVE_KEY);
const dialogOpen = page => page.locator('#star-card-dialog').evaluate(node => node.open);

async function startBoard(page) {
  const start = page.locator('#sudoku-start');
  if (await start.isVisible()) await start.tap();
  await page.locator('#board[data-puzzle-id]:visible').waitFor();
  return page.evaluate(async key => {
    const { loadLibrary, loadSavedPuzzle } = await import('./library.js');
    const { puzzleForRound } = await import('./progress.js');
    const state = JSON.parse(localStorage.getItem(key));
    const round = state.rounds[state.level];
    await loadLibrary(state.level);
    await loadSavedPuzzle(state.level, round.id);
    const { clues, solution } = puzzleForRound(state.level, round);
    return { id: round.id, solution, blanks: clues.flatMap((digit, index) => digit ? [] : [index]) };
  }, FAMILY_SAVE_KEY);
}

async function enter(page, index, digit, stored = true) {
  await page.locator(`#board [data-index="${index}"]`).tap();
  await page.locator('#keypad button').getByText(String(digit), { exact: true }).tap();
  if (stored) {
    await page.waitForFunction(({ key, index, digit }) => {
      const state = JSON.parse(localStorage.getItem(key));
      return state.rounds[state.level].values[index] === digit;
    }, { key: FAMILY_SAVE_KEY, index, digit });
  }
}

// A won round whose card is still owed: the album module is held while the board is completed.
async function pendingRound() {
  holdAlbum();
  const context = await open();
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + '#sudoku', { waitUntil: 'commit' });
  await page.waitForFunction(() => document.getElementById('board').dataset.puzzleId);
  const board = await startBoard(page);
  for (const index of board.blanks) await enter(page, index, board.solution[index]);
  await page.locator('#status').getByText(/过关啦！获得/).waitFor();
  assert.deepEqual((await save(page)).constellationsV2, { pending: [board.id] });
  return { context, page, board };
}

// Two tabs finish one board: B keeps a frozen copy of the save from before A's last digit, so it settles
// from stale data. Each tab's random source differs. With `seedless`, B's frozen save has no card seed at all
// and B's byte source would yield a different seed and card. Every card shown must be the stored one.
async function staleRace(seedless) {
  const context = await open();
  const page = await tab(context);
  await page.locator('#star-album-open:visible').waitFor();
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).constellations?.seed, FAMILY_SAVE_KEY);
  const peer = await tab(context);
  await peer.locator('#star-album-open:visible').waitFor();
  const board = await startBoard(page);
  const last = board.blanks.at(-1);
  const earlier = board.blanks.slice(0, -1);
  for (const index of earlier) await enter(page, index, board.solution[index]);
  await peer.waitForFunction(entries => entries.every(([index, digit]) =>
    document.querySelector(`#board [data-index="${index}"]`)?.textContent.trim() === String(digit)),
  earlier.map(index => [index, board.solution[index]]));
  for (const [target, value] of [[page, 5], [peer, 9]]) {
    await target.evaluate(number => {
      const native = crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues = array => array instanceof Uint32Array && array.length === 1 ? array.fill(number) : native(array);
    }, value);
  }
  const before = await save(page);
  let stale = await peer.evaluate(key => localStorage.getItem(key), FAMILY_SAVE_KEY);
  let byte = null;
  if (seedless) {
    // A first-upgrade style save without a seed; A reloads and reads the browser's seed back into the save.
    delete before.constellations.seed;
    stale = JSON.stringify(before);
    await page.evaluate(({ key, stale }) => localStorage.setItem(key, stale), { key: FAMILY_SAVE_KEY, stale });
    await page.reload();
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).constellations?.seed, FAMILY_SAVE_KEY);
    const expected = starResultFor((await save(page)).constellations.seed, board.id);
    byte = Array.from({ length: 256 }, (_, value) => value)
      .find(value => starResultFor(value.toString(16).padStart(2, '0').repeat(16), board.id) !== expected);
  }
  await peer.evaluate(({ key, stale, byte }) => {
    const native = Storage.prototype.getItem;
    const originalSet = Storage.prototype.setItem;
    window.restoreGetItem = () => {
      Storage.prototype.getItem = native;
      Storage.prototype.setItem = originalSet;
    };
    Storage.prototype.getItem = function (name) {
      return this === localStorage && name === key ? stale : native.call(this, name);
    };
    // The peer cannot see the other tab, but reads back its own writes.
    Storage.prototype.setItem = function (name, value) {
      if (this === localStorage && name === key) stale = value;
      return originalSet.call(this, name, value);
    };
    if (byte === null) return;
    const random = crypto.getRandomValues;
    crypto.getRandomValues = array => array instanceof Uint8Array && array.length === 16 ? array.fill(byte) : random(array);
  }, { key: FAMILY_SAVE_KEY, stale, byte });
  await enter(page, last, board.solution[last]);
  await page.waitForFunction(() => document.getElementById('star-card-dialog')?.open);
  const firstSeen = [await page.locator('#star-card-body').innerText()];
  const winner = await save(page);
  const card = starResultFor(winner.constellations.seed, board.id);
  const name = STAR_CARD_BY_ID[card].name['zh-CN'];
  await peer.locator(`#board [data-index="${last}"]`).tap();
  // The receipt can already have restored the solved board from the frozen save.
  await peer.locator('#keypad button').getByText(String(board.solution[last]), { exact: true })
    .evaluate(button => button.click());
  await peer.locator('#status').getByText(/发现了星座卡/).waitFor();
  firstSeen.push(await dialogOpen(peer) ? await peer.locator('#star-card-body').innerText() : null);
  const peerFirstText = await peer.locator('#status').innerText();
  await peer.evaluate(() => window.restoreGetItem());
  await page.waitForTimeout(300);

  const after = await save(page);
  const award = after.rounds[after.level].award;
  const opened = await Promise.all([page, peer].map(dialogOpen));
  const texts = await Promise.all([page, peer].map(target => target.locator('#status').innerText()));
  note(JSON.stringify({ seedless, byte, card, name, opened, firstSeen: firstSeen.map(body => body && body.slice(0, 24)),
    peerFirstText: peerFirstText.slice(-24), seed: [winner.constellations.seed, after.constellations.seed],
    score: [before.score, after.score, award], draws: after.constellationsV2.draws, counts: after.constellationsV2.counts }));
  assert.equal(after.constellations.seed, winner.constellations.seed, 'the seed is never replaced');
  const { at, ...confirmedDraw } = after.constellationsV2.draws[board.id];
  assert.ok(Number.isFinite(at));
  assert.deepEqual(Object.keys(after.constellationsV2.draws), [board.id]);
  assert.deepEqual(confirmedDraw, { id: card, first: true, count: 1 });
  assert.equal(Object.values(after.constellationsV2.counts).reduce((sum, count) => sum + count, 0), 1);
  assert.equal(after.score, before.score + award, 'the award is added once');
  assert.ok(opened.some(Boolean));
  assert.match(peerFirstText, new RegExp(`发现了星座卡「${name}」`), 'the first text in the stale tab names the stored card');
  for (const body of firstSeen) if (body !== null) assert.match(body, new RegExp(name), 'the first card shown is the stored card');
  for (const text of texts) assert.match(text, new RegExp(`发现了星座卡「${name}」`));
  note(`PASS two tabs finish one board from ${seedless ? 'a seedless' : 'a seeded'} stale save · the first card shown in both is the stored card · one draw, award once`);

  for (const target of [page, peer, page, peer]) {
    await target.reload();
    await target.locator('#status').getByText(new RegExp(`发现了星座卡「${name}」`)).waitFor();
    assert.equal(await dialogOpen(target), false);
    assert.deepEqual((await save(target)).constellationsV2, after.constellationsV2);
  }
  assert.equal((await save(page)).score, after.score);
  note('PASS reloads of both tabs store nothing new · the stored card is replayed without a dialog');
  await context.close();
}

// Runs before page scripts. Each tab's card seed comes from `byte`. With `stale`, the tab reads the save key from a
// private view that holds `stale` and then only its own writes, as a process whose localStorage cache never sees
// the other tab. It also records every seed written, every candidate seed made, and the first card text and
// dialogs shown on each load. On its first load, the tab aborts its first `aborts` card seed transactions, or all
// of them until `allowSeed()` when `aborts` is -1.
function traceTab({ key, byte, stale, aborts = 0 }) {
  let pendingAborts = sessionStorage.getItem('abort-used') ? 0 : aborts;
  if (pendingAborts) sessionStorage.setItem('abort-used', '1');
  window.seedAborts = 0;
  window.allowSeed = () => { pendingAborts = 0; };
  const nativeStoreGet = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (query) {
    const request = nativeStoreGet.call(this, query);
    if (query === 'star-seed' && pendingAborts) {
      pendingAborts -= 1;
      window.seedAborts += 1;
      this.transaction.abort();
    }
    return request;
  };
  const nativeGet = Storage.prototype.getItem;
  const nativeSet = Storage.prototype.setItem;
  let view = stale;
  window.staleSave = stale !== null && !sessionStorage.getItem('stale-used');
  if (window.staleSave) sessionStorage.setItem('stale-used', '1');
  window.freezeSave = value => { view = value; window.staleSave = true; };
  window.thawSave = () => { window.staleSave = false; };
  window.staleView = () => view;
  window.writtenSeeds = [];
  window.candidateSeeds = [];
  window.seen = { status: null, dialogs: [] };
  window.wakeEvents = [];
  addEventListener('focus', () => window.wakeEvents.push('focus'));
  document.addEventListener('visibilitychange', () => window.wakeEvents.push(document.visibilityState));
  Storage.prototype.getItem = function (name) {
    return window.staleSave && name === key && this === localStorage ? view : nativeGet.call(this, name);
  };
  Storage.prototype.setItem = function (name, value) {
    if (name === key && this === localStorage) {
      if (window.staleSave) view = value;
      const seed = JSON.parse(value).constellations?.seed;
      if (seed && !window.writtenSeeds.includes(seed)) window.writtenSeeds.push(seed);
    }
    return nativeSet.call(this, name, value);
  };
  const random = crypto.getRandomValues.bind(crypto);
  crypto.getRandomValues = array => {
    if (!(array instanceof Uint8Array && array.length === 16 && /star-album\.js/.test(new Error().stack))) return random(array);
    array.fill(byte);
    window.candidateSeeds.push(byte.toString(16).padStart(2, '0').repeat(16));
    return array;
  };
  document.addEventListener('DOMContentLoaded', () => {
    const status = document.getElementById('status');
    const read = () => {
      if (window.seen.status === null && /星座卡/.test(status.textContent)) window.seen.status = status.textContent;
    };
    read();
    new MutationObserver(read).observe(status, { childList: true, characterData: true, subtree: true });
    new MutationObserver(records => {
      for (const { target } of records) {
        if (target.id === 'star-card-dialog' && target.open) window.seen.dialogs.push(document.getElementById('star-card-body').innerText);
      }
    }).observe(document.body, { attributes: true, attributeFilter: ['open'], subtree: true });
  });
}

const storedSeed = page => page.evaluate(() => new Promise(resolve => {
  const request = indexedDB.open('sudoku-star-garden-writes', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('writes');
  request.onerror = () => resolve(null);
  request.onsuccess = () => {
    const get = request.result.transaction('writes').objectStore('writes').get('star-seed');
    get.onsuccess = () => { resolve(get.result ?? null); request.result.close(); };
    get.onerror = () => resolve(null);
  };
}));

// Two tabs open for the first time on a v14-style save without an album, with an empty IndexedDB. Each tab would
// make a different candidate seed and card; B reads the save from a stale view. With `deferred`, the album module
// is held while both tabs finish the board, so the card is owed and drawn after the module loads. With `aborts`, B's
// seed transactions abort on an open database: B must keep the card owed and show no card of its own, then read
// back A's card once a later transaction succeeds (-1: after the aborts are lifted and a peer save is synced).
// With `pageAborts` as well, both tabs' first seed transactions abort after the module loads, and nothing else
// happens: no reload, no move, no sync. Both must still draw the owed card within 10 s.
async function firstOpenSeedless({ deferred = false, aborts = 0, pageAborts = 0 } = {}) {
  const probe = await open();
  const probePage = await tab(probe);
  await probePage.waitForFunction(key => JSON.parse(localStorage.getItem(key) ?? 'null')?.constellations?.seed, FAMILY_SAVE_KEY);
  const fixture = await save(probePage);
  await probe.close();
  delete fixture.constellations;
  const roundId = fixture.rounds[fixture.level].id;
  const candidate = byte => starResultFor(byte.toString(16).padStart(2, '0').repeat(16), roundId);
  const values = Array.from({ length: 256 }, (_, value) => value);
  const first = values.find(value => candidate(value));
  const bytes = [first, values.find(value => candidate(value) && candidate(value) !== candidate(first))];
  const stale = JSON.stringify(fixture);

  const context = await open();
  const setup = await context.newPage();
  await setup.goto(base + 'fixture-origin');
  await setup.evaluate(({ key, stale }) => localStorage.setItem(key, stale), { key: FAMILY_SAVE_KEY, stale });
  await setup.close();
  if (deferred) holdAlbum();
  const [page, peer] = await Promise.all(bytes.map(async (byte, index) => {
    const target = await context.newPage();
    target.on('pageerror', error => errors.push(error.message));
    await target.addInitScript(traceTab, { key: FAMILY_SAVE_KEY, byte, stale: index ? stale : null, aborts: index ? aborts : pageAborts });
    return target;
  }));
  await Promise.all([page, peer].map(target => target.goto(base + '#sudoku', { waitUntil: 'commit' })));
  await Promise.all([page, peer].map(target => target.waitForFunction(() => document.getElementById('board').dataset.puzzleId)));
  if (!deferred) {
    await Promise.all([page, peer].map(target => target.locator('#star-album-open:visible').waitFor()));
    if (aborts) {
      await peer.waitForFunction(() => window.seedAborts > 0);
      await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).constellations?.seed, FAMILY_SAVE_KEY);
      await peer.waitForTimeout(300);
      assert.equal(await peer.evaluate(() => JSON.parse(window.staleView()).constellations?.seed), undefined,
        'an aborted seed transaction leaves B without a seed');
    } else {
      await peer.waitForFunction(() => JSON.parse(window.staleView() ?? 'null')?.constellations?.seed);
    }
  }
  await peer.evaluate(() => window.thawSave());

  const board = await startBoard(page);
  assert.equal(board.id, roundId);
  const last = board.blanks.at(-1);
  const earlier = board.blanks.slice(0, -1);
  for (const index of earlier) await enter(page, index, board.solution[index]);
  await peer.waitForFunction(entries => entries.every(([index, digit]) =>
    document.querySelector(`#board [data-index="${index}"]`)?.textContent.trim() === String(digit)),
  earlier.map(index => [index, board.solution[index]]));
  const before = await save(page);
  const behind = structuredClone(before);
  if (behind.constellations) delete behind.constellations.seed;
  await peer.evaluate(stale => window.freezeSave(stale), JSON.stringify(behind));
  await Promise.all([page, peer].map(target => target.locator(`#board [data-index="${last}"]`).tap()));
  const finalKeys = [page, peer].map(target =>
    target.locator('#keypad button:enabled').getByText(String(board.solution[last]), { exact: true }));
  await Promise.all(finalKeys.map(key => key.waitFor()));
  await Promise.all([page, peer].map(target => target.locator('#keypad button')
    .getByText(String(board.solution[last]), { exact: true }).evaluate(button => button.click())));
  if (deferred) {
    await Promise.all([page, peer].map(target => target.locator('#status').getByText(/过关啦！获得/).waitFor()));
    assert.deepEqual((await save(page)).constellationsV2, { pending: [board.id] });
    assert.deepEqual(await Promise.all([page, peer].map(dialogOpen)), [false, false]);
    releaseAlbum();
  }
  const released = Date.now();
  if (pageAborts) await Promise.all([page, peer].map(target => target.evaluate(() => { window.wakeEvents = []; })));
  if (aborts === -1) {
    await page.locator('#status').getByText(/发现了星座卡/).waitFor();
    await peer.locator('#status').getByText(/过关啦！获得/).waitFor();
    await page.waitForFunction(({ key, id }) => {
      const { constellationsV2 } = JSON.parse(localStorage.getItem(key));
      return constellationsV2?.draws?.[id] && !constellationsV2.pending;
    }, { key: FAMILY_SAVE_KEY, id: roundId });
    await peer.waitForTimeout(500);
    const owed = await peer.evaluate(() => ({ seen: window.seen, aborted: window.seedAborts,
      album: JSON.parse(window.staleView()).constellationsV2 }));
    const authoritative = (await save(page)).constellationsV2.draws[roundId];
    const projected = owed.album.draws?.[roundId];
    note(JSON.stringify({ owed, authoritative }));
    assert.ok(owed.aborted >= 2, 'the won board retries the seed transaction');
    assert.deepEqual(owed.seen.dialogs, [], 'a tab whose seed transaction keeps failing never awards its own card');
    if (projected) assert.deepEqual(projected, authoritative, 'a frozen peer may project the committed result');
    else assert.deepEqual(owed.album.pending, [roundId]);
    if (owed.seen.status) assert.match(owed.seen.status, new RegExp(STAR_CARD_BY_ID[authoritative.id].name['zh-CN']));
    await peer.evaluate(() => {
      window.allowSeed();
      window.thawSave();
      window.dispatchEvent(new Event('family-sync'));
    });
    await peer.waitForFunction(key => JSON.parse(localStorage.getItem(key)).constellations?.seed, FAMILY_SAVE_KEY);
  }
  await Promise.all([page, peer].map(target => target.locator('#status').getByText(/发现了星座卡/).waitFor()));
  const recovered = Date.now() - released;
  if (pageAborts) {
    const wakeEvents = await Promise.all([page, peer].map(target => target.evaluate(() => window.wakeEvents)));
    note(JSON.stringify({ wakeEvents }));
    assert.deepEqual(wakeEvents, [[], []], 'the retry timer draws the cards, not a focus or visibility change');
    assert.deepEqual(await Promise.all([page, peer].map(target => target.evaluate(() => window.seedAborts))), [pageAborts, aborts]);
    assert.ok(recovered <= 10000, `owed cards drawn ${recovered} ms after the album loads`);
  }
  await page.waitForTimeout(500);
  await peer.evaluate(() => window.thawSave());
  await page.waitForTimeout(300);

  const after = await save(page);
  const seed = after.constellations.seed;
  const card = starResultFor(seed, board.id);
  const name = STAR_CARD_BY_ID[card].name['zh-CN'];
  const award = after.rounds[after.level].award;
  const traces = await Promise.all([page, peer].map(target => target.evaluate(() =>
    ({ seen: window.seen, written: window.writtenSeeds, candidates: window.candidateSeeds }))));
  const browserSeeds = await Promise.all([page, peer].map(storedSeed));
  note(JSON.stringify({ deferred, aborts, pageAborts, recovered, bytes, cards: bytes.map(candidate), card, name, seed, browserSeeds,
    traces: traces.map(({ seen, written, candidates }) => ({ status: seen.status?.slice(-24),
      dialogs: seen.dialogs.map(body => body.slice(0, 24)), written, candidates })),
    score: [before.score, after.score, award], draws: after.constellationsV2.draws, pending: after.constellationsV2.pending }));
  assert.ok(bytes.some(byte => byte.toString(16).padStart(2, '0').repeat(16) === seed), 'the seed is one tab\'s candidate');
  for (const { seen, written } of traces) {
    assert.match(seen.status ?? '', new RegExp(`发现了星座卡「${name}」`), 'the first card text names the stored card');
    for (const body of seen.dialogs) assert.match(body, new RegExp(name), 'every card shown is the stored card');
    assert.ok(written.every(value => value === seed), 'no tab ever writes another seed');
  }
  assert.deepEqual(browserSeeds, [seed, seed], 'the stored seed is the browser seed');
  if (aborts && !pageAborts) assert.equal(seed, bytes[0].toString(16).padStart(2, '0').repeat(16), 'the seed is A\'s, the only committed one');
  assert.ok(traces.some(({ written }) => written.length), 'the seed is stored');
  assert.ok(traces.some(({ seen }) => seen.dialogs.length), 'the new card is shown');
  const { at, ...confirmedDraw } = after.constellationsV2.draws[board.id];
  assert.ok(Number.isFinite(at));
  assert.deepEqual(Object.keys(after.constellationsV2.draws), [board.id]);
  assert.deepEqual(confirmedDraw, { id: card, first: true, count: 1 });
  assert.equal(after.constellationsV2.pending, undefined);
  assert.equal(Object.values(after.constellationsV2.counts).reduce((sum, count) => sum + count, 0), 1);
  assert.equal(after.score, before.score + award, 'the award is added once');
  const variant = pageAborts ? ', both tabs\' first seed transactions abort, then idle'
    : deferred ? ', card owed until the album loads' : aborts === -1 ? ', B\'s seed transactions abort until lifted'
    : aborts ? ', B\'s first seed transaction aborts' : '';
  note(`PASS two first-open tabs on a seedless save${variant} · one seed · the first card shown in both is the stored card · one draw, award once`);

  for (const target of [page, peer, page, peer]) {
    await target.reload();
    await target.locator('#status').getByText(new RegExp(`发现了星座卡「${name}」`)).waitFor();
    await target.waitForTimeout(300);
    assert.deepEqual(await target.evaluate(() => window.seen.dialogs), []);
    assert.deepEqual((await save(target)).constellationsV2, after.constellationsV2);
  }
  assert.equal((await save(page)).score, after.score);
  note('PASS two reloads of each tab store nothing new · no dialog');
  await context.close();
}

const cases = {
  async startup() {
    holdAlbum();
    const context = await open();
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '#sudoku', { waitUntil: 'commit' });
    await page.waitForFunction(() => document.readyState !== 'loading');
    await page.waitForTimeout(750);
    assert.ok(await page.locator('#board').getAttribute('data-puzzle-id'), 'board must not wait for the album module');
    assert.equal(await page.locator('#star-album-open').isVisible(), false);
    note('PASS album module held · board ready within 750 ms · 星座 control hidden until the album loads');

    const board = await startBoard(page);
    for (const index of board.blanks) await enter(page, index, board.solution[index]);
    await page.locator('#status').getByText(/过关啦！获得/).waitFor();
    let state = await save(page);
    assert.deepEqual(state.constellationsV2, { pending: [board.id] });
    assert.equal(await dialogOpen(page), false);
    note('PASS settlement before the album loads · award and pending marker stored together · no card shown yet');

    await page.reload({ waitUntil: 'commit' });
    await page.waitForFunction(() => document.getElementById('board').dataset.puzzleId);
    await page.locator('#status').getByText(/过关啦！获得/).waitFor();
    assert.deepEqual((await save(page)).constellationsV2, { pending: [board.id] });
    releaseAlbum();
    await page.waitForFunction(() => document.getElementById('star-card-dialog')?.open);
    assert.match(await page.locator('#star-card-body').innerText(), /新发现/);
    await page.locator('#status').getByText(/发现了星座卡/).waitFor();
    state = await save(page);
    assert.deepEqual(Object.keys(state.constellationsV2.draws), [board.id]);
    assert.equal(state.constellationsV2.pending, undefined);
    assert.equal(Object.values(state.constellationsV2.counts).reduce((sum, count) => sum + count, 0), 1);
    await page.locator('#star-card-close').tap();
    await page.reload();
    await page.locator('#status').getByText(/发现了星座卡/).waitFor();
    assert.equal(await dialogOpen(page), false);
    assert.deepEqual((await save(page)).constellationsV2, state.constellationsV2);
    note('PASS album loads after a reload · the owed card is drawn once for the same round · later reloads replay it');
    await context.close();
  },

  async pendingPeer() {
    const { context, page, board } = await pendingRound();
    const peer = await context.newPage();
    peer.on('pageerror', error => errors.push(error.message));
    await peer.goto(base + '#sudoku', { waitUntil: 'commit' });
    await peer.locator('#status').getByText(/过关啦！获得/).waitFor();
    // Both tabs mount the album before either takes the write lock, so they race to settle the same marker.
    for (const tab of [page, peer]) {
      await tab.evaluate(() => {
        const native = navigator.locks.request.bind(navigator.locks);
        navigator.locks.request = async (...args) => {
          await new Promise(resolve => setTimeout(resolve, 750));
          return native(...args);
        };
      });
    }
    releaseAlbum();
    await Promise.all([page, peer].map(tab => tab.locator('#star-album-open:visible').waitFor()));
    await page.waitForFunction(({ key, id }) => JSON.parse(localStorage.getItem(key)).constellationsV2?.draws?.[id],
      { key: FAMILY_SAVE_KEY, id: board.id });
    const synced = await Promise.all([page, peer].map(tab => tab.locator('#status').getByText(/发现了星座卡/)
      .waitFor({ timeout: 3000 }).then(() => true, () => false)));
    const state = await save(page);
    const statuses = await Promise.all([page, peer].map(tab => tab.locator('#status').innerText()));
    const dialogs = await Promise.all([page, peer].map(dialogOpen));
    note(JSON.stringify({ statuses, dialogs, draws: state.constellationsV2.draws }));
    assert.equal(Object.values(state.constellationsV2.counts).reduce((sum, count) => sum + count, 0), 1);
    assert.equal(state.constellationsV2.pending, undefined);
    assert.deepEqual(synced, [true, true], 'both tabs must read back the same card without reloading');
    assert.equal(statuses[0], statuses[1]);
    assert.equal(dialogs.filter(Boolean).length, 1, 'only the tab that stored the draw shows the dialog');
    note('PASS two tabs race to settle one marker · one card stored · both victory texts name the same card · one dialog');
    await context.close();
  },

  async pendingRead() {
    const { context, page, board } = await pendingRound();
    const before = errors.length;
    await page.evaluate(key => {
      const native = Storage.prototype.getItem;
      window.restoreGetItem = () => { Storage.prototype.getItem = native; };
      window.storedSave = () => JSON.parse(native.call(localStorage, key));
      Storage.prototype.getItem = function (name) {
        if (name === key) throw new DOMException('synthetic read failure', 'SecurityError');
        return native.call(this, name);
      };
    }, FAMILY_SAVE_KEY);
    releaseAlbum();
    await page.locator('#star-album-open:visible').waitFor();
    await page.waitForTimeout(750);
    const pageErrors = errors.slice(before);
    errors.length = before;
    note(JSON.stringify({ errors: pageErrors }));
    assert.deepEqual(pageErrors, [], 'a failed read during settlement must not escape as an unhandled error');
    assert.deepEqual((await page.evaluate(() => window.storedSave())).constellationsV2, { pending: [board.id] });
    assert.equal(await dialogOpen(page), false);
    assert.equal(await page.locator('#save-warning').isVisible(), true);
    note('PASS storage read fails during settlement · no unhandled error · marker kept · v11 save warning shown');

    await page.evaluate(() => window.restoreGetItem());
    await page.locator('#new').tap();
    await page.waitForFunction(id => document.getElementById('board').dataset.puzzleId !== id, board.id);
    await page.waitForFunction(({ key, id }) => JSON.parse(localStorage.getItem(key)).constellationsV2?.draws?.[id],
      { key: FAMILY_SAVE_KEY, id: board.id });
    const later = await save(page);
    assert.equal(later.constellationsV2.pending, undefined);
    assert.equal(Object.keys(later.constellationsV2.draws).length, 1);
    note('PASS reads recover · the next save settles the kept marker once');
    await context.close();
  },

  async boardTools() {
    const { context, page, board } = await pendingRound();
    const stored = () => page.evaluate(key => {
      const state = JSON.parse(localStorage.getItem(key));
      return { values: state.rounds[state.level].values, constellationsV2: state.constellationsV2 };
    }, FAMILY_SAVE_KEY);
    const waitValues = (cells, filled) => page.waitForFunction(({ key, cells, filled }) => {
      const { values } = JSON.parse(localStorage.getItem(key)).rounds[JSON.parse(localStorage.getItem(key)).level];
      return cells.every(index => Boolean(values[index]) === filled);
    }, { key: FAMILY_SAVE_KEY, cells, filled });
    await page.locator('#new').tap();
    await page.waitForFunction(id => document.getElementById('board').dataset.puzzleId !== id, board.id);
    const next = await startBoard(page);
    const cells = next.blanks.slice(0, 2);
    for (const index of cells) await enter(page, index, next.solution[index]);
    const useTools = async () => {
      await page.locator('#clear:enabled').tap();
      await waitValues(cells, false);
      await page.locator('#undo:enabled').tap();
      await waitValues(cells, true);
    };
    await useTools();
    let state = await stored();
    assert.deepEqual(state.constellationsV2, { pending: [board.id] });
    assert.equal(await dialogOpen(page), false);
    note('PASS new board, clear hand entries and undo while a card is owed · no draw · marker kept');

    releaseAlbum();
    await page.waitForFunction(({ key, id }) => JSON.parse(localStorage.getItem(key)).constellationsV2?.draws?.[id],
      { key: FAMILY_SAVE_KEY, id: board.id });
    await useTools();
    state = await stored();
    assert.deepEqual(Object.keys(state.constellationsV2.draws), [board.id]);
    assert.equal(state.constellationsV2.pending, undefined);
    assert.equal(Object.values(state.constellationsV2.counts).reduce((sum, count) => sum + count, 0), 1);
    assert.equal(await dialogOpen(page), false, 'the owed card for an earlier board is filed without a dialog');
    note('PASS album loads on another board · owed card filed once, no dialog · clear and undo add nothing');
    await context.close();
  },

  async quota() {
    const context = await open();
    const page = await tab(context);
    const board = await startBoard(page);
    const last = board.blanks.at(-1);
    for (const index of board.blanks.slice(0, -1)) await enter(page, index, board.solution[index]);
    const before = await save(page);
    await page.evaluate(key => {
      const native = Storage.prototype.setItem;
      window.restoreSetItem = () => { Storage.prototype.setItem = native; };
      Storage.prototype.setItem = function (name, value) {
        if (name === key) throw new DOMException('synthetic quota', 'QuotaExceededError');
        return native.call(this, name, value);
      };
    }, FAMILY_SAVE_KEY);
    await enter(page, last, board.solution[last], false);
    await page.locator('#save-warning:visible').waitFor();
    await page.waitForTimeout(500);
    const result = { draws: Object.keys((await save(page)).constellationsV2?.draws ?? {}).length,
      dialogOpen: await dialogOpen(page), warning: await page.locator('#save-warning').isVisible() };
    note(JSON.stringify(result));
    assert.deepEqual(result, { draws: 0, dialogOpen: false, warning: true }, 'a failed write must not show a card');
    assert.deepEqual(await save(page), before);
    note('PASS failed award save · no card shown · album rolled back · v11 save warning shown');

    await page.evaluate(() => window.restoreSetItem());
    await page.locator('#new').tap();
    await page.waitForFunction(id => document.getElementById('board').dataset.puzzleId !== id, board.id);
    await page.waitForFunction(({ key, id }) => JSON.parse(localStorage.getItem(key)).constellationsV2?.draws?.[id], { key: FAMILY_SAVE_KEY, id: board.id });
    const later = await save(page);
    assert.ok(later.completed.includes(board.id));
    assert.equal(later.constellationsV2.pending, undefined);
    assert.equal(Object.keys(later.constellationsV2.draws).length, 1);
    note('PASS the next successful save stores the award with its marker · the card is drawn once, not lost');

    const fresh = await open();
    const other = await tab(fresh);
    const second = await startBoard(other);
    for (const index of second.blanks.slice(0, -1)) await enter(other, index, second.solution[index]);
    await other.evaluate(key => {
      const native = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key) throw new DOMException('synthetic quota', 'QuotaExceededError');
        return native.call(this, name, value);
      };
    }, FAMILY_SAVE_KEY);
    await enter(other, second.blanks.at(-1), second.solution[second.blanks.at(-1)], false);
    await other.locator('#save-warning:visible').waitFor();
    await other.reload();
    await other.waitForFunction(() => document.getElementById('board').dataset.puzzleId);
    const reloaded = await save(other);
    // The family seed may be stored on load, but the failed award leaves no card and no marker behind.
    assert.deepEqual(reloaded.constellationsV2?.draws ?? {}, {});
    assert.equal(reloaded.constellationsV2?.pending, undefined);
    assert.equal(reloaded.completed.includes(second.id), false);
    assert.equal(await dialogOpen(other), false);
    note('PASS failed award save then reload · no award and no card');
    await fresh.close();
    await context.close();
  },

  async focus() {
    const family = readFamily(null, true);
    family.constellations = { ...newStarAlbum(), counts: { [STAR_CARD_IDS[0]]: 2 } };
    const context = await open(serializeFamily(family));
    const page = await tab(context);
    const peer = await tab(context);
    const peerWrite = change => peer.evaluate(({ key, change }) => {
      const state = JSON.parse(localStorage.getItem(key));
      if (change === 'unrelated') state.extraTestField = Date.now();
      else state.constellations.counts[change] = 1;
      localStorage.setItem(key, JSON.stringify(state));
    }, { key: FAMILY_SAVE_KEY, change });
    // Tiles are addressed by position (cards.json order) so the check also runs against builds without data-card-id.
    const focusedCard = () => page.evaluate(ids => {
      const active = document.activeElement;
      const index = [...document.getElementById('star-album-grid').children].indexOf(active);
      return index >= 0 ? ids[index] : active?.id || active?.tagName;
    }, STAR_CARD_IDS);

    await page.locator('#star-album-open:visible').tap();
    await page.waitForFunction(() => document.getElementById('star-album')?.open);
    const tile = page.locator('#star-album-grid .star-tile').first();
    await tile.focus();
    await tile.evaluate(node => { node.marker = true; });
    await peerWrite('unrelated');
    await page.waitForTimeout(600);
    assert.equal(await focusedCard(), STAR_CARD_IDS[0], 'unrelated peer save keeps album focus');
    assert.equal(await tile.evaluate(node => node.marker === true && node === document.activeElement), true);
    note('PASS unrelated peer save · album tile keeps focus and its node');

    await peerWrite(STAR_CARD_IDS[1]);
    await page.locator('#star-album-progress').getByText('已收集 2 / 36').waitFor();
    assert.equal(await page.locator('#star-album-grid .star-tile').nth(1).getAttribute('data-state'), 'owned');
    assert.equal(await focusedCard(), STAR_CARD_IDS[0], 'album change keeps album focus');
    note('PASS peer album change · grid updates in place · focus stays on the same card');

    await tile.tap();
    await page.waitForFunction(() => document.getElementById('star-card-dialog')?.open);
    await peerWrite(STAR_CARD_IDS[5]);
    await page.locator('#star-album-progress').getByText('已收集 3 / 36').waitFor();
    assert.equal(await dialogOpen(page), true);
    assert.equal(await focusedCard(), 'star-card-close');
    await page.locator('#star-card-close').tap();
    await page.waitForFunction(() => !document.getElementById('star-card-dialog').open);
    assert.equal(await tile.evaluate(node => node.marker === true && node === document.activeElement), true);
    note('PASS peer album change while a card is open · detail stays open · closing returns to the same tile');
    await context.close();
  },

  staleRace: () => staleRace(false),
  seedlessRace: () => staleRace(true),
  firstOpenSeedless: () => firstOpenSeedless(),
  deferredSeedless: () => firstOpenSeedless({ deferred: true }),
  async seedAbort() {
    await firstOpenSeedless({ aborts: -1 });
    await firstOpenSeedless({ aborts: 1 });
  },
  pendingIdle: () => firstOpenSeedless({ deferred: true, aborts: 1, pageAborts: 1 }),
};

const results = [];
try {
  for (const [name, run] of Object.entries(cases)) {
    if (only && !only.includes(name)) continue;
    try {
      await run();
      results.push(`${name} PASS`);
    } catch (error) {
      releaseAlbum();
      results.push(`${name} FAIL ${error.message.split('\n')[0]}`);
      note(`FAIL ${name}: ${error.stack}`);
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
  note(results.join('\n'));
  const suffix = `${process.env.STAR_DIST ? '-' + process.env.STAR_LABEL : ''}${engine === 'webkit' ? '' : '-' + engine}`;
  await writeFile(new URL(`star-cards-v11-regressions${suffix}.txt`, evidence), log.join('\n') + '\n');
}
assert.ok(results.every(line => line.endsWith('PASS')), results.join('; '));
