// v11 integration walkthrough for the constellation album. Synthetic saves only.
// The loopback origin mirrors the live route shape: `/` serves the app and `/index.html` answers 307 to `/`.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { FAMILY_SAVE_KEY, pinDigest, readFamily, serializeFamily } from '../dist/family.js';
import { LEVELS } from '../dist/puzzles.js';
import { applyDraw } from '../dist/dino-album.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';
import { STAR_CARD_BY_ID, STAR_CARD_IDS, STAR_CARD_TOTAL, STAR_COLLECTION_ID, starCardFor } from '../dist/star-album.js';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dist = new URL(process.env.STAR_DIST || '../dist/', import.meta.url);
const evidence = new URL('../output/evidence/star-cards-v11/', import.meta.url);
await mkdir(evidence, { recursive: true });

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg',
  json: 'application/json', txt: 'text/plain' };
const served = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://loopback').pathname;
  served.push(path);
  if (path === '/index.html') return res.writeHead(307, { Location: '/' }).end();
  const file = path === '/' ? 'index.html' : path.slice(1);
  try {
    if (!/^[\w./-]+$/.test(file) || file.includes('..')) throw new Error('Invalid path');
    const body = await readFile(new URL(file, dist));
    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': types[file.split('.').at(-1)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;

const log = [];
const note = line => { log.push(line); console.log(line); };
const errors = [];
const requests = [];
const browser = await webkit.launch({ headless: true });
const PIN = '246810';
const at = Date.now();

async function seedSave() {
  const family = readFamily(null, true);
  family.score = 95;
  family.wins = 4;
  setGift(family.rewards, null, '贴纸本', 60);
  recordCompletion(family.rewards, 'legacy-points', 120, at - 3_600_000, 'sudoku');
  redeemGift(family.rewards, redemptionOffer(monthlyProgress(family.rewards, at), family.rewards.gifts[0]),
    at - 1_800_000, 'redeem:synthetic');
  family.dino.album = applyDraw(family.dino.album, 'old-dino-draw', 2, [0, 0]).album;
  const salt = '0f'.repeat(16);
  family.parent = { pin: { salt, digest: await pinDigest(PIN, salt) }, failures: 0, retryAt: 0, attempt: null };
  family.protection.settings.sudoku = { dailyLimit: 3, paused: false };
  family.protection.settings['egg-delivery'] = { dailyLimit: 2, paused: false };
  family.protection.rounds.push({ game: 'insect-light', mode: 'practice', round_id: 'old-insect',
    started_shanghai_date: '2026-12-05', end_reason: 'completed' });
  return serializeFamily(family);
}

async function open({ width = 834, height = 1194, save = null } = {}) {
  const context = await browser.newContext({
    viewport: { width, height }, screen: { width, height }, isMobile: true, hasTouch: true,
    deviceScaleFactor: 2, locale: 'zh-CN', reducedMotion: 'reduce',
  });
  context.setDefaultTimeout(10000);
  await context.route('**/*', route => {
    const url = route.request().url();
    requests.push(url);
    return url.startsWith(base) || url.startsWith('data:') ? route.continue() : route.abort();
  });
  await context.addInitScript(({ key, save }) => {
    if (save && !localStorage.getItem('fixture-seeded')) {
      localStorage.setItem(key, save);
      localStorage.setItem('fixture-seeded', '1');
    }
  }, { key: FAMILY_SAVE_KEY, save });
  return context;
}

async function page(context, path = '') {
  const tab = await context.newPage();
  tab.on('pageerror', error => errors.push(error.message));
  tab.on('console', message => {
    if (message.type() === 'error' && !message.text().startsWith('Refused to apply a stylesheet')) errors.push(message.text());
  });
  await tab.goto(base + path);
  await tab.locator('#lobby a[href="#sudoku"]').waitFor({ state: 'attached' });
  await tab.waitForFunction(() => document.getElementById('board').dataset.puzzleId);
  return tab;
}

const save = tab => tab.evaluate(key => JSON.parse(localStorage.getItem(key)), FAMILY_SAVE_KEY);
const nameOf = id => STAR_CARD_BY_ID[id].name['zh-CN'];
const shot = (tab, name, fullPage = false) => tab.screenshot({ path: new URL(name, evidence).pathname, fullPage });

async function enterSudoku(tab) {
  await tab.locator('#lobby a[href="#sudoku"]').tap();
  await tab.locator('#sudoku:not([hidden])').waitFor();
  await tab.locator('#star-album-open:visible').waitFor();
  const start = tab.locator('#sudoku-start');
  if (await start.isVisible()) await start.tap();
  await tab.locator('#board[data-puzzle-id]:visible').waitFor();
}

async function puzzle(tab) {
  return tab.evaluate(async key => {
    const { loadLibrary, loadSavedPuzzle } = await import('./library.js');
    const { puzzleForRound } = await import('./progress.js');
    const state = JSON.parse(localStorage.getItem(key));
    const round = state.rounds[state.level];
    await loadLibrary(state.level);
    await loadSavedPuzzle(state.level, round.id);
    const { clues, solution } = puzzleForRound(state.level, round);
    return { level: state.level, id: round.id, clues, solution, values: round.values };
  }, FAMILY_SAVE_KEY);
}

async function fill(tab, index, digit) {
  await tab.locator(`#board [data-index="${index}"]`).tap();
  await tab.locator('#keypad button').getByText(String(digit), { exact: true }).tap();
  await tab.waitForFunction(({ key, index, digit }) => {
    const state = JSON.parse(localStorage.getItem(key));
    return state.rounds[state.level].values[index] === digit;
  }, { key: FAMILY_SAVE_KEY, index, digit });
}

const drawCount = state => Object.keys(state.constellations?.draws ?? {}).length;
const cardTotal = state => Object.values(state.constellations?.counts ?? {}).reduce((sum, value) => sum + value, 0);

try {
  // Route shape: `/index.html` redirects to `/`; nothing in the app links to index.html.
  const fresh = await open({ width: 390, height: 844 });
  const lobby = await page(fresh, 'index.html');
  assert.equal(new URL(lobby.url()).pathname, '/');
  assert.equal(await lobby.locator('a[href*="index.html"]').count(), 0);
  assert.ok(served.includes('/index.html') && served.includes('/'));
  note('PASS route shape · /index.html 307 → / and the app boots at the root entry');

  // Five entries open; the album control shows only inside sudoku.
  assert.equal(await lobby.locator('#lobby a:visible').count(), 5);
  for (const [hash, selector] of [['sudoku', '#sudoku'], ['dino', '#dino'], ['egg-delivery', '#new-game'],
    ['insect-light', '#new-game'], ['number-detective', '#new-game']]) {
    await lobby.locator(`#lobby a[href="#${hash}"]`).tap();
    await lobby.locator(`${selector}:not([hidden])`).waitFor();
    assert.equal(await lobby.locator('#star-album-open').isVisible(), hash === 'sudoku', hash);
    await lobby.locator('#choose-lobby').tap();
    await lobby.locator('#lobby:not([hidden])').waitFor();
  }
  await shot(lobby, 'lobby-phone.png');
  note('PASS five lobby entries open · 星座 control only on the sudoku route');

  await enterSudoku(lobby);
  await lobby.locator('#star-album-open').tap();
  await lobby.waitForFunction(() => document.getElementById('star-album')?.open);
  assert.equal(await lobby.locator('#star-album-grid .star-tile[data-state="locked"]').count(), STAR_CARD_TOTAL);
  assert.match(await lobby.locator('#star-album-progress').innerText(), /0 \/ 12/);
  await shot(lobby, 'album-locked-phone.png');
  await lobby.locator('#star-album-grid .star-tile').first().tap();
  await lobby.waitForFunction(() => document.getElementById('star-card-dialog')?.open);
  assert.match(await lobby.locator('#star-card-body').innerText(), /未解锁/);
  await shot(lobby, 'detail-locked-phone.png');
  await lobby.locator('#star-card-close').tap();
  await lobby.locator('#star-album-close').tap();
  await lobby.waitForFunction(() => document.activeElement?.id === 'star-album-open');
  note('PASS empty album · 12 locked tiles · locked detail · close returns focus to 星座');
  await fresh.close();

  // v11 synthetic save upgrade and a real tapped settlement.
  const seeded = await seedSave();
  const seed = JSON.parse(seeded);
  const upgrade = await open({ save: seeded });
  const tab = await page(upgrade);
  const loaded = await save(tab);
  for (const field of ['score', 'wins', 'rewards', 'parent', 'dino', 'completed']) assert.deepEqual(loaded[field], seed[field], field);
  assert.deepEqual(loaded.protection.settings, seed.protection.settings);
  // The album loads and stores only the family seed; no card is drawn until a round is finished.
  assert.match(loaded.constellations.seed, /^[0-9a-f]{32}$/);
  assert.deepEqual(loaded.constellations.draws, {});
  assert.deepEqual(loaded.constellations.counts, {});
  note('PASS v11 save upgrade · score, ledger, gifts, dino album, PIN and limits unchanged · only the family seed is stored, no draw');

  await enterSudoku(tab);
  const first = await puzzle(tab);
  const blanks = first.clues.flatMap((digit, index) => digit ? [] : [index]);
  const last = blanks.at(-1);
  for (const index of blanks.slice(0, -1)) await fill(tab, index, first.solution[index]);
  assert.equal(drawCount(await save(tab)), 0);
  const wrong = (first.solution[last] % LEVELS[first.level].size) + 1;
  await fill(tab, last, wrong);
  const wrongState = await save(tab);
  assert.equal(drawCount(wrongState), 0);
  assert.equal(wrongState.score, seed.score);
  assert.equal(await tab.locator('#star-card-dialog').evaluate(node => node.open), false);
  note('PASS unfinished and wrong full board · no award, no draw');

  await fill(tab, last, first.solution[last]);
  await tab.waitForFunction(() => document.getElementById('star-card-dialog')?.open &&
    document.querySelector('#star-card-body .star-picture')?.naturalWidth > 0);
  const won = await save(tab);
  const points = won.rounds[first.level].award;
  assert.equal(won.score, seed.score + points);
  assert.deepEqual(Object.keys(won.constellations.draws), [first.id]);
  assert.equal(won.constellations.collectionId, STAR_COLLECTION_ID);
  // The card is the one the stored family seed assigns to this round.
  const firstCard = starCardFor(won.constellations.seed, first.id);
  assert.deepEqual(won.constellations.draws[first.id], { id: firstCard, first: true, count: 1 });
  assert.match(await tab.locator('#star-card-body').innerText(), /新发现/);
  assert.match(await tab.locator('#status').innerText(), new RegExp(`过关啦！获得 ${points} 分。.*发现了星座卡「${nameOf(firstCard)}」`));
  await shot(tab, 'draw-first-ipad.png');
  await tab.locator('#star-card-close').tap();
  await tab.waitForFunction(() => document.activeElement?.classList.contains('cell'));
  note(`PASS tapped settlement · +${points} points only · one card ${firstCard} · close returns to the board`);

  await tab.reload();
  await tab.locator('#board[data-puzzle-id]:visible').waitFor();
  assert.match(await tab.locator('#status').innerText(), new RegExp(`发现了星座卡「${nameOf(firstCard)}」`));
  assert.equal(await tab.locator('#star-card-dialog').evaluate(node => node.open), false);
  assert.deepEqual((await save(tab)).constellations, won.constellations);
  note('PASS refresh · reads back the same card without a second draw');

  // Two tabs settle the same next board at once; only one draw lands and both read it back.
  await tab.locator('#new').tap();
  await tab.waitForFunction(id => document.getElementById('board').dataset.puzzleId !== id, first.id);
  const peer = await page(upgrade, '#sudoku');
  await peer.locator('#board[data-puzzle-id]').waitFor({ state: 'attached' });
  await tab.locator('#board[data-puzzle-id]:visible').waitFor();
  const second = await puzzle(tab);
  const open2 = second.clues.flatMap((digit, index) => digit ? [] : [index]);
  for (const index of open2.slice(0, -1)) await fill(tab, index, second.solution[index]);
  await peer.waitForFunction(({ id, count }) => {
    const filled = [...document.querySelectorAll('#board .cell')].filter(cell => cell.textContent.trim()).length;
    return document.getElementById('board').dataset.puzzleId === id && filled >= count;
  }, { id: second.id, count: second.clues.length - 1 });
  await peer.locator('#board:visible').waitFor();
  const finalIndex = open2.at(-1);
  for (const other of [tab, peer]) await other.locator(`#board [data-index="${finalIndex}"]`).tap();
  await Promise.all([tab, peer].map(other => other.locator('#keypad button')
    .getByText(String(second.solution[finalIndex]), { exact: true }).evaluate(node => node.click())));
  // The seed gives this round its card, so both tabs name the same card whichever one writes last.
  const both = await save(tab);
  const secondDraw = both.constellations.draws[second.id];
  assert.equal(drawCount(both), 2);
  assert.equal(cardTotal(both), 2);
  assert.deepEqual(secondDraw, { id: starCardFor(both.constellations.seed, second.id), first: secondDraw.first,
    count: both.constellations.counts[secondDraw.id] });
  assert.equal(both.score, won.score + both.rounds[second.level].award);
  const storedLine = secondDraw.first
    ? `发现了星座卡「${nameOf(secondDraw.id)}」`
    : `又抽到「${nameOf(secondDraw.id)}」· 现在一共 ${secondDraw.count} 张`;
  // The write lock serializes the two settlements, but localStorage changes reach the other tab's process
  // asynchronously: the second tab can still read the save without the first draw and settle the round too.
  // One or two dialogs may open; every open dialog, both texts and the save must name the same stored card.
  const opened = await Promise.all([tab, peer].map(other => other.locator('#star-card-dialog').evaluate(node => node.open)));
  assert.ok([1, 2].includes(opened.filter(Boolean).length), `opened dialogs: ${opened}`);
  assert.deepEqual((await save(peer)).constellations, both.constellations);
  for (const other of [tab, peer]) {
    assert.match(await other.locator('#status').innerText(), new RegExp(storedLine));
    if (await other.locator('#star-card-dialog').evaluate(node => node.open)) {
      const body = await other.locator('#star-card-body').innerText();
      assert.match(body, new RegExp(nameOf(secondDraw.id)));
      assert.match(body, secondDraw.first ? /新发现/ : new RegExp(`又抽到了 · 共 ${secondDraw.count} 张`));
      await shot(other, 'draw-duplicate-ipad.png');
      await other.locator('#star-card-close').tap();
    }
  }
  note(`two-tab settlement opened ${opened.filter(Boolean).length} dialog(s) · both name ${secondDraw.id}`);
  await peer.reload();
  await peer.locator('#board[data-puzzle-id]:visible').waitFor();
  assert.match(await peer.locator('#status').innerText(), new RegExp(storedLine));
  assert.deepEqual((await save(peer)).constellations, both.constellations);
  note('PASS two tabs, one settlement · one card per round, counted once · both tabs and a reload read the same card');

  // Album states after real draws, plus old ledger and parental lock. The checked tile is the round's card.
  const owned = Object.keys(both.constellations.counts).length;
  await tab.locator('#star-album-open').tap();
  await tab.waitForFunction(() => document.getElementById('star-album')?.open);
  assert.equal(await tab.locator('#star-album-grid .star-tile[data-state="owned"]').count(), owned);
  assert.match(await tab.locator('#star-album-progress').innerText(), new RegExp(`${owned} / 12`));
  const tile = tab.locator('#star-album-grid .star-tile').nth(STAR_CARD_IDS.indexOf(secondDraw.id));
  const count = both.constellations.counts[secondDraw.id];
  assert.match(await tile.innerText(), new RegExp(`${count} 张`));
  await shot(tab, 'album-owned-duplicate-ipad.png', true);
  await tile.tap();
  await tab.waitForFunction(() => document.getElementById('star-card-dialog')?.open);
  const detail = await tab.locator('#star-card-body').innerText();
  assert.match(detail, new RegExp(`已收集 · ${count} 张`));
  assert.match(detail, /认星星/);
  assert.match(detail, new RegExp(STAR_CARD_BY_ID[secondDraw.id].name.en));
  assert.ok(detail.includes(STAR_CARD_BY_ID[secondDraw.id].fact['zh-CN']), 'the detail shows the card fact');
  await shot(tab, 'detail-owned-duplicate-ipad.png');
  await tab.locator('#star-card-close').tap();
  await tab.locator('#star-album-close').tap();

  const after = await save(tab);
  const months = Object.keys(seed.rewards.months);
  for (const month of months) {
    assert.deepEqual(after.rewards.months[month].redemptions, seed.rewards.months[month].redemptions);
    assert.deepEqual(after.rewards.months[month].completions.slice(0, seed.rewards.months[month].completions.length),
      seed.rewards.months[month].completions);
  }
  assert.deepEqual(after.rewards.gifts, seed.rewards.gifts);
  assert.deepEqual(after.dino, seed.dino);
  assert.deepEqual(after.parent, seed.parent);
  assert.deepEqual(after.protection.settings, seed.protection.settings);
  assert.equal(after.rewards.months[months[0]].completions.length, seed.rewards.months[months[0]].completions.length + 2);
  await tab.locator('#limits-open').tap();
  await tab.locator('#limits-dialog input[type="password"]').waitFor();
  assert.match(await tab.locator('#limits-dialog').innerText(), /解锁限额设置/);
  await tab.locator('#limits-dialog form[method="dialog"] button').tap();
  note('PASS old ledger, gifts, dino album, PIN and limits unchanged · two sudoku credits only · limits stay PIN-locked');

  const phone = await open({ width: 390, height: 844, save: serializeFamily(readFamily(JSON.stringify(after), false)) });
  const small = await page(phone, '#sudoku');
  await small.locator('#star-album-open:visible').tap();
  await small.waitForFunction(() => document.getElementById('star-album')?.open);
  await shot(small, 'album-owned-duplicate-phone.png', true);
  await small.locator('#star-album-grid .star-tile[data-state="owned"]').first().tap();
  await shot(small, 'detail-owned-duplicate-phone.png');
  await small.locator('#star-card-close').tap();
  await small.locator('#star-album-close').tap();
  await small.locator('#star-album-open').waitFor();
  const board = await small.locator('#board').boundingBox();
  const background = await small.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.notEqual(background, 'rgb(16, 24, 44)', 'album theme must not restyle the game page');
  await shot(small, 'sudoku-phone.png');
  note(`PASS phone portrait album · page background ${background} · board top ${Math.round(board?.y ?? -1)} px`);
  await phone.close();
  await upgrade.close();

  // Network boundary: same-origin static files only.
  const foreign = requests.filter(url => !url.startsWith(base) && !url.startsWith('data:'));
  assert.deepEqual(foreign, []);
  const privatePaths = served.filter(path => /^\/(api|play|portal|private-client|account-sync|sudoku-observation|game-link|functions|rest|auth)([/.]|$)/.test(path) || /supabase/i.test(path));
  assert.deepEqual(privatePaths, []);
  for (const asset of ['/star-album.js', '/star-view.js', '/star-cards.css', '/media/constellations/constellation-ori.webp']) {
    assert.ok(served.includes(asset), asset);
  }
  assert.ok(served.every(path => path === '/' || /^\/[\w./-]+\.(html|js|css|webp|mp3)$/.test(path)), served.filter(path => !/\.(html|js|css|webp|mp3)$/.test(path)).join(','));
  assert.deepEqual(errors, []);
  note(`PASS network · ${requests.length} requests, all same-origin static files · no private, account or Supabase paths · no page errors`);
  await writeFile(new URL('star-cards-v11-browser-check.txt', evidence), log.join('\n') + '\n');
} catch (error) {
  await writeFile(new URL('star-cards-v11-browser-check.txt', evidence), log.join('\n') + '\nFAIL ' + error.stack + '\n');
  throw error;
} finally {
  await browser.close();
  server.close();
}
