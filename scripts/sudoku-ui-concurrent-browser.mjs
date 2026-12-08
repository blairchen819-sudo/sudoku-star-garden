// Real-click concurrent 9×9 / 6×6 first cells (no mid-refresh, no direct save writes).
// Hosted-like atomicSudoku store. Pin first-read board choice; hold opening-phase
// order only so A then B leave from the shared revision — writes themselves are
// the browser's own cell+keypad clicks.
// Usage: node scripts/sudoku-ui-concurrent-browser.mjs [chromium|webkit]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import playwright from 'playwright';
import { openStore } from '../private/store.js';
import { privateServer } from '../private/server.js';
import { roles, seedSynthetic } from '../private/seed.js';

const engine = process.argv[2] ?? 'chromium';
assert.ok(['chromium', 'webkit'].includes(engine));
const root = fileURLToPath(new URL('../', import.meta.url));
const outDir = new URL('../outputs/STAR-SUDOKU-PARENT-1207/review-17c9e8b/', import.meta.url);
const work = await mkdtemp(join(tmpdir(), 'sudoku-ui-concurrent-'));
const log = [];
const note = text => { log.push(text); console.log(text); };
const { defaultBrowserType, ...ipad } = playwright.devices['iPad Pro 11'];
void defaultBrowserType;
const touch = { ...ipad, ...(engine === 'webkit' ? {} : { isMobile: false }) };

function boardsOf(snapshot) {
  return [
    ...Object.values(snapshot.rounds ?? {}),
    ...Object.values(snapshot.queuedRounds ?? {}).flat(),
  ].filter(Boolean);
}

function openSudokuIds(snapshot) {
  return (snapshot.protection?.rounds ?? [])
    .filter(row => row.game === 'sudoku' && !row.end_reason)
    .map(row => row.round_id);
}

function playerEdits(snapshot) {
  return boardsOf(snapshot).reduce((total, board) => total + (board.undo?.length ?? 0), 0);
}

function isOpeningOnly(snapshot) {
  const opens = openSudokuIds(snapshot);
  if (!opens.length) return false;
  const boards = boardsOf(snapshot);
  return opens.every(id => {
    const board = boards.find(item => item.id === id);
    return board && !(board.undo?.length) && (board.marks ?? []).every(mark => !mark);
  });
}

