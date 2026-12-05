import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { openStore } from '../private/store.js';
import { privateServer } from '../private/server.js';
import { privateApi, profilePrefix, queuePrefix } from '../private/client.js';
import { roles } from '../private/seed.js';
import { eggBank } from '../dist/library/egg-routes.js';
import { puzzleFor } from '../dist/puzzles.js';

let now = Date.parse('2026-12-05T14:00:00Z');
const store = openStore(':memory:', () => now);
const profiles = roles.map(({ username, password }) => store.createFamily(username, password));
const server = privateServer(store).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const api = privateApi({ base });
const browser = await chromium.launch({ headless: true, executablePath: process.env.PRIVATE_CHROMIUM });
const evidence = {};
const errors = [];
const dates = '?from=2026-12-05&to=2026-12-06';
const parentPath = index => '/profiles/' + profiles[index].profile;
const authenticate = async index => privateApi({ base, token: (await api('/login', 'POST', roles[index])).token });
async function page(context) {
  context ??= await browser.newContext({ acceptDownloads: true });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10000);
  tab.on('pageerror', error => errors.push(error.message));
  await tab.clock.install({ time: new Date(now) });
  return tab;
}
async function login(tab, index) {
  await tab.goto(base);
  await tab.locator('[name=username]').fill(roles[index].username);
  await tab.locator('[name=password]').fill(roles[index].password);
  await tab.getByRole('button', { name: '登录', exact: true }).click();
  await tab.locator('#profile').waitFor();
}
async function enter(tab, route) {
  const launch = tab.locator('#launch');
  await launch.click();
  await tab.locator('#lobby').waitFor();
  await tab.locator('#lobby a[href="#' + route + '"]').click();
}
const pending = tab => tab.evaluate(prefix => Object.keys(localStorage)
  .filter(key => key.startsWith(prefix)).map(key => JSON.parse(localStorage.getItem(key))), queuePrefix);
