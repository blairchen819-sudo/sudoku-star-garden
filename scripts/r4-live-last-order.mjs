import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { FAMILY_SAVE_KEY as key, readFamily, serializeFamily } from '../dist/family.js';
import { loadLibrary } from '../dist/library.js';
import { ensureRound, puzzleForRound } from '../dist/progress.js';
import { starResultFor, starCardFor } from '../dist/star-album.js';

const [, [nextId]] = await loadLibrary('warmup');
const family = readFamily(null, true);
const round = ensureRound(family, 'warmup');
const { clues, solution } = puzzleForRound('warmup', round);
const gap = clues.lastIndexOf(0);
round.values = solution.map((digit, index) => index === gap ? 0 : digit);
const roundId = round.id;
family.constellations = { seed: Array.from({length: 100000}, (_, i) => i.toString(16).padStart(32,'0'))
  .find(seed => starCardFor(seed, roundId) === 'constellation-aql' &&
    starResultFor(seed, nextId) === 'constellation-ari') };
assert.equal(starCardFor(family.constellations.seed, roundId), 'constellation-aql');
assert.equal(starResultFor(family.constellations.seed, nextId), 'constellation-ari');
const fixture = serializeFamily(family);
let oldBuild = false;
const types = {js:'text/javascript', html:'text/html', css:'text/css', txt:'text/plain', webp:'image/webp', mp3:'audio/mpeg'};
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/observer') return res.writeHead(200, {'Content-Type':'text/html'}).end('<title>test observer</title>');
  const file = path === '/' ? 'index.html' : path.slice(1);
  if (!/^[\w/.-]+$/.test(file) || file.includes('..')) return res.writeHead(404).end();
  try {
    const root = oldBuild ? '../node_modules/.star-v18/dist/' : '../dist/';
    const bytes = await readFile(new URL(root + file, import.meta.url));
    res.writeHead(200, {'Content-Type':types[file.split('.').at(-1)], 'Cache-Control':'no-store'}).end(bytes);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const engine = process.env.STAR_ENGINE ?? 'webkit';
const browser = await {chromium, webkit}[engine].launch({ headless: true });
const summary = ({ saved, ledger }) => ({
  score:saved.score, completed:saved.completed, display:saved.constellationsV2,
  intents:ledger?.intents, receipts:ledger?.receipts, pending:ledger?.pending,
  draws:ledger?.draws, version:ledger?.version, stores:ledger?.stores
});
async function inspect(page) {
  return page.evaluate(async key => {
    const saved = JSON.parse(localStorage.getItem(key));
    const ledger = await new Promise((resolve, reject) => {
      const open = indexedDB.open('sudoku-star-garden-writes');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const tx = database.transaction('writes', 'readonly');
        const row = tx.objectStore('writes').get('star-results');
        tx.oncomplete = () => {
          const metadata = {version: database.version, stores: [...database.objectStoreNames]};
          database.close();
          resolve({...row.result, ...metadata});
        };
        tx.onerror = () => reject(tx.error);
      };
    });
    return {saved, ledger};
  }, key);
}

async function until(page, test) {
  for (let i = 0; i < 250; i++) {
    const state = await inspect(page);
    if (test(state)) return state;
    await new Promise(resolve => setTimeout(resolve, 60));
  }
  throw Error('Timeout: ' + JSON.stringify(summary(await inspect(page))));
}
async function player(ctx, route = '#sudoku', isOld = false) {
  const page = await ctx.newPage();
  oldBuild = isOld;
  if (isOld) await page.addInitScript(() => {
    navigator.serviceWorker.register = () => Promise.reject(new Error('fixture legacy unregistered'));
  });
  await page.goto(origin + '/' + route);
  await page.locator('#star-album-open[data-ready]').waitFor({state:'attached'});
  if (route === '#sudoku') await page.locator('#board[data-puzzle-id]:visible').waitFor();
  oldBuild = false;
  return page;
}
async function fill(page) {
  await page.locator('#board [data-index="'+gap+'"]').click();
  await page.locator('#keypad button').getByText(String(solution[gap]), {exact:true}).click();
}


