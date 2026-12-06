// Upgrade snapshot for the constellation album: one browser installs the live release from
// STAR_UPGRADE_FROM (a full dist), goes offline-ready, then the same origin switches to this dist.
// Synthetic saves only; the loopback origin mirrors the live route shape (`/index.html` 307 → `/`).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { FAMILY_SAVE_KEY, pinDigest, readFamily, serializeFamily } from '../dist/family.js';
import { applyDraw } from '../dist/dino-album.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';
import { STAR_COLLECTION_ID } from '../dist/star-album.js';

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.env.STAR_SNAPSHOT_BROWSER || 'webkit';
assert.ok(process.env.STAR_UPGRADE_FROM, 'STAR_UPGRADE_FROM must point at the live full dist');
const legacyDist = new URL(process.env.STAR_UPGRADE_FROM.replace(/\/?$/, '/'), 'file://');
const currentDist = new URL('../dist/', import.meta.url);
const evidence = new URL(process.env.STAR_SNAPSHOT_OUT || '../output/evidence/star-cards-v11/upgrade-snapshot.json', import.meta.url);
await mkdir(new URL('.', evidence), { recursive: true });

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg',
  json: 'application/json', txt: 'text/plain' };
let root = legacyDist;
const requests = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://loopback').pathname;
  if (path === '/index.html') return res.writeHead(307, { Location: '/', 'Cache-Control': 'no-store' }).end();
  const file = path === '/' ? 'index.html' : path.slice(1);
  try {
    if (!/^[\w./-]+$/.test(file) || file.includes('..')) throw new Error('Invalid path');
    const body = await readFile(new URL(file, root));
    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': types[file.split('.').at(-1)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const base = `http://127.0.0.1:${port}/`;
const versionOf = async dist => /cachePrefix \+ '(v\d+):'/.exec(await readFile(new URL('games-common.js', dist), 'utf8'))[1];
const legacyVersion = await versionOf(legacyDist);
const currentVersion = await versionOf(currentDist);
assert.notEqual(legacyVersion, currentVersion, 'the candidate cache must move past the live cache');

const at = Date.now();
async function seedSave() {
  const family = readFamily(null, true);
  family.score = 95;
  family.wins = 4;
  setGift(family.rewards, null, '贴纸本', 60);
  // Redemption unlocks at 800 points in a month.
  recordCompletion(family.rewards, 'legacy-points', 820, at - 3_600_000, 'sudoku');
  assert.equal(redeemGift(family.rewards, redemptionOffer(monthlyProgress(family.rewards, at), family.rewards.gifts[0]),
    at - 1_800_000, 'redeem:synthetic'), null);
  family.dino.album = applyDraw(family.dino.album, 'old-dino-draw', 2, [0, 0]).album;
  const salt = '0f'.repeat(16);
  family.parent = { pin: { salt, digest: await pinDigest('246810', salt) }, failures: 0, retryAt: 0, attempt: null };
  family.protection.settings.sudoku = { dailyLimit: 3, paused: false };
  family.protection.settings['egg-delivery'] = { dailyLimit: 2, paused: false };
  for (const game of ['insect-light', 'egg-delivery', 'number-detective']) {
    family.protection.rounds.push({ game, mode: 'practice', round_id: `old-${game}`,
      started_shanghai_date: '2026-12-05', end_reason: 'completed' });
  }
  return serializeFamily(family);
}

const browser = await playwright[engine].launch({ headless: true });
const errors = [];
const context = await browser.newContext({
  viewport: { width: 834, height: 1194 }, isMobile: engine !== 'firefox', hasTouch: true,
  locale: 'zh-CN', reducedMotion: 'reduce',
});
context.setDefaultTimeout(15000);
// Observe only: request routing would bypass the service worker under test.
context.on('request', request => requests.push(request.url()));
const seeded = await seedSave();
await context.addInitScript(({ key, save }) => {
  if (!localStorage.getItem('fixture-seeded')) {
    localStorage.setItem(key, save);
    localStorage.setItem('fixture-seeded', '1');
  }
}, { key: FAMILY_SAVE_KEY, save: seeded });
const tab = await context.newPage();
tab.on('pageerror', error => errors.push(error.message));

const save = () => tab.evaluate(key => JSON.parse(localStorage.getItem(key)), FAMILY_SAVE_KEY);
const cacheNames = () => tab.evaluate(() => caches.keys());
const ready = () => tab.waitForFunction(() => document.getElementById('public-offline-status')?.textContent.includes('已就绪'));
// waitForFunction does not await async predicates, so worker and cache state is polled here.
async function until(predicate, argument, label) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await tab.evaluate(predicate, argument)) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail(label);
}
const completedTint = () => tab.evaluate(() => {
  const cells = [...document.querySelectorAll('#board .cell.filled')];
  return cells.length > 0 && cells.every(node => getComputedStyle(node).backgroundColor === 'rgb(220, 243, 223)');
});

