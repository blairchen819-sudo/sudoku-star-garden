import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { privateApi } from '../private/client.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { privateServer } from '../private/server.js';
import { openStore } from '../private/store.js';
import { applyDraw } from '../dist/dino-album.js';
import { solutions, startDino } from '../dist/dino.js';
import { readFamily, remainingStarts, FAMILY_SAVE_KEY, pinDigest } from '../dist/family.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const emptyPin = { pin: null, failures: 0, retryAt: 0, attempt: null };
const day1 = '2026-12-05';
const day2 = '2026-12-06';
const range = '?from=' + day1 + '&to=' + day2;
let now = Date.parse(day1 + 'T04:00:00Z');
const store = openStore(':memory:', () => now);
seedSynthetic(store, now);
const server = privateServer(store).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ headless: true, executablePath: process.env.PRIVATE_CHROMIUM });
const errors = [];
const api = privateApi({ base });
const authenticateParents = () => Promise.all(roles.map(async role =>
  privateApi({ base, token: (await api('/login', 'POST', role)).token })));
let parents = await authenticateParents();
const [a, b] = await Promise.all(parents.map(async parent => '/profiles/' + (await parent('/profiles'))[0].id));
const evidence = {};
let page, context;
const byId = id => page.locator('#' + id);
const button = name => page.getByRole('button', { name, exact: true });
const open = hash => page.locator('#lobby a[href="#' + hash + '"]').click();
const back = () => byId('choose-lobby').click();
const start = () => byId('new-game-options').getByRole('button', { name: '开始' }).click();
const privateRows = () => parents[0](a + '/events' + range);
const flush = () => page.waitForFunction(() =>
  document.querySelector('#private-status')?.textContent.includes('流水已同步') &&
  !Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:')));
const privateSave = () => page.evaluate(() => {
  const key = globalThis.syntheticGame.savePrefix + 'sudoku-star-garden-v6';
  return JSON.parse(localStorage.getItem(key));
});
async function login(role) {
  await page.goto(base);
  await page.locator('[name=username]').fill(role.username);
  await page.locator('[name=password]').fill(role.password);
  await button('登录').click();
  await byId('profile').waitFor();
}
async function grant() {
  await button('同意采集').click();
  await button('发游戏会话并进入大厅').click();
  await flush();
}
async function day() {
  context = await browser.newContext();
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install({ time: new Date(now) });
}
async function sudoku() {
  await open('sudoku');
  await page.locator('#board .cell:not(.fixed)').first().click();
  await page.locator('#keypad button').first().click();
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('数字填好了') || document.querySelector('#status').textContent.includes('重复数字'));
}

