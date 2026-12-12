// Same-revision 9×9 / 6×6: opening-only first (cell still 0), then first-cell
// digits, against the family TLS server. Boards sync first; both openings leave
// from the shared post-board revision (A then B).
// Usage: node scripts/same-revision-boards-browser.mjs [chromium|webkit]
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
const outDir = new URL('../outputs/STAR-SUDOKU-PARENT-1207/review-7e71e4f/', import.meta.url);
const work = await mkdtemp(join(tmpdir(), 'same-rev-boards-'));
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

// Opening-only: sudoku reservation present and no player edits yet (blanks still 0).
function isOpeningOnly(snapshot) {
  const opens = (snapshot.protection?.rounds ?? [])
    .filter(row => row.game === 'sudoku' && !row.end_reason);
  if (!opens.length) return false;
  const boards = boardsOf(snapshot);
  return opens.every(row => {
    const board = boards.find(item => item.id === row.round_id);
    return board && !(board.undo?.length) && (board.marks ?? []).every(mark => !mark);
  });
}

function playerEdits(snapshot) {
  return boardsOf(snapshot).reduce((total, board) => total + (board.undo?.length ?? 0), 0);
}

let browser;
let family;
let store;
try {
  await mkdir(outDir, { recursive: true });
  const live = '4e60a05d6166f9d0bfd046b9660dd67dc3da1444';
  execFileSync('sh', ['-c', `git archive ${live} dist | tar -x -C "${work}"`], { cwd: root });
  const oldDist = join(work, 'dist');
  const oldFamily = await import(pathToFileURL(join(oldDist, 'family.js')).href);
  const old = oldFamily.readFamily(null, true);
  old.protection.rounds = [];
  old.protection.insectTrained = true;

  const keyfile = join(work, 'local.key');
  const certfile = join(work, 'local.crt');
  execFileSync(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyfile, '-out', certfile], { stdio: 'ignore' });
  store = openStore(':memory:', Date.now, { accountSync: true });
  await seedSynthetic(store, Date.now(), { accountSync: true });
  const parentSession = store.auth(store.login(roles[0]).token, 'parent');
  const [profile] = store.profiles(parentSession);
  store.importPlay(parentSession, profile.id, JSON.parse(oldFamily.exportPlaySave(old)));
  family = privateServer(store, { tls: { key: await readFile(keyfile), cert: await readFile(certfile) } }).listen(0, '127.0.0.1');
  await once(family, 'listening');
  const base = 'https://127.0.0.1:' + family.address().port;

  browser = await playwright[engine].launch({ headless: true });
  const contexts = await Promise.all([0, 1].map(() => browser.newContext({ ...touch, ignoreHTTPSErrors: true })));
  const [a, b] = await Promise.all(contexts.map(ctx => ctx.newPage()));
  for (const page of [a, b]) page.setDefaultTimeout(60_000);

  const puts = [];
  const held = [];
  let holdOpenings = false;
  let freezeGet = false;
  let shared = store.accountRead(store.auth(store.accountSession(parentSession, profile.id).token, 'game'));

  function parsePutBody(request) {
    try {
      return request.postDataJSON();
    } catch {
      try { return JSON.parse(request.postData() ?? ''); }
      catch { return null; }
    }
  }

  async function installPlayStateGate(page, context, label) {
    await context.route('**/api/game/play-state', async route => {
      const request = route.request();
      if (request.method() === 'GET' && freezeGet) {
        const local = await page.evaluate(async () => {
          const { exportPlaySave, readFamily } = await import('/play/family.js');
          const raw = syntheticGame.storage.getItem();
          return JSON.parse(exportPlaySave(readFamily(raw, false), { includeOnline: true })).save;
        });
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ revision: shared.revision, snapshot: local }),
        });
      }
      if (request.method() !== 'PUT') return route.continue();
      if (holdOpenings) {
        const body = parsePutBody(request) ?? {};
        held.push({
          page: label, route, body,
          edits: playerEdits(body.snapshot),
          openingOnly: isOpeningOnly(body.snapshot ?? {}),
        });
        note(`hold ${label} rev=${body.revision} openOnly=${isOpeningOnly(body.snapshot ?? {})}`);
        return;
      }
      return route.continue();
    });
    page.on('response', async response => {
      if (response.request().method() !== 'PUT' || !response.url().includes('/game/play-state')) return;
      let body = null;
      try { body = await response.json(); } catch { /* ignore */ }
      const req = parsePutBody(response.request());
      puts.push({
        status: response.status(), body, device: label,
        revision: req?.revision,
        edits: playerEdits(req?.snapshot ?? {}),
        openingOnly: isOpeningOnly(req?.snapshot ?? {}),
        sudoku: (req?.snapshot?.protection?.rounds ?? [])
          .filter(row => row.game === 'sudoku' && !row.end_reason).map(row => row.round_id),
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

  note(`initial revision=${shared.revision}`);

  // Size switches offline so each device keeps its own board before sync.
  await contexts[0].setOffline(true);
  await contexts[1].setOffline(true);
  await a.locator('#private-status').getByText(/设备离线/).waitFor();
  await b.locator('#private-status').getByText(/设备离线/).waitFor();

  async function openSize(page, label, size) {
    await page.locator('#lobby a[href="#sudoku"]').click();
    await page.locator('#sudoku:not([hidden])').waitFor();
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

  const [openedA, openedB] = await Promise.all([
    openSize(a, '9×9', 9),
    openSize(b, '6×6', 6),
  ]);
  note(`opened A=${JSON.stringify(openedA)} B=${JSON.stringify(openedB)}`);
  assert.notEqual(openedA.id, openedB.id);

  // Sync size boards first (no hold) so openings are protection-only against a
  // shared revision that already has both boards — Peter's real path.
  await installPlayStateGate(a, contexts[0], 'A');
  await installPlayStateGate(b, contexts[1], 'B');
  await contexts[0].setOffline(false);
  await contexts[1].setOffline(false);
  await a.evaluate(() => dispatchEvent(new Event('online')));
  await b.evaluate(() => dispatchEvent(new Event('online')));
  await a.evaluate(() => syntheticGame.sync());
  await b.evaluate(() => syntheticGame.sync());
  await a.waitForTimeout(600);
  await b.evaluate(() => syntheticGame.sync());
  await a.evaluate(() => syntheticGame.sync());

  shared = store.accountRead(store.auth(store.accountSession(parentSession, profile.id).token, 'game'));
  const serverBoards = new Set([
    ...Object.values(shared.snapshot.rounds ?? {}).map(board => board?.id),
    ...Object.values(shared.snapshot.queuedRounds ?? {}).flat().map(board => board?.id),
  ].filter(Boolean));
  note(`after board sync rev=${shared.revision} boards=${[...serverBoards]}`);
  assert.ok(serverBoards.has(openedA.id), '9×9 board on server before openings');
  assert.ok(serverBoards.has(openedB.id), '6×6 board on server before openings');

  freezeGet = true;
  holdOpenings = true;

  async function takeServerSlot(page, label, boardId) {
    const refused = await page.evaluate(async boardId =>
      syntheticGame.reserve(boardId, 'sudoku', { bankVersion: 'sudoku-catalog' }), boardId);
    note(`${label} server slot ${refused == null ? 'ok' : refused}`);
    assert.equal(refused, null, `${label} reserve: ${refused}`);
  }
  await takeServerSlot(a, 'A', openedA.id);
  await takeServerSlot(b, 'B', openedB.id);

  // Queue opening-only snapshots offline so both leave from the shared revision
  // even when WebKit route holds are flaky.
  await contexts[0].setOffline(true);
  await contexts[1].setOffline(true);
  await a.locator('#private-status').getByText(/设备离线/).waitFor();
  await b.locator('#private-status').getByText(/设备离线/).waitFor();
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

  async function openReservation(page, label, boardId, cells) {
    const opened = await page.evaluate(async ({ boardId, cells }) => {
      const { readFamily, reserveStart, serializeFamily } = await import('/play/family.js');
      const { catalogLevelForId } = await import('/play/library.js');
      const family = readFamily(syntheticGame.storage.getItem(), false);
      const boards = [
        ...Object.values(family.rounds || {}),
        ...Object.values(family.queuedRounds || {}).flat(),
      ].filter(Boolean);
      const board = boards.find(row => row.id === boardId);
      if (!board || board.values.length !== cells) {
        throw new Error(`missing board ${boardId} size=${board?.values?.length}`);
      }
      const level = catalogLevelForId(board.id) ?? family.level;
      family.level = level;
      if (family.rounds[level]?.id !== board.id) {
        const prior = family.rounds[level];
        family.rounds[level] = board;
        if (prior && prior.id !== board.id) {
          (family.queuedRounds ??= {})[level] ??= [];
          if (!family.queuedRounds[level].some(row => row.id === prior.id)) {
            family.queuedRounds[level].push(prior);
          }
        }
      }
      const at = Date.now();
      const reserved = reserveStart(family, 'sudoku', 'practice', at, board.id, { level });
      if (!reserved) throw new Error('reserveStart failed');
      // Opening write: reservation only; blank cells stay 0.
      syntheticGame.storage.setItem('local', serializeFamily(family), { sudokuOpening: true });
      return {
        level: family.level, boardId: board.id, size: board.values.length,
        edits: board.undo?.length ?? 0,
        open: family.protection.rounds.some(row => row.round_id === board.id && !row.end_reason),
      };
    }, { boardId, cells });
    note(`${label} opening-only ${JSON.stringify(opened)}`);
    assert.equal(opened.edits, 0, `${label} opening must keep blanks at 0`);
    assert.equal(opened.open, true);
    return opened;
  }

  const openA = await openReservation(a, 'A', openedA.id, 81);
  const openB = await openReservation(b, 'B', openedB.id, 36);
  assert.equal(openA.size, 81);
  assert.equal(openB.size, 36);

  for (let i = 0; i < 40 && held.length < 2; i++) await a.waitForTimeout(100);
  const heldMeta = held.map(item => ({
    device: item.page,
    revision: item.body.revision,
    edits: item.edits,
    openingOnly: item.openingOnly,
    sudoku: (item.body.snapshot.protection?.rounds || [])
      .filter(row => row.game === 'sudoku' && !row.end_reason).map(row => row.round_id),
  }));
  note(`held opening PUTs ${JSON.stringify(heldMeta)}`);

  puts.length = 0;
  holdOpenings = false;
  await contexts[0].setOffline(false);
  await contexts[1].setOffline(false);
  await a.evaluate(() => dispatchEvent(new Event('online')));
  await b.evaluate(() => dispatchEvent(new Event('online')));

  if (held.length >= 2) {
    assert.ok(heldMeta.every(row => row.revision === shared.revision),
      `openings must share revision ${shared.revision}: ${JSON.stringify(heldMeta)}`);
    assert.ok(heldMeta.every(row => row.edits === 0 && row.openingOnly),
      `openings must be cell=0: ${JSON.stringify(heldMeta)}`);
    // A then B from the shared revision — Peter's failing order.
    for (const item of held.filter(row => row.page === 'A')) await item.route.continue();
    await a.waitForTimeout(400);
    for (const item of held.filter(row => row.page === 'B')) await item.route.continue();
  } else {
    note('no route hold; sync offline openings A then B');
    await a.evaluate(() => syntheticGame.sync());
    await a.waitForTimeout(500);
    await b.evaluate(() => syntheticGame.sync());
  }
  await a.evaluate(() => syntheticGame.sync());
  await b.evaluate(() => syntheticGame.sync());
  await a.waitForTimeout(800);

  const openingPuts = puts.filter(row => row.sudoku?.length || row.openingOnly);
  note(`opening PUT results ${JSON.stringify(openingPuts.map(row => ({
    device: row.device, status: row.status, error: row.body?.error, revision: row.revision, edits: row.edits,
  })))}`);
  const bOpenConflict = openingPuts.some(row => row.device === 'B' && row.status === 409);
  assert.equal(bOpenConflict, false, `B opening must not 409: ${JSON.stringify(openingPuts)}`);
  assert.ok(openingPuts.some(row => row.device === 'A' && row.status === 200));
  assert.ok(openingPuts.some(row => row.device === 'B' && row.status === 200));

  const afterOpen = store.parentPlay(parentSession, profile.id);
  const openRounds = afterOpen.snapshot.protection.rounds.filter(row => row.game === 'sudoku' && !row.end_reason);
  note(`after openings rev=${afterOpen.revision} sudoku=${JSON.stringify(openRounds.map(row => [row.round_id, row.level]))}`);
  assert.ok(openRounds.some(row => row.round_id === openA.boardId));
  assert.ok(openRounds.some(row => row.round_id === openB.boardId));

  // Reload so in-memory game picks up the committed openings before digits.
  freezeGet = false;
  await a.reload({ waitUntil: 'domcontentloaded' });
  await a.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
  await b.reload({ waitUntil: 'domcontentloaded' });
  await b.locator('#private-status').getByText(/家庭档案已同步/).waitFor();

  async function fillFirst(page, label, boardId, cells) {
    const filled = await page.evaluate(async ({ boardId, cells }) => {
      const { puzzleForRound, editCell } = await import('/play/progress.js');
      const { readFamily, serializeFamily } = await import('/play/family.js');
      const { catalogLevelForId } = await import('/play/library.js');
      const family = readFamily(syntheticGame.storage.getItem(), false);
      const boards = [
        ...Object.values(family.rounds || {}),
        ...Object.values(family.queuedRounds || {}).flat(),
      ].filter(Boolean);
      const board = boards.find(row => row.id === boardId);
      if (!board || board.values.length !== cells) throw new Error(`fill missing ${boardId}`);
      if (!family.protection.rounds.some(row => row.round_id === boardId && !row.end_reason)) {
        throw new Error('opening missing before fill');
      }
      const level = catalogLevelForId(board.id);
      const puzzle = puzzleForRound(level, board);
      const blank = puzzle.clues.findIndex((clue, index) => !clue && !board.values[index]);
      const value = puzzle.solution[blank];
      // Subsequent first-cell write after the opening-only PUT.
      editCell(board, blank, value);
      family.level = level;
      family.rounds[level] = board;
      syntheticGame.storage.setItem('local', serializeFamily(family));
      return { level, boardId: board.id, blank, value, size: board.values.length };
    }, { boardId, cells });
    note(`${label} first cell ${JSON.stringify(filled)}`);
    await page.waitForFunction(({ boardId, blank, value }) => {
      const family = JSON.parse(syntheticGame.storage.getItem());
      const board = Object.values(family.rounds || {}).find(row => row?.id === boardId)
        ?? Object.values(family.queuedRounds || {}).flat().find(row => row?.id === boardId);
      return board?.values?.[blank] === value;
    }, filled, { timeout: 10_000 });
    await page.evaluate(() => syntheticGame.sync());
    return filled;
  }

  const fillA = await fillFirst(a, 'A', openA.boardId, 81);
  const fillB = await fillFirst(b, 'B', openB.boardId, 36);
  assert.equal(fillA.size, 81);
  assert.equal(fillB.size, 36);
  await a.waitForTimeout(600);

  const server = store.parentPlay(parentSession, profile.id);
  const boardIds = new Set([
    ...Object.values(server.snapshot.rounds ?? {}).map(board => board?.id),
    ...Object.values(server.snapshot.queuedRounds ?? {}).flat().map(board => board?.id),
  ].filter(Boolean));
  const sudokuRounds = server.snapshot.protection.rounds.filter(row => row.game === 'sudoku');
  const boardById = id => Object.values(server.snapshot.rounds ?? {}).find(board => board?.id === id)
    ?? Object.values(server.snapshot.queuedRounds ?? {}).flat().find(board => board?.id === id);
  note(`server rev=${server.revision} boards=${[...boardIds]} sudoku=${JSON.stringify(sudokuRounds.map(row => [row.round_id, row.level]))}`);
  assert.ok(boardIds.has(fillA.boardId), '9×9 board kept');
  assert.ok(boardIds.has(fillB.boardId), '6×6 board kept');
  assert.equal(boardById(fillA.boardId)?.values?.[fillA.blank], fillA.value, '9×9 first cell');
  assert.equal(boardById(fillB.boardId)?.values?.[fillB.blank], fillB.value, '6×6 first cell');
  assert.ok(sudokuRounds.some(row => row.round_id === fillA.boardId), '9×9 opening kept');
  assert.ok(sudokuRounds.some(row => row.round_id === fillB.boardId), '6×6 opening kept');

  const limits = store.gameLimits(store.auth(store.accountSession(parentSession, profile.id).token, 'game'));
  note(`sudoku remaining=${limits.games.sudoku.remaining.total}`);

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
        ids: boards.map(board => board.id),
        opens: family.protection.rounds.filter(row => row.game === 'sudoku').map(row => row.round_id),
        a: find(idA)?.values?.[blankA],
        b: find(idB)?.values?.[blankB],
      };
    }, {
      idA: fillA.boardId, blankA: fillA.blank, valueA: fillA.value,
      idB: fillB.boardId, blankB: fillB.blank, valueB: fillB.value,
    });
    assert.ok(state.ids.includes(fillA.boardId) && state.ids.includes(fillB.boardId), `${name} refresh boards ${state.ids}`);
    assert.ok(state.opens.includes(fillA.boardId) && state.opens.includes(fillB.boardId), `${name} refresh opens ${state.opens}`);
    assert.equal(state.a, fillA.value, `${name} refresh 9×9 cell`);
    assert.equal(state.b, fillB.value, `${name} refresh 6×6 cell`);
  }
  note(`PASS ${engine} · same-revision opening-only 9×9+6×6, first cells, refresh ok`);
} catch (error) {
  note(`FAIL ${engine} · ${error.message}`);
  throw error;
} finally {
  await writeFile(new URL('sudoku-same-revision.log', outDir), log.join('\n') + '\n').catch(() => {});
  await browser?.close();
  family?.close();
  store?.close();
  await rm(work, { recursive: true, force: true });
}