async function enterSudoku() {
  if (await tab.locator('#sudoku').isHidden()) await tab.locator('#lobby a[href="#sudoku"]').tap();
  await tab.locator('#board[data-puzzle-id]:visible').waitFor();
}

async function solveActive() {
  const puzzle = await tab.evaluate(async key => {
    const { loadLibrary, loadSavedPuzzle } = await import('./library.js');
    const { puzzleForRound } = await import('./progress.js');
    const state = JSON.parse(localStorage.getItem(key));
    const round = state.rounds[state.level];
    await loadLibrary(state.level);
    await loadSavedPuzzle(state.level, round.id);
    const { clues, solution } = puzzleForRound(state.level, round);
    return { level: state.level, id: round.id, clues, solution };
  }, FAMILY_SAVE_KEY);
  for (const index of puzzle.clues.flatMap((digit, index) => digit ? [] : [index])) {
    await tab.locator(`#board [data-index="${index}"]`).tap();
    await tab.locator('#keypad button').getByText(String(puzzle.solution[index]), { exact: true }).tap();
  }
  await tab.waitForFunction(({ key, id }) => JSON.parse(localStorage.getItem(key)).completed.includes(id),
    { key: FAMILY_SAVE_KEY, id: puzzle.id });
  return puzzle;
}

// Fields a family would notice; sudoku rounds keep only progress, not timestamps.
function record(state) {
  return {
    score: state.score,
    wins: state.wins,
    rewards: state.rewards,
    parentPin: state.parent?.pin ?? null,
    parentLock: { failures: state.parent?.failures, retryAt: state.parent?.retryAt },
    dino: state.dino,
    limits: state.protection.settings,
    gameRounds: state.protection.rounds,
    sudoku: Object.fromEntries(Object.entries(state.rounds).map(([level, round]) => [level, round && {
      id: round.id, filled: round.values.filter(Boolean).length, award: round.award ?? null,
    }])),
    completed: state.completed,
    constellations: state.constellations ?? null,
  };
}

// The first album load stores only the family seed (the album is otherwise empty), so that field is compared apart.
function withoutAlbumSeed(snapshot) {
  const { seed, ...album } = snapshot.constellations ?? { collectionId: STAR_COLLECTION_ID, counts: {}, draws: {}, last: null };
  return { ...snapshot, constellations: album };
}

function diff(before, after, prefix = '') {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!object(before) || !object(after)) return [prefix || '(root)'];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .flatMap(key => diff(before[key], after[key], prefix ? `${prefix}.${key}` : key));
}