try {
  const history = '?from=2026-12-03&to=2026-12-04';
  evidence.seededComparison = await Promise.all(parents.map(async (parent, index) => {
    const { events, groups } = await parent([a, b][index] + '/events' + history);
    assert.equal(events.length, 32);
    assert.deepEqual([...new Set(events.map(row => row.shanghai_date))], ['2026-12-03', '2026-12-04']);
    assert.equal(new Set(events.map(row => row.game)).size, 5);
    return { role: roles[index].username, days: [...new Set(events.map(row => row.shanghai_date))], events: events.length, groups };
  }));
  await assert.rejects(api(a + '/events' + range), { status: 401 });
  await assert.rejects(parents[0](b + '/events' + range), { status: 404 });
  await assert.rejects(parents[0](b, 'DELETE'), { status: 404 });
  await assert.rejects(parents[1](a + '/export' + range), { status: 404 });
  await assert.rejects(parents[0](a + '/game-session', 'POST'), { status: 403, message: 'consent_required' });
  evidence.denials = { anonymous: 401, alphaReadsBeta: 404, betaExportsAlpha: 404, noConsent: 403 };

  await day();
  await page.goto(base + '/play/');
  assert.match(await byId('private-status').innerText(), /请从家长私库/);
  await login(roles[0]);
  assert.ok(await byId('launch').isDisabled());
  await page.goto(base + '/play/');
  await byId('private-status').getByText('请从家长私库发游戏会话。').waitFor();
  assert.equal(await byId('private-shell').isHidden(), true);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:'))), false);
  assert.deepEqual((await privateRows()).events, []);
  await login(roles[0]);
  await grant();
  assert.equal(await page.locator('#lobby .lobby-games a:visible').count(), 5);
  await sudoku();
  await flush();
  assert.ok((await privateRows()).events.some(row => row.game === 'sudoku' && row.event_type === 'edit'));
  let replyAfterReload = false;
  await context.route('**/api/game/events', route =>
    replyAfterReload ? route.continue() : route.abort());
  await context.setOffline(true);
  await byId('undo').click();
  await page.waitForFunction(() => Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:')));
  const queued = await page.evaluate(() => Object.keys(localStorage)
    .filter(key => key.startsWith('private-synthetic-v1:')).map(key => JSON.parse(localStorage.getItem(key)).event));
  assert.deepEqual(queued.map(row => row.event_type), ['undo']);
  assert.equal((await privateRows()).events.some(row => row.event_id === queued[0].event_id), false);
  await context.setOffline(false);
  page.once('framenavigated', () => { replyAfterReload = true; });
  await page.reload();
  await flush();
  assert.equal((await privateRows()).events.filter(row => row.event_id === queued[0].event_id).length, 1);
  evidence.offlineReplay = { pending: queued.map(row => row.event_id), before: 0, after: 1, remaining: 0 };
  await back();

  await open('dino');
  await byId('dino-two').click();
  const cards = page.locator('#dino-cards button');
  await cards.nth(5).waitFor();
  const values = (await cards.allTextContents()).map(Number);
  assert.ok(solutions(values, 2).size);
  const index = values.findIndex((value, i) => values.slice(i + 1).includes(10 - value));
  const other = values.findIndex((value, i) => i > index && value + values[index] === 10);
  await cards.nth(index).click();
  await cards.nth(other).click();
  await byId('dino-submit').click();
  await back();

  await open('egg-delivery');
  await byId('new-game-mode').selectOption('observation');
  await start();
  const move = page.getByRole('button', { name: '← 向左' });
  await move.click();
  await page.waitForFunction(() => {
    const key = globalThis.syntheticGame.savePrefix + 'sudoku-star-garden-v6';
    const snapshot = JSON.parse(localStorage.getItem(key)).protection.rounds.find(row => row.game === 'egg-delivery')?.snapshot;
    return snapshot?.step > 0 || snapshot?.errors > 0;
  });
  await flush();
  assert.ok((await privateRows()).events.some(row => row.game === 'egg-delivery' && row.event_type === 'step'));
  assert.equal((await privateSave()).protection.rounds.find(row => row.game === 'egg-delivery').events, undefined);
  await flush();
  await page.reload();
  await flush();
  await move.waitFor();
  await button('结束本局').click();
  await page.waitForFunction(() => {
    const key = globalThis.syntheticGame.savePrefix + 'sudoku-star-garden-v6';
    const row = JSON.parse(localStorage.getItem(key)).protection.rounds.find(row => row.game === 'egg-delivery');
    return row.end_reason === 'manual_exit';
  });
  const egg = (await privateSave()).protection.rounds.find(row => row.game === 'egg-delivery');
  assert.ok(egg.end_reason);
  assert.match(await byId('new-game-quota').innerText(), /次数已用完/);
  const game = await page.evaluate(async () => {
    const credentials = JSON.parse(sessionStorage.getItem('synthetic-game-grant'));
    return { token: credentials.token };
  });
  const gameRequest = privateApi({ base, token: game.token });
  await assert.rejects(gameRequest('/game/rounds', 'POST', {
    round_id: 'verify-observation-limit', game: 'egg-delivery', mode: 'observation',
  }), { status: 409, message: 'daily_limit' });
  for (const round_id of ['verify-total-second', 'verify-total-third']) {
    await gameRequest('/game/rounds', 'POST', { round_id, game: 'egg-delivery', mode: 'play' });
  }
  await assert.rejects(gameRequest('/game/rounds', 'POST', {
    round_id: 'verify-total-fourth', game: 'egg-delivery', mode: 'play',
  }), { status: 409, message: 'daily_limit' });
  evidence.limits = { localInterruption: egg.end_reason, ui: await byId('new-game-quota').innerText(), observation: 409, total: 409 };
  await back();

  await open('insect-light');
  await button('家长观察').click();
  await button('进入观察').click();
  await button('开始').click();
  await page.locator('.insect-target[data-signal="go"][data-live]').waitFor();
  await page.locator('.insect-target').dispatchEvent('click');
  await page.locator('.insect-target:not([data-signal])').waitFor();
  await button('暂停').click();
  await button('结束这次').click();
  await page.locator('dialog.insect-sheet').getByRole('button', { name: '结束这次', exact: true }).click();
  await back();

  await open('number-detective');
  await byId('new-game-mode').selectOption('practice');
  await start();
  for (let index = 0; index < 3; index++) await page.locator('.edu-controls button').first().click();
  await page.waitForFunction(() => {
    const key = globalThis.syntheticGame.savePrefix + 'sudoku-star-garden-v6';
    return JSON.parse(localStorage.getItem(key)).protection.rounds.some(row =>
      row.game === 'number-detective' && row.end_reason === 'completed');
  });
  await flush();
  evidence.alpha = (await privateRows()).events;
  for (const [game, action] of Object.entries({ sudoku: 'edit', 'dino-ten': 'answer',
    'egg-delivery': 'step', 'insect-light': 'answer', 'number-detective': 'answer' })) {
    assert.ok(evidence.alpha.some(row => row.game === game && row.event_type === action), game);
  }
  assert.ok(evidence.alpha.some(row => row.game === 'egg-delivery' && row.outcome === 'interrupted' && row.event_type === 'end'));
  assert.ok(evidence.alpha.some(row => row.game === 'insect-light' && row.details?.opportunity && row.details?.clicked && Number.isInteger(row.details?.reaction_ms)));
  assert.ok(evidence.alpha.every(row => row.shanghai_date === day1 && row.gap_before === 0));
  await back();
  await login(roles[0]);
  assert.equal(await page.title(), '家长私库 · 本机合成');
  await page.locator('[name=from]').fill('2026-12-03');
  await page.locator('[name=to]').fill('2026-12-04');
  await page.locator('[name=game]').selectOption('insect-light');
  await page.locator('[name=bank_version]').fill('fixture-v2');
  await page.locator('[name=schema_version]').selectOption('2');
  await page.locator('[name=condition]').fill('condition-2');
  await button('查询流水').click();
  await page.waitForFunction(() => document.querySelector('#results').textContent.includes('fixture-v2'));
  const versionFiltered = JSON.parse(await byId('results').innerText());
  assert.equal(versionFiltered.events.length, 3);
  assert.ok(versionFiltered.events.every(row => row.game === 'insect-light' &&
    row.bank_version === 'fixture-v2' && row.condition === 'condition-2' && row.schema_version === 2 &&
    row.shanghai_date === '2026-12-03' && (row.occurred_at_utc || row.received_at_utc)));
  const filteredDownload = page.waitForEvent('download');
  await button('下载当前页 JSON').click();
  assert.deepEqual(JSON.parse(await readFile(await (await filteredDownload).path())), versionFiltered);
  evidence.versionConditionExport = versionFiltered;
  await page.locator('[name=bank_version]').fill('');
  await page.locator('[name=schema_version]').selectOption('');
  await page.locator('[name=condition]').fill('');
  await page.locator('[name=from]').fill(day1);
  await page.locator('[name=to]').fill(day2);
  await page.locator('[name=game]').selectOption('number-detective');
  await page.locator('[name=category]').selectOption('play');
  await button('查询流水').click();
  await page.waitForFunction(() => document.querySelector('#results').textContent.includes('number-detective'));
  const filtered = JSON.parse(await byId('results').innerText());
  assert.deepEqual(filtered.events, evidence.alpha.filter(row => row.game === 'number-detective'));
  const download = page.waitForEvent('download');
  await button('下载当前页 JSON').click();
  assert.equal((await download).suggestedFilename(), 'private-events.json');
  evidence.filteredParentView = filtered;
  await context.close();

  now += 86400000;
  parents = await authenticateParents();
  await day();
  await login(roles[1]);
  await grant();
  await sudoku();
  await flush();
  await login(roles[1]);
  evidence.beta = (await parents[1](b + '/events' + range)).events;
  assert.ok(evidence.beta.some(row => row.event_type === 'edit'));
  assert.ok(evidence.beta.every(row => row.shanghai_date === day2 && row.profile_id !== evidence.alpha[0].profile_id));
  page.once('dialog', dialog => dialog.accept());
  await button('删除合成档案').click();
  await page.waitForFunction(() => document.querySelector('#profile').textContent === '没有合成档案');
  await assert.rejects(parents[1](b + '/events' + range), { status: 404 });
  assert.deepEqual((await privateRows()).events, evidence.alpha);
  evidence.deletion = { betaRead: 404, alphaStillVisible: evidence.alpha.length };
  await context.close();

  await day();
  const publicHost = 'https://closeout-public.test/';
  const publicPrivateRequests = [];
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (!url.startsWith(publicHost) || /(?:api\/|private-client|game-link)/.test(url)) {
      publicPrivateRequests.push(url);
      return route.abort();
    }
    const filename = new URL(url).pathname.slice(1) || 'index.html';
    try {
      const body = await readFile(new URL('../dist/' + filename, import.meta.url));
      const contentType = { html: 'text/html', js: 'text/javascript', css: 'text/css' }[filename.split('.').at(-1)];
      return route.fulfill({ body, contentType });
    } catch { return route.fulfill({ status: 404 }); }
  });
  const legacy = readFamily(null, true);
  delete legacy.protection;
  const pin = '827198';
  const salt = '2ed6f474c0284d708933a44026ee422a';
  legacy.parent.pin = { salt, digest: await pinDigest(pin, salt) };
  const draw = applyDraw(legacy.dino.album, 'old-card-draw', 2, [0, 0, 0]);
  legacy.dino.album.companion = draw.id;
  legacy.dino.settings.seconds = 120;
  assert.equal(startDino(legacy.dino, 2, now, 'old-dino-run', [0]), null);
  setGift(legacy.rewards, null, '合成旧礼物', 250);
  recordCompletion(legacy.rewards, 'dino:old', 900, now, 'dino');
  redeemGift(legacy.rewards, redemptionOffer(monthlyProgress(legacy.rewards, now), legacy.rewards.gifts[0]), now, 'old-use');
  for (const source of ['egg-delivery', 'insect-light', 'number-detective']) {
    recordCompletion(legacy.rewards, source, 10, now, source);
  }
  await page.addInitScript(({ key, legacy }) => {
    if (location.hostname === 'closeout-public.test' && !localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(legacy));
  }, { key: FAMILY_SAVE_KEY, legacy });
  await page.goto(publicHost);
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).protection, FAMILY_SAVE_KEY);
  const migrated = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), FAMILY_SAVE_KEY);
  assert.deepEqual(migrated.rewards, legacy.rewards);
  assert.deepEqual(migrated.parent.pin, legacy.parent.pin);
  assert.deepEqual(migrated.dino.album, legacy.dino.album);
  assert.equal(migrated.dino.run.deadline, legacy.dino.run.deadline);
  assert.equal(remainingStarts(migrated, 'dino-ten', now), 2);
  await open('dino');
  await page.locator('#dino-cards button').nth(5).waitFor();
  await back();
  assert.equal(monthlyProgress(migrated.rewards, now).available, 680);
  await byId('monthly').click();
  const labels = await byId('reward-content').locator('.reward-list strong').allTextContents();
  for (const label of ['恐龙凑十', '恐龙送蛋', '昆虫红绿灯', '数字小侦探']) assert.ok(labels.includes(label), label);
  assert.ok(await byId('reward-content').getByText('可兑换余额 680 分').isVisible());
  await byId('reward-close').click();
  await sudoku();
  await back();
  await open('number-detective');
  await byId('new-game-mode').selectOption('practice');
  await start();
  await page.locator('.edu-controls button').first().click();
  await context.setOffline(true);
  for (let index = 0; index < 2; index++) await page.locator('.edu-controls button').first().click();
  await page.getByText(/本局完成，获得 \d+ 分。/).waitFor();
  const readPublicSave = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), FAMILY_SAVE_KEY);
  const offlineSave = await readPublicSave();
  const round = offlineSave.protection.rounds.find(row => row.game === 'number-detective');
  assert.equal(round.end_reason, 'completed');
  const earned = state => Object.values(state.rewards.months).flatMap(month => month.completions)
    .filter(entry => entry.roundId === round.round_id);
  assert.equal(earned(offlineSave).length, 1);
  await context.setOffline(false);
  await page.reload();
  const onlineSave = await readPublicSave();
  assert.deepEqual(onlineSave.rewards, offlineSave.rewards);
  assert.equal(onlineSave.protection.rounds.find(row => row.round_id === round.round_id).events, undefined);
  assert.deepEqual(remainingStarts(onlineSave, 'number-detective', now), remainingStarts(offlineSave, 'number-detective', now));
  assert.equal(onlineSave.protection.rounds.filter(row => row.round_id === round.round_id).length, 1);
  assert.deepEqual(publicPrivateRequests, []);
  evidence.migration = { legacy: 650, newGameCredits: 30, before: 680, after: 680, labels, publicPrivateRequests,
    offlineCompletionCreditsAfterReload: earned(onlineSave).length, networkChangePreservedLocalQuota: true };
  await byId('limits-open').click();
  const dialog = byId('limits-dialog');
  await dialog.getByRole('button', { name: '解锁限额设置' }).waitFor();
  await dialog.locator('input[type=password]').fill(pin);
  await dialog.getByRole('button', { name: '解锁限额设置' }).click();
  const downloaded = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '导出普通玩法存档' }).click();
  const playDownload = await downloaded;
  const buffer = await readFile(await playDownload.path());
  const original = await readPublicSave();
  assert.deepEqual(original.parent.pin, legacy.parent.pin);
  assert.deepEqual(JSON.parse(buffer).save.parent, emptyPin);
  assert.ok(!buffer.includes(legacy.parent.pin.digest) && !buffer.includes(salt));
  const lockedProjection = await page.evaluate(async ({ key, pinState }) => {
    const { exportPlaySave } = await import('/family.js');
    const saved = JSON.parse(localStorage.getItem(key));
    Object.assign(saved.parent, pinState);
    return JSON.parse(exportPlaySave(saved)).save.parent;
  }, { key: FAMILY_SAVE_KEY, pinState: { failures: 4, retryAt: now + 60000, attempt: 'fixture-in-flight' } });
  assert.deepEqual(lockedProjection, emptyPin);
  await context.close();
  await day();
  await page.clock.setSystemTime(original.wallFloor + 1000);
  const beforeTransfer = await privateRows();
  await login(roles[0]);
  await page.locator('input[type=file]').setInputFiles({
    name: 'star-sudoku-play-save.json', mimeType: 'application/json', buffer,
  });
  await byId('status').getByText('普通玩法存档已迁入这台浏览器。').waitFor();
  await button('发游戏会话并进入大厅').click();
  await flush();
  const transferred = await privateSave();
  for (const field of ['rewards', 'rounds', 'score', 'wins', 'completed']) assert.deepEqual(transferred[field], original[field], field);
  assert.deepEqual(transferred.parent, emptyPin);
  assert.deepEqual(transferred.dino.album, original.dino.album);
  assert.equal(transferred.dino.run.deadline, original.dino.run.deadline);
  assert.ok(transferred.protection.rounds.every(row => row.imported_play && row.mode === 'practice'));
  await open('sudoku');
  await page.locator('#board .cell:not(.fixed)').first().click();
  await page.locator('#keypad button').nth(1).click();
  await flush();
  await back();
  await open('dino');
  await page.locator('#dino-cards button').nth(5).waitFor();
  assert.deepEqual(await privateRows(), beforeTransfer);
  evidence.migration.transfer = { pinKeptInOriginalBrowser: true, exportAndPrivatePinStateReset: true, activeLockProjectedOut: true,
    rewardsAndRedemptions: true, board: true, album: true, dinoDeadline: true, observationRowsAdded: 0 };
  assert.deepEqual(errors, []);
  const directory = new URL(process.env.PRIVATE_CLOSEOUT_OUTPUT ?? '../output/evidence/closeout/', import.meta.url);
  await mkdir(directory, { recursive: true });
  await writeFile(new URL('comparison.json', directory), JSON.stringify(evidence, null, 2) + '\n');
  console.log('PASS Chromium · two Shanghai days and synthetic families · five UI games · queue replay · quota · parent filter · deletion · legacy/public');
} catch (error) {
  console.error({ url: page?.url(), errors, rows: await privateRows().then(data => data.events.map(row => [row.game, row.event_type, JSON.stringify(row.details)]), () => []), status: await byId('private-status').textContent({ timeout: 100 }).catch(() => null) });
  throw error;
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  store.db.close();
}
