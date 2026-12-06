// Derived from the independent C36 frozen-read reproduction. Only the reader
// is frozen. Both browsers still execute real writes, locks and IDB transactions.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { FAMILY_SAVE_KEY, readFamily, serializeFamily } from '../dist/family.js';
import { loadLibrary } from '../dist/library.js';
import { ensureRound, puzzleForRound } from '../dist/progress.js';
import { STAR_CARD_BY_ID, STAR_CARD_IDS, starResultFor } from '../dist/star-album.js';

const engine = process.env.STAR_ENGINE ?? 'webkit';
const evidence = new URL('../output/evidence/star-cards-36/', import.meta.url);
const current = new URL('../dist/', import.meta.url);
const v18 = new URL('../node_modules/.star-v18/dist/', import.meta.url);
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp',
  mp3: 'audio/mpeg', txt: 'text/plain' };
const requests = [];
const issues = [];
let version = 'current';
let held = null;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  requests.push({ path: url.pathname, query: url.search, method: req.method,
    headers: req.headers });
  if (url.pathname === '/index.html') return res.writeHead(307, { Location: '/' }).end();
  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  try {
    if (!/^[\w./-]+$/.test(file) || file.includes('..')) throw new Error('Invalid path');
    const root = version === 'v18' || (version === 'mixed' && file === 'game.js') ? v18 : current;
    if (held && file === 'star-album.js') await held.promise;
    const data = await readFile(new URL(file, root));
    res.writeHead(200, { 'Content-Type': types[file.split('.').at(-1)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store' });
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
try { await run(); }
finally {
  held?.resolve();
  server.close();
}

async function run() {
  await mkdir(evidence, { recursive: true });
  const browser = await { chromium, webkit }[engine].launch({ headless: true });
  const log = [];
  const note = value => { log.push(value); console.log(value); };
  const [[roundId]] = await loadLibrary('warmup');
  const legacy = await import('../node_modules/.star-v18/dist/star-album.js');
  const seedNoCard = selectSeed(seed => starResultFor(seed, roundId) === null &&
    legacy.starCardFor(seed, roundId) === 'constellation-gem');
  const seedNewCard = selectSeed(seed => starResultFor(seed, roundId) === 'constellation-ari' &&
    legacy.starCardFor(seed, roundId) === 'constellation-aql');

  try {
    for (const { label, first, seed, delayed } of [
      { label: '1 weighted no-card first', first: 'current', seed: seedNoCard },
      { label: '2 v18 Gemini first', first: 'v18', seed: seedNoCard },
      { label: '3 weighted Aries first', first: 'current', seed: seedNewCard },
      { label: '4 archived pending survives overwrite', first: 'current', seed: seedNewCard, delayed: true },
    ]) {
      const second = first === 'current' ? 'v18' : 'current';
      const weighted = starResultFor(seed, roundId);
      const oldCard = legacy.starCardFor(seed, roundId);
      const context = await open(fixture(seed));
      version = second;
      const late = await tab(context);
      const latePlay = await prepareLastDigit(late);
      await freezeSave(late);
      if (delayed) held = Promise.withResolvers();
      version = first;
      const early = await tab(context, delayed);
      const observer = await context.newPage();
      await observer.goto(origin + '/state-reader');
      const earlyPlay = await prepareLastDigit(early);
      await earlyPlay();
      if (first === 'v18') await hasResult(early, 'constellations', roundId);
      else if (!delayed) await hasResult(early, 'constellationsV2', roundId);
      else await waitLedger(observer, state => state?.pending?.length === 1);
      await assertDialog(early, first === 'v18' ? oldCard : delayed ? null : weighted);
      const initial = await saved(observer);
      const award = initial.rounds.warmup.award;
      assert.equal(initial.score, award);
      assert.equal(initial.completed.filter(id => id === roundId).length, 1);
      const beforeLedger = await ledger(observer);
      if (first === 'v18') {
        assert.equal(initial.constellations.draws[roundId].id, oldCard);
        assert.equal(initial.constellationsV2, undefined);
        assert.equal(beforeLedger, undefined);
      } else if (delayed) {
        assert.deepEqual(initial.constellationsV2, { pending: [roundId] });
        assert.deepEqual(beforeLedger.pending, [roundId]);
        assert.deepEqual(beforeLedger.draws, {});
      } else {
        assert.equal(initial.constellationsV2.draws[roundId].id, weighted);
        assert.deepEqual(beforeLedger.draws[roundId], entry(weighted));
      }

      // Capture the actual second write even if another page immediately repairs the shared snapshot.
      if (first === 'current') await early.close();
      await latePlay();
      const secondField = second === 'v18' ? 'constellations' : 'constellationsV2';
      await late.waitForFunction(({ field, id }) => window.recorded.some(save => save[field]?.draws?.[id]),
        { field: secondField, id: roundId });
      const secondWrite = await late.evaluate(({ field, id }) => window.recorded.find(save => save[field]?.draws?.[id]),
        { field: secondField, id: roundId });
      assert.equal(secondWrite.score, award);
      assert.equal(secondWrite.completed.filter(id => id === roundId).length, 1);
      await assertDialog(late, second === 'v18' ? oldCard : weighted);
      if (second === 'v18') {
        assert.equal(secondWrite.constellations.draws[roundId].id, oldCard);
        assert.equal(secondWrite.constellationsV2, undefined);
        assert.equal((await saved(observer)).constellationsV2, undefined);
        assert.deepEqual(await ledger(observer), beforeLedger);
      } else {
        assert.equal(secondWrite.constellationsV2.draws[roundId].id, weighted);
        assert.deepEqual((await ledger(observer)).draws[roundId], entry(weighted));
      }

      if (delayed) {
        held.resolve();
        held = null;
      }
      version = 'current';
      const restored = await tab(context);
      await hasResult(restored, 'constellationsV2', roundId);
      const final = await saved(observer);
      const finalLedger = await ledger(observer);
      assert.deepEqual(finalLedger.draws, { [roundId]: entry(weighted) });
      assert.deepEqual(finalLedger.pending, []);
      assert.deepEqual(finalLedger.counts, weighted ? { [weighted]: 1 } : {});
      assert.deepEqual(finalLedger.last, weighted ? { ...entry(weighted), roundId } : null);
      assert.equal(final.constellationsV2.draws[roundId].id, weighted);
      assert.deepEqual(final.constellationsV2.counts, finalLedger.counts);
      assert.equal(final.constellationsV2.last?.id ?? null, weighted);
      assert.equal(final.constellationsV2.pending, undefined);
      assert.equal(final.score, award);
      assert.equal(final.completed.filter(id => id === roundId).length, 1);
      if (delayed) await assertDialog(restored, weighted);
      else await assertDialog(restored, null);
      if (delayed) await restored.locator('#star-card-close').tap();
      await restored.locator('#status').getByText(/过关啦！获得/).waitFor();
      if (weighted) assert.match(await restored.locator('#status').innerText(), /星座卡/);
      else assert.doesNotMatch(await restored.locator('#status').innerText(), /星座卡/);
      await restored.locator('#star-album-open').tap();
      const counts = Object.fromEntries(await restored.locator('.star-tile').evaluateAll(tiles =>
        tiles.map(tile => [tile.dataset.cardId, Number(tile.querySelector('.star-state').textContent.match(/(\d+) 张/)?.[1] ?? 0)])));
      assert.deepEqual(counts, Object.fromEntries(STAR_CARD_IDS.map(id => [id, Number(id === weighted)])));
      assert.match(await restored.locator('#star-album-progress').innerText(), new RegExp(`已收集 ${weighted ? 1 : 0} / 36`));
      await restored.locator('#star-album-close').tap();
      await restored.reload();
      await ready(restored);
      await assertDialog(restored, null);
      assert.deepEqual((await saved(observer)).constellationsV2, final.constellationsV2);
      note(`PASS ${label} ${JSON.stringify({
        firstSave: initial.constellationsV2?.draws?.[roundId] ?? initial.constellationsV2 ?? initial.constellations.draws[roundId],
        secondSave: secondWrite[secondField].draws[roundId], initialLedger: beforeLedger ?? null,
        repaired: final.constellationsV2, score: final.score, firstPopup: first === 'v18' ? oldCard : delayed ? null : weighted,
        secondPopup: second === 'v18' ? oldCard : weighted,
      })}`);
      await context.close();
    }

    const recovery = await open(fixture(seedNewCard));
    const page = await tab(recovery);
    await page.evaluate(() => {
      const get = IDBObjectStore.prototype.get;
      window.ledgerAborts = 0;
      window.abortLedger = true;
      IDBObjectStore.prototype.get = function(key) {
        const request = get.call(this, key);
        if (key === 'star-results' && window.abortLedger && this.transaction.mode === 'readwrite') {
          this.transaction.abort();
          window.ledgerAborts++;
        }
        return request;
      };
    });
    const finish = await prepareLastDigit(page);
    await finish();
    await page.waitForFunction(() => window.ledgerAborts >= 2);
    const delayed = await saved(page);
    assert.deepEqual(delayed.constellationsV2, { pending: [roundId] });
    assert.equal(delayed.score, delayed.rounds.warmup.award);
    assert.equal((await ledger(page))?.draws[roundId], undefined);
    await assertDialog(page, null);
    await page.evaluate(() => { window.abortLedger = false; });
    await hasResult(page, 'constellationsV2', roundId);
    await assertDialog(page, 'constellation-ari');
    assert.deepEqual((await ledger(page)).draws[roundId], entry('constellation-ari'));
    assert.equal((await saved(page)).score, delayed.score);
    await recovery.close();
    note('PASS 5 recurring IDB transaction failure retains points and pending, retry uses the authoritative ledger without a premature popup');

    const unavailable = await open(fixture(seedNewCard));
    const blocked = await tab(unavailable, false, () => {
      const open = IDBFactory.prototype.open;
      window.allowDatabase = false;
      window.blockedDatabase = 0;
      IDBFactory.prototype.open = function(name, ...options) {
        if (name === 'sudoku-star-garden-writes' && !window.allowDatabase) {
          window.blockedDatabase++;
          throw new DOMException('synthetic unavailable database', 'SecurityError');
        }
        return open.call(this, name, ...options);
      };
    });
    await (await prepareLastDigit(blocked))();
    await blocked.waitForFunction(({ key, round }) =>
      JSON.parse(localStorage.getItem(key)).constellationsV2?.pending?.includes(round),
    { key: FAMILY_SAVE_KEY, round: roundId });
    const unavailableSave = await saved(blocked);
    assert.equal(unavailableSave.score, unavailableSave.rounds.warmup.award);
    assert.deepEqual(unavailableSave.constellationsV2, { pending: [roundId] });
    assert.ok(await blocked.evaluate(() => window.blockedDatabase > 0));
    await assertDialog(blocked, null);
    await blocked.evaluate(() => { window.allowDatabase = true; });
    await hasResult(blocked, 'constellationsV2', roundId);
    await assertDialog(blocked, 'constellation-ari');
    assert.equal((await saved(blocked)).score, unavailableSave.score);
    assert.deepEqual((await ledger(blocked)).draws[roundId], entry('constellation-ari'));
    await unavailable.close();
    note('PASS 6 unavailable IndexedDB defers the draw until reopening and obtaining the authoritative seed');

    assert.deepEqual(issues, []);
    for (const { method, query, headers } of requests) {
      assert.equal(method, 'GET');
      assert.equal(query, '');
      assert.equal(headers['content-length'], undefined);
      assert.doesNotMatch(JSON.stringify(headers), /constellationsV2|star-results|star-seed|[a-f0-9]{32}/i);
    }
  } finally {
    await browser.close();
    await writeFile(new URL(`stale-v18-ledger-${engine}.txt`, evidence), log.join('\n') + '\n');
  }

  async function open(save) {
    const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true,
      reducedMotion: 'reduce', serviceWorkers: 'block' });
    context.setDefaultTimeout(10000);
    context.on('request', req => {
      if (!req.url().startsWith(origin + '/') || req.method() !== 'GET' || req.postData()) issues.push(req.url());
    });
    await context.addInitScript(({ key, save }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, save);
    }, { key: FAMILY_SAVE_KEY, save });
    return context;
  }

  async function tab(context, defer = false, init = null) {
    const page = await context.newPage();
    if (init) await page.addInitScript(init);
    page.on('pageerror', error => issues.push(error.message));
    await page.goto(origin + '/#sudoku', { waitUntil: defer ? 'commit' : 'load' });
    await page.locator('#board[data-puzzle-id]:visible').waitFor();
    if (!defer) await ready(page);
    return page;
  }
}

function entry(id) {
  return { id, first: Boolean(id), count: id ? 1 : 0, rule: 'v2' };
}

async function freezeSave(page) {
  // The original review model: read a frozen save, while writes still reach the real store.
  await page.evaluate(key => {
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    let view = get.call(localStorage, key);
    window.recorded = [];
    Storage.prototype.getItem = function(k) {
      return this === localStorage && k === key ? view : get.call(this, k);
    };
    Storage.prototype.setItem = function(k, v) {
      if (this === localStorage && k === key) {
        view = v;
        window.recorded.push(JSON.parse(v));
      }
      return set.call(this, k, v);
    };
  }, FAMILY_SAVE_KEY);
}

async function prepareLastDigit(page) {
  const board = await puzzle(page);
  assert.equal(board.entries.length, 1);
  const [[index, digit]] = board.entries;
  await page.locator(`#board [data-index="${index}"]`).tap();
  return () => page.locator('#keypad button').getByText(String(digit), { exact: true })
    .evaluate(button => button.click()); // An injected lock can leave a stale UI while it accepts a click.
}

async function assertDialog(page, card) {
  const dialog = page.locator('#star-card-dialog');
  if (card) {
    await page.locator('#star-card-dialog[open]').waitFor();
    assert.match(await dialog.innerText(), new RegExp(STAR_CARD_BY_ID[card].name['zh-CN']));
  } else {
    assert.equal(await dialog.evaluate(node => node.open), false);
  }
}

function ledger(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('sudoku-star-garden-writes', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const connection = request.result;
      const tx = connection.transaction('writes', 'readonly');
      const value = tx.objectStore('writes').get('star-results');
      tx.oncomplete = () => { connection.close(); resolve(value.result); };
      tx.onerror = () => { connection.close(); reject(tx.error); };
    };
  }));
}

