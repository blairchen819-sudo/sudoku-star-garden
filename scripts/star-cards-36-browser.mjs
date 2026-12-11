import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { FAMILY_SAVE_KEY, readFamily, serializeFamily } from '../dist/family.js';
import { applyDraw } from '../dist/dino-album.js';
import { loadLibrary } from '../dist/library.js';
import { awardCompletion, ensureRound, newRound, puzzleForRound } from '../dist/progress.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';
import { PUBLIC_STAR_ASSETS } from '../dist/games-common.js';
import { STAR_CARD_IDS, STAR_WEIGHTS, starResultFor } from '../dist/star-album.js';

const engine = process.env.STAR_ENGINE ?? 'webkit';
const evidence = new URL('../output/evidence/star-cards-36/', import.meta.url);
const current = new URL('../dist/', import.meta.url);
const v18 = new URL('../node_modules/.star-v18/dist/', import.meta.url);
const listenOnly = process.argv.includes('--serve');
const sitesOnly = process.argv.includes('--sites-only');
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp',
  mp3: 'audio/mpeg', svg: 'image/svg+xml', txt: 'text/plain' };
const requests = [];
const issues = [];
let version = 'current';
let held = null;
let sites = null;
const creditsPath = '/media/constellations/credits.html';
const canonicalCreditsPath = '/media/constellations/credits';
const otherCreditsPath = '/media/constellations/other-credits';
const redirectedLibrary = '/library/dino-two-observe.js';

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (!listenOnly) requests.push({ path: url.pathname, query: url.search, method: req.method,
    headers: req.headers });
  // A separate scope with its own controlled window, without loading real family data.
  if (url.pathname === '/play/scope-fixture.html') return res.writeHead(200, { 'Content-Type': 'text/html' })
    .end('<title>Family scope fixture</title>');
  if (url.pathname === '/play/scope-fixture-sw.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' })
    .end("self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));");
  if (url.pathname === '/index.html') return res.writeHead(307, { Location: '/' }).end();
  if (sites && url.pathname === creditsPath) {
    return res.writeHead(307, { Location: sites === 'wrong-credits' ? otherCreditsPath : canonicalCreditsPath }).end();
  }
  if (sites === 'library-redirect' && url.pathname === redirectedLibrary) {
    return res.writeHead(307, { Location: '/library/dino-two.js' }).end();
  }
  const file = url.pathname === '/' ? 'index.html'
    : sites && [canonicalCreditsPath, otherCreditsPath].includes(url.pathname) ? creditsPath.slice(1) : url.pathname.slice(1);
  try {
    if (!/^[\w./-]+$/.test(file) || file.includes('..')) throw new Error('Invalid path');
    const useOldViewBundle = version === 'mixed-view' &&
      !['star-view.js', 'star-cards.css', 'media/constellations/catalog.js'].includes(file);
    const root = version === 'v18' || useOldViewBundle || (version === 'mixed' && file === 'game.js') ? v18 : current;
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
if (listenOnly) {
  console.log(`${origin}/#sudoku`);
} else {
  try {
    await run();
  } finally {
    held?.resolve();
    server.close();
  }
}

async function run() {
  await mkdir(evidence, { recursive: true });
  const browser = await { chromium, webkit }[engine].launch({ headless: true });
  const log = [];
  const cacheName = `star-garden-offline-v19-detective-trays:${origin}/`;
  const note = text => { log.push(text); console.log(text); };
  const rarities = new Set(STAR_WEIGHTS.filter(card => card.weight === 5).map(card => card.id));
  const catalog = await loadLibrary('warmup');
  const ids = catalog.slice(0, 5).map(([id]) => id);
  const legacy = await import('../node_modules/.star-v18/dist/star-album.js');
  const noCardSeed = selectSeed(seed => !starResultFor(seed, ids[0]));
  const ordinarySeed = selectSeed(seed => {
    const id = starResultFor(seed, ids[0]);
    return id && !rarities.has(id);
  });
  const multiSeed = selectSeed(seed => {
    const id = starResultFor(seed, ids[1]);
    return !starResultFor(seed, ids[0]) && rarities.has(id) &&
      STAR_CARD_IDS.indexOf(id) >= 12 && starResultFor(seed, ids[2]) === id;
  });

  try {
    await sitesCredits();
    if (sitesOnly) return;
    for (const [width, height] of [[375, 812], [320, 800], [820, 1180], [768, 1024]]) {
      const context = await open(fixture(ordinarySeed, { historical: true, nearWin: true }), { width, height });
      const page = await tab(context);
      await ready(page);
      const album = page.locator('#star-album');
      const opener = page.locator('#star-album-open');
      const readOriginal = await raw(page);
      await opener.tap();
      const tiles = album.locator('.star-tile');
      assert.equal(await tiles.count(), 36);
      assert.equal(await tiles.filter({ hasText: '未解锁' }).count(), 24);
      assert.match(await page.locator('#star-album-progress').innerText(), /12 \/ 36/);
      assert.equal(await album.getByRole('link', { name: '来源与许可' }).count(), 1);
      await fits(page, '#star-album');
      await shot(page, `album-${width}`);
      const owned = tiles.first();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      assert.equal(await owned.evaluate(node => node === document.activeElement), true);
      await page.keyboard.press('Enter');
      await face(page, 'back');
      const flip = page.getByRole('button', { name: '翻到正面', exact: true });
      assert.equal(await page.locator('#star-card-body [lang=en]').count() > 2, true);
      assert.equal(await page.locator('#star-card-body svg[role=img]').count(), 1);
      assert.equal(await page.locator('#star-card-body .star-featured li').count() > 0, true);
      await fits(page, '#star-card-dialog');
      await shot(page, `back-${width}`);
      await flip.focus();
      await page.keyboard.press('Space');
      await face(page, 'front');
      assert.equal(await page.getByRole('button', { name: '翻到背面', exact: true }).evaluate(node => node === document.activeElement), true);
      await page.getByRole('button', { name: '翻到背面', exact: true }).tap();
      await face(page, 'back');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement?.dataset.cardId === 'constellation-ori');
      await tiles.last().tap();
      await face(page, 'front');
      assert.equal(await page.locator('.star-detail-controls button').first().isVisible(), false);
      assert.match(await page.locator('#star-card-title').innerText(), /南三角座/);
      await page.locator('#star-card-close').tap();
      await page.keyboard.press('Escape');
      await opener.waitFor();
      assert.equal(await raw(page), readOriginal, 'browsing keeps the save byte-identical');
      await opener.tap();
      assert.equal(await page.locator('#star-card-dialog').evaluate(node => node.open), false);
      await page.locator('#star-album-close').tap();
      const before = await saved(page);
      const played = await solve(page);
      await hasResult(page, 'constellationsV2', played.id);
      const after = await saved(page);
      const draw = after.constellationsV2.draws[played.id];
      assert.equal(draw.id, starResultFor(ordinarySeed, played.id));
      assert.equal(rarities.has(draw.id), false);
      assert.equal(draw.count, (before.constellations.counts[draw.id] ?? 0) + 1);
      assert.equal(after.score, before.score + after.rounds.warmup.award);
      await face(page, 'front');
      await fits(page, '#star-card-dialog');
      await shot(page, `draw-${width}`);
      await page.getByRole('button', { name: '翻到背面', exact: true }).tap();
      await face(page, 'back');
      await page.reload();
      await ready(page);
      assert.equal(await page.locator('#star-card-dialog').evaluate(node => node.open), false);
      assert.deepEqual((await saved(page)).constellationsV2, after.constellationsV2);
      await context.close();
      note(`PASS C5 ${width}×${height} grid, detail, draw, touch/keyboard/focus and read-only save`);
    }

    const negative = await open(fixture(noCardSeed));
    const no = await tab(negative);
    await ready(no);
    const before = await saved(no);
    const board = await puzzle(no);
    // Fill a complete board with one deliberate error. It remains ineligible.
    for (const [index, digit] of board.entries.slice(0, -1)) await enter(no, index, digit);
    assert.equal((await saved(no)).constellationsV2, undefined);
    const [last, digit] = board.entries.at(-1);
    await enter(no, last, digit % 4 + 1);
    assert.equal((await saved(no)).score, before.score);
    assert.equal((await saved(no)).constellationsV2, undefined);
    await no.locator('#choose-lobby').click();
    await no.locator('#lobby:visible').waitFor();
    assert.equal((await saved(no)).constellationsV2, undefined);
    for (const mode of ['observation', 'practice']) {
      await no.locator('#lobby a[href="#number-detective"]').click();
      await no.locator('#new-game-mode').selectOption(mode);
      await no.locator('#new-game-options button[type=submit]').click();
      const play = no.locator('#new-game-play');
      await play.locator('h3').waitFor();
      const round = (await saved(no)).protection.rounds.filter(row => row.game === 'number-detective').at(-1);
      for (const question of round.plan.questions) {
        if (question.type === 'number-line') {
          await play.getByRole('slider').fill(String(question.target));
          await play.getByRole('button', { name: '确认位置', exact: true }).click();
        } else {
          await play.getByRole('button', { name: String(question.answer), exact: true }).click();
        }
      }
      await play.getByText(mode === 'observation' ? '本局完成。' : /本局完成，获得 \d+ 分。/).waitFor();
      assert.equal((await saved(no)).constellationsV2, undefined);
      if (mode === 'observation') assert.equal((await saved(no)).score, before.score);
      await no.locator('#choose-lobby').click();
    }
    await negative.close();
    note('PASS C6 no award for incomplete, full wrong board, exit, or completed observation and other practice games');

    // A real v18 window keeps its original modules. Only the candidate registers
    // a worker, which must enumerate even this initially uncontrolled window.
    version = 'v18';
    const cross = await open(fixture(multiSeed, { historical: true, legacyPending: true }));
    const old = await tab(cross, { skipWorker: true });
    await ready(old);
    const pendingId = newRound('warmup', 11).id;
    const legacyExpected = legacy.starCardFor(multiSeed, pendingId);
    await hasResult(old, 'constellations', pendingId);
    assert.equal((await saved(old)).constellations.draws[pendingId].id, legacyExpected);
    const historical = await saved(old);
    version = 'current';
    const newer = await tab(cross);
    await ready(newer);
    await cacheReady(newer, cacheName);
    assert.equal((await solve(newer)).id, ids[0]);
    await newer.waitForFunction(({ key, id }) => JSON.parse(localStorage.getItem(key)).constellationsV2?.pending?.includes(id),
      { key: FAMILY_SAVE_KEY, id: ids[0] });
    const owed = await saved(newer);
    await old.locator('#status').getByText(/过关啦！获得/).waitFor();
    await old.getByRole('button', { name: '6×6', exact: true }).tap();
    await old.waitForFunction(key => JSON.parse(localStorage.getItem(key)).level === 'easy6', FAMILY_SAVE_KEY);
    await old.getByRole('button', { name: '热身', exact: true }).tap();
    await old.waitForFunction(key => JSON.parse(localStorage.getItem(key)).level === 'warmup', FAMILY_SAVE_KEY);
    assert.deepEqual((await saved(old)).constellationsV2, owed.constellationsV2);
    assert.equal((await saved(old)).constellations.draws[ids[0]], undefined);
    assert.equal(await newer.locator('#star-card-dialog').evaluate(node => node.open), false);
    assert.doesNotMatch(await newer.locator('#status').innerText(), /发现了星座卡/);
    assert.equal(owed.score, historical.score + owed.rounds.warmup.award);
    await old.close();
    await hasResult(newer, 'constellationsV2', ids[0]);
    const { at: noCardAt, ...noCard } = (await saved(newer)).constellationsV2.draws[ids[0]];
    assert.ok(Number.isFinite(noCardAt));
    assert.deepEqual(noCard, { id: null });

    const weightedId = starResultFor(multiSeed, ids[1]);
    for (const [index, roundId] of ids.slice(1, 3).entries()) {
      await next(newer, roundId);
      assert.equal((await solve(newer)).id, roundId);
      await face(newer, 'front');
      await newer.locator('#star-card-close').tap();
      const { at, ...draw } = (await saved(newer)).constellationsV2.draws[roundId];
      assert.ok(Number.isFinite(at));
      assert.deepEqual(draw, { id: weightedId, first: index === 0, count: index + 1 });
    }
    const weightedState = await saved(newer);
    await newer.reload();
    await ready(newer);
    assert.equal(await newer.locator('#star-card-dialog').evaluate(node => node.open), false);
    assert.deepEqual((await saved(newer)).constellationsV2, weightedState.constellationsV2);
    await newer.locator('#choose-lobby').click();
    await newer.locator('#lobby a[href="#sudoku"]').click();
    assert.equal(await newer.locator('#keypad button:enabled').count(), 0);
    const reopened = await saved(newer);
    assert.deepEqual(reopened.constellationsV2, weightedState.constellationsV2);
    assert.deepEqual(reopened.dino, historical.dino);
    assert.deepEqual(reopened.parent, historical.parent);
    assert.deepEqual(reopened.protection.settings, historical.protection.settings);
    const redemptions = game => Object.values(game.rewards.months).flatMap(month => month.redemptions);
    assert.equal(redemptions(historical).length, 1);
    assert.deepEqual(redemptions(reopened), redemptions(historical));
    await cross.close();
    // An old entry can obtain newer dynamic dependencies during a deployment.
    // Its old draw API remains usable even when the worker is unavailable.
    version = 'mixed';
    for (const shape of ['mixed', 'mixed-view']) {
      version = shape;
      const mixed = await open(fixture(ordinarySeed, { nearWin: true }), { serviceWorkers: 'block' });
      const mixedPage = await tab(mixed);
      await ready(mixedPage);
      const mixedRound = await solve(mixedPage);
      await hasResult(mixedPage, 'constellations', mixedRound.id);
      await face(mixedPage, 'front');
      await mixedPage.getByRole('button', { name: '翻到背面', exact: true }).tap();
      await face(mixedPage, 'back');
      const mixedState = await saved(mixedPage);
      assert.equal(mixedState.constellations.draws[mixedRound.id].id, legacy.starCardFor(ordinarySeed, mixedRound.id));
      assert.equal(mixedState.constellationsV2, undefined);
      await mixed.close();
    }
    note('PASS C6/C7 old pending, deferred no-card, rare repeat, reopen, mixed modules, Dino, parent and redemptions');

    version = 'v18';
    const race = await open(fixture(ordinarySeed, { nearWin: true }));
    const racerOld = await tab(race, { skipWorker: true });
    await ready(racerOld);
    version = 'current';
    const racerNew = await tab(race);
    await ready(racerNew);
    await cacheReady(racerNew, cacheName);
    const [[raceCell, raceDigit]] = (await puzzle(racerNew)).entries;
    await Promise.all([racerOld, racerNew].map(page => page.locator(`#board [data-index="${raceCell}"]`).tap()));
    await Promise.all([racerOld, racerNew].map(page => page.locator('#keypad button')
      .getByText(String(raceDigit), { exact: true }).evaluate(button => button.click())));
    await Promise.all([racerOld, racerNew].map(page => page.locator('#status').getByText(/过关啦！获得/).waitFor()));
    const whileOnline = await saved(racerNew);
    const oldAward = whileOnline.constellations?.draws?.[ids[0]];
    assert.equal(whileOnline.constellationsV2?.draws?.[ids[0]], undefined);
    assert.equal(await racerNew.locator('#star-card-dialog').evaluate(node => node.open), false);
    await racerOld.close();
    if (!oldAward || whileOnline.constellationsV2?.pending?.includes(ids[0])) {
      await hasResult(racerNew, 'constellationsV2', ids[0]);
    }
    const raceState = await saved(racerNew);
    assert.equal(raceState.completed.filter(id => id === ids[0]).length, 1);
    assert.equal(raceState.score, raceState.rounds.warmup.award);
    const newDraw = raceState.constellationsV2?.draws?.[ids[0]];
    const oldDraw = raceState.constellations?.draws?.[ids[0]];
    if (oldDraw) {
      assert.equal(oldDraw.id, legacy.starCardFor(ordinarySeed, ids[0]));
      if (newDraw) assert.equal(newDraw.rule, 'legacy');
    } else if (newDraw?.rule === 'legacy') {
      assert.equal(newDraw.id, legacy.starCardFor(ordinarySeed, ids[0]));
    } else {
      assert.equal(newDraw.id, starResultFor(ordinarySeed, ids[0]));
    }
    await race.close();
    note('PASS native concurrent final digit: one score and no weighted award while v18 is online');

    version = 'current';
    const upgrade = await open(fixture(ordinarySeed, { historical: true, legacyPending: true }));
    const upgraded = await tab(upgrade);
    await ready(upgraded);
    await hasResult(upgraded, 'constellations', pendingId);
    const upgradedSave = await saved(upgraded);
    assert.equal(upgradedSave.constellations.draws[pendingId].id, legacy.starCardFor(ordinarySeed, pendingId));
    assert.equal(upgradedSave.constellationsV2, undefined);
    assert.deepEqual(Object.keys(upgradedSave.constellations.counts).sort(), STAR_CARD_IDS.slice(0, 12).sort());
    await upgrade.close();
    note('PASS C7 candidate directly upgrades a v18 save and applies the legacy rule to the old pending card');

    version = 'v18';
    const offline = await open(fixture(ordinarySeed, { nearWin: true }));
    await offline.addInitScript(() => {
      sessionStorage.setItem('document-loads', Number(sessionStorage.getItem('document-loads')) + 1);
    });
    const cachedOld = await tab(offline);
    await ready(cachedOld);
    const oldName = `star-garden-offline-v8-family-parent:${origin}/`;
    const sibling = `star-garden-offline-v8-family-parent:${origin}/play/`;
    await cacheReady(cachedOld, oldName);
    const play = await offline.newPage();
    await play.goto(origin + '/play/scope-fixture.html');
    await play.evaluate(async name => {
      await navigator.serviceWorker.register('./scope-fixture-sw.js');
      await caches.open(name);
    }, sibling);
    await play.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/play/scope-fixture-sw.js'));
    const oldDino = await offline.newPage();
    await oldDino.goto(origin + '/#dino');
    await oldDino.locator('#dino:visible').waitFor();
    await oldDino.locator('#dino-two').tap();
    await oldDino.locator('#dino-play:visible').waitFor();
    const { entries: [[markIndex, markDigit]] } = await puzzle(cachedOld);
    await cachedOld.locator('#notes').tap();
    await cachedOld.locator(`#board [data-index="${markIndex}"]`).tap();
    await cachedOld.locator('#keypad button').getByText(String(markDigit), { exact: true }).tap();
    await cachedOld.waitForFunction(({ key, index }) => JSON.parse(localStorage.getItem(key)).rounds.warmup.marks[index],
      { key: FAMILY_SAVE_KEY, index: markIndex });
    const beforeUpgrade = await saved(cachedOld);
    await cachedOld.locator('#notes').tap();

    await cachedOld.evaluate(async () => {
      const { V2_SAVE_KEY } = await import('./progress.js');
      window.unlockTestWrite = Promise.withResolvers();
      await new Promise(resolve => {
        void navigator.locks.request(V2_SAVE_KEY, () => {
          resolve();
          return window.unlockTestWrite.promise;
        });
      });
    });
    await cachedOld.locator('#keypad button').getByText(String(markDigit), { exact: true }).tap();
    assert.equal((await saved(cachedOld)).score, beforeUpgrade.score);
    version = 'current';
    await cachedOld.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    await cacheReady(cachedOld, cacheName, oldName);
    for (const p of [cachedOld, oldDino, play]) {
      assert.equal(await p.evaluate(() => sessionStorage.getItem('document-loads')), '1');
    }
    assert.deepEqual((await saved(cachedOld)).rounds.warmup, beforeUpgrade.rounds.warmup);
    await cachedOld.evaluate(() => window.unlockTestWrite.resolve());
    await hasResult(cachedOld, 'constellations', ids[0]);
    assert.equal((await saved(cachedOld)).score, beforeUpgrade.score + (await saved(cachedOld)).rounds.warmup.award);
    await cachedOld.locator('#star-card-dialog[open]').waitFor();
    assert.equal((await saved(cachedOld)).constellationsV2, undefined);

    const cache = await cachedOld.evaluate(async name => ({
      names: await caches.keys(), paths: (await (await caches.open(name)).keys()).map(req => new URL(req.url).pathname),
    }), cacheName);
    assert.ok(cache.names.includes(sibling));
    assert.ok(!cache.names.includes(oldName));
    assert.deepEqual(cache.paths.filter(path => path.includes('constellations/') || /\/star-/.test(path)).sort(),
      PUBLIC_STAR_ASSETS.map(asset => '/' + asset).sort());
    await cachedOld.close();
    await oldDino.close();
    const after = await tab(offline);
    await ready(after);
    await offline.setOffline(true);
    await after.reload();
    await ready(after);
    assert.equal(await after.locator('#star-card-dialog').evaluate(node => node.open), false);
    assert.equal((await saved(after)).constellationsV2, undefined);
    assert.match(await play.evaluate(() => navigator.serviceWorker.controller.scriptURL), /\/play\/scope-fixture-sw\.js$/);
    await offline.close();
    note('PASS C7 v18 → v15 cache update keeps old Sudoku, queued input, Dino and family in place; new page reloads offline');

    assert.deepEqual(issues, []);
    // Static catalog URLs are expected. Private fields, seeds, round data and request bodies are absent.
    for (const { path, method, query, headers } of requests) {
      assert.equal(method, 'GET');
      assert.equal(query, '');
      assert.doesNotMatch(path, /constellationsV2|star-seed|star_card|[a-f0-9]{32}/i);
      assert.equal(headers['content-length'], undefined);
      assert.doesNotMatch(JSON.stringify(headers), /constellationsV2|star-seed|star_card|pending|[a-f0-9]{32}/i);
    }
    note(`PASS no star save data in ${requests.length} loopback requests, no external requests or page errors`);
  } finally {
    await browser.close();
    await writeFile(new URL(`${sitesOnly ? 'star-credits-sites' : 'star-cards-36'}-${engine}.txt`, evidence), log.join('\n') + '\n');
  }

  async function sitesCredits() {
    sites = 'canonical';
    for (const seed of [ordinarySeed, noCardSeed]) {
      const context = await browser.newContext({ hasTouch: true });
      const page = await context.newPage();
      const initial = await page.goto(origin + canonicalCreditsPath);
      assert.equal(initial.status(), 200);
      assert.deepEqual(await page.evaluate(async key => [localStorage.getItem(key),
        (await caches.keys()).length, (await navigator.serviceWorker.getRegistrations()).length], FAMILY_SAVE_KEY), [null, 0, 0]);
      await page.addInitScript(seed => {
        const random = crypto.getRandomValues.bind(crypto);
        crypto.getRandomValues = array => array instanceof Uint8Array && array.length === 16
          ? (array.set(seed.match(/../g).map(hex => Number.parseInt(hex, 16))), array) : random(array);
        navigator.serviceWorker.addEventListener('message', event => {
          if (event.source === navigator.serviceWorker.controller && event.data === 'public-offline-ready') window.offlineReady = true;
        });
      }, seed);
      await page.goto(origin + '/index.html#sudoku');
      await cacheReady(page, cacheName);
      assert.equal(await page.evaluate(() => window.offlineReady), true);
      const cacheEntries = await page.evaluate(async name => {
        const cache = await caches.open(name);
        return (await cache.keys()).map(request => new URL(request.url).pathname);
      }, cacheName);
      assert.equal(cacheEntries.length, 154);
      assert.ok(cacheEntries.includes(creditsPath));
      assert.ok(!cacheEntries.includes(canonicalCreditsPath));
      const path = { cacheName, creditsPath };
      assert.deepEqual(await page.evaluate(async ({ cacheName, creditsPath }) => {
        const item = await (await caches.open(cacheName)).match(creditsPath);
        return [item.status, item.headers.get('content-type'), item.redirected];
      }, path), [200, 'text/html', false]);
      await ready(page);
      const board = await solve(page);
      const card = starResultFor(seed, board.id);
      await hasResult(page, 'constellationsV2', board.id);
      const first = await saved(page);
      assert.equal(first.score, 10);
      assert.deepEqual(first.completed, [board.id]);
      assert.deepEqual(Object.keys(first.constellationsV2.draws), [board.id]);
      assert.equal(first.constellationsV2.draws[board.id].id, card);
      assert.equal(first.constellationsV2.pending, undefined);
      await page.waitForFunction(() => !document.querySelector('#status').textContent.includes('卡片抽取待结算'));
      if (card) await face(page, 'front');
      else assert.equal(await page.locator('#star-card-dialog').evaluate(node => node.open), false);
      await page.reload();
      await ready(page);
      await page.locator('#choose-lobby').click();
      await page.locator('#lobby a[href="#sudoku"]').click();
      await page.locator('#board:visible').waitFor();
      const replay = await saved(page);
      assert.equal(replay.score, first.score);
      assert.deepEqual(replay.completed, first.completed);
      assert.deepEqual(replay.constellationsV2, first.constellationsV2);
      assert.equal(await page.locator('#star-card-dialog').evaluate(node => node.open), false);

      if (card) {
        await page.locator('#star-album-open').click();
        assert.equal(await page.getByText('卡片抽取待结算，关闭旧游戏页面后再回来看看。').count(), 0);
        const albumLink = page.locator('#star-album').getByRole('link', { name: '来源与许可' });
        await page.evaluate(async ({ cacheName, creditsPath }) => {
          const cache = await caches.open(cacheName);
          window.fixtureCredits = await cache.match(creditsPath);
          await cache.delete(creditsPath);
        }, path);
        const beforeRequests = requests.length;
        await checkCreditsLink(page, albumLink);
        assert.ok(requests.slice(beforeRequests).some(row => row.path === canonicalCreditsPath));
        // Restore the validated install copy, then prove both offline entry links work.
        await page.evaluate(async ({ cacheName, creditsPath }) => {
          await (await caches.open(cacheName)).put(creditsPath, window.fixtureCredits);
        }, path);
        await context.setOffline(true);
        await checkCreditsLink(page, albumLink);
        await page.locator(`[data-card-id="${card}"]`).click();
        await page.locator('#star-card-dialog').getByText('逐卡来源', { exact: true }).click();
        await checkCreditsLink(page, page.locator('#star-card-dialog').getByRole('link', { name: '来源与许可' }));
        note('PASS Sites credits online cache-miss follows the canonical route; offline album and card-back links return HTML');
      }
      await context.close();
      note(`PASS Sites fresh install reports ready with ${cacheEntries.length} cache entries and settles ${card ?? 'no card'} once across reload and re-entry`);
    }

    const uncontrolled = await browser.newContext({ serviceWorkers: 'block' });
    const online = await uncontrolled.newPage();
    await online.goto(origin + '/#sudoku');
    await ready(online);
    await online.locator('#star-album-open').click();
    await checkCreditsLink(online, online.locator('#star-album').getByRole('link', { name: '来源与许可' }), canonicalCreditsPath);
    await uncontrolled.close();
    note('PASS Sites uncontrolled online credits link lands at the canonical URL');

    for (const mode of ['library-redirect', 'wrong-credits']) {
      sites = mode;
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.addInitScript(() => {
        const register = navigator.serviceWorker.register.bind(navigator.serviceWorker);
        navigator.serviceWorker.register = async (...args) => {
          const registration = await register(...args);
          const observe = () => {
            const worker = registration.installing;
            if (!worker) return;
            const update = () => { window.installState = worker.state; };
            worker.addEventListener('statechange', update);
            update();
          };
          registration.addEventListener('updatefound', observe);
          observe();
          return registration;
        };
      });
      await page.goto(origin + '/');
      await page.waitForFunction(() => window.installState === 'redundant');
      assert.deepEqual(await page.evaluate(async () => [await caches.keys(), navigator.serviceWorker.controller]), [[], null]);
      await context.close();
      note(`PASS Sites negative ${mode} rejects install and removes the incomplete cache`);
    }
    sites = null;
  }

  async function checkCreditsLink(page, link, destination = creditsPath) {
    assert.equal(await link.getAttribute('href'), './media/constellations/credits.html');
    const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()]);
    await popup.waitForURL(origin + destination);
    await popup.getByRole('heading', { name: '星座图鉴 · 来源与许可' }).waitFor();
    assert.equal(await popup.evaluate(() => document.contentType), 'text/html');
    await popup.close();
  }

  async function open(save, options = {}) {
    const { width = 820, height = 1180, serviceWorkers = 'allow' } = options;
    const context = await browser.newContext({
      viewport: { width, height }, screen: { width, height },
      isMobile: true, hasTouch: true, reducedMotion: 'reduce', serviceWorkers,
    });
    context.setDefaultTimeout(10000);
    context.on('request', req => {
      if (!req.url().startsWith(origin + '/') || req.method() !== 'GET' || req.postData()) {
        issues.push(`Unexpected request ${req.method()} ${req.url()}`);
      }
    });
    await context.addInitScript(({ key, save }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, save);
    }, { key: FAMILY_SAVE_KEY, save });
    return context;
  }

  async function tab(context, { skipWorker = false, ...options } = {}) {
    const page = await context.newPage();
    page.on('pageerror', error => issues.push(error.message));
    if (skipWorker) await page.addInitScript(() => {
      navigator.serviceWorker.register = () => Promise.reject(new Error('synthetic old tab skips registration'));
    });
    await page.goto(origin + '/#sudoku', options);
    await page.locator('#board[data-puzzle-id]:visible').waitFor();
    return page;
  }

  function shot(page, name) {
    return page.screenshot({ path: new URL(`${engine}-${name}.png`, evidence).pathname });
  }
}