try {
  const ctx = await browser.newContext();
  ctx.setDefaultTimeout(22000);
  const observer = await ctx.newPage();
  await observer.goto(origin + '/observer');
  await observer.evaluate(({key, fixture}) => localStorage.setItem(key, fixture), {key, fixture});
  const stale = await player(ctx, '#dino', true);
  const legacy = await player(ctx, '#sudoku', true);
  const scorer = await player(ctx);
  await stale.evaluate(key => {
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    let snapshot = get.call(localStorage,key);
    Storage.prototype.getItem = function(name) { return name === key ? snapshot : get.call(this,name); };
    Storage.prototype.setItem = function(name,value) {
      set.call(this,name,value);
      if (name === key) snapshot = value;
    };
  }, key);
  await fill(legacy);
  await legacy.locator('#star-card-dialog[open]').waitFor();
  assert.match(await legacy.locator('#star-card-dialog').innerText(), /天鹰座/);
  const first = await until(observer, state => Boolean(state.ledger.legacyWitnesses?.[roundId]));
  assert.equal(first.saved.score, 10);
  await scorer.locator('#new').click();
  await scorer.locator('#board[data-puzzle-id="'+nextId+'"]').waitFor();
  const entries = await scorer.evaluate(async key => {
    const {loadLibrary, loadSavedPuzzle} = await import('/library.js');
    const {puzzleForRound} = await import('/progress.js');
    const save = JSON.parse(localStorage.getItem(key));
    const round = save.rounds[save.level];
    await loadLibrary(save.level);
    await loadSavedPuzzle(save.level, round.id);
    return puzzleForRound(save.level, round).solution.flatMap((digit,i) =>
      round.values[i] === digit ? [] : [[i,digit]]);
  }, key);
  for (const [index,digit] of entries) {
    await scorer.locator('#board [data-index="'+index+'"]').click();
    await scorer.locator('#keypad button').getByText(String(digit), {exact:true}).click();
  }
  const second = await until(observer, state => state.ledger.pending?.includes(nextId));
  assert.equal(second.saved.score, 20);
  const awardTimes = Object.values(second.saved.rewards.months).flatMap(month =>
    month.completions.map(award => [award.roundId,award.at]));
  assert.ok(new Map(awardTimes).get(nextId) > new Map(awardTimes).get(roundId));
  await scorer.close();
  await stale.locator('#dino-two').click();
  await stale.locator('#dino-play:visible').waitFor();
  await until(observer, state => state.saved.score === 0);
  await legacy.close();
  await stale.close();
  const restored = await player(ctx);
  const final = await until(observer, state => state.ledger.draws?.[nextId]?.id === 'constellation-ari');
  assert.equal(final.saved.score, 10);
  assert.deepEqual(final.saved.completed, [nextId]);
  assert.deepEqual(final.saved.rounds.warmup, family.rounds.warmup);
  assert.ok(Number.isFinite(second.ledger.pendingTimes[nextId]));
  assert.equal(final.ledger.draws[nextId].at, second.ledger.pendingTimes[nextId]);
  assert.ok(final.ledger.draws[nextId].at > final.ledger.legacyWitnesses[roundId].at);
  await restored.locator('#star-album-open').click();
  for (const card of ['constellation-aql','constellation-ari']) {
    await restored.locator('[data-card-id="'+card+'"] .star-state').getByText(/已收集 · 1 张/).waitFor();
  }
  const latest = await restored.evaluate(async ({ saved, ledger }) => {
    const {combinedStarAlbum} = await import('/star-album.js');
    const {starLedgerProjection} = await import('/star-ledger.js');
    const combined = combinedStarAlbum({...saved, constellationsV2:starLedgerProjection(ledger)}, ledger.legacyWitnesses);
    return {last:combined.last, counts:combined.counts};
  }, final);
  console.log('LIVE_LAST_ORDER', JSON.stringify({
    score:final.saved.score, completed:final.saved.completed, awardTimes, last:latest.last, expectedRound:nextId,
    counts:latest.counts, confirmed:final.ledger.draws, witnessed:final.ledger.legacyWitnesses
  }));
  assert.equal(latest.last.id, 'constellation-ari');
  assert.equal(latest.last.at, final.ledger.draws[nextId].at);
  assert.equal(latest.last.roundId, nextId, 'the combined last record should be the later completed and confirmed Aries');
} finally {
  await browser.close();
  server.close();
}
