import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { FAMILY_SAVE_KEY } from '../dist/family.js';
import { STAR_CARD_TOTAL, STAR_COLLECTION_ID, STAR_CARD_IDS } from '../dist/star-album.js';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = process.env.SUDOKU_URL || 'http://127.0.0.1:8765/';
const evidence = new URL('../output/playwright/', import.meta.url);
await mkdir(evidence, { recursive: true });

const browser = await webkit.launch({ headless: true });
const log = [];
const note = line => log.push(line);
const capturing = new WeakSet();

async function screenshot(page, options) {
  capturing.add(page);
  try { await page.screenshot(options); }
  finally { capturing.delete(page); }
}

async function open(width, height) {
  const context = await browser.newContext({
    viewport: { width, height }, screen: { width, height },
    isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'zh-CN',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.on('console', message => {
    if (message.type() !== 'error') return;
    if (capturing.has(page) && message.text().startsWith('Refused to apply a stylesheet because its hash,')) return;
    log.push(`console: ${message.text()}`);
  });
  // v11 opens on the game lobby; the album control lives on the sudoku route.
  await page.goto(url + '#sudoku');
  await page.locator('#board[data-puzzle-id]').waitFor({ state: 'attached' });
  await page.locator('#star-album-open:visible').waitFor();
  return { context, page };
}

async function settleCurrentBoard(page, roll = 0) {
  return page.evaluate(async ({ key, roll }) => {
    const { puzzleForRound, awardCompletion } = await import('./progress.js');
    const { settleStarDraw } = await import('./star-album.js');
    const { loadLibrary, loadSavedPuzzle } = await import('./library.js');
    const game = JSON.parse(localStorage.getItem(key));
    const level = game.level;
    const round = game.rounds[level];
    await loadLibrary(level);
    await loadSavedPuzzle(level, round.id);
    const puzzle = puzzleForRound(level, round);
    if (!puzzle?.solution) throw new Error(`missing solution for ${round.id}`);
    round.values = [...puzzle.solution];
    const won = awardCompletion(game, level, puzzle.solution);
    if (!won) throw new Error('awardCompletion failed');
    const draw = settleStarDraw(game, round.id, [roll]);
    localStorage.setItem(key, JSON.stringify(game));
    return {
      won,
      draw,
      roundId: round.id,
      score: game.score,
      collectionId: game.constellations.collectionId,
      counts: game.constellations.counts,
    };
  }, { key: FAMILY_SAVE_KEY, roll });
}

try {
  const portrait = await open(834, 1194);

  await portrait.page.locator('#star-album-open').tap();
  await portrait.page.waitForFunction(() => document.getElementById('star-album')?.open);
  const locked = await portrait.page.evaluate(() => {
    const tiles = [...document.querySelectorAll('#star-album-grid .star-tile')];
    return {
      total: tiles.length,
      locked: tiles.filter(tile => tile.dataset.state === 'locked').length,
      progress: document.getElementById('star-album-progress')?.textContent || '',
    };
  });
  assert.equal(locked.total, STAR_CARD_TOTAL);
  assert.equal(locked.locked, STAR_CARD_TOTAL);
  assert.match(locked.progress, /0\s*\/\s*12/);
  note(`locked album ${locked.progress}`);
  await screenshot(portrait.page, {
    path: new URL('star-cards-album-locked.png', evidence).pathname, fullPage: true,
  });
  await portrait.page.locator('#star-album-grid .star-tile').first().tap();
  await portrait.page.waitForFunction(() => document.getElementById('star-card-dialog')?.open);
  assert.match(await portrait.page.locator('#star-card-body').innerText(), /未解锁|解完一题/);
  await screenshot(portrait.page, {
    path: new URL('star-cards-detail-locked.png', evidence).pathname,
  });
  await portrait.page.locator('#star-card-close').tap();
  await portrait.page.locator('#star-album-close').tap();

  const first = await settleCurrentBoard(portrait.page, 0);
  assert.equal(first.won, true);
  assert.equal(first.collectionId, STAR_COLLECTION_ID);
  assert.equal(first.draw.id, STAR_CARD_IDS[0]);
  assert.equal(first.draw.first, true);
  note(`draw ${first.draw.id} first=${first.draw.first} score=${first.score}`);
  await portrait.page.reload();
  await portrait.page.locator('#board[data-puzzle-id]').waitFor({ state: 'attached' });
  await portrait.page.locator('#star-album-open:visible').waitFor();

  await portrait.page.locator('#star-album-open').tap();
  await portrait.page.waitForFunction(() => document.getElementById('star-album')?.open);
  const owned = await portrait.page.evaluate(() => {
    const tiles = [...document.querySelectorAll('#star-album-grid .star-tile')];
    return {
      owned: tiles.filter(tile => tile.dataset.state === 'owned').length,
      progress: document.getElementById('star-album-progress')?.textContent || '',
    };
  });
  assert.equal(owned.owned, 1);
  assert.match(owned.progress, /1\s*\/\s*12/);
  note(`owned ${owned.progress}`);
  await screenshot(portrait.page, {
    path: new URL('star-cards-album-owned.png', evidence).pathname, fullPage: true,
  });
  await portrait.page.locator('#star-album-grid .star-tile[data-state="owned"]').first().tap();
  await portrait.page.waitForFunction(() => document.getElementById('star-card-dialog')?.open);
  const ownedText = await portrait.page.locator('#star-card-body').innerText();
  assert.match(ownedText, /认星星/);
  assert.match(ownedText, /Orion|belt|猎户/);
  await screenshot(portrait.page, {
    path: new URL('star-cards-detail-owned.png', evidence).pathname,
  });
  // Zoom toggle on the picture.
  await portrait.page.locator('#star-card-body .star-picture').tap();
  const zoomed = await portrait.page.locator('#star-card-body .star-picture.star-picture-zoom').count();
  assert.equal(zoomed, 1);
  note('image zoom ok');
  await portrait.page.locator('#star-card-close').tap();
  await portrait.page.locator('#star-album-close').tap();

  // Duplicate: new round id, same roll index.
  const duplicate = await portrait.page.evaluate(async ({ key, cardIndex }) => {
    const { settleStarDraw } = await import('./star-album.js');
    const game = JSON.parse(localStorage.getItem(key));
    const draw = settleStarDraw(game, `synthetic-dup:${Date.now()}`, [cardIndex]);
    localStorage.setItem(key, JSON.stringify(game));
    return draw;
  }, { key: FAMILY_SAVE_KEY, cardIndex: 0 });
  assert.equal(duplicate.id, first.draw.id);
  assert.equal(duplicate.first, false);
  assert.equal(duplicate.count, 2);
  note(`duplicate count=${duplicate.count}`);
  await portrait.page.reload();
  await portrait.page.locator('#board[data-puzzle-id]').waitFor({ state: 'attached' });
  await portrait.page.locator('#star-album-open:visible').waitFor();
  await portrait.page.locator('#star-album-open').tap();
  await portrait.page.waitForFunction(() => document.getElementById('star-album')?.open);
  await portrait.page.locator('#star-album-grid .star-tile[data-state="owned"]').first().tap();
  await portrait.page.waitForFunction(() => document.getElementById('star-card-dialog')?.open);
  assert.match(await portrait.page.locator('#star-card-body').innerText(), /2 张/);
  await screenshot(portrait.page, {
    path: new URL('star-cards-detail-duplicate.png', evidence).pathname,
  });
  await portrait.page.locator('#star-card-close').tap();
  await portrait.page.locator('#star-album-close').tap();

  // Idempotent replay of the original round id.
  const replay = await portrait.page.evaluate(async ({ key, roundId }) => {
    const { settleStarDraw } = await import('./star-album.js');
    const game = JSON.parse(localStorage.getItem(key));
    const before = structuredClone(game.constellations.counts);
    const draw = settleStarDraw(game, roundId, [11]);
    return { draw, before, after: game.constellations.counts };
  }, { key: FAMILY_SAVE_KEY, roundId: first.roundId });
  assert.equal(replay.draw.replayed, true);
  assert.deepEqual(replay.after, replay.before);
  note('idempotent replay ok');

  // Network: no unexpected uploads beyond same-origin static assets.
  const requests = [];
  portrait.page.on('request', request => requests.push(request.url()));
  await portrait.page.reload();
  await portrait.page.locator('#board[data-puzzle-id]').waitFor({ state: 'attached' });
  await portrait.page.locator('#star-album-open:visible').waitFor();
  assert.ok(requests.every(entry => entry.startsWith(url) || entry.startsWith('data:')));
  note(`requests ${requests.length} same-origin`);

  await writeFile(new URL('star-cards-browser-check.txt', evidence), `${log.join('\n')}\n`);
  console.log(log.join('\n'));
  await portrait.context.close();
  await browser.close();
} catch (error) {
  await browser.close();
  console.error(log.join('\n'));
  throw error;
}
