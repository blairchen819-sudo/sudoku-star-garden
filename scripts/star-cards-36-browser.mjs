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
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp',
  mp3: 'audio/mpeg', txt: 'text/plain' };
const requests = [];
const issues = [];
let version = 'current';
let held = null;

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
      await no.locator('#lobby a[href="#egg-delivery"]').click();
      await no.locator('#new-game-mode').selectOption(mode);
      await no.locator('#new-game-options button[type=submit]').click();
      const route = await no.locator('.edu-egg-card').innerText();
      assert.match(route, /路线卡：向/);
      for (const direction of route.split('：')[1].split(' · ')) {
        await no.getByRole('button', { name: new RegExp(direction + '$') }).click();
      }
      await no.getByText(mode === 'observation' ? '恐龙蛋送到了！' : /本局完成，获得 \d+ 分。/).waitFor();
      assert.equal((await saved(no)).constellationsV2, undefined);
      if (mode === 'observation') assert.equal((await saved(no)).score, before.score);
      await no.locator('#choose-lobby').click();
    }
    await negative.close();
    note('PASS C6 no award for incomplete, full wrong board, exit, or completed observation and other practice games');

    // A real v18 tab holds the baseline modules in memory on the same origin and save.
    version = 'v18';
    const cross = await open(fixture(multiSeed, { historical: true, legacyPending: true }));
    const old = await tab(cross);
    await ready(old);
    const pendingId = newRound('warmup', 11).id;
    const legacyExpected = legacy.starCardFor(multiSeed, pendingId);
    await hasResult(old, 'constellations', pendingId);
    assert.equal((await saved(old)).constellations.draws[pendingId].id, legacyExpected);
    assert.equal((await saved(old)).constellations.pending, undefined);
    const historical = await saved(old);
    version = 'current';
    held = Promise.withResolvers();
    const newer = await tab(cross, { waitUntil: 'commit' });
    assert.equal((await solve(newer)).id, ids[0]);
    const owed = await saved(newer);
    assert.deepEqual(owed.constellationsV2, { pending: [ids[0]] });
    await old.locator('#status').getByText(/过关啦！获得/).waitFor();
    await old.getByRole('button', { name: '6×6', exact: true }).tap();
    await old.waitForFunction(key => JSON.parse(localStorage.getItem(key)).level === 'easy6', FAMILY_SAVE_KEY);
    await old.getByRole('button', { name: '热身', exact: true }).tap();
    await old.waitForFunction(key => JSON.parse(localStorage.getItem(key)).level === 'warmup', FAMILY_SAVE_KEY);
    assert.deepEqual((await saved(old)).constellationsV2, owed.constellationsV2);
    assert.equal((await saved(old)).constellations.draws[ids[0]], undefined);
    held.resolve();
    held = null;
    await ready(newer);
    await hasResult(newer, 'constellationsV2', ids[0]);
    const noCard = await saved(newer);
    assert.deepEqual(noCard.constellationsV2.draws[ids[0]], { id: null });
    assert.equal(noCard.constellations.draws[ids[0]], undefined);
    assert.doesNotMatch(await newer.locator('#status').innerText(), /星座/);
    assert.equal(await newer.locator('#star-card-dialog').evaluate(node => node.open), false);
    assert.equal(noCard.score, historical.score + noCard.rounds.warmup.award);

    const weightedId = starResultFor(multiSeed, ids[1]);
    for (const [index, roundId] of ids.slice(1, 3).entries()) {
      await next(newer, roundId);
      assert.equal((await solve(newer)).id, roundId);
      await face(newer, 'front');
      await newer.locator('#star-card-close').tap();
      assert.deepEqual((await saved(newer)).constellationsV2.draws[roundId],
        { id: weightedId, first: index === 0, count: index + 1 });
    }
    const weightedState = await saved(newer);
    await newer.reload();
    await ready(newer);
    assert.equal(await newer.locator('#star-card-dialog').evaluate(node => node.open), false);
    assert.deepEqual((await saved(newer)).constellationsV2, weightedState.constellationsV2);
    await newer.locator('#choose-lobby').click();
    await newer.locator('#lobby a[href="#sudoku"]').click();
    assert.equal(await newer.locator('#keypad button:enabled').count(), 0);
    assert.deepEqual((await saved(newer)).constellationsV2, weightedState.constellationsV2);

    const legacyTab = old;
    assert.equal(await legacyTab.locator('#keypad button:enabled').count(), 0);
    assert.equal((await saved(legacyTab)).score, weightedState.score);
    await next(legacyTab, ids[3]);
    await solve(legacyTab);
    const legacyWrite = await saved(legacyTab);
    assert.equal(legacyWrite.constellations.draws[ids[3]].id, legacy.starCardFor(multiSeed, ids[3]));
    assert.deepEqual(legacyWrite.constellationsV2, weightedState.constellationsV2);
    assert.deepEqual(legacyWrite.dino, historical.dino);
    assert.deepEqual(legacyWrite.parent, historical.parent);
    assert.deepEqual(legacyWrite.protection.settings, historical.protection.settings);
    const redemptions = game => Object.values(game.rewards.months).flatMap(month => month.redemptions);
    assert.equal(redemptions(historical).length, 1);
    assert.deepEqual(redemptions(legacyWrite), redemptions(historical));
    assert.equal(legacyWrite.score, historical.score + 4 * legacyWrite.rounds.warmup.award);
    for (const id of ids.slice(0, 3)) assert.equal(legacyWrite.constellations.draws[id], undefined);
    version = 'mixed';
    const mixed = await tab(cross);
    await ready(mixed);
    await next(mixed, ids[4]);
    await solve(mixed);
    await mixed.locator('#star-card-dialog[open]').waitFor();
    const mixedWrite = await saved(mixed);
    assert.equal(mixedWrite.constellations.draws[ids[4]].id, legacy.starCardFor(multiSeed, ids[4]));
    assert.deepEqual(mixedWrite.constellationsV2, weightedState.constellationsV2);
    assert.equal(mixedWrite.score, historical.score + 5 * mixedWrite.rounds.warmup.award);
    await cross.close();
    note('PASS C6/C7 old pending matches v18, delayed no-card, new rare card and duplicate, reopen, old/mixed writes preserve the weighted ledger and Dino');

    version = 'v18';
    const race = await open(fixture(noCardSeed, { nearWin: true }));
    const racerOld = await tab(race);
    await ready(racerOld);
    version = 'current';
    const racerNew = await tab(race);
    await ready(racerNew);
    const [[raceCell, raceDigit]] = (await puzzle(racerNew)).entries;
    await Promise.all([racerOld, racerNew].map(page => page.locator(`#board [data-index="${raceCell}"]`).tap()));
    await Promise.all([racerOld, racerNew].map(page => page.locator('#keypad button')
      .getByText(String(raceDigit), { exact: true }).evaluate(button => button.click())));
    await Promise.all([racerOld, racerNew].map(page => page.locator('#status').getByText(/过关啦！获得/).waitFor()));
    await racerNew.waitForFunction(({ key, id }) => {
      const game = JSON.parse(localStorage.getItem(key));
      return game.constellations?.draws?.[id] || game.constellationsV2?.draws?.[id];
    }, { key: FAMILY_SAVE_KEY, id: ids[0] });
    const raceState = await saved(racerNew);
    assert.equal(raceState.completed.filter(id => id === ids[0]).length, 1);
    assert.equal(raceState.score, raceState.rounds.warmup.award);
    const oldDraw = raceState.constellations?.draws?.[ids[0]];
    const newDraw = raceState.constellationsV2?.draws?.[ids[0]];
    assert.equal(Number(Boolean(oldDraw)) + Number(Boolean(newDraw)), 1);
    if (newDraw) assert.deepEqual(newDraw, { id: null });
    else assert.equal(oldDraw.id, legacy.starCardFor(noCardSeed, ids[0]));
    await race.close();
    note('PASS concurrent final digit in v18 and v10 yields one award and one round result');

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

    const alreadyCurrent = await open(fixture(ordinarySeed), { serviceWorkers: 'allow' });
    await alreadyCurrent.addInitScript(() => {
      sessionStorage.setItem('document-loads', Number(sessionStorage.getItem('document-loads')) + 1);
    });
    const firstInstall = await tab(alreadyCurrent);
    await ready(firstInstall);
    const newName = `star-garden-offline-v10-star-ledger:${origin}/`;
    await cacheReady(firstInstall, newName);
    assert.equal(await firstInstall.evaluate(() => sessionStorage.getItem('document-loads')), '1');
    await alreadyCurrent.close();

    version = 'v18';
    const offline = await open(fixture(ordinarySeed), { serviceWorkers: 'allow' });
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

    const { entries } = await puzzle(cachedOld);
    await enter(cachedOld, ...entries[0]);
    const [markIndex, markDigit] = entries[1];
    await cachedOld.locator('#notes').tap();
    await cachedOld.locator(`#board [data-index="${markIndex}"]`).tap();
    await cachedOld.locator('#keypad button').getByText(String(markDigit), { exact: true }).tap();
    await cachedOld.waitForFunction(({ key, index }) => JSON.parse(localStorage.getItem(key)).rounds.warmup.marks[index],
      { key: FAMILY_SAVE_KEY, index: markIndex });
    const beforeReload = await saved(cachedOld);
    assert.equal(beforeReload.rounds.warmup.award, 0);
    version = 'current';
    const reloaded = cachedOld.waitForEvent('framenavigated', frame => frame === cachedOld.mainFrame());
    await cachedOld.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration.update();
    });
    await reloaded;
    await cachedOld.waitForFunction(() => Number(sessionStorage.getItem('document-loads')) >= 2);
    await ready(cachedOld);
    await cacheReady(cachedOld, newName, oldName);
    assert.equal(await cachedOld.evaluate(() => sessionStorage.getItem('document-loads')), '2');
    assert.equal(new URL(cachedOld.url()).search, '');
    assert.equal(new URL(cachedOld.url()).hash, '#sudoku');
    assert.equal(await play.evaluate(() => sessionStorage.getItem('document-loads')), '1');
    assert.match(await play.evaluate(() => navigator.serviceWorker.controller.scriptURL), /\/play\/scope-fixture-sw\.js$/);
    const afterReload = await saved(cachedOld);
    assert.deepEqual(afterReload.rounds.warmup, beforeReload.rounds.warmup);
    assert.deepEqual(afterReload.completed, beforeReload.completed);
    assert.equal(afterReload.score, beforeReload.score);
    assert.equal(afterReload.constellationsV2, undefined);
    await cachedOld.locator('#star-album-open').tap();
    assert.match(await cachedOld.locator('#star-album-progress').innerText(), /\/ 36/);
    await cachedOld.locator('#star-album-close').tap();

    const cache = await cachedOld.evaluate(async name => ({
      names: await caches.keys(), paths: (await (await caches.open(name)).keys()).map(req => new URL(req.url).pathname),
    }), newName);
    assert.ok(cache.names.includes(sibling));
    assert.ok(!cache.names.includes(oldName));
    assert.deepEqual(cache.paths.filter(path => path.includes('constellations/') || /\/star-/.test(path)).sort(),
      PUBLIC_STAR_ASSETS.map(asset => '/' + asset).sort());
    await offline.setOffline(true);
    await cachedOld.reload();
    await ready(cachedOld);
    const round = await solve(cachedOld);
    await hasResult(cachedOld, 'constellationsV2', round.id);
    const stored = await saved(cachedOld);
    assert.equal(stored.constellationsV2.draws[round.id].id, starResultFor(ordinarySeed, round.id));
    assert.equal(stored.score, beforeReload.score + stored.rounds.warmup.award);
    assert.equal(stored.constellations.draws?.[round.id], undefined);
    await offline.close();
    note('PASS C7 v18 → v10 worker reloads public v18 once, keeps marks and progress, skips current and family pages, supports offline settlement');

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
    await writeFile(new URL(`star-cards-36-${engine}.txt`, evidence), log.join('\n') + '\n');
  }

  async function open(save, options = {}) {
    const { width = 820, height = 1180, serviceWorkers = 'block' } = options;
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

  async function tab(context, options) {
    const page = await context.newPage();
    page.on('pageerror', error => issues.push(error.message));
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
