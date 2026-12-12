// Derived from the independent C36 frozen-read reproduction. Only the reader
// is frozen. Both browsers still execute real writes, locks and IDB transactions.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { FAMILY_SAVE_KEY, readFamily, serializeFamily } from '../dist/family.js';
import { loadLibrary } from '../dist/library.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';
import { applyDraw } from '../dist/dino-album.js';
import { ensureRound, newRound, puzzleForRound } from '../dist/progress.js';
import { STAR_CARD_BY_ID, STAR_CARD_IDS, starResultFor } from '../dist/star-album.js';

const engine = process.env.STAR_ENGINE ?? 'webkit';
const evidence = new URL('../output/evidence/star-cards-36/', import.meta.url);
const current = new URL('../dist/', import.meta.url);
const v18 = new URL('../node_modules/.star-v18/dist/', import.meta.url);
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp',
  mp3: 'audio/mpeg', svg: 'image/svg+xml', txt: 'text/plain' };
const requests = [];
const issues = [];
let version = 'current';

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  requests.push({ path: url.pathname, query: url.search, method: req.method,
    headers: req.headers });
  if (url.pathname === '/play/scope.html') return res.writeHead(200, { 'Content-Type': 'text/html' })
    .end('<title>Family scope fixture</title>');
  if (url.pathname === '/play/scope.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' })
    .end("self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));");
  if (url.pathname === '/index.html') return res.writeHead(307, { Location: '/' }).end();
  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  try {
    if (!/^[\w./-]+$/.test(file) || file.includes('..')) throw new Error('Invalid path');
    const root = version === 'v18' || (version === 'mixed' && file === 'game.js') ? v18 : current;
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
    for (const [label, oldFirst, seed, closeCurrent] of [
      ['1 candidate no-card then stale Gemini', false, seedNoCard, false],
      ['2 Gemini then frozen candidate', true, seedNoCard, false],
      ['3 Aquila then frozen Aries-eligible candidate', true, seedNewCard, false],
      ['4 durable pending then page close and whole-save overwrite', false, seedNewCard, true],
    ]) {
      const shared = await open(fixture(seed));
      const old = await oldTab(shared);
      const page = await tab(shared);
      const observer = await shared.newPage();
      await observer.goto(origin + '/state-reader');
      const oldPlay = await prepareLastDigit(old);
      const newPlay = await prepareLastDigit(page);
      await freezeSave(oldFirst ? page : old);
      const oldCard = legacy.starCardFor(seed, roundId);
      await (oldFirst ? oldPlay : newPlay)();
      if (oldFirst) {
        await hasResult(old, 'constellations', roundId);
        await waitLedger(observer, state => Boolean(state?.legacyWitnesses?.[roundId]));
        await assertDialog(old, oldCard);
      } else {
        await waitLedger(observer, state => state?.pending?.includes(roundId));
        await assertDialog(old, null);
      }
      await assertDialog(page, null);
      const first = await saved(observer);
      assert.equal(first.score, 10);
      assert.equal(first.completed.filter(id => id === roundId).length, 1);
      if (oldFirst) assert.equal(first.constellations.draws[roundId].id, oldCard);
      else assert.deepEqual(first.constellationsV2, { pending: [roundId] });
      assert.equal((await ledger(observer)).draws[roundId], undefined);

      if (closeCurrent) await page.close();
      await (oldFirst ? newPlay : oldPlay)();
      const writer = oldFirst ? page : old;
      await writer.waitForFunction(({ id, oldFirst }) => window.recorded.some(save =>
        oldFirst ? save.constellationsV2?.pending?.includes(id) : save.constellations?.draws?.[id]),
      { id: roundId, oldFirst });
      const second = await writer.evaluate(({ id, oldFirst }) => window.recorded.find(save =>
        oldFirst ? save.constellationsV2?.pending?.includes(id) : save.constellations?.draws?.[id]), { id: roundId, oldFirst });
      assert.equal(second.score, first.score);
      assert.equal(second.completed.filter(id => id === roundId).length, 1);
      if (oldFirst) {
        assert.equal(second.constellations?.draws?.[roundId], undefined);
        await waitLedger(observer, state => state?.pending?.includes(roundId));
      } else {
        assert.equal(second.constellations.draws[roundId].id, oldCard);
        assert.equal(second.constellationsV2, undefined);
      }
      assert.equal((await ledger(observer)).draws[roundId], undefined);
      await assertDialog(old, oldCard);
      if (!closeCurrent) await assertDialog(page, null);
      await old.close();
      const restored = await tab(shared);
      await hasResult(restored, 'constellationsV2', roundId);
      const final = await saved(observer);
      const authority = await ledger(observer);
      assert.equal(authority.draws[roundId].id, oldCard);
      assert.equal(authority.draws[roundId].rule, 'legacy');
      assert.deepEqual(authority.pending, []);
      assert.deepEqual(authority.intents, {});
      assert.deepEqual(authority.counts, {});
      assert.equal(final.constellationsV2.draws[roundId].rule, 'legacy');
      assert.equal(final.constellationsV2.pending, undefined);
      assert.equal(final.score, first.score);
      await assertDialog(restored, null);
      if (!closeCurrent) await assertDialog(page, null);
      await restored.locator('#star-album-open').tap();
      const counts = Object.fromEntries(await restored.locator('.star-tile').evaluateAll(tiles =>
        tiles.map(tile => [tile.dataset.cardId, Number(tile.querySelector('.star-state').textContent.match(/([0-9]+) 张/)?.[1] ?? 0)])));
      assert.deepEqual(counts, Object.fromEntries(STAR_CARD_IDS.map(id => [id, Number(id === oldCard)])));
      await restored.locator('#star-album-close').tap();
      await restored.reload();
      await ready(restored);
      await assertDialog(restored, null);
      note(`PASS ${label} ${JSON.stringify({ score: final.score, oldPopup: oldCard, currentPopup: null,
        first: first.constellationsV2 ?? first.constellations.draws[roundId],
        second: second.constellationsV2 ?? second.constellations.draws[roundId], final: authority.draws[roundId] })}`);
      await shared.close();
    }

    const quota = await open(fixture(seedNewCard));
    const old = await oldTab(quota);
    const oldPlay = await prepareLastDigit(old);
    await freezeSave(old);
    const failing = await tab(quota);
    await failing.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      window.quotaFailures = 0;
      IDBObjectStore.prototype.put = function(value, key) {
        if (key === 'star-results') {
          window.quotaFailures++;
          throw new DOMException('synthetic ledger quota', 'QuotaExceededError');
        }
        return put.call(this, value, key);
      };
    });
    await (await prepareLastDigit(failing))();
    await failing.waitForFunction(key => window.quotaFailures > 0 && JSON.parse(localStorage.getItem(key)).score === 10, FAMILY_SAVE_KEY);
    assert.deepEqual((await saved(failing)).constellationsV2, { pending: [roundId] });
    assert.equal(await failing.locator('#save-warning').isVisible(), false);
    assert.equal((await ledger(failing))?.draws[roundId], undefined);
    await assertDialog(failing, null);
    await failing.close();
    await oldPlay();
    await hasResult(old, 'constellations', roundId);
    await assertDialog(old, 'constellation-aql');
    const checked = await tab(quota);
    assert.equal((await saved(checked)).score, 10);
    assert.equal((await saved(checked)).constellationsV2, undefined);
    await assertDialog(checked, null);
    await quota.close();
    note('PASS 5 ledger quota then close before v18: candidate score and local pending survive quota until v18 overwrites the fallback');

    const retry = await open(fixture(seedNewCard));
    const recovering = await tab(retry);
    await recovering.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      window.rejectDrawCommit = true;
      window.drawAborts = 0;
      IDBObjectStore.prototype.put = function(value, key) {
        if (key === 'star-results' && window.rejectDrawCommit && Object.keys(value.draws).length) {
          window.drawAborts++;
          throw new DOMException('synthetic draw transaction failure', 'QuotaExceededError');
        }
        return put.call(this, value, key);
      };
    });
    await (await prepareLastDigit(recovering))();
    await recovering.waitForFunction(() => window.drawAborts >= 2);
    assert.equal((await saved(recovering)).score, 10);
    assert.deepEqual((await saved(recovering)).constellationsV2, { pending: [roundId] });
    const uncommitted = await ledger(recovering);
    // A transaction that attempted verification and the draw together rolls both back.
    assert.ok(uncommitted.pending.includes(roundId) || uncommitted.intents[roundId]?.points === 10);
    assert.equal(uncommitted.draws[roundId], undefined);
    await assertDialog(recovering, null);
    await recovering.evaluate(() => { window.rejectDrawCommit = false; });
    await hasResult(recovering, 'constellationsV2', roundId);
    await assertDialog(recovering, 'constellation-ari');
    assertEntry((await ledger(recovering)).draws[roundId], 'constellation-ari');
    await retry.close();
    note('PASS draw transaction abort preserves the scored pending and retries exactly once');

    const unavailable = await open(fixture(seedNewCard));
    const blocked = await tab(unavailable, () => {
      const open = IDBFactory.prototype.open;
      window.allowDatabase = false;
      IDBFactory.prototype.open = function(name, ...options) {
        if (name === 'sudoku-star-garden-writes' && !window.allowDatabase)
          throw new DOMException('synthetic unavailable database', 'SecurityError');
        return open.call(this, name, ...options);
      };
    });
    await (await prepareLastDigit(blocked))();
    await blocked.waitForFunction(({ key, round }) =>
      JSON.parse(localStorage.getItem(key)).constellationsV2?.pending?.includes(round),
    { key: FAMILY_SAVE_KEY, round: roundId });
    assert.equal((await saved(blocked)).score, 10);
    await assertDialog(blocked, null);
    await blocked.evaluate(() => { window.allowDatabase = true; });
    await hasResult(blocked, 'constellationsV2', roundId);
    await assertDialog(blocked, 'constellation-ari');
    assertEntry((await ledger(blocked)).draws[roundId], 'constellation-ari');
    await unavailable.close();
    note('PASS 6 unavailable IndexedDB retains points with Web Locks, then settles after reopening');

    const failedSave = await open(fixture(seedNewCard));
    const failed = await tab(failedSave);
    await failed.evaluate(({ key, roundId }) => {
      const openTransaction = IDBDatabase.prototype.transaction;
      const put = IDBObjectStore.prototype.put;
      const set = Storage.prototype.setItem;
      const intentTransactions = new WeakSet();
      window.committedIntent = false;
      window.intentBeforeScore = null;
      IDBDatabase.prototype.transaction = function(...args) {
        const transaction = openTransaction.apply(this, args);
        transaction.addEventListener('complete', () => {
          if (intentTransactions.has(transaction)) window.committedIntent = true;
        });
        return transaction;
      };
      IDBObjectStore.prototype.put = function(value, entry) {
        if (entry === 'star-results' && value.intents[roundId]?.points === 10) intentTransactions.add(this.transaction);
        return put.call(this, value, entry);
      };
      Storage.prototype.setItem = function(name, value) {
        if (name === key && JSON.parse(value).rounds.warmup.award) {
          window.intentBeforeScore = window.committedIntent;
          throw new DOMException('synthetic save quota', 'QuotaExceededError');
        }
        return set.call(this, name, value);
      };
    }, { key: FAMILY_SAVE_KEY, roundId });
    await (await prepareLastDigit(failed))();
    await failed.locator('#save-warning:visible').waitFor();
    assert.equal((await saved(failed)).score, 0);
    assert.equal(await failed.evaluate(() => window.intentBeforeScore), true);
    await failed.close();
    const reopened = await tab(failedSave);
    await waitLedger(reopened, state => state && !state.intents[roundId]);
    assert.equal((await saved(reopened)).score, 0);
    assert.equal((await ledger(reopened)).draws[roundId], undefined);
    await assertDialog(reopened, null);
    await failedSave.close();
    note('PASS 7 score quota after intent: reload removes an unverified intent without an award');

    for (const route of ['#dino', '']) {
      const context = await open(fixture(seedNewCard));
      const old = await oldTab(context, route);
      const page = await tab(context);
      await (await prepareLastDigit(page))();
      await waitLedger(page, state => state?.pending?.includes(roundId));
      assert.equal((await ledger(page)).draws[roundId], undefined);
      await assertDialog(page, null);
      await old.close();
      await hasResult(page, 'constellationsV2', roundId);
      await assertDialog(page, 'constellation-ari');
      assert.equal((await saved(page)).score, 10);
      await context.close();
      note(`PASS old ${route || 'lobby'} defers an eligible Aries until that window closes`);
    }

    const busyContext = await open(fixture(seedNewCard));
    const busy = await tab(busyContext, () => {
      window.blockProbes = true;
      window.delayedProbes = 0;
      navigator.serviceWorker.addEventListener('message', event => {
        if (event.data !== 'public-star-v15-client' || !window.blockProbes) return;
        window.delayedProbes++;
        const deadline = performance.now() + 875;
        while (performance.now() < deadline) { /* exceed the client handshake timeout */ }
      });
    });
    const player = await tab(busyContext);
    await (await prepareLastDigit(player))();
    await waitLedger(player, state => state?.pending?.includes(roundId));
    await busy.waitForFunction(() => window.delayedProbes > 0);
    assert.equal((await ledger(player)).draws[roundId], undefined);
    await assertDialog(player, null);
    const family = await busyContext.newPage();
    await family.goto(origin + '/play/scope.html');
    await family.evaluate(() => navigator.serviceWorker.register('./scope.js').then(() => true));
    await family.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/play/scope.js'));
    await busy.evaluate(() => { window.blockProbes = false; });
    await hasResult(player, 'constellationsV2', roundId);
    const popups = await Promise.all([busy, player].map(page => page.locator('#star-card-dialog[open]')
      .waitFor({ timeout: 2500 }).then(() => page, () => null)));
    assert.equal(popups.filter(Boolean).length, 1);
    await assertDialog(popups.find(Boolean), 'constellation-ari');
    assert.equal((await saved(player)).score, 10);
    await busyContext.close();
    note('PASS slow handshake defers; a family-controlled window does not prevent settlement');

    const noWorker = await open(fixture(seedNewCard), 'block');
    const workerless = await tab(noWorker);
    await (await prepareLastDigit(workerless))();
    await waitLedger(workerless, state => state?.pending?.includes(roundId));
    await workerless.locator('#status').getByText(/卡片抽取待结算，关闭旧游戏页面后再回来看看。.*离线功能恢复后会自动再试/).waitFor();
    await workerless.reload();
    await ready(workerless);
    await workerless.locator('#star-album-open').tap();
    await workerless.locator('#star-album [role="status"]').getByText(/卡片抽取待结算，关闭旧游戏页面后再回来看看。.*离线功能恢复后会自动再试/).waitFor();
    assert.equal((await ledger(workerless)).draws[roundId], undefined);
    assert.equal((await saved(workerless)).score, 10);
    await assertDialog(workerless, null);
    await noWorker.close();
    note('PASS no Service Worker: score and durable pending survive reload with a visible recovery message and no weighted result');

    const fallback = await open(fixture(seedNewCard));
    const idbOnly = await tab(fallback, () => {
      Object.defineProperty(navigator, 'locks', { value: undefined });
    });
    await (await prepareLastDigit(idbOnly))();
    await hasResult(idbOnly, 'constellationsV2', roundId);
    assert.equal((await saved(idbOnly)).score, 10);
    assertEntry((await ledger(idbOnly)).draws[roundId], 'constellation-ari');
    await assertDialog(idbOnly, 'constellation-ari');
    await fallback.close();
    note('PASS IndexedDB-only write lock: intent then one score and one award');

    const noLock = await open(fixture(seedNewCard));
    const unable = await tab(noLock, () => {
      Object.defineProperty(navigator, 'locks', { value: undefined });
      IDBFactory.prototype.open = () => { throw new DOMException('synthetic unavailable database', 'SecurityError'); };
    });
    await (await prepareLastDigit(unable))();
    await unable.locator('#status').getByText(/无法安全保存/).waitFor();
    assert.equal((await saved(unable)).score, 0);
    await assertDialog(unable, null);
    await noLock.close();
    note('PASS no Web Locks and no IndexedDB: existing safe-write restriction retains the previous score');

    const [, [secondId]] = await loadLibrary('warmup');
    const metadataSeed = '00000000000000000000000000000022';
    assert.equal(starResultFor(metadataSeed, roundId), 'constellation-gem');
    assert.equal(starResultFor(metadataSeed, secondId), null);
    const initial = readFamily(fixture(metadataSeed), false);
    initial.completed.push(secondId);
    initial.score = 10;
    initial.wins = 1;
    recordCompletion(initial.rewards, secondId, 10, Date.now() - 1000);
    const gemini = { id: 'constellation-gem', first: true, count: 1 };
    initial.constellations.counts = { [gemini.id]: 1 };
    initial.constellations.draws = { [secondId]: gemini };
    initial.constellations.last = { ...gemini, roundId: secondId };
    const metadata = await open(serializeFamily(initial));
    const meta = await tab(metadata);
    await (await prepareLastDigit(meta))();
    await hasResult(meta, 'constellationsV2', roundId);
    await assertDialog(meta, gemini.id);
    assert.match(await meta.locator('#star-card-body .star-state').innerText(), /共 2 张/);
    assert.match(await meta.locator('#status').innerText(), /一共 2 张/);
    // Reproduce the review sequence against records left by an earlier build.
    // Current live adjudication would instead honor a verified v18 draw.
    await meta.evaluate(async id => {
      const { transactStarLedger, updateStarLedger } = await import('./star-ledger.js');
      const connection = await new Promise((resolve, reject) => {
        const request = indexedDB.open('sudoku-star-garden-writes', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await transactStarLedger(connection, prior => updateStarLedger(prior, [id],
        () => ({ id: null, first: false, count: 0 })));
      connection.close();
      window.dispatchEvent(new Event('family-sync'));
    }, secondId);
    await hasResult(meta, 'constellationsV2', secondId);
    await meta.locator('#star-card-body .star-state').getByText(/新发现！.*共 1 张/).waitFor();
    await meta.locator('#status').getByText(/双子座.*共 1 张/).waitFor();
    await meta.locator('#star-card-close').tap();
    await meta.locator('#star-album-open').tap();
    await meta.locator('[data-card-id="constellation-gem"]').getByText(/已收集 · 1 张/).waitFor();
    const last = await meta.evaluate(async key => {
      const { combinedStarAlbum } = await import('./star-album.js');
      return combinedStarAlbum(JSON.parse(localStorage.getItem(key))).last;
    }, FAMILY_SAVE_KEY);
    assert.equal(last.roundId, roundId);
    assert.equal(last.count, 1);
    assert.equal(last.first, true);
    await metadata.close();
    note('PASS older overlapping records: Gemini count 1 across album, popup, victory text and latest draw');

    // Round-3 native abort probe: keep the old Dino page visible, and finish
    // another Sudoku while all ledger writes are still being aborted.
    const nextId = secondId;
    const aborting = await open(fixture(seedNewCard));
    const oldDino = await oldTab(aborting, '#dino');
    const scorer = await tab(aborting);
    await scorer.evaluate(() => {
      const original = IDBObjectStore.prototype.put;
      window.abortStars = true;
      window.starAborts = 0;
      IDBObjectStore.prototype.put = function(value, key) {
        const request = original.call(this, value, key);
        if (key === 'star-results' && window.abortStars) {
          window.starAborts++;
          this.transaction.abort();
        }
        return request;
      };
    });
    await (await prepareLastDigit(scorer))();
    await scorer.locator('#status').getByText(/获得 10 分/).waitFor();
    assert.deepEqual((await saved(scorer)).constellationsV2, { pending: [roundId] });
    assert.ok(await scorer.evaluate(() => window.starAborts > 0));
    assert.equal(await scorer.locator('#save-warning').isVisible(), false);
    await assertDialog(scorer, null);
    await scorer.locator('#new').tap();
    await scorer.locator(`#board[data-puzzle-id="${nextId}"]`).waitFor();
    for (const [cell, digit] of (await puzzle(scorer)).entries) {
      await scorer.locator(`#board [data-index="${cell}"]`).tap();
      await scorer.locator('#keypad button').getByText(String(digit), { exact: true }).tap();
    }
    await scorer.waitForFunction(key => JSON.parse(localStorage.getItem(key)).score === 20, FAMILY_SAVE_KEY);
    assert.deepEqual((await saved(scorer)).constellationsV2, { pending: [roundId, nextId] });
    await assertDialog(scorer, null);
    await scorer.evaluate(() => { window.abortStars = false; });
    await waitLedger(scorer, state => state?.pending.includes(nextId));
    assert.deepEqual((await ledger(scorer)).draws, {});
    await oldDino.close();
    await waitLedger(scorer, state => state?.draws[roundId] && state.draws[nextId]);
    const recovered = await ledger(scorer);
    assert.deepEqual(Object.keys(recovered.draws).sort(), [roundId, nextId].sort());
    assert.equal(recovered.draws[roundId].id, 'constellation-ari');
    assert.equal(recovered.draws[nextId].id, starResultFor(seedNewCard, nextId));
    assert.equal((await saved(scorer)).score, 20);
    await scorer.reload();
    await ready(scorer);
    assert.deepEqual((await ledger(scorer)).draws, recovered.draws);
    await assertDialog(scorer, null);
    await aborting.close();
    note('PASS F2 native abort: two scored rounds remain pending; each settles once after recovery and legacy exit');

    // Round-3 crossed snapshots: a real v18 Dino action commits a frozen
    // snapshot that predates the Sudoku completion in another window.
    for (const mode of ['witness', 'pending', 'receipt-before-pending', 'intent-abort']) {
      const context = await open(fixture(seedNewCard));
      const writer = await oldTab(context, '#dino');
      const legacyIssuer = mode === 'witness' ? await oldTab(context) : null;
      const player = await tab(context);
      const reader = await context.newPage();
      await reader.goto(origin + '/state-reader');
      await freezeSave(writer);
      if (mode === 'receipt-before-pending' || mode === 'intent-abort') await player.evaluate(({ id, mode }) => {
        const original = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function(value, key) {
          if (key === 'star-results' && (mode === 'intent-abort' || value.pending.includes(id)))
            throw new DOMException('synthetic delayed pending transition', 'QuotaExceededError');
          return original.call(this, value, key);
        };
      }, { id: roundId, mode });
      await (await prepareLastDigit(legacyIssuer ?? player))();
      if (mode === 'intent-abort') {
        await player.locator('#status').getByText(/获得 10 分/).waitFor();
        assert.equal((await ledger(reader))?.scoreReceipts?.[roundId], undefined);
      } else await waitLedger(reader, state => {
        if (mode === 'witness') return Boolean(state?.legacyWitnesses[roundId]);
        if (mode === 'pending') return state?.pending.includes(roundId);
        return state?.intents[roundId] && state?.receipts?.[roundId]?.scoreAfter === 10;
      });
      assert.equal((await saved(reader)).score, 10);
      if (legacyIssuer) await assertDialog(legacyIssuer, 'constellation-aql');
      await assertDialog(player, null);
      await player.close();
      await writer.locator('#dino-two').click();
      await writer.locator('#dino-play:visible').waitFor();
      const overwritten = await saved(reader);
      assert.equal(overwritten.score, 0);
      assert.deepEqual(overwritten.completed, []);
      await writer.close();
      await legacyIssuer?.close();
      const restored = await tab(context);
      if (mode === 'intent-abort') {
        assert.equal((await saved(reader)).score, 0);
        assert.deepEqual((await saved(reader)).completed, []);
        assert.equal((await ledger(reader))?.draws?.[roundId], undefined);
        await assertDialog(restored, null);
        await context.close();
        note('PASS R5 no receipt: native score saved despite intent failure, and cannot be guessed after legacy overwrites it');
        continue;
      }
      if (!legacyIssuer) {
        await waitLedger(reader, state => state?.draws[roundId]?.id === 'constellation-ari');
        await hasResult(restored, 'constellationsV2', roundId);
      }
      if (await restored.locator('#star-card-dialog[open]').count()) {
        await assertDialog(restored, 'constellation-ari');
        await restored.locator('#star-card-close').tap();
      }
      await restored.locator('#star-album-open').tap();
      const expected = legacyIssuer ? 'constellation-aql' : 'constellation-ari';
      await restored.locator(`[data-card-id="${expected}"] .star-state`).getByText(/已收集 · 1 张/).waitFor();
      await restored.locator('#star-album-close').tap();
      await restored.reload();
      await ready(restored);
      await assertDialog(restored, null);
      const final = await saved(reader);
      assert.equal(final.score, legacyIssuer ? 0 : 10);
      assert.deepEqual(final.completed, legacyIssuer ? [] : [roundId]);
      const authority = await ledger(reader);
      if (legacyIssuer) {
        assert.deepEqual(final.rewards, overwritten.rewards);
        assert.equal(authority.scoreReceipts?.[roundId], undefined);
        assert.equal(authority.legacyWitnesses[roundId].id, expected);
        assert.deepEqual(authority.draws, {});
      } else {
        assert.equal(authority.scoreReceipts[roundId].award, 10);
        assert.deepEqual(final.rounds.warmup, authority.scoreReceipts[roundId].round);
        assert.equal(Object.values(final.rewards.months).flatMap(month => month.completions).filter(row => row.roundId === roundId).length, 1);
        assert.deepEqual(Object.keys(authority.draws), [roundId]);
        assertEntry(authority.draws[roundId], expected);
        assert.deepEqual(authority.receipts, {});
      }
      await context.close();
      note(`PASS F1/F4 ${mode}: one card remains, and only an award with a current score receipt is restored`);
    }

    for (const [route, seed, card] of [['#dino', seedNewCard, 'constellation-ari'], ['#sudoku', seedNoCard, null]]) {
      const initial = readFamily(fixture(seed), false);
      const now = Date.now();
      initial.score = 900;
      initial.wins = 40;
      initial.dino.album = applyDraw(initial.dino.album, 'r5-historical-dino', 2, [0, 0]).album;
      initial.constellations.counts = { 'constellation-aql': 2 };
      initial.rounds.easy = newRound('easy');
      initial.rounds.easy.marks[initial.rounds.easy.values.indexOf(0)] = 3;
      recordCompletion(initial.rewards, 'r5-historical', 900, now);
      for (const label of ['旧兑换', '新兑换', '再次兑换']) setGift(initial.rewards, null, label, 60);
      assert.equal(redeemGift(initial.rewards, redemptionOffer(monthlyProgress(initial.rewards, now),
        initial.rewards.gifts[0]), now, 'redeem:r5-initial'), null);
      const context = await open(serializeFamily(initial));
      const stale = await oldTab(context, route);
      const player = await tab(context);
      const observer = await context.newPage();
      await observer.goto(origin + '/state-reader');
      await freezeSave(stale);
      await (await prepareLastDigit(player))();
      const waiting = '卡片抽取待结算，关闭旧游戏页面后再回来看看。';
      await player.locator('#status').getByText(waiting, { exact: false }).waitFor();
      await waitLedger(observer, state => state?.pending.includes(roundId) && state.scoreReceipts?.[roundId]);
      const first = await saved(observer);
      const receipt = (await ledger(observer)).scoreReceipts[roundId];
      assert.equal(first.score, 910);
      assert.deepEqual(first.completed, [roundId]);
      assert.deepEqual(receipt.round, first.rounds.warmup);
      assert.deepEqual((await ledger(observer)).draws, {});
      await assertDialog(stale, null);
      await assertDialog(player, null);
      await player.reload();
      await ready(player);
      await player.locator('#star-album-open').tap();
      await player.locator('#star-album [role="status"]').getByText(waiting, { exact: false }).waitFor();
      await player.locator('#star-album-close').tap();
      await player.close();

      if (route === '#dino') {
        await stale.locator('#dino-two').click();
        await stale.locator('#dino-play:visible').waitFor();
      } else await redeemFromOldPage(stale, '新兑换');
      const overwritten = await saved(observer);
      assert.equal(overwritten.score, 900);
      assert.deepEqual(overwritten.completed, []);
      assert.deepEqual((await ledger(observer)).scoreReceipts[roundId], receipt);
      await assertDialog(stale, null);

      const firstPeer = await tab(context);
      const secondPeer = await tab(context);
      await assertRecovered(firstPeer, overwritten);
      await assertRecovered(secondPeer, overwritten);
      assert.deepEqual((await ledger(observer)).draws, {});
      await assertDialog(firstPeer, null);
      await assertDialog(secondPeer, null);

      // The old page retains its stale view and completes a second legitimate redemption.
      await redeemFromOldPage(stale, '再次兑换');
      const repeated = await stale.evaluate(() => window.recorded.at(-1));
      assert.equal(repeated.score, 900);
      assert.deepEqual(repeated.completed, []);
      await assertRecovered(firstPeer, repeated);
      await assertRecovered(secondPeer, repeated);
      assert.deepEqual((await ledger(observer)).draws, {});
      await stale.close();
      await waitLedger(observer, state => Object.hasOwn(state?.draws ?? {}, roundId));
      const decision = (await ledger(observer)).draws[roundId];
      assertEntry(decision, card);
      await firstPeer.locator('#status').getByText(/获得 10 分/).waitFor();
      await firstPeer.waitForFunction(message => !document.querySelector('#status').textContent.includes(message), waiting);
      const shown = await Promise.all([firstPeer, secondPeer].map(page => page.locator('#star-card-dialog').evaluate(dialog => dialog.open)));
      assert.ok(shown.filter(Boolean).length <= Number(Boolean(card)));
      // A delayed arrival of the exact stale write also leaves the confirmed decision intact.
      await observer.evaluate(({ key, save }) => localStorage.setItem(key, JSON.stringify(save)),
        { key: FAMILY_SAVE_KEY, save: repeated });
      await assertRecovered(secondPeer, repeated);
      assert.deepEqual((await ledger(observer)).draws, { [roundId]: decision });
      await firstPeer.reload();
      await ready(firstPeer);
      await assertRecovered(firstPeer, repeated);
      await assertDialog(firstPeer, null);
      assert.deepEqual((await ledger(observer)).draws, { [roundId]: decision });
      await context.close();
      note(`PASS R5 ${route} ${card ?? 'no card'}: repeated frozen writes, concurrent recovery, completed board, untouched collections and legitimate redemptions`);

      async function assertRecovered(page, staleSave) {
        const snapshot = await page.waitForFunction(({ key, roundId, count }) => {
          const save = JSON.parse(localStorage.getItem(key));
          return save.score === 910 && save.completed.includes(roundId) &&
            Object.values(save.rewards.months).flatMap(month => month.redemptions).length === count && save;
        }, { key: FAMILY_SAVE_KEY, roundId, count: redemptions(staleSave).length });
        const recovered = await snapshot.jsonValue();
        await snapshot.dispose();
        assert.deepEqual(recovered.completed, [roundId]);
        assert.equal(recovered.wins, 41);
        assert.equal(recovered.hardWins, 0);
        assert.deepEqual(recovered.rounds.warmup, receipt.round);
        assert.deepEqual(recovered.rounds.easy, initial.rounds.easy);
        assert.deepEqual(recovered.dino.album, initial.dino.album);
        assert.deepEqual(recovered.constellations, initial.constellations);
        assert.deepEqual(recovered.parent, initial.parent);
        assert.deepEqual(redemptions(recovered), redemptions(staleSave));
        assert.equal(monthlyProgress(recovered.rewards).available, monthlyProgress(staleSave.rewards).available + 10);
      }
    }

    const reset = await open(fixture(seedNoCard));
    const previous = await tab(reset);
    await (await prepareLastDigit(previous))();
    await waitLedger(previous, state => state?.draws[roundId] && state.scoreReceipts?.[roundId]);
    const oldIdentity = (await ledger(previous)).scoreReceipts[roundId].identity;
    await previous.evaluate(key => {
      sessionStorage.setItem('r5-reset-fixture', 'true');
      localStorage.removeItem(key);
    }, FAMILY_SAVE_KEY);
    await previous.reload();
    await ready(previous);
    assert.equal((await saved(previous)).score, 0);
    assert.deepEqual((await saved(previous)).completed, []);
    assert.notEqual(await previous.evaluate(key => localStorage.getItem(`${key}:star-score-identity`), FAMILY_SAVE_KEY), oldIdentity);
    await assertDialog(previous, null);
    await reset.close();
    note('PASS R5 public save deletion: a new save identity excludes old score receipts');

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

  async function open(save, serviceWorkers = 'allow') {
    const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true,
      reducedMotion: 'reduce', serviceWorkers });
    context.setDefaultTimeout(10000);
    context.on('request', req => {
      if (!req.url().startsWith(origin + '/') || req.method() !== 'GET' || req.postData()) issues.push(req.url());
    });
    await context.addInitScript(({ key, save }) => {
      if (!sessionStorage.getItem('r5-reset-fixture') && !localStorage.getItem(key)) localStorage.setItem(key, save);
    }, { key: FAMILY_SAVE_KEY, save });
    return context;
  }

  async function oldTab(context, route = '#sudoku') {
    version = 'v18';
    const page = await context.newPage();
    page.on('pageerror', error => issues.push(error.message));
    await page.addInitScript(() => {
      navigator.serviceWorker.register = () => Promise.reject(new Error('synthetic old tab skips registration'));
    });
    await page.goto(origin + '/' + route);
    await page.locator('#star-album-open[data-ready]').waitFor({ state: 'attached' });
    if (route === '#sudoku') await ready(page);
    return page;
  }

  async function tab(context, init) {
    version = 'current';
    const page = await context.newPage();
    page.on('pageerror', error => issues.push(error.message));
    if (init) await page.addInitScript(init);
    await page.goto(origin + '/#sudoku');
    await page.locator('#board[data-puzzle-id]:visible').waitFor();
    await ready(page);
    return page;
  }
}

function redemptions(save) {
  return Object.values(save.rewards.months).flatMap(month => month.redemptions);
}

async function redeemFromOldPage(page, label) {
  await page.locator('#gifts').click();
  await page.getByRole('button', { name: `兑换 ${label}`, exact: true }).click();
  await page.getByRole('button', { name: '确认兑换', exact: true }).click();
  await page.getByText(`已兑换「${label}」！`, { exact: true }).waitFor();
  await page.locator('#reward-close').click();
}

function assertEntry({ at, ...entry }, id) {
  assert.ok(Number.isFinite(at));
  assert.deepEqual(entry, { id, first: Boolean(id), count: id ? 1 : 0, rule: 'v2' });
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