const sync = tab => tab.waitForFunction(() =>
  document.querySelector('#private-status')?.textContent.includes('已同步') &&
  !Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:')));
const directions = { 向上: 'up', 向右: 'right', 向下: 'down', 向左: 'left' };
async function playEgg(tab, observation, complete) {
  await tab.locator('#new-game-mode').selectOption(observation ? 'observation' : 'practice');
  await tab.locator('#new-game-options button[type="submit"]').click();
  const card = tab.locator('.edu-egg-card');
  await card.waitFor();
  const moves = (await card.innerText()).match(/向[上下左右]/g);
  assert.ok(moves?.length);
  if (complete) {
    await tab.clock.runFor(6300);
    for (const move of moves) await tab.getByRole('button', { name: new RegExp(move + '$') }).click();
  } else {
    const open = async () => tab.evaluate(() => {
      const save = JSON.parse(localStorage.getItem(globalThis.syntheticGame.savePrefix + 'sudoku-star-garden-v6'));
      const row = save.protection.rounds.findLast(row => row.game === 'egg-delivery');
      return { id: row.round_id, deadline: row.deadline, route: row.plan.route.id };
    });
    await tab.clock.runFor(6300);
    await tab.getByText('路线卡已收起。').waitFor();
    const before = await open();
    await tab.route('**/api/game/limits', route => route.abort());
    await tab.reload();
    await tab.getByText('路线卡已收起。').waitFor();
    assert.deepEqual(await open(), before);
    await tab.unroute('**/api/game/limits');
    evidence.resume = { sameReservation: true, sameDeadline: true, hiddenRouteStayedHidden: true, quotaApiUnavailable: true };
    await tab.getByRole('button', { name: '结束本局' }).click();
  }
  await sync(tab);
  return moves.map(move => directions[move]);
}
try {
  const alpha = await authenticate(0);
  const beta = await authenticate(1);
  const tab = await page();
  await login(tab, 0);
  await tab.locator('#consent').click();
  const eggForm = tab.locator('form[data-game=egg-delivery]');
  await eggForm.locator('[name=daily_limit]').fill('5');
  await eggForm.locator('[name=observation_limit]').fill('2');
  await eggForm.getByRole('button', { name: '保存' }).click();
  await tab.getByText('私库限额已保存。').waitFor();
  await enter(tab, 'egg-delivery');
  await tab.waitForFunction(() => document.querySelector('#new-game-quota')?.textContent.includes('剩余 5'));
  await playEgg(tab, false, true);
  await tab.waitForFunction(() => document.querySelector('#new-game-quota').textContent.includes('剩余 4'));
  const firstDirections = await playEgg(tab, true, true);
  let getEvents = (index, filter = '') => (index ? beta : alpha)(parentPath(index) + '/events' + dates + filter);
  const first = (await getEvents(0, '&game=egg-delivery&mode=observation&difficulty=low')).events.find(event => event.event_type === 'present');
  assert.ok(first);
  assert.ok((await getEvents(0, '&game=egg-delivery&mode=play')).events.some(event => event.event_type === 'step' && event.phase === 'practice'));
  const sameDay = await alpha(parentPath(0) + '/game-session', 'POST');
  const sameDayGame = privateApi({ base, token: sameDay.token });
  await assert.rejects(sameDayGame('/game/rounds', 'POST', {
    round_id: 'same-day', game: 'egg-delivery', mode: 'observation', difficulty: 'low',
  }), { message: 'observation_unavailable' });
  await tab.locator('#choose-lobby').click();
  await tab.locator('#lobby a[href="#number-detective"]').click();
  await tab.locator('#new-game-options button[type="submit"]').click();
  await tab.locator('.edu-controls button').first().click();
  await tab.waitForFunction(() => {
    const key = globalThis.syntheticGame.savePrefix + 'sudoku-star-garden-v6';
    return JSON.parse(localStorage.getItem(key)).protection.rounds.some(row =>
      row.game === 'number-detective' && row.snapshot?.index === 1);
  });
  await sync(tab);
  const stableKey = profilePrefix(profiles[0].profile) + 'sudoku-star-garden-v6';
  const localBefore = await tab.evaluate(key => JSON.parse(localStorage.getItem(key)), stableKey);
  const firstToken = await tab.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')).queue_scope);
  assert.ok(Object.values(localBefore.rewards.months).some(month => month.completions.some(item => item.source === 'egg-delivery')));
  const sameBrowser = tab.context();
  await tab.close();
  const newGrantTab = await page(sameBrowser);
  await login(newGrantTab, 0);
  assert.equal(await newGrantTab.locator('form[data-game=egg-delivery] [name=daily_limit]').inputValue(), '5');
  assert.equal(await newGrantTab.locator('form[data-game=egg-delivery] [name=observation_limit]').inputValue(), '2');
  await enter(newGrantTab, 'sudoku');
  assert.notEqual(await newGrantTab.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')).queue_scope), firstToken);
  const restored = await newGrantTab.evaluate(key => JSON.parse(localStorage.getItem(key)), stableKey);
  assert.deepEqual(restored.rewards, localBefore.rewards);
  const recovery = localBefore.protection.rounds.find(row => row.game === 'number-detective');
  assert.ok(recovery.snapshot && !recovery.end_reason);
  assert.deepEqual(restored.protection.rounds.find(row => row.round_id === recovery.round_id), recovery);
  const ordinaryProgress = restored.rounds;
  await newGrantTab.locator('#sudoku-observation').click();
  const obs = newGrantTab.locator('#sudoku-observation-dialog');
  await obs.waitFor();
  await sync(newGrantTab);
  const firstSudoku = (await getEvents(0, '&game=sudoku&mode=observation')).events[0];
  const sudokuPuzzle = puzzleFor(firstSudoku.difficulty, Number(firstSudoku.item_id.split('-').at(-1)));
  for (const [index, clue] of sudokuPuzzle.clues.entries()) {
    if (clue) continue;
    await obs.locator('.cell').nth(index).click();
    await obs.getByRole('button', { name: String(sudokuPuzzle.solution[index]), exact: true }).click();
  }
  await obs.getByText('观察完成 · 0 分').waitFor();
  await obs.getByRole('button', { name: '结束观察' }).click();
  await sync(newGrantTab);
  const sudoku = (await getEvents(0, '&game=sudoku&bank_version=sudoku-observation-v1&mode=observation')).events;
  assert.ok(sudoku.some(event => event.event_type === 'edit'));
  assert.ok(sudoku.some(event => event.event_type === 'end' && event.end_reason === 'completed'));
  const afterSudoku = await newGrantTab.evaluate(key => JSON.parse(localStorage.getItem(key)), stableKey);
  assert.deepEqual(afterSudoku.rewards, restored.rewards);
  assert.deepEqual(afterSudoku.rounds, ordinaryProgress);
  evidence.sudoku = { board: firstSudoku.item_id, events: sudoku.map(row => row.event_type), pointsDelta: 0 };

  await beta(parentPath(1) + '/consent', 'PUT', { enabled: true });
  const betaTab = await page(sameBrowser);
  await login(betaTab, 1);
  await enter(betaTab, 'sudoku');
  const betaKey = profilePrefix(profiles[1].profile) + 'sudoku-star-garden-v6';
  await betaTab.waitForFunction(key => Boolean(localStorage.getItem(key)), betaKey);
  const betaSave = await betaTab.evaluate(key => JSON.parse(localStorage.getItem(key)), betaKey);
  assert.deepEqual(betaSave.rewards.months, {});
  assert.ok(!betaSave.protection.rounds.some(row => row.game === 'egg-delivery'));
  await assert.rejects(beta(parentPath(0) + '/limits'), { status: 404 });
  evidence.persistence = { freshGrant: true, sameRewards: true, recoveryRecord: true, otherFamilyHasOwnSave: true };

  now += 2 * 3600000;
  const newDevice = await page();
  await login(newDevice, 0);
  await enter(newDevice, 'egg-delivery');
  const secondDirections = await playEgg(newDevice, true, false);
  const pair = await getEvents(0, '&game=egg-delivery&mode=observation&difficulty=low&bank_version=' + first.bank_version);
  const presented = pair.events.filter(event => event.event_type === 'present');
  assert.equal(presented.length, 2);
  const [, second] = presented;
  assert.notEqual(second.item_id, first.item_id);
  assert.notEqual(second.condition, first.condition);
  assert.notDeepEqual(secondDirections, firstDirections);
  assert.equal(second.frozen_ref, first.frozen_ref);
  assert.deepEqual(presented.map(row => row.presentation_order), [1, 2]);
  assert.deepEqual(presented.map(row => row.shanghai_date), ['2026-12-05', '2026-12-06']);
  const [a, b] = eggBank('low').pairs.find(pair => pair.id === first.frozen_ref).routes;
  for (const field of ['length', 'turns', 'branches']) assert.equal(a[field], b[field]);
  assert.ok(pair.groups.some(group => group.condition === second.condition && group.interrupted === 1));
  assert.deepEqual(pair.assignments.map(row => row.evidence_state), ['completed', 'interrupted']);
  for (const event of presented) {
    const byDate = await alpha(parentPath(0) + '/events?from=' + event.shanghai_date + '&to=' + event.shanghai_date +
      '&game=egg-delivery&mode=observation&bank_version=' + first.bank_version + '&condition=' + event.condition + '&difficulty=low');
    assert.equal(byDate.events.filter(row => row.event_type === 'present').length, 1);
  }
  evidence.egg = { date: presented.map(row => row.shanghai_date), pair: first.frozen_ref,
    condition: presented.map(row => row.condition), items: presented.map(row => row.item_id),
    length: a.length, turns: a.turns, branches: a.branches, liveEvents: pair.events.length, evidenceStates: pair.assignments.map(row => row.evidence_state), groups: pair.groups };

  await alpha(parentPath(0) + '/limits/egg-delivery', 'PUT', { daily_limit: 5, observation_limit: 2, paused: true });
  const grantAfterPause = await alpha(parentPath(0) + '/game-session', 'POST');
  const pausedGame = privateApi({ base, token: grantAfterPause.token });
  await assert.rejects(pausedGame('/game/rounds', 'POST', { game: 'egg-delivery', mode: 'play', round_id: 'paused' }),
    { message: 'game_paused' });
  await newDevice.clock.runFor(5100);
  await newDevice.getByText('这款游戏已由家长暂停。', { exact: true }).waitFor();
  evidence.quota = { daily: 5, observation: 2, secondDeviceResetAtShanghaiMidnight: true, crossGrantPause: true };

  await newDevice.locator('#choose-lobby').click();
  await newDevice.locator('#lobby a[href="#dino"]').click();
  await newDevice.locator('#dino-variant').selectOption('observation');
  await newDevice.locator('#dino-two').click();
  const cards = newDevice.locator('#dino-cards button');
  await cards.nth(6).waitFor();
  const deck = (await cards.allTextContents()).map(text => Number(text.trim()));
  const left = deck.findIndex((value, i) => deck.slice(i + 1).some(next => value + next === 10));
  const right = deck.findIndex((value, i) => i > left && value + deck[left] === 10);
  assert.ok(left >= 0 && right > left);
  await cards.nth(left).click();
  await cards.nth(right).click();
  await newDevice.locator('#dino-submit').click();
  await newDevice.locator('#dino-next').click();
  await newDevice.waitForFunction(() => document.querySelector('#dino-position')?.textContent.includes('第 2 题'));
  await newDevice.locator('#dino-finish').click();
  await newDevice.getByText(/观察已结束.*本局 0 分/).waitFor();
  await sync(newDevice);
  const dino = (await getEvents(0, '&game=dino-ten&mode=observation')).events;
  assert.ok(dino.some(row => row.event_type === 'answer'));
  assert.ok(dino.some(row => row.event_type === 'end' && row.outcome === 'interrupted'));
  assert.equal(dino.filter(row => row.event_type === 'present').length, 2);
  assert.ok(dino.every(row => row.phase === 'formal' && row.category === 'observation'));
  assert.equal((await pausedGame('/game/dino-seen')).seen.length, 2);
  evidence.dino = { observations: dino.map(row => row.event_type), newGrantSeesSameDeckKeys: true };

  await newGrantTab.clock.setSystemTime(now + 60000);
  await betaTab.clock.setSystemTime(now + 60000);
  // Block upstream event delivery without blocking the parent's same-origin API.
  await sameBrowser.route('**/api/game/events', route => route.abort());
  await newGrantTab.bringToFront();
  await newGrantTab.locator('#sudoku-start').click();
  await newGrantTab.locator('#board').waitFor().catch(async error => {
    console.error('Sudoku start', await newGrantTab.locator('#status').innerText(), await newGrantTab.locator('#private-status').innerText());
    throw error;
  });
  await newGrantTab.locator('#board .cell:not(.fixed)').first().click();
  await newGrantTab.locator('#keypad button').first().click();
  await newGrantTab.waitForFunction(profile => Object.values(localStorage).some(value =>
    value.includes('"profile":"' + profile + '"') && value.includes('"event"')), profiles[0].profile);
  await betaTab.locator('#sudoku-start').click();
  await betaTab.locator('#board .cell:not(.fixed)').first().click();
  await betaTab.locator('#keypad button').first().click();
  await betaTab.waitForFunction(profile => Object.values(localStorage).some(value =>
    value.includes('"profile":"' + profile + '"') && value.includes('"event"')), profiles[1].profile);
  await betaTab.waitForFunction(profiles => profiles.every(profile => Object.values(localStorage).some(value =>
    value.includes('"profile":"' + profile + '"') && value.includes('"event_type":"edit"'))),
  profiles.map(entry => entry.profile));
  const beforeDelete = await pending(betaTab);
  await newGrantTab.close();
  const parentTab = await page(sameBrowser);
  await login(parentTab, 0);
  await parentTab.locator('[name=from]').fill('2026-12-05');
  await parentTab.locator('[name=to]').fill('2026-12-06');
  const download = parentTab.waitForEvent('download');
  await parentTab.locator('#export').click();
  assert.equal((await download).suggestedFilename(), 'private-events.json');
  parentTab.once('dialog', dialog => dialog.accept());
  await parentTab.locator('#delete').click();
  await parentTab.getByText('没有合成档案').waitFor();
  const afterDelete = await pending(betaTab);
  assert.deepEqual(afterDelete, beforeDelete.filter(entry => entry.profile === profiles[1].profile));
  assert.ok(afterDelete.length && afterDelete.length < beforeDelete.length);
  assert.equal(await betaTab.evaluate(key => localStorage.getItem(key), stableKey), null);
  await assert.rejects(getEvents(0), { status: 404 });
  evidence.cleanup = { differentTab: true, exportBeforeDelete: true,
    deletedPending: beforeDelete.length - afterDelete.length, keptOtherFamily: afterDelete.length };
  const betaParent = await page(sameBrowser);
  await login(betaParent, 1);
  const betaBefore = (await getEvents(1)).events.length;
  await betaParent.locator('#revoke').click();
  await betaParent.getByText(/未同意/).waitFor();
  await betaTab.waitForFunction(() => document.querySelector('#private-status')?.textContent.includes('会话已失效'));
  const prevented = await betaTab.evaluate(() => {
    const state = JSON.parse(localStorage.getItem(globalThis.syntheticGame.savePrefix + 'sudoku-star-garden-v6'));
    const id = state.rounds[state.level].id;
    globalThis.syntheticGame.emit(id, { event_type: 'end', end_reason: 'manual' });
    return Object.keys(localStorage).filter(key => key.startsWith('private-synthetic-v1:')).length;
  });
  assert.equal(prevented, 0);
  assert.equal((await getEvents(1)).events.length, betaBefore);
  evidence.cleanup.revocationStopsEnqueueAndReplay = true;
  assert.deepEqual(errors, []);
  const output = new URL('../output/evidence/private-fix/', import.meta.url);
  await mkdir(output, { recursive: true });
  await writeFile(new URL('browser.json', output), JSON.stringify(evidence, null, 2) + '\n');
  console.log('PASS headless private fix', Object.keys(evidence).join(', '));
} catch (error) {
  console.error({ errors, evidence });
  throw error;
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  store.db.close();
}