async function waitLedger(page, predicate) {
  const end = Date.now() + 10000;
  do {
    if (predicate(await ledger(page))) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < end);
  throw new Error('Ledger did not reach the expected state');
}

function selectSeed(predicate) {
  for (let i = 0; i < 100000; i++) {
    const seed = i.toString(16).padStart(32, '0');
    if (predicate(seed)) return seed;
  }
  throw new Error('Cannot find a synthetic seed for this fixture');
}

function fixture(seed) {
  const game = readFamily(null, true);
  const round = ensureRound(game, 'warmup');
  const { solution, clues } = puzzleForRound('warmup', round);
  const last = clues.lastIndexOf(0);
  round.values = solution.map((digit, index) => index === last ? 0 : digit);
  game.constellations = { seed };
  return serializeFamily(game);
}

async function ready(page) {
  await page.locator('#star-album-open[data-ready]:visible').waitFor();
}

function raw(page) {
  return page.evaluate(key => localStorage.getItem(key), FAMILY_SAVE_KEY);
}
async function saved(page) { return JSON.parse(await raw(page)); }

async function puzzle(page) {
  return page.evaluate(async key => {
    const { loadLibrary, loadSavedPuzzle } = await import('./library.js');
    const { puzzleForRound } = await import('./progress.js');
    const { level, rounds } = JSON.parse(localStorage.getItem(key));
    const round = rounds[level];
    await loadLibrary(level);
    await loadSavedPuzzle(level, round.id);
    const { solution } = puzzleForRound(level, round);
    return { id: round.id,
      entries: round.values.flatMap((value, index) => value === solution[index] ? [] : [[index, solution[index]]]) };
  }, FAMILY_SAVE_KEY);
}

async function hasResult(page, field, id) {
  await page.waitForFunction(({ key, field, id }) => JSON.parse(localStorage.getItem(key))[field]?.draws?.[id],
    { key: FAMILY_SAVE_KEY, field, id });
}