const stages = {};
try {
  // 1. Live release: installs its offline cache and settles one board.
  await tab.goto(base);
  await ready();
  assert.deepEqual(await cacheNames(), [`star-garden-offline-${legacyVersion}:${base}`]);
  assert.equal(await tab.locator('#star-album-open').count(), 0, 'live build has no album');
  stages.seed = record(JSON.parse(seeded));
  stages.liveLoaded = record(await save());
  await enterSudoku();
  const livePuzzle = await solveActive();
  assert.ok(await completedTint(), 'live completed tint');
  stages.liveCompleted = record(await save());

  // 2. Same origin now serves the candidate; the open tab picks up the new worker.
  root = currentDist;
  await tab.evaluate(() => { window.liveController = navigator.serviceWorker.controller; });
  await tab.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update(); });
  const expected = `star-garden-offline-${currentVersion}:${base}`;
  await until(async name => {
    const registration = await navigator.serviceWorker.getRegistration();
    const controller = navigator.serviceWorker.controller;
    return controller?.state === 'activated' && controller !== window.liveController && registration.active === controller &&
      !registration.installing && !registration.waiting && (await caches.keys()).join() === name;
  }, expected, 'candidate worker takes over and retires the live cache');
  await tab.reload();
  await ready();
  await enterSudoku();
  await tab.locator('#star-album-open[data-ready]').waitFor({ state: 'attached' });
  assert.equal(await tab.locator('#board').getAttribute('data-puzzle-id'), livePuzzle.id);
  assert.ok(await completedTint(), 'completed tint survives the upgrade');
  assert.equal(await tab.locator('#star-card-dialog').evaluate(node => node.open), false, 'no card for pre-upgrade wins');
  stages.upgraded = record(await save());
  assert.match(stages.upgraded.constellations.seed, /^[0-9a-f]{32}$/, 'the album stores the family seed on load');
  const upgradeDiff = diff(withoutAlbumSeed(stages.liveCompleted), withoutAlbumSeed(stages.upgraded));
  assert.deepEqual(upgradeDiff, [], 'upgrade leaves the save untouched apart from the family seed');

  // Offline reload from the candidate cache keeps the completed board and its tint.
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  if (engine === 'chromium') await context.setOffline(true);
  await tab.reload();
  await enterSudoku();
  assert.equal(await tab.locator('#board').getAttribute('data-puzzle-id'), livePuzzle.id);
  await tab.locator('#star-album-open[data-ready]').waitFor({ state: 'attached' });
  assert.ok(await completedTint(), 'completed tint survives an offline reload');
  assert.equal(await tab.locator('#clear').isDisabled(), true);
  assert.deepEqual(diff(stages.upgraded, record(await save())), [], 'offline reload leaves the save untouched');
  if (engine === 'chromium') await context.setOffline(false);
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));

  // 3. The candidate settles the next board once, with one card.
  await tab.locator('#new').tap();
  await tab.locator(`#board:not([data-puzzle-id="${livePuzzle.id}"])`).waitFor();
  const next = await solveActive();
  await tab.waitForFunction(() => document.getElementById('star-card-dialog')?.open);
  stages.candidateCompleted = record(await save());
  const playDiff = diff(stages.upgraded, stages.candidateCompleted);
  const after = stages.candidateCompleted;
  assert.deepEqual(Object.keys(after.constellations.draws), [next.id]);
  assert.equal(after.completed.filter(id => id === next.id).length, 1);
  assert.equal(after.score, stages.upgraded.score + after.sudoku[next.level].award);
  for (const field of ['parentPin', 'parentLock', 'dino', 'limits']) assert.deepEqual(after[field], stages.upgraded[field], field);
  assert.deepEqual(after.rewards.gifts, stages.upgraded.rewards.gifts);
  const redemptions = state => Object.values(state.rewards.months).flatMap(month => month.redemptions);
  assert.equal(redemptions(stages.seed).length, 1);
  assert.deepEqual(redemptions(after), redemptions(stages.seed));
  assert.deepEqual(errors, []);
  assert.ok(requests.every(url => url.startsWith(base) || url.startsWith('data:')));
  assert.ok(!requests.some(url => /supabase|\/api\/|\/play\/|\/family\/|\/private\//.test(url)));

  const report = {
    note: 'Synthetic save only; loopback origin; headless ' + engine + ', not a real device.',
    upgrade: `${legacyVersion} (full live dist) → ${currentVersion}`,
    caches: { live: `star-garden-offline-${legacyVersion}`, candidate: expected.split(':')[0], afterUpgrade: await cacheNames() },
    diffs: {
      seedToLiveLoaded: diff(stages.seed, stages.liveLoaded),
      liveLoadedToLiveCompleted: diff(stages.liveLoaded, stages.liveCompleted),
      liveCompletedToUpgraded: upgradeDiff,
      upgradedToCandidateCompleted: playDiff,
    },
    stages,
  };
  await writeFile(evidence, JSON.stringify(report, null, 2) + '\n');
  console.log(`PASS ${engine} · ${report.upgrade} in one browser · live cache retired · completed tint and save unchanged across the upgrade and an offline reload · no card for pre-upgrade wins`);
  console.log(`PASS next board settles once with one card · diff ${JSON.stringify(playDiff)}`);
  console.log(`Snapshot written to ${evidence.pathname}`);
} finally {
  await browser.close();
  server.close();
}