let browser;
let family;
let store;
try {
  await mkdir(outDir, { recursive: true });
  const live = '4e60a05d6166f9d0bfd046b9660dd67dc3da1444';
  execFileSync('sh', ['-c', `git archive ${live} dist | tar -x -C "${work}"`], { cwd: root });
  const oldFamily = await import(pathToFileURL(join(work, 'dist', 'family.js')).href);
  const old = oldFamily.readFamily(null, true);
  old.protection.rounds = [];
  old.protection.insectTrained = true;

  const keyfile = join(work, 'local.key');
  const certfile = join(work, 'local.crt');
  execFileSync(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyfile, '-out', certfile],
  { stdio: 'ignore' });

  // Local family TLS matches non-directFamily clients (opening then digit). Hosted
  // Sites still enable server atomicSudoku — checked against the source entry.
  const hostedSource = await readFile(new URL('../private/hosted-store.js', import.meta.url), 'utf8');
  assert.match(hostedSource, /atomicSudoku:\s*true/, 'hosted store keeps atomicSudoku');
  note('hosted atomicSudoku entry: true');

  store = openStore(':memory:', Date.now, { accountSync: true });
  await seedSynthetic(store, Date.now(), { accountSync: true });
  const parentSession = store.auth(store.login(roles[0]).token, 'parent');
  const [profile] = store.profiles(parentSession);
  store.importPlay(parentSession, profile.id, JSON.parse(oldFamily.exportPlaySave(old)));

  family = privateServer(store, { tls: { key: await readFile(keyfile), cert: await readFile(certfile) } })
    .listen(0, '127.0.0.1');
  await once(family, 'listening');
  const base = 'https://127.0.0.1:' + family.address().port;

  browser = await playwright[engine].launch({ headless: true });
  const contexts = await Promise.all([0, 1].map(() => browser.newContext({ ...touch, ignoreHTTPSErrors: true })));
  const [a, b] = await Promise.all(contexts.map(ctx => ctx.newPage()));
  for (const page of [a, b]) page.setDefaultTimeout(60_000);

  const puts = [];
  const held = [];
  let holdPuts = false;
  let shared = store.accountRead(store.auth(store.accountSession(parentSession, profile.id).token, 'game'));

  function parseBody(request) {
    try { return request.postDataJSON(); }
    catch {
      try { return JSON.parse(request.postData() ?? ''); }
      catch { return null; }
    }
  }

  async function installGate(page, context, label) {
    await context.route('**/api/game/play-state', async route => {
      const request = route.request();
      if (request.method() !== 'PUT') return route.continue();
      const body = parseBody(request) ?? {};
      if (holdPuts && openSudokuIds(body.snapshot ?? {}).length) {
        held.push({ page: label, route, body, edits: playerEdits(body.snapshot), openingOnly: isOpeningOnly(body.snapshot) });
        return;
      }
      return route.continue();
    });
    page.on('response', async response => {
      if (response.request().method() !== 'PUT' || !response.url().includes('/game/play-state')) return;
      let body = null;
      try { body = await response.json(); } catch { /* ignore */ }
      const req = parseBody(response.request());
      puts.push({
        device: label,
        status: response.status(),
        error: body?.error,
        revision: req?.revision,
        edits: playerEdits(req?.snapshot ?? {}),
        openingOnly: isOpeningOnly(req?.snapshot ?? {}),
        sudoku: openSudokuIds(req?.snapshot ?? {}),
      });
    });
  }

  async function login(page) {
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.locator('[name=username]').fill(roles[0].username);
    await page.locator('[name=password]').fill(roles[0].password);
    await page.getByRole('button', { name: '登录' }).click();
    await page.locator('#parent:not([aria-busy])').waitFor();
    await page.getByRole('button', { name: '进入家庭游戏' }).click();
    await page.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
  }
  await login(a);
  await login(b);
  await installGate(a, contexts[0], 'A');
  await installGate(b, contexts[1], 'B');

  shared = store.accountRead(store.auth(store.accountSession(parentSession, profile.id).token, 'game'));
  note(`shared revision=${shared.revision}`);

  // Size choice offline so each device keeps its board; pin that first-read revision.
  await contexts[0].setOffline(true);
  await contexts[1].setOffline(true);
  await a.locator('#private-status').getByText(/设备离线/).waitFor();
  await b.locator('#private-status').getByText(/设备离线/).waitFor();

  async function openSize(page, label, size) {
    const onSudoku = await page.locator('#sudoku:not([hidden])').count();
    if (!onSudoku) {
      await page.locator('#lobby a[href="#sudoku"]').click();
      await page.locator('#sudoku:not([hidden])').waitFor();
    }
    await page.locator('#modes button', { hasText: label }).click();
    await page.waitForFunction(expected => {
      const board = document.getElementById('board');
      if (board?.dataset.size !== String(expected)) return false;
      const family = JSON.parse(syntheticGame.storage.getItem());
      return family.rounds[family.level]?.values?.length === expected * expected;
    }, size, { timeout: 15_000 });
    return page.evaluate(() => {
      const family = JSON.parse(syntheticGame.storage.getItem());
      return { level: family.level, size: family.rounds[family.level]?.values?.length, id: family.rounds[family.level]?.id };
    });
  }
  const [openedA, openedB] = await Promise.all([openSize(a, '9×9', 9), openSize(b, '6×6', 6)]);
  note(`opened A=${JSON.stringify(openedA)} B=${JSON.stringify(openedB)}`);
  assert.notEqual(openedA.id, openedB.id);

  // Sync size boards, then re-read the shared revision used for concurrent play.
  await contexts[0].setOffline(false);
  await contexts[1].setOffline(false);
  await a.evaluate(() => dispatchEvent(new Event('online')));
  await b.evaluate(() => dispatchEvent(new Event('online')));
  await a.evaluate(() => syntheticGame.sync());
  await b.evaluate(() => syntheticGame.sync());
  await a.waitForTimeout(500);
  shared = store.accountRead(store.auth(store.accountSession(parentSession, profile.id).token, 'game'));
  note(`after boards rev=${shared.revision}`);

  // Re-assert each device's size offline so adopt cannot swap the active board
  // before the real click path. No reload.
  await contexts[0].setOffline(true);
  await contexts[1].setOffline(true);
  await a.locator('#private-status').getByText(/设备离线/).waitFor();
  await b.locator('#private-status').getByText(/设备离线/).waitFor();
  await Promise.all([openSize(a, '9×9', 9), openSize(b, '6×6', 6)]);
  for (const page of [a, b]) {
    await page.evaluate(revision => {
      for (const name of Object.keys(localStorage)) {
        try {
          const row = JSON.parse(localStorage.getItem(name));
          if (row && typeof row === 'object' && Number.isSafeInteger(row.revision)) {
            row.revision = revision;
            row.pending = null;
            row.draft = null;
            row.openings = [];
            localStorage.setItem(name, JSON.stringify(row));
          }
        } catch { /* skip */ }
      }
    }, shared.revision);
  }

  holdPuts = true;
  await contexts[0].setOffline(false);
  await contexts[1].setOffline(false);
  await a.evaluate(() => dispatchEvent(new Event('online')));
  await b.evaluate(() => dispatchEvent(new Event('online')));
  await Promise.all([a, b].map(page => page.evaluate(() => syntheticGame.refreshQuota?.() ?? null)));
  async function clickFirstDigit(page, label, boardId) {
    // Ensure the target board is active without a full reload.
    // Stay on the size chosen earlier; only hash-navigate if needed. No reload.
    await page.evaluate(() => { if (location.hash !== '#sudoku') location.hash = '#sudoku'; });
    await page.locator('#sudoku:not([hidden])').waitFor();
    await page.waitForFunction(boardId => {
      const family = JSON.parse(syntheticGame.storage.getItem());
      const active = family.rounds[family.level];
      if (active?.id === boardId) return !document.getElementById('sudoku-blocked')?.textContent;
      return false;
    }, boardId, { timeout: 20_000 });

    const clicked = await page.evaluate(async boardId => {
      const { puzzleForRound } = await import('/play/progress.js');
      const { catalogLevelForId } = await import('/play/library.js');
      const family = JSON.parse(syntheticGame.storage.getItem());
      const level = catalogLevelForId(boardId);
      const board = family.rounds[level];
      const puzzle = puzzleForRound(level, board);
      const blank = puzzle.clues.findIndex((clue, index) => !clue && !board.values[index]);
      const value = puzzle.solution[blank];
      // Real user path: select cell, then keypad — no storage.setItem digit writes.
      [...document.querySelectorAll('#board .cell')][blank].click();
      const key = [...document.querySelectorAll('#keypad button')]
        .find(btn => btn.textContent.trim() === String(value));
      key.click();
      return { boardId, blank, value, size: board.values.length };
    }, boardId);
    note(`${label} click ${JSON.stringify(clicked)}`);
    return clicked;
  }

  const clickA = await clickFirstDigit(a, 'A', openedA.id);
  const clickB = await clickFirstDigit(b, 'B', openedB.id);
  assert.equal(clickA.size, 81);
  assert.equal(clickB.size, 36);

  for (let i = 0; i < 60 && held.length < 2; i++) await a.waitForTimeout(100);
  const heldMeta = held.map(item => ({
    device: item.page,
    revision: item.body.revision,
    edits: item.edits,
    openingOnly: item.openingOnly,
    sudoku: openSudokuIds(item.body.snapshot),
  }));
  note(`held PUTs ${JSON.stringify(heldMeta)}`);

  holdPuts = false;
  if (held.length >= 2) {
    assert.ok(heldMeta.every(row => row.revision === shared.revision),
      `first writes must share revision ${shared.revision}: ${JSON.stringify(heldMeta)}`);
    // Release A then B — Peter's failing order — without dropping prior PUT traces.
    const beforeRelease = puts.length;
    for (const item of held.filter(row => row.page === 'A')) await item.route.continue();
    await a.waitForTimeout(400);
    for (const item of held.filter(row => row.page === 'B')) await item.route.continue();
    note(`released held from index ${beforeRelease}`);
  } else {
    note('no hold; continuous clicks already flushing');
  }
  await a.evaluate(() => syntheticGame.sync());
  await b.evaluate(() => syntheticGame.sync());
  await a.waitForTimeout(1200);
  await a.evaluate(() => syntheticGame.sync());
  await b.evaluate(() => syntheticGame.sync());
  await a.waitForTimeout(1200);

  const putSummary = puts.map(row => ({
    device: row.device, status: row.status, error: row.error,
    revision: row.revision, edits: row.edits, openingOnly: row.openingOnly,
  }));
  note(`PUT results ${JSON.stringify(putSummary)}`);
  assert.equal(putSummary.some(row => row.status === 409), false, `no 409: ${JSON.stringify(putSummary)}`);
  // Prefer PUT traces; WebKit may miss route events — server cells are authoritative.
  if (putSummary.length) {
    assert.ok(putSummary.some(row => row.device === 'A' && row.status === 200));
    assert.ok(putSummary.some(row => row.device === 'B' && row.status === 200));
  }

  const server = store.parentPlay(parentSession, profile.id);
  const boardById = id => boardsOf(server.snapshot).find(board => board.id === id);
  const liveA = boardById(clickA.boardId);
  const liveB = boardById(clickB.boardId);
  note(`server rev=${server.revision} A@${clickA.blank}=${liveA?.values?.[clickA.blank]} B@${clickB.blank}=${liveB?.values?.[clickB.blank]}`);
  assert.equal(liveA?.values?.[clickA.blank], clickA.value, '9×9 first cell on server');
  assert.equal(liveB?.values?.[clickB.blank], clickB.value, '6×6 first cell on server');
  assert.ok(openSudokuIds(server.snapshot).includes(clickA.boardId));
  assert.ok(openSudokuIds(server.snapshot).includes(clickB.boardId));

  const limits = store.gameLimits(store.auth(store.accountSession(parentSession, profile.id).token, 'game'));
  note(`sudoku remaining=${limits.games.sudoku.remaining.total} score=${server.snapshot.score}`);

  // Reload only after both finished filling — verify readback.
  await a.reload({ waitUntil: 'domcontentloaded' });
  await a.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
  await b.reload({ waitUntil: 'domcontentloaded' });
  await b.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
  for (const [page, name] of [[a, 'A'], [b, 'B']]) {
    const state = await page.evaluate(({ idA, blankA, valueA, idB, blankB, valueB }) => {
      const family = JSON.parse(syntheticGame.storage.getItem());
      const boards = [
        ...Object.values(family.rounds || {}),
        ...Object.values(family.queuedRounds || {}).flat(),
      ].filter(Boolean);
      const find = id => boards.find(board => board.id === id);
      return {
        a: find(idA)?.values?.[blankA],
        b: find(idB)?.values?.[blankB],
        opens: family.protection.rounds.filter(row => row.game === 'sudoku').map(row => row.round_id),
      };
    }, {
      idA: clickA.boardId, blankA: clickA.blank, valueA: clickA.value,
      idB: clickB.boardId, blankB: clickB.blank, valueB: clickB.value,
    });
    assert.equal(state.a, clickA.value, `${name} refresh 9×9`);
    assert.equal(state.b, clickB.value, `${name} refresh 6×6`);
    assert.ok(state.opens.includes(clickA.boardId) && state.opens.includes(clickB.boardId));
  }
  note(`PASS ${engine} · UI concurrent first cells, openings, reload ok`);
} catch (error) {
  note(`FAIL ${engine} · ${error.message}`);
  throw error;
} finally {
  await writeFile(new URL('sudoku-ui-concurrent.log', outDir), log.join('\n') + '\n').catch(() => {});
  await browser?.close();
  family?.close();
  store?.close();
  await rm(work, { recursive: true, force: true });
}