function selectSeed(predicate) {
  for (let i = 0; i < 100000; i++) {
    const seed = i.toString(16).padStart(32, '0');
    if (predicate(seed)) return seed;
  }
  throw new Error('Cannot find a synthetic seed for this fixture');
}

function fixture(seed, { historical = false, legacyPending = false, nearWin = false } = {}) {
  const game = readFamily(null, true);
  game.constellations = { seed };
  game.protection.settings.sudoku = { dailyLimit: 20, paused: false };
  game.dino.album = applyDraw(game.dino.album, 'existing-synthetic-dino', 2, [0, 0]).album;
  if (historical) {
    const now = Date.now();
    setGift(game.rewards, null, '贴纸本', 60);
    recordCompletion(game.rewards, 'legacy-points', 900, now, 'sudoku');
    const offer = redemptionOffer(monthlyProgress(game.rewards, now), game.rewards.gifts[0]);
    assert.equal(redeemGift(game.rewards, offer, now, 'redeem:synthetic'), null);
    game.constellations.counts = Object.fromEntries(STAR_CARD_IDS.slice(0, 12).map((id, i) => [id, i + 1]));
    const prior = newRound('warmup', 10);
    finish(prior);
    const draw = { id: STAR_CARD_IDS[0], first: true, count: 1 };
    game.constellations.draws = { [prior.id]: draw };
    game.constellations.last = { ...draw, roundId: prior.id };
    if (legacyPending) {
      const pending = newRound('warmup', 11);
      finish(pending);
      game.constellations.pending = [pending.id];
    }
    game.rounds.warmup = null;
  }
  const round = ensureRound(game, 'warmup');
  if (nearWin) {
    const { solution, clues } = puzzleForRound('warmup', round);
    const last = clues.lastIndexOf(0);
    round.values = solution.map((digit, index) => index === last ? 0 : digit);
  }
  return serializeFamily(game);

  function finish(round) {
    game.rounds.warmup = round;
    const { solution } = puzzleForRound('warmup', round);
    round.values = solution.slice();
    assert.equal(awardCompletion(game, 'warmup', solution), true);
  }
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

async function enter(page, index, digit) {
  await page.locator(`#board [data-index="${index}"]`).tap();
  await page.locator('#keypad button').getByText(String(digit), { exact: true }).tap();
  await page.waitForFunction(({ key, index, digit }) => {
    const { level, rounds } = JSON.parse(localStorage.getItem(key));
    return rounds[level].values[index] === digit;
  }, { key: FAMILY_SAVE_KEY, index, digit });
}

async function solve(page) {
  const board = await puzzle(page);
  for (const [index, digit] of board.entries) await enter(page, index, digit);
  await page.locator('#status').getByText(/过关啦！获得/).waitFor();
  return board;
}

async function next(page, id) {
  await page.locator('#new').tap();
  await page.locator(`#board[data-puzzle-id="${id}"]`).waitFor();
}

async function hasResult(page, field, id) {
  await page.waitForFunction(({ key, field, id }) => JSON.parse(localStorage.getItem(key))[field]?.draws?.[id],
    { key: FAMILY_SAVE_KEY, field, id });
}

async function face(page, side) {
  await page.locator(`#star-card-dialog[open][data-face="${side}"]`).waitFor();
  assert.equal(await page.locator('.star-face').innerText(), side === 'front' ? '正面' : '背面');
}

async function fits(page, selector) {
  const dimensions = await page.locator(selector).evaluate(node => {
    const { left, right, top, bottom } = node.getBoundingClientRect();
    return { left, right, top, bottom, horizontal: node.scrollWidth - node.clientWidth,
      viewport: [innerWidth, innerHeight], document: document.documentElement.scrollWidth };
  });
  assert.ok(dimensions.left >= 0 && dimensions.top >= 0 && dimensions.horizontal <= 1 &&
    dimensions.right <= dimensions.viewport[0] && dimensions.bottom <= dimensions.viewport[1] &&
    dimensions.document <= dimensions.viewport[0], JSON.stringify(dimensions));
}

async function cacheReady(page, name, replaced = null) {
  await page.evaluate(async ({ name, replaced }) => {
    const end = Date.now() + 12000;
    do {
      const names = await caches.keys();
      if (navigator.serviceWorker.controller && names.includes(name) &&
          (!replaced || !names.includes(replaced)) &&
          document.getElementById('public-offline-status').textContent.includes('已就绪')) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < end);
    throw new Error(`Cache activation did not settle: ${(await caches.keys()).join(', ')}`);
  }, { name, replaced });
}
