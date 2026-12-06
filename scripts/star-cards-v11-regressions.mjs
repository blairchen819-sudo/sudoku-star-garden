// Regressions from the independent review of 7785c53: a slow album module must not hold the board,
// a failed family save must not show a card, and cross-tab syncs must not drop album focus.
// From the re-audit of 2094207: a tab that loses the race to settle an owed card still reads the card back,
// and a failed storage read during that settlement stays handled.
// Synthetic saves only. STAR_DIST serves another dist (for example an older commit) to confirm the failures.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { FAMILY_SAVE_KEY, readFamily, serializeFamily } from '../dist/family.js';
import { newStarAlbum, STAR_CARD_IDS } from '../dist/star-album.js';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dist = new URL(process.env.STAR_DIST || '../dist/', import.meta.url);
const evidence = new URL('../output/evidence/star-cards-v11/', import.meta.url);
await mkdir(evidence, { recursive: true });
const only = process.env.STAR_REGRESSION?.split(',');

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg' };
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
const browser = await webkit.launch({ headless: true });

async function open(save = null) {
  const context = await browser.newContext({
    viewport: { width: 834, height: 1194 }, isMobile: true, hasTouch: true, locale: 'zh-CN',
    reducedMotion: 'reduce', serviceWorkers: 'block',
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
  assert.deepEqual((await save(page)).constellations, { pending: [board.id] });
  return { context, page, board };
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
    assert.deepEqual(state.constellations, { pending: [board.id] });
    assert.equal(await dialogOpen(page), false);
    note('PASS settlement before the album loads · award and pending marker stored together · no card shown yet');

    await page.reload({ waitUntil: 'commit' });
    await page.waitForFunction(() => document.getElementById('board').dataset.puzzleId);
    await page.locator('#status').getByText(/过关啦！获得/).waitFor();
    assert.deepEqual((await save(page)).constellations, { pending: [board.id] });
    releaseAlbum();
    await page.waitForFunction(() => document.getElementById('star-card-dialog')?.open);
    assert.match(await page.locator('#star-card-body').innerText(), /新发现/);
    await page.locator('#status').getByText(/发现了星座卡/).waitFor();
    state = await save(page);
    assert.deepEqual(Object.keys(state.constellations.draws), [board.id]);
    assert.equal(state.constellations.pending, undefined);
    assert.equal(Object.values(state.constellations.counts).reduce((sum, count) => sum + count, 0), 1);
    await page.locator('#star-card-close').tap();
    await page.reload();
    await page.locator('#status').getByText(/发现了星座卡/).waitFor();
    assert.equal(await dialogOpen(page), false);
    assert.deepEqual((await save(page)).constellations, state.constellations);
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
    await page.waitForFunction(({ key, id }) => JSON.parse(localStorage.getItem(key)).constellations?.draws?.[id],
      { key: FAMILY_SAVE_KEY, id: board.id });
    const synced = await Promise.all([page, peer].map(tab => tab.locator('#status').getByText(/发现了星座卡/)
      .waitFor({ timeout: 3000 }).then(() => true, () => false)));
    const state = await save(page);
    const statuses = await Promise.all([page, peer].map(tab => tab.locator('#status').innerText()));
    const dialogs = await Promise.all([page, peer].map(dialogOpen));
    note(JSON.stringify({ statuses, dialogs, draws: state.constellations.draws }));
    assert.equal(Object.values(state.constellations.counts).reduce((sum, count) => sum + count, 0), 1);
    assert.equal(state.constellations.pending, undefined);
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
    assert.deepEqual((await page.evaluate(() => window.storedSave())).constellations, { pending: [board.id] });
    assert.equal(await dialogOpen(page), false);
    assert.equal(await page.locator('#save-warning').isVisible(), true);
    note('PASS storage read fails during settlement · no unhandled error · marker kept · v11 save warning shown');

    await page.evaluate(() => window.restoreGetItem());
    await page.locator('#new').tap();
    await page.waitForFunction(id => document.getElementById('board').dataset.puzzleId !== id, board.id);
    await page.waitForFunction(({ key, id }) => JSON.parse(localStorage.getItem(key)).constellations?.draws?.[id],
      { key: FAMILY_SAVE_KEY, id: board.id });
    const later = await save(page);
    assert.equal(later.constellations.pending, undefined);
    assert.equal(Object.keys(later.constellations.draws).length, 1);
    note('PASS reads recover · the next save settles the kept marker once');
    await context.close();
  },

  async boardTools() {
    const { context, page, board } = await pendingRound();
    const stored = () => page.evaluate(key => {
      const state = JSON.parse(localStorage.getItem(key));
      return { values: state.rounds[state.level].values, constellations: state.constellations };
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
    assert.deepEqual(state.constellations, { pending: [board.id] });
    assert.equal(await dialogOpen(page), false);
    note('PASS new board, clear hand entries and undo while a card is owed · no draw · marker kept');

    releaseAlbum();
    await page.waitForFunction(({ key, id }) => JSON.parse(localStorage.getItem(key)).constellations?.draws?.[id],
      { key: FAMILY_SAVE_KEY, id: board.id });
    await useTools();
    state = await stored();
    assert.deepEqual(Object.keys(state.constellations.draws), [board.id]);
    assert.equal(state.constellations.pending, undefined);
    assert.equal(Object.values(state.constellations.counts).reduce((sum, count) => sum + count, 0), 1);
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
    const result = { draws: Object.keys((await save(page)).constellations?.draws ?? {}).length,
      dialogOpen: await dialogOpen(page), warning: await page.locator('#save-warning').isVisible() };
    note(JSON.stringify(result));
    assert.deepEqual(result, { draws: 0, dialogOpen: false, warning: true }, 'a failed write must not show a card');
    assert.deepEqual(await save(page), before);
    note('PASS failed award save · no card shown · album rolled back · v11 save warning shown');

    await page.evaluate(() => window.restoreSetItem());
    await page.locator('#new').tap();
    await page.waitForFunction(id => document.getElementById('board').dataset.puzzleId !== id, board.id);
    await page.waitForFunction(({ key, id }) => JSON.parse(localStorage.getItem(key)).constellations?.draws?.[id], { key: FAMILY_SAVE_KEY, id: board.id });
    const later = await save(page);
    assert.ok(later.completed.includes(board.id));
    assert.equal(later.constellations.pending, undefined);
    assert.equal(Object.keys(later.constellations.draws).length, 1);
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
    assert.equal(reloaded.constellations, undefined);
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
    await page.locator('#star-album-progress').getByText('已收集 2 / 12').waitFor();
    assert.equal(await page.locator('#star-album-grid .star-tile').nth(1).getAttribute('data-state'), 'owned');
    assert.equal(await focusedCard(), STAR_CARD_IDS[0], 'album change keeps album focus');
    note('PASS peer album change · grid updates in place · focus stays on the same card');

    await tile.tap();
    await page.waitForFunction(() => document.getElementById('star-card-dialog')?.open);
    await peerWrite(STAR_CARD_IDS[5]);
    await page.locator('#star-album-progress').getByText('已收集 3 / 12').waitFor();
    assert.equal(await dialogOpen(page), true);
    assert.equal(await focusedCard(), 'star-card-close');
    await page.locator('#star-card-close').tap();
    await page.waitForFunction(() => !document.getElementById('star-card-dialog').open);
    assert.equal(await tile.evaluate(node => node.marker === true && node === document.activeElement), true);
    note('PASS peer album change while a card is open · detail stays open · closing returns to the same tile');
    await context.close();
  },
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
      note(`FAIL ${name}: ${error.message.split('\n')[0]}`);
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
  note(results.join('\n'));
  await writeFile(new URL(`star-cards-v11-regressions${process.env.STAR_DIST ? '-' + process.env.STAR_LABEL : ''}.txt`, evidence), log.join('\n') + '\n');
}
assert.ok(results.every(line => line.endsWith('PASS')), results.join('; '));
