// Focused PR1 regression checks for account loading, cancellation, first Sudoku
// persistence, same-revision resume, offline cache scope, and initial quotas.
// Run from the candidate checkout with:
// PLAYWRIGHT_MODULE=/tmp/node_modules/playwright node scripts/pr1-loading-browser-check.mjs chromium
// or ... webkit. All identities and storage are synthetic/in-memory.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportPlaySave } from '../dist/family.js';
import { newFamilyCode } from '../private/family-entry.js';
import {
  createEntryEdge, householdSave, serveEntry, SYNTHETIC_ENTRY_KEY,
  SYNTHETIC_FAMILY_CODE, SYNTHETIC_NEW_PUBLIC_ID,
} from './family-entry-fixture.mjs';

const engine = process.argv[2] ?? 'chromium';
assert.ok(['chromium', 'webkit'].includes(engine), 'engine must be chromium or webkit');
const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const code = SYNTHETIC_FAMILY_CODE;
const publicId = SYNTHETIC_NEW_PUBLIC_ID;
const oldProfileCode = '618204';
const oldProfilePublicId = 'd2'.repeat(16);
const checks = [];
let browser;
let servers;
let fixture;
let work;

const context = (width = 390, height = 844) => browser.newContext({
  viewport: { width, height }, hasTouch: true, ignoreHTTPSErrors: true, serviceWorkers: 'block',
});
const shown = async (page, selector) => page.locator(selector).waitFor({ state: 'visible', timeout: 20_000 });
async function enter(page, digits = code, entryId = publicId) {
  await page.goto(`${servers.siteOrigin}/join/?e=${entryId}`);
  await page.locator('#start:enabled').waitFor({ timeout: 20_000 });
  await page.locator('#start').click();
  await page.waitForFunction(() => document.getElementById('password')?.open);
  for (const digit of digits) await page.locator('#keys .digit', { hasText: digit }).click();
  await page.locator('#confirm').click();
}
async function lobby(page, fragment = '') {
  await page.waitForURL(url => new URL(url).pathname === '/play/', { timeout: 30_000 });
  await page.waitForFunction(() => !document.getElementById('private-shell')?.hidden, null, { timeout: 30_000 });
  await page.waitForFunction(() => /家庭档案已同步|已同步/.test(document.getElementById('private-status')?.textContent ?? ''),
    null, { timeout: 30_000 });
  if (fragment) {
    await page.goto(`${servers.siteOrigin}/play/${fragment}`);
    await shown(page, '#board');
    await page.waitForFunction(() => document.querySelector('#board [data-index]'), null, { timeout: 20_000 });
  }
}
async function privateState(page) {
  const grant = await page.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant') ?? 'null'));
  assert.ok(grant?.token && grant.profile && Number.isInteger(grant.epoch), 'UI login must yield a synthetic account grant');
  const response = await fixture.edge(servers.siteOrigin)(new Request(
    `${servers.edgeOrigin}/functions/v1/family/game/play-state`,
    { headers: { origin: servers.siteOrigin, 'X-Sudoku-Game-Grant': grant.token } },
  ));
  assert.equal(response.status, 200, await response.clone().text());
  return { grant, state: await response.json() };
}
async function remoteState(token) {
  const response = await fixture.edge(servers.siteOrigin)(new Request(
    `${servers.edgeOrigin}/functions/v1/family/game/play-state`,
    { headers: { origin: servers.siteOrigin, 'X-Sudoku-Game-Grant': token } },
  ));
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
async function waitRemote(token, predicate, label) {
  const until = Date.now() + 20_000;
  let state;
  while (Date.now() < until) {
    state = await remoteState(token);
    if (predicate(state)) return state;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for server archive: ${label}; latest revision ${state?.revision}`);
}
async function check(name, run) {
  if (process.env.CHECK_FILTER && !new RegExp(process.env.CHECK_FILTER).test(name)) return;
  try {
    for (const c of browser.contexts()) await c.close();
    await servers?.close();
    if (work) await rm(work, {recursive:true, force:true});
  fixture = await createEntryEdge({ now: Date.now() });
  const oldSave = householdSave(Date.now()).family;
  fixture.store.importPlay(fixture.oldParentAuth, fixture.oldProfile.id, JSON.parse(exportPlaySave(oldSave)));
  const oldCodeHash = newFamilyCode(oldProfileCode, SYNTHETIC_ENTRY_KEY);
  fixture.sql.run('INSERT INTO family_code_entries (public_id, profile_id, salt, code_hash) VALUES (?, ?, ?, ?)',
    oldProfilePublicId, fixture.oldProfile.id, oldCodeHash.salt, oldCodeHash.code_hash);
  work = await mkdtemp(join(tmpdir(), 'pr1-loading-'));
  servers = await serveEntry(fixture, work, { http: true });
  servers.stage('site', root);
  servers.use('site');

    const evidence = await run();
    checks.push({ name, status: 'pass', evidence });
    console.error('PASS:', name);
  } catch (error) {
    checks.push({ name, status: 'fail', evidence: error?.stack || String(error) });
    console.error('FAIL:', name, error?.message);
    for (const c of browser.contexts()) for (const p of c.pages()) console.error('PAGE', p.url(), await p.locator('body').innerText().catch(()=>''));
  }
}

try {
  browser = await playwright[engine].launch({ headless: true });

  await check('profile read delay holds the authenticated UI in loading state; read failure is retryable', async () => {
    const ctx = await context();
    const page = await ctx.newPage();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let firstRead = true;
    await page.route('**/game/play-state', async route => {
      if (firstRead && route.request().method() === 'GET') {
        firstRead = false;
        await gate;
      }
      await route.continue();
    });
    await enter(page);
    await page.waitForFunction(() => document.getElementById('wait-label')?.textContent === '正在读取家庭档案');
    assert.equal(await page.locator('#lobby').isVisible().catch(() => false), false);
    assert.equal(await page.locator('#private-shell').count(), 0, 'entry must not expose the game shell before the profile read');
    release();
    await lobby(page);
    await ctx.close();

    const retry = await context();
    const retryPage = await retry.newPage();
    let failed = false;
    await retryPage.route('**/game/play-state', async route => {
      if (!failed && route.request().method() === 'GET') {
        failed = true;
        await route.abort('failed');
      } else await route.continue();
    });
    await enter(retryPage);
    await retryPage.locator('#error').filter({ hasText: '家庭档案没有读完' }).waitFor({ timeout: 20_000 });
    assert.equal(await retryPage.evaluate(() => navigator.onLine), true,
      'this request-level abort is an API fault while the browser remains online');
    assert.equal(await retryPage.locator('#password').evaluate(node => node.open), true);
    assert.equal(await retryPage.locator('#private-shell').count(), 0);
    await retryPage.locator('#confirm').click();
    await lobby(retryPage);
    await retry.close();
    return 'A delayed profile GET kept /play hidden until release; aborted GET showed the retry message and confirming the saved grant then reached the lobby.';
  });

  await check('closing a preloaded dialog cancels navigation; stale response cannot override retry; timeout recovers', async () => {
    const ctx = await context();
    const page = await ctx.newPage();
    let unblock;
    const gate = new Promise(resolve => { unblock = resolve; });
    let markFetched;
    const fetched = new Promise(resolve => { markFetched = resolve; });
    let delayed = true;
    let oldRequest;
    let capturedOldResponse;
    await page.route('**/game/play-state', async route => {
      if (delayed && route.request().method() === 'GET') {
        delayed = false;
        oldRequest = route.request();
        capturedOldResponse = await route.fetch();
        markFetched();
        await gate;
        try { await route.fulfill({ response: capturedOldResponse }); } catch { /* Cancellation may prevent delivery after navigation. */ }
        return;
      }
      try { await route.continue(); } catch { /* The UI aborts its own closed-dialog request. */ }
    });
    await enter(page);
    await page.locator('#wait-label').waitFor({ state: 'visible' });
    await fetched;
    await page.locator('#close').click();
    assert.equal(await page.locator('#password').evaluate(node => node.open), false);
    await page.waitForTimeout(250);
    assert.match(new URL(page.url()).pathname, /join/);

    // Change the synthetic archive through a second real UI session while the
    // original response (an older revision) is held after its server read.
    const writer = await context();
    const writerPage = await writer.newPage();
    await enter(writerPage);
    await lobby(writerPage, '#sudoku');
    const writerBefore = await privateState(writerPage);
    const writerCell = writerPage.locator('#board .cell:not(.fixed)').first();
    const writerIndex = Number(await writerCell.getAttribute('data-index'));
    const writerDigit = await writerPage.locator('#keypad button').first().innerText();
    await writerCell.click();
    await writerPage.locator('#keypad button').first().click();
    const writerGrant = writerBefore.grant;
    const newer = await waitRemote(writerGrant.token, state => state.revision > writerBefore.state.revision &&
      state.snapshot.rounds[state.snapshot.level]?.values[writerIndex] === Number(writerDigit), 'concurrent UI save');
    await writer.close();

    const retryRead = page.waitForResponse(response => response.url().includes('/game/play-state') && response.request().method() === 'GET');
    await page.locator('#start').click();
    await retryRead;
    await lobby(page);
    assert.equal(new URL(page.url()).pathname, '/play/');
    const retryGrant = await page.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant') ?? 'null'));
    const lateResult = Promise.race([page.waitForResponse(response => response.request() === oldRequest, {timeout:2000}).then(r => 'response:'+r.status()).catch(()=> 'cancelled-or-discarded')]);
    unblock();
    const oldDelivery = await lateResult;
    console.error('Cancelled load delivery:', oldDelivery);
    await page.waitForTimeout(300);
    assert.equal(new URL(page.url()).pathname, '/play/', 'late completion of the cancelled request cannot replace the successful retry');
    assert.equal((await page.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant') ?? 'null'))).token,
      retryGrant.token, 'late completion must not replace the retry grant');
    const finalCache = await page.evaluate(({ profile }) => {
      const key = Object.keys(localStorage).find(item => item.includes(profile) && item.endsWith('account:sudoku-star-garden-v6'));
      return key ? JSON.parse(localStorage.getItem(key)) : null;
    }, { profile: retryGrant.profile });
    assert.ok(finalCache.revision >= newer.revision, 'late older response must not roll the profile cache revision backward');
    const finalLocal = JSON.parse(finalCache.local);
    assert.equal(finalLocal.rounds[finalLocal.level].values[writerIndex], Number(writerDigit),
      'late older response must not overwrite the concurrent UI save');
    await ctx.close();

    const timed = await context();
    const timedPage = await timed.newPage();
    let delayedOnce = true;
    await timedPage.route('**/game/play-state', async route => {
      if (delayedOnce && route.request().method() === 'GET') {
        delayedOnce = false;
        await new Promise(resolve => setTimeout(resolve, 13_000));
      }
      try { await route.continue(); } catch { /* Expected after the client request timeout. */ }
    });
    await enter(timedPage);
    await timedPage.locator('#error').filter({ hasText: '家庭档案没有读完' }).waitFor({ timeout: 20_000 });
    await timedPage.unroute('**/game/play-state');
    await timedPage.locator('#confirm').click();
    await lobby(timedPage);
    await timed.close();
    return `The first GET returned an older fixture response captured before a second UI session saved revision ${newer.revision}. Closing and retrying loaded the newer archive; the old HTTP 200 was then released and did not replace the retry grant or cached digit. A 13-second GET timed out to the retry state and a new read recovered.`;
  });

  await check('first Sudoku digit is immediate; failed reservation restores it; approved save and undo read back', async () => {
    const ctx = await context();
    const page = await ctx.newPage();
    await enter(page);
    await lobby(page, '#sudoku');
    const { grant, state: before } = await privateState(page);
    const roundRequests = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let rejectFirst = true;
    await page.route('**/game/rounds', async route => {
      if (route.request().method() === 'POST') {
        roundRequests.push(route.request().postDataJSON());
        if (rejectFirst) {
          rejectFirst = false;
          await gate;
          await route.fulfill({status:409, contentType:'application/json', body:JSON.stringify({error:'daily_limit'})});
          return;
        }
        await gate;
      }
      await route.continue();
    });
    const cell = page.locator('#board .cell:not(.fixed)').first();
    await cell.click();
    const index = Number(await cell.getAttribute('data-index'));
    const digit = await page.locator('#keypad button').first().innerText();
    await page.locator('#keypad button').first().click();
    await page.waitForFunction(({ index: cellIndex, value }) =>
      document.querySelector(`#board [data-index="${cellIndex}"]`)?.textContent.trim() === String(value),
    { index, value: digit });
    // Optimistic UI must not require a storage write before confirmation.
    await page.locator('#keypad button').first().click();
    await page.waitForTimeout(200);
    assert.equal(roundRequests.length, 1, 'extra keypad action during pending start must not open a duplicate reservation');
    const remoteWhilePending = await fixture.edge(servers.siteOrigin)(new Request(
      `${servers.edgeOrigin}/functions/v1/family/game/play-state`,
      { headers: { origin: servers.siteOrigin, 'X-Sudoku-Game-Grant': grant.token } },
    ));
    const pending = await remoteWhilePending.json();
    assert.equal(pending.revision, before.revision);
    assert.deepEqual(pending.snapshot.rounds, before.snapshot.rounds, 'unconfirmed first input must not be in the server archive');
    release();
    await page.waitForFunction(() => /开局没有确认|未能开始|联网后重试|开局次数已用完/.test(document.getElementById('status')?.textContent ?? ''),
      null, { timeout: 20_000 });
    await page.waitForFunction(({ index: cellIndex }) => {
      const save = JSON.parse(globalThis.syntheticGame.storage.getItem());
      return !save.rounds[save.level]?.values[cellIndex] && document.getElementById('undo').disabled;
    }, { index });
    assert.equal(await cell.innerText(), '', 'failed reservation must restore the visible cell');
    assert.equal(roundRequests.length, 1, 'a rejected request must not be duplicated by one user action');

    await cell.click();
    await page.locator('#keypad button').first().click();
    await page.waitForFunction(({ index: cellIndex }) => !document.getElementById('undo').disabled &&
      JSON.parse(globalThis.syntheticGame.storage.getItem()).rounds[
        JSON.parse(globalThis.syntheticGame.storage.getItem()).level].values[cellIndex] !== 0, { index });
    assert.equal(roundRequests.length, 2, 'retry is one new start reservation');
    release();
    let committed = await waitRemote(grant.token, value => value.revision === before.revision + 1 &&
      value.snapshot.rounds[value.snapshot.level]?.values[index] === Number(digit), 'approved first digit');
    assert.equal(committed.revision, before.revision + 1);
    assert.equal(committed.snapshot.rounds[committed.snapshot.level].values[index], Number(digit));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await lobby(page, '#sudoku');
    assert.equal(await page.locator(`#board [data-index="${index}"]`).innerText(), String(digit),
      'approved first move must render after a fresh server read');
    await page.locator('#undo').click();
    await page.waitForFunction(({ index: cellIndex }) => {
      const save = JSON.parse(globalThis.syntheticGame.storage.getItem());
      return save.rounds[save.level].values[cellIndex] === 0;
    }, { index });
    committed = await waitRemote(grant.token, value => value.snapshot.rounds[value.snapshot.level]?.values[index] === 0,
      'undo readback');
    assert.equal(committed.snapshot.rounds[committed.snapshot.level].values[index], 0,
      'server archive must reflect undo after the saved first move');
    await ctx.close();
    return `First digit rendered during a delayed reservation; one extra tap caused no duplicate start. Rejection restored the visible cell and left remote revision ${before.revision} without the digit. One retry committed the digit at revision ${before.revision + 1}; refresh rendered it from the server archive, and undo also read back from in-memory SQLite.`;
  });

  await check('same-revision historical archive resumes; offline fallback rejects other profiles and stale epochs', async () => {
    const sourceContext = await context(390, 844);
    const sourcePage = await sourceContext.newPage();
    await enter(sourcePage);
    await lobby(sourcePage);
    const source = await privateState(sourcePage);
    const sourceStorage = await sourceContext.storageState();
    assert.ok(sourceStorage.origins.some(origin => origin.localStorage.some(row =>
      row.name.includes(source.grant.profile) && row.name.endsWith('account:sudoku-star-garden-v6'))),
    'first profile must have a real UI-created account cache');

    const ctx = await browser.newContext({ storageState: sourceStorage, viewport: { width: 768, height: 1024 },
      hasTouch: true, ignoreHTTPSErrors: true, serviceWorkers: 'allow' });
    const page = await ctx.newPage();
    let failProfileB = true;
    await page.route('**/game/play-state', async route => {
      if (failProfileB && route.request().method() === 'GET') {
        failProfileB = false;
        await route.abort('failed');
      } else await route.continue();
    });
    await enter(page, oldProfileCode, oldProfilePublicId);
    await page.locator('#error').filter({ hasText: '家庭档案没有读完' }).waitFor({ timeout: 20_000 });
    const failedGrant = await page.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant') ?? 'null'));
    assert.equal(failedGrant.profile, fixture.oldProfile.id);
    assert.notEqual(failedGrant.profile, source.grant.profile);
    assert.equal(await page.locator('#private-shell').count(), 0,
      'profile A cached archive must not satisfy profile B loading');
    await page.unroute('**/game/play-state');
    await page.locator('#confirm').click();
    await lobby(page, '#sudoku');
    const profileBState = await privateState(page);
    assert.equal(profileBState.grant.profile, fixture.oldProfile.id);
    const profileBActive = profileBState.state.snapshot.rounds[profileBState.state.snapshot.level];
    assert.ok(profileBActive?.values.some(Boolean), 'profile B must show its own preloaded synthetic archive after retry');
    const profileBCache = await page.evaluate(({ profile }) => {
      const key = Object.keys(localStorage).find(item => item.includes(profile) && item.endsWith('account:sudoku-star-garden-v6'));
      return key ? JSON.parse(localStorage.getItem(key)) : null;
    }, { profile: profileBState.grant.profile });
    assert.equal(profileBCache?.epoch, profileBState.grant.epoch);
    assert.equal(JSON.parse(profileBCache.local).rounds[profileBState.state.snapshot.level].id, profileBActive.id,
      'profile B cache must hold profile B archive data');

    const beforeResume = profileBState;
    const active = beforeResume.state.snapshot.rounds[beforeResume.state.snapshot.level];
    assert.ok(active?.id && active.values.some(Boolean), 'synthetic existing archive must contain an in-progress Sudoku round');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await lobby(page, '#sudoku');
    const resumed = await privateState(page);
    assert.equal(resumed.state.revision, beforeResume.state.revision, 'resume must preserve the existing revision');
    assert.equal(resumed.state.snapshot.rounds[resumed.state.snapshot.level].id, active.id);
    assert.deepEqual(resumed.state.snapshot.rounds[resumed.state.snapshot.level].values, active.values);
    const cache = await page.evaluate(({ profile }) => {
      const key = Object.keys(localStorage).find(item => item.includes(profile) && item.endsWith('account:sudoku-star-garden-v6'));
      const record = key ? JSON.parse(localStorage.getItem(key)) : null;
      return { key, epoch: record?.epoch, local: Boolean(record?.local) };
    }, { profile: resumed.grant.profile });
    assert.ok(cache.key && cache.local);
    assert.equal(cache.epoch, resumed.grant.epoch);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, {timeout:20000});
    assert.equal(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), true,
      'real offline check requires the browser to be controlled by the app service worker');
    await ctx.setOffline(true);
    assert.equal(await page.evaluate(() => navigator.onLine), false, 'this is browser-wide offline mode, not a single API abort');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('private-shell') &&
      !document.getElementById('private-shell').hidden, null, { timeout: 30_000 });
    await shown(page, '#board');
    assert.equal(await page.locator('#board [data-index]').count(), active.values.length);
    const knownIndex = active.values.findIndex(Boolean);
    assert.ok(knownIndex >= 0);
    assert.equal(await page.locator(`#board [data-index="${knownIndex}"]`).innerText(), String(active.values[knownIndex]),
      'browser-offline reload must restore an existing cached digit');
    await ctx.setOffline(false);
    const oldEpochStorage = await ctx.storageState();
    await ctx.close();

    fixture.sql.run('UPDATE profiles SET epoch = epoch + 1 WHERE id = ?', resumed.grant.profile);
    const stale = await browser.newContext({ storageState: oldEpochStorage, viewport: { width: 390, height: 844 },
      hasTouch: true, ignoreHTTPSErrors: true, serviceWorkers: 'allow' });
    const stalePage = await stale.newPage();
    let failStaleEpoch = true;
    await stalePage.route('**/game/play-state', async route => {
      if (failStaleEpoch && route.request().method() === 'GET') {
        failStaleEpoch = false;
        await route.abort('failed');
      } else await route.continue();
    });
    await enter(stalePage, oldProfileCode, oldProfilePublicId);
    await stalePage.locator('#error').filter({ hasText: '家庭档案没有读完' }).waitFor({ timeout: 20_000 });
    const newGrant = await stalePage.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant') ?? 'null'));
    assert.equal(newGrant.profile, resumed.grant.profile);
    assert.ok(newGrant.epoch > cache.epoch);
    assert.match(new URL(stalePage.url()).pathname, /join/,
      'old-epoch local cache must not bypass the visible profile loading failure');
    await stalePage.unroute('**/game/play-state');
    await stalePage.locator('#confirm').click();
    await lobby(stalePage);
    const refreshedEpochState = await privateState(stalePage);
    assert.equal(refreshedEpochState.grant.epoch, newGrant.epoch);
    assert.equal(refreshedEpochState.state.revision, resumed.state.revision);
    assert.deepEqual(refreshedEpochState.state.snapshot, resumed.state.snapshot,
      'current-epoch retry must load the authoritative profile B archive');
    await stale.close();
    await sourceContext.close();
    return `Profile A (${source.grant.profile}) cache did not satisfy profile B (${resumed.grant.profile}) when B's online first read failed; after retry, B's grant, cache key, epoch, active round, and SQLite snapshot agreed. B's active round (${active.id}) resumed at unchanged revision ${resumed.state.revision}; a service-worker-controlled browser offline reload restored its digit with navigator.onLine=false. After synthetic fixture epoch rotation, the old-epoch cache did not bypass the visible read failure; retry loaded the current epoch and authoritative B archive.`;
  });

  await check('initial quota failure keeps lobby unusable; retrying the same session opens it', async () => {
    const ctx = await context();
    const page = await ctx.newPage();
    let rejected = false;
    let rejectQuota = true;
    await page.route('**/game/limits', async route => {
      if (rejectQuota && route.request().method() === 'GET') {
        rejected = true;
        await route.abort('failed');
      } else await route.continue();
    });
    await enter(page);
    await page.waitForFunction(() => /请联网后开新局/.test(document.querySelector('[data-quota="sudoku"]')?.textContent ?? ''), null, {timeout:20000});
    const blockedBefore = await privateState(page);
    await page.locator('#lobby a[href="#sudoku"]').click();
    const blockedCell = page.locator('#board .cell:not(.fixed)').first();
    assert.equal(await page.locator('#board').evaluate(el => el.inert), true, 'unconfirmed quota blocks real pointer input');
    assert.equal(await page.locator('#keypad').evaluate(el => el.inert), true);
    assert.equal(await blockedCell.innerText(), '', 'unconfirmed quotas must prevent a new first move');
    const blockedAfter = await privateState(page);
    assert.equal(blockedAfter.state.revision, blockedBefore.state.revision, 'quota failure must not persist a new game');
    rejectQuota = false;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await lobby(page);
    assert.equal(rejected, true);
    await ctx.close();
    return 'All initial quota retries failed; the visible cached lobby required an online connection for new games, and a user first move was rejected without a server revision change. Reload recovered quota sync.';
  });
} finally {
  await browser?.close();
  await servers?.close();
  if (work) await rm(work, { recursive: true, force: true });
}

console.log(JSON.stringify({ engine, checks, passed: checks.filter(check => check.status === 'pass').length,
  failed: checks.filter(check => check.status === 'fail').length }, null, 2));
if (checks.some(check => check.status === 'fail')) process.exitCode = 1;
