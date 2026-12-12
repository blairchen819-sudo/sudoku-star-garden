import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import playwright from 'playwright';

const engine = process.argv[2] ?? 'webkit';
const dist = new URL('../dist/', import.meta.url);
const html = await readFile(new URL('play/index.html', dist), 'utf8');
const dialogs = /<div class="star-dialogs">[\s\S]*?<\/dialog>\s*<\/div>/.exec(html)[0];
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  if (path === '/fixture') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
      .end('<button id="star-album-open">星座</button>' + dialogs);
    return;
  }
  if (!/^\/[\w/-]+\.js$/.test(path)) return response.writeHead(404).end();
  try {
    const source = await readFile(new URL(path.slice(1), dist));
    response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(source);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    response.writeHead(404).end();
  }
}).listen(0, '127.0.0.1');

let browser;
try {
  await once(server, 'listening');
  browser = await playwright[engine].launch({ headless: true });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/fixture');
  const outcome = await page.evaluate(async () => {
    const { createAccountSync } = await import('/account-sync.js');
    const { backupFamilyStars, clearProfileQueues, localGrantClosed, profilePrefix, starBackupKey } = await import('/client.js');
    const { readFamily, serializeFamily } = await import('/play/family.js');
    const { setupFamilyStars } = await import('/play/family-stars.js');
    const healthy = readFamily(null, true);
    const snapshot = JSON.parse(serializeFamily(healthy));
    const key = profile => profilePrefix(profile) + 'account:sudoku-star-garden-v6';
    const a = key('synthetic-alpha');
    const b = key('synthetic-beta');
    const album = a + ':constellations';
    const sibling = b + ':constellations';
    const oldGrant = { profile: 'synthetic-alpha', epoch: 3 };
    const newGrant = { ...oldGrant, epoch: 4 };
    const siblingData = JSON.stringify({ epoch: 3, base: { counts: { 'constellation-cas': 2 } } });
    const previousSeed = '1'.repeat(32);
    const previousAlbum = { epoch: 3, base: { counts: { 'constellation-ori': 3 } }, seed: previousSeed };
    const oldRecord = JSON.stringify({ epoch: 3, revision: 7, local: '{broken json' });
    const calls = [];
    const notices = [];
    const adopt = [];
    function sync(key, grant) {
      return createAccountSync({ key, grant,
        request: async (path, method, body) => { calls.push([path, method, body]); return { revision: 7, snapshot }; },
        beforeAdopt: async save => { adopt.push(save.version); },
        changed: () => notices.push('view'),
      });
    }
    localStorage.setItem(a, oldRecord);
    localStorage.setItem(b, oldRecord);
    localStorage.setItem(sibling, siblingData);
    const old = sync(a, oldGrant);
    const beforeRepair = old.readStars();
    const recovered = await old.sync();
    const local = JSON.parse(old.storage.getItem());
    localStorage.setItem(album, JSON.stringify(previousAlbum));
    const fresh = sync(a, newGrant);
    const view = setupFamilyStars(a, { account: true, accountEpoch: 4, readStars: fresh.readStars }, () => {});
    view.refresh(healthy);
    const rendered = document.getElementById('star-album-progress').textContent;
    const newAlbum = JSON.parse(localStorage.getItem(album));
    old.clear();
    const oldClosePreservesNew = localStorage.getItem(album) === JSON.stringify(newAlbum);

    localStorage.setItem(a, oldRecord);
    localStorage.setItem(album, JSON.stringify(previousAlbum));
    clearProfileQueues(localStorage, oldGrant.profile, { epoch: newGrant.epoch });
    const epochCleared = localStorage.getItem(a) === null && localStorage.getItem(album) === null;
    const oldClosed = localGrantClosed(localStorage, oldGrant);
    const newOpen = !localGrantClosed(localStorage, newGrant);
    view.refresh(healthy);
    fresh.clear();
    const reloginPreserved = JSON.parse(localStorage.getItem(album))?.epoch === newGrant.epoch;
    localStorage.setItem(album, JSON.stringify({ base: previousAlbum.base, seed: previousSeed }));
    clearProfileQueues(localStorage, oldGrant.profile, { epoch: newGrant.epoch });
    const unversionedCleared = localStorage.getItem(album) === null;
    localStorage.setItem(album, JSON.stringify({ seed: previousSeed }));
    old.clear();
    const unversionedRevokeCleared = localStorage.getItem(album) === null;
    const siblingUntouched = localStorage.getItem(sibling) === siblingData && localStorage.getItem(b) === oldRecord;
    const pending = 'fixture-unconfirmed-old-round';
    const saved = { ...snapshot, constellations: { ...previousAlbum.base, seed: previousSeed, pending: [pending] } };
    localStorage.setItem(a, JSON.stringify({ epoch: newGrant.epoch, revision: 7, local: JSON.stringify(saved) }));
    const backup = starBackupKey(a);
    backupFamilyStars(localStorage);
    const archived = JSON.parse(localStorage.getItem(backup));
    // An old tab can replace the account snapshot while the separate portal copy is present.
    localStorage.setItem(a, JSON.stringify({ epoch: newGrant.epoch, revision: 8, local: JSON.stringify(snapshot) }));
    const resumed = sync(a, newGrant);
    const restored = setupFamilyStars(a,
      { account: true, accountEpoch: newGrant.epoch, readStars: resumed.readStars, clearStars: resumed.clearStars }, () => {});
    restored.refresh(healthy);
    const keptPending = JSON.parse(localStorage.getItem(album)).base.pending;
    const backupConsumed = localStorage.getItem(backup) === null;
    localStorage.setItem(a, JSON.stringify({ epoch: newGrant.epoch, revision: 7, local: JSON.stringify(saved) }));
    backupFamilyStars(localStorage);
    const staysConsumed = localStorage.getItem(backup) === null;
    const cleanup = [3, 4, 5, null].map(epoch => {
      const raw = JSON.stringify({ ...archived, epoch });
      localStorage.setItem(backup, raw);
      resumed.clearStars([]);
      return localStorage.getItem(backup) === (epoch === 5 ? raw : null);
    });
    localStorage.setItem(backup, JSON.stringify(archived));
    clearProfileQueues(localStorage, newGrant.profile, { epoch: newGrant.epoch + 1 });
    const revokedBackup = localStorage.getItem(backup) === null;
    const closeKey = key('synthetic-relogin');
    const closeGrant = { ...oldGrant, profile: 'synthetic-relogin' };
    const closeBackup = starBackupKey(closeKey);
    const pendingCards = { 'waiting-card': true };
    const confirmedCards = { 'owed-card': { at: 1796551200000, legacy: false } };
    const legacyRecord = { epoch: closeGrant.epoch, revision: 7, local: JSON.stringify(saved),
      draft: snapshot, pending: { operation_id: 'retained-operation', revision: 7, snapshot },
      openings: [snapshot], starPending: pendingCards, starConfirmed: confirmedCards, starHistory: saved.constellations };
    localStorage.setItem(closeKey, JSON.stringify(legacyRecord));
    let afterCloseRequests = 0;
    const relogin = () => createAccountSync({ key: closeKey, grant: closeGrant,
      request: async () => { afterCloseRequests++; return { revision: 7, snapshot }; },
      beforeAdopt: async () => {}, changed: () => {} });
    const savedBackup = JSON.stringify({ epoch: closeGrant.epoch, legacy: saved.constellations });
    localStorage.setItem(closeBackup, savedBackup);
    const retired = relogin();
    retired.clear();
    retired.storage.setItem(closeKey, JSON.stringify(snapshot));
    await retired.sync();
    const closeBytes = localStorage.getItem(closeKey) === JSON.stringify(legacyRecord);
    const closeBackupBytes = localStorage.getItem(closeBackup) === savedBackup;
    const signedIn = relogin();
    const stagedProgress = signedIn.readStars();
    signedIn.clearStars(['owed-card']);
    const appliedProgress = signedIn.readStars();
    const closeBackupConsumed = localStorage.getItem(closeBackup) === null;

    const mixedGrant = { ...oldGrant, profile: 'synthetic-mixed' };
    const mixedKey = key(mixedGrant.profile);
    const mixedBackup = starBackupKey(mixedKey);
    const sample = { epoch: mixedGrant.epoch, legacy: saved.constellations,
      confirmed: { consumed: { at: 1, legacy: true }, owed: { at: 2, legacy: true } },
      pending: { 'old-1': true, 'old-2': true } };
    // An r8 tab may have archived its progress without a current account record.
    localStorage.setItem(mixedBackup, JSON.stringify(sample));
    const aTab = createAccountSync({ key: mixedKey, grant: mixedGrant });
    aTab.clear();
    let beginPull;
    let resumeMixed;
    const began = new Promise(resolve => { beginPull = resolve; });
    const paused = new Promise(resolve => { resumeMixed = resolve; });
    const bTab = createAccountSync({ key: mixedKey, grant: mixedGrant, changed: () => {}, beforeAdopt: async () => {},
      async request() { beginPull(); await paused; return { revision: 1, snapshot }; } });
    bTab.storage.setItem(mixedKey, JSON.stringify(snapshot), { starRoundId: 'b-new' });
    await began;
    const pendingWrite = bTab.sync();
    bTab.clearStars(['consumed']);
    const mixedDuring = bTab.readStars();
    const mixedStripped = localStorage.getItem(mixedBackup) === null;
    resumeMixed();
    await pendingWrite;
    const mixedAfter = bTab.readStars();
    localStorage.removeItem(mixedKey);
    localStorage.setItem(mixedBackup, JSON.stringify(sample));
    bTab.clearStars(['consumed']);
    const partialBackup = JSON.parse(localStorage.getItem(mixedBackup));

    localStorage.setItem(mixedKey, JSON.stringify({ epoch: mixedGrant.epoch, local: JSON.stringify(snapshot),
      starConfirmed: { owed: { at: 3, legacy: false } } }));
    const mixedPriority = bTab.readStars().confirmed.owed;
    localStorage.setItem(mixedBackup, JSON.stringify({ ...sample, epoch: mixedGrant.epoch + 1 }));
    const higherBackup = localStorage.getItem(mixedBackup);
    bTab.clearStars(['owed']);
    const higherUntouched = localStorage.getItem(mixedBackup) === higherBackup;
    const startupKey = key('synthetic-startup');
    const startupGrant = { ...oldGrant, profile: 'synthetic-startup' };
    const startupBackup = starBackupKey(startupKey);
    localStorage.setItem(startupKey, JSON.stringify({ epoch: startupGrant.epoch, revision: 7, local: JSON.stringify(saved) }));
    const originalSetter = Storage.prototype.setItem;
    let called = 0;
    let firstRequestBackup;
    const startup = createAccountSync({
      key: startupKey, grant: startupGrant, beforeAdopt: async () => {}, changed: () => {},
      async request() {
        called++;
        firstRequestBackup ??= JSON.parse(localStorage.getItem(startupBackup));
        return { revision: 8, snapshot };
      },
    });
    let backupFailure;
    try {
      Storage.prototype.setItem = function (key, value) {
        if (key === startupBackup) throw new DOMException('synthetic quota', 'QuotaExceededError');
        return originalSetter.call(this, key, value);
      };
      await startup.sync();
    } catch (error) { backupFailure = error.name; }
    finally { Storage.prototype.setItem = originalSetter; }
    const heldCalls = called;
    const started = await startup.sync();

    const rebaseKey = key('synthetic-rebase');
    const rebaseGrant = { ...oldGrant, profile: 'synthetic-rebase' };
    const round = 'fixture-unconfirmed-rebase-round';
    const scored = structuredClone(snapshot);
    scored.completed.push(round);
    scored.rewards.months['2026-12'] = {
      completions: [{ roundId: round, source: 'sudoku', points: 3, at: 1796551200000 }], redemptions: [],
    };
    const rebased = [];
    for (const base of [undefined, snapshot]) {
      localStorage.setItem(rebaseKey, JSON.stringify({
        epoch: 3, revision: 1, base, local: JSON.stringify(scored), starPending: { [round]: true },
        pending: { operation_id: 'fixture-rebase', revision: 1, snapshot: scored },
      }));
      let startedPull;
      let resumePull;
      const pulling = new Promise(resolve => { startedPull = resolve; });
      const pull = new Promise(resolve => { resumePull = resolve; });
      const adapter = createAccountSync({
        key: rebaseKey, grant: rebaseGrant, beforeAdopt: async () => {}, changed: () => {},
        async request(_path, method) {
          if (method === 'PUT') return { revision: 3, duplicate: true };
          startedPull();
          await pull;
          return { revision: 3, snapshot };
        },
      });
      const other = createAccountSync({ key: rebaseKey, grant: rebaseGrant });
      const pendingWrite = adapter.sync();
      await pulling;
      const during = other.readStars();
      resumePull();
      await pendingWrite;
      rebased.push({ during: Object.hasOwn(during.confirmed, round), after: Object.hasOwn(other.readStars().confirmed, round) });
    }
    return {
      beforeRepair, recovered, local, snapshot, calls, notices, adopt, rendered, newEpoch: newAlbum.epoch,
      discardedSeed: newAlbum.seed !== previousSeed, oldClosePreservesNew, epochCleared, oldClosed, newOpen,
      reloginPreserved, unversionedCleared, unversionedRevokeCleared, siblingUntouched,
      closeBytes, closeBackupBytes, afterCloseRequests, stagedProgress, appliedProgress, closeBackupConsumed,
      mixedDuring, mixedAfter, mixedStripped, partialBackup, mixedPriority, higherUntouched,
      archived, keptPending, pending, backupConsumed, staysConsumed, revokedBackup, cleanup, rebased,
      firstRequestBackup, backupFailure, heldCalls, started,
    };
  });
  assert.deepEqual(outcome.beforeRepair, { legacy: undefined, confirmed: {}, pending: {} });
  assert.equal(outcome.recovered, true);
  assert.deepEqual(outcome.local, outcome.snapshot);
  assert.deepEqual(outcome.calls, [['/game/play-state', undefined, undefined]]);
  assert.deepEqual(outcome.notices, ['view']);
  assert.deepEqual(outcome.adopt, [4]);
  assert.equal(outcome.rendered, '已收集 0 / 36');
  assert.equal(outcome.newEpoch, 4);
  for (const field of ['discardedSeed', 'oldClosePreservesNew', 'epochCleared', 'oldClosed', 'newOpen',
    'reloginPreserved', 'unversionedCleared', 'unversionedRevokeCleared', 'siblingUntouched',
    'closeBytes', 'closeBackupBytes', 'closeBackupConsumed', 'mixedStripped', 'higherUntouched']) assert.equal(outcome[field], true, field);
  assert.equal(outcome.afterCloseRequests, 0);
  assert.deepEqual(outcome.stagedProgress, { legacy: outcome.archived.legacy,
    confirmed: { 'owed-card': { at: 1796551200000, legacy: false } }, pending: { 'waiting-card': true } });
  assert.deepEqual(outcome.appliedProgress, { ...outcome.stagedProgress, confirmed: {} });
  const keptMixed = { legacy: outcome.archived.legacy, confirmed: { owed: { at: 2, legacy: true } },
    pending: { 'old-1': true, 'old-2': true, 'b-new': true } };
  assert.deepEqual(outcome.mixedDuring, keptMixed);
  assert.deepEqual(outcome.mixedAfter, keptMixed);
  assert.deepEqual(outcome.partialBackup, { epoch: 3, legacy: keptMixed.legacy, confirmed: keptMixed.confirmed,
    pending: { 'old-1': true, 'old-2': true } });
  assert.deepEqual(outcome.mixedPriority, { at: 3, legacy: false });
  assert.deepEqual(Object.keys(outcome.archived).sort(), ['epoch', 'legacy']);
  assert.equal(outcome.archived.epoch, 4);
  assert.deepEqual(outcome.keptPending, [outcome.pending]);
  for (const field of ['backupConsumed', 'staysConsumed', 'revokedBackup']) assert.equal(outcome[field], true, field);
  assert.deepEqual(outcome.cleanup, [true, true, true, true]);
  assert.deepEqual(outcome.rebased, [{ during: false, after: false }, { during: false, after: false }]);
  assert.equal(outcome.backupFailure, 'QuotaExceededError');
  assert.equal(outcome.heldCalls, 0);
  assert.equal(outcome.started, true);
  assert.deepEqual(outcome.firstRequestBackup, { ...outcome.archived, epoch: 3 });
  console.log(engine + ': clearStars removes stale, equal or invalid epoch backups and keeps the newer epoch');
  console.log(engine + ': only same-epoch legacy card fields archived, pending survives one-time consumption, revoke purges backup');
  console.log(engine + ': malformed inner JSON recovered at the same remote revision without a write');
  console.log(engine + ': new epoch hides old cards and seed, epoch change and revocation remove the copy, other profile untouched');
  console.log(engine + ': a rebased PUT cannot confirm stars from its stale cached score while the authoritative GET is pending');
  console.log(engine + ': sync locks in a durable same-epoch backup before any network request; denied storage stops the request');
  console.log(engine + ': ordinary close leaves account and backup byte-identical and stops writes; relogin consumes the backup once');
  console.log(engine + ': two adapters retained unconsumed confirmed and pending entries across a blocked sync, with account priority and higher epochs protected');
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
