// Headless browser acceptance for the ten-level tray Number Detective (Chromium and WebKit, touch).
// Usage: node scripts/number-detective-browser-check.mjs [chromium|webkit|all]
// Public entry on a static dist/ server, family entry on the in-memory synthetic server.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright';
import { exportPlaySave, FAMILY_SAVE_KEY, readFamily, reserveStart, serializeFamily } from '../dist/family.js';
import { createTrayDetective, DETECTIVE_ROUND_MS, planDetective, planTrays, TRAY_LEVELS } from '../dist/number-detective.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';
import { playAssets } from '../private/play-assets.js';
import { publicGame } from '../private/public-game.js';
import { sqliteSession } from '../private/sql-session.js';
import { createStore } from '../private/store-core.js';
import { openStore } from '../private/store.js';
import { privateServer } from '../private/server.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { stageAccountPlay } from './stage-sudoku-account.mjs';

const requested = process.argv[2] ?? 'all';
const engines = requested === 'all' ? ['chromium', 'webkit'] : [requested];
const launchers = { chromium, webkit };
const dist = new URL('../dist/', import.meta.url);
const evidence = new URL('../output/evidence/number-detective/', import.meta.url);
await mkdir(evidence, { recursive: true });
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg',
  svg: 'image/svg+xml', txt: 'text/plain', json: 'application/json' };
const game = 'number-detective';
const noon = Date.parse('2026-12-07T04:00:00.000Z'); // 12:00 Beijing, 2026-12-07
const results = [];

const site = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (!/^[\w./-]+$/.test(path) || path.includes('..')) return res.writeHead(404).end();
  try {
    const body = await readFile(new URL(path, dist));
    res.writeHead(200, { 'Content-Type': types[path.split('.').at(-1)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
      .end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(0, '127.0.0.1');
await once(site, 'listening');
const publicBase = `http://127.0.0.1:${site.address().port}/`;

// Playwright's screenshot injects a style that the site's CSP refuses in WebKit.
const shooting = new WeakSet();
async function shot(page, path) {
  shooting.add(page);
  try {
    await page.screenshot({ path });
    await new Promise(resolve => setTimeout(resolve, 50));
  } finally {
    shooting.delete(page);
  }
}

function watched(page, label, errors) {
  page.setDefaultTimeout(15_000);
  page.on('pageerror', error => {
    errors.push(`${label}: ${error.message}`);
    if (process.env.VERBOSE) console.error(label, error.stack);
  });
  page.on('console', message => {
    if (shooting.has(page) && /Refused to apply a stylesheet/.test(message.text())) return;
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) {
      errors.push(`${label}: ${message.text()}`);
      if (process.env.VERBOSE) console.error(label, page.url(), new Error('console').stack);
    }
  });
}

const shell = page => page.locator('.detective-shell');
async function waitPhase(page, phase) {
  try {
    await page.locator(`.detective-shell[data-phase="${phase}"]`).waitFor();
  } catch (error) {
    const state = await page.evaluate(() => [document.querySelector('.detective-level')?.textContent, document.querySelector('.detective-shell')?.dataset.phase,
      document.querySelector('.detective-title')?.textContent, document.querySelector('#new-game-notice')?.textContent]);
    throw new Error(`waiting for ${phase}, page shows ${JSON.stringify(state)}`, { cause: error });
  }
}
// Buttons ignore taps for a moment after the screen changes.
// Saves finish on the page clock, and the shell ignores taps for a moment after a new screen.
const tap = async (page, name) => {
  const button = shell(page).getByRole('button', { name, exact: true });
  for (let step = 0; step < 40 && !(await button.isVisible()); step += 1) await page.clock.runFor(100);
  await page.clock.runFor(400);
  await button.tap();
};
const tray = (page, side) => page.locator(`.detective-tray[data-side="${side}"]`);
const scoreOf = async page => Number(await page.locator('.detective-score strong').textContent());
const title = page => page.locator('.detective-title').textContent();

async function noOverflow(page, label) {
  const { scroll, width, sideBySide } = await page.evaluate(() => {
    const [left, right] = [...document.querySelectorAll('.detective-tray')].map(node => node.getBoundingClientRect());
    return { scroll: document.documentElement.scrollWidth, width: innerWidth,
      sideBySide: !left || !right || (Math.abs(left.top - right.top) < 2 && left.right <= right.left) };
  });
  assert.ok(scroll <= width, `${label}: no horizontal overflow (${scroll} > ${width})`);
  assert.ok(sideBySide, `${label}: the trays stay side by side`);
}

// Plays the open level through the visible trays only.
async function playLevel(page, outcome, { expectedLevel, reloadWhileWatching = false, doubleTap = false, started = false } = {}) {
  if (!started) await tap(page, '开始看线索');
  await waitPhase(page, 'watch');
  const counts = await page.evaluate(() => [...document.querySelectorAll('.detective-tray')]
    .map(node => node.querySelectorAll('.detective-piece').length));
  const rule = TRAY_LEVELS[expectedLevel - 1];
  assert.ok(counts.every(count => count >= rule.min && count <= rule.max), `level ${expectedLevel} counts ${counts}`);
  assert.notEqual(counts[0], counts[1]);
  assert.equal((await page.locator('.detective-count').allTextContents()).join(''), '', 'no counts before answering');
  assert.doesNotMatch(await page.locator('.detective-stage').innerText(), new RegExp(`(^|\\D)(${counts[0]}|${counts[1]}) 个`));
  assert.equal(await page.locator('.detective-countdown strong').textContent(), String(rule.watchMs / 1000));
  assert.match(await page.locator('.detective-level').textContent(), new RegExp(`第 ${expectedLevel} / 10 关`));
  if (reloadWhileWatching) {
    await page.clock.runFor(1000);
    await page.reload();
    await waitPhase(page, 'compare');
  } else {
    await page.clock.runFor(1000);
    assert.equal(await page.locator('.detective-countdown strong').textContent(), String(Math.ceil((rule.watchMs - 1000) / 1000)));
    await page.clock.runFor(rule.watchMs);
    await waitPhase(page, 'compare');
  }
  assert.equal(await page.locator('.detective-piece').count(), 0, 'both trays are covered');
  assert.equal(await page.locator('.detective-countdown').isVisible(), false, 'the countdown leaves once covered');
  const winner = counts[0] > counts[1] ? 0 : 1;
  const before = await scoreOf(page);
  if (outcome === 'wrong') {
    await tray(page, 1 - winner).tap();
    await waitPhase(page, 'reveal');
    assert.equal(await title(page), '再看一眼');
    assert.deepEqual(await page.locator('.detective-count').allTextContents(), counts.map(count => `${count} 个`));
    assert.equal(await scoreOf(page), before);
    await tap(page, '再试这关');
    await waitPhase(page, 'ready');
    return { counts, points: 0 };
  }
  if (doubleTap) {
    const box = await tray(page, winner).boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  } else {
    await tray(page, winner).tap();
  }
  await waitPhase(page, 'offer');
  assert.equal(await scoreOf(page), before + 1, 'a right comparison is +1 once');
  if (outcome === 'skip') {
    await tap(page, '跳过加分');
  } else {
    await tap(page, '挑战加分');
    await waitPhase(page, 'numbers');
    const pad = page.locator('.detective-pad');
    await pad.getByRole('button', { name: String(counts[0]), exact: true }).tap();
    const right = outcome === 'half' ? (counts[1] === 20 ? 19 : counts[1] + 1) : counts[1];
    await pad.getByRole('button', { name: String(right), exact: true }).tap();
    await page.clock.runFor(400);
    await shell(page).getByRole('button', { name: '提交两盘答案', exact: true }).dblclick();
  }
  await waitPhase(page, 'reveal');
  const points = outcome === 'exact' ? 2 : 1;
  assert.equal(await scoreOf(page), before + points);
  assert.equal(await title(page), { skip: '这一关拿到 1 分', half: '比较答对，保留 1 分', exact: '两盘都对，再加 1 分！' }[outcome]);
  assert.deepEqual(await page.locator('.detective-count').allTextContents(), counts.map(count => `${count} 个`));
  await tap(page, expectedLevel === 10 ? '查看本局成绩' : '下一关');
  return { counts, points };
}

async function save(page, family = false) {
  return page.evaluate(([key, family]) => JSON.parse(family ? syntheticGame.storage.getItem() : localStorage.getItem(key)),
    [FAMILY_SAVE_KEY, family]);
}
const completions = state => Object.values(state.rewards.months).flatMap(month => month.completions);
const redemptions = state => Object.values(state.rewards.months).flatMap(month => month.redemptions);
const detectiveRounds = state => state.protection.rounds.filter(row => row.game === game);

function historySave(at) {
  const family = readFamily(null, true);
  setGift(family.rewards, null, '合成贴纸', 50);
  recordCompletion(family.rewards, 'sudoku:history', 900, at - 7_200_000, 'sudoku');
  assert.equal(redeemGift(family.rewards, redemptionOffer(monthlyProgress(family.rewards, at), family.rewards.gifts[0]),
    at - 3_600_000, 'redeem:history'), null);
  return family;
}

async function publicChecks(browser, engine) {
  const errors = [];
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true });
  const page = await context.newPage();
  watched(page, `${engine} public`, errors);
  await page.clock.install({ time: noon });
  await page.goto(publicBase);
  await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [FAMILY_SAVE_KEY, serializeFamily(historySave(noon))]);
  await page.goto(publicBase + '#number-detective');
  await page.reload();
  await waitPhase(page, 'home');
  assert.equal(await page.locator('#new-game-options').isVisible(), false, 'the old form is not used for normal play');
  assert.match(await page.locator('.detective-quota').textContent(), /今日还可开 3 局/);
  await noOverflow(page, 'iPad portrait home');

  // Round 1: a wrong pick retries the level, then skip, half, a reload while looking and full counts.
  const plan = ['wrong', 'skip', 'half', 'exact', 'exact', 'exact', 'exact', 'exact', 'exact', 'exact', 'exact'];
  let level = 1;
  let total = 0;
  for (const [index, outcome] of plan.entries()) {
    const reloadWhileWatching = level === 4;
    const { points } = await playLevel(page, outcome, { expectedLevel: level, reloadWhileWatching, doubleTap: index === 1 });
    if (reloadWhileWatching) assert.match(await page.locator('.detective-quota').textContent(), /今日还可开 2 局/);
    total += points;
    if (level === 3 && outcome === 'exact') {
      await shot(page, new URL(`${engine}-ipad-next-level.png`, evidence).pathname);
    }
    if (outcome !== 'wrong') level++;
  }
  await waitPhase(page, 'done');
  assert.equal(total, 18);
  assert.equal(await title(page), '十关全通关！');
  assert.equal(await page.locator('.detective-end strong').textContent(), '18 / 20');
  let state = await save(page);
  const first = detectiveRounds(state).at(-1);
  assert.equal(first.end_reason, 'completed');
  assert.equal(detectiveRounds(state).length, 1, 'the retry and the reload did not open another round');
  assert.deepEqual(completions(state).map(entry => [entry.roundId, entry.points]), [['sudoku:history', 900], [first.round_id, 18]]);
  assert.deepEqual(redemptions(state).map(entry => entry.id), ['redeem:history']);
  assert.equal(monthlyProgress(state.rewards, noon).earned, 918);

  // Round 2 ends early and keeps its point; round 3 ends while looking with none.
  await tap(page, '再玩一局');
  await playLevel(page, 'skip', { expectedLevel: 1, started: true });
  await tap(page, '结束本局');
  await page.locator('dialog.detective-sheet').getByRole('button', { name: '结束并结算' }).tap();
  await waitPhase(page, 'done');
  assert.equal(await page.locator('.detective-end strong').textContent(), '1 / 20');
  await tap(page, '再玩一局');
  await waitPhase(page, 'watch');
  await tap(page, '结束本局');
  await page.locator('dialog.detective-sheet').getByRole('button', { name: '结束并结算' }).tap();
  await waitPhase(page, 'done');
  assert.equal(await shell(page).getByRole('button', { name: '再玩一局' }).count(), 0, 'no fourth round today');
  assert.match(await page.locator('.detective-detail').textContent(), /今天能开的局都玩过了/);
  await page.reload();
  await waitPhase(page, 'home');
  assert.equal(await title(page), '明天再来破案吧');
  assert.equal(await shell(page).getByRole('button', { name: '开始看线索' }).count(), 0);
  assert.match(await page.locator('.detective-quota').textContent(), /今天的局已开完/);
  state = await save(page);
  assert.equal(detectiveRounds(state).length, 3);
  assert.deepEqual(completions(state).map(entry => entry.points), [900, 18, 1]);

  // Beijing midnight gives three new rounds; a round started before midnight continues on its own day.
  const lateEvening = Date.parse('2026-12-08T15:58:00.000Z'); // 23:58 Beijing, 2026-12-08
  await page.clock.setSystemTime(lateEvening);
  await page.clock.runFor(500);
  assert.match(await page.locator('.detective-quota').textContent(), /今日还可开 3 局/);
  // Observation keeps the old questions at zero points and shares the day's starts.
  await shell(page).getByRole('button', { name: '家长观察' }).tap();
  await page.locator('dialog.detective-sheet').getByRole('button', { name: '入门观察' }).tap();
  await page.locator('#new-game-play .edu-game').waitFor();
  const observation = detectiveRounds(await save(page)).at(-1);
  assert.equal(observation.mode, 'observation');
  for (let index = 0; index < observation.plan.questions.length; index++) {
    const axis = page.locator('#new-game-play .edu-number-line input');
    if (await axis.count()) await page.locator('#new-game-play').getByRole('button', { name: '确认位置' }).tap();
    else await page.locator('#new-game-play .edu-controls button').first().tap();
  }
  await waitPhase(page, 'home');
  assert.equal(await page.locator('#new-game-notice').textContent(), '观察已结束，不计分。');
  assert.deepEqual(completions(await save(page)).map(entry => entry.points), [900, 18, 1]);

  assert.match(await page.locator('.detective-quota').textContent(), /今日还可开 2 局/);
  await tap(page, '开始看线索');
  await waitPhase(page, 'watch');
  await page.clock.runFor(TRAY_LEVELS[0].watchMs + 100);
  await waitPhase(page, 'compare');
  await page.clock.setSystemTime(lateEvening + 4 * 60_000);
  await page.clock.runFor(500);
  assert.match(await page.locator('.detective-quota').textContent(), /今日还可开 3 局/, 'the next day keeps all three');
  const crossing = detectiveRounds(await save(page)).at(-1);
  assert.equal(crossing.started_shanghai_date, '2026-12-08');
  const counts = crossing.snapshot.current.counts;
  await tray(page, counts[0] > counts[1] ? 0 : 1).tap();
  await tap(page, '跳过加分');
  await tap(page, '下一关');
  await tap(page, '结束本局');
  await page.locator('dialog.detective-sheet').getByRole('button', { name: '结束并结算' }).tap();
  await waitPhase(page, 'done');
  state = await save(page);
  assert.equal(detectiveRounds(state).at(-1).end_reason, 'manual_exit');
  assert.equal(completions(state).at(-1).points, 1);

  // Other entries still load.
  for (const hash of ['', '#sudoku', '#dino', '#egg-delivery', '#insect-light']) {
    await page.goto(publicBase + hash);
    await page.waitForTimeout(150);
  }
  await page.goto(publicBase);
  await page.locator('#lobby a[href="#number-detective"]').tap();
  await waitPhase(page, 'home');
  await context.close();
  assert.deepEqual(errors, []);
  results.push(`${engine} 公开 iPad 触控：十关 18 分（错题重试、双击、跳过、半对、看图时刷新恢复盖住）、三局后拒开第四局、提前结束保分、观察零分、北京时间跨日、旧积分与兑换保留、其它入口`);
}

async function layoutChecks(browser, engine) {
  const errors = [];
  for (const [label, viewport, reducedMotion] of [
    ['iPad-landscape', { width: 1024, height: 768 }, 'no-preference'],
    ['iPad-air', { width: 820, height: 1180 }, 'no-preference'],
    ['phone', { width: 390, height: 844 }, 'reduce'],
    ['narrow', { width: 320, height: 568 }, 'no-preference'],
  ]) {
    const context = await browser.newContext({ viewport, hasTouch: true, reducedMotion });
    const page = await context.newPage();
    watched(page, `${engine} ${label}`, errors);
    await page.clock.install({ time: noon });
    await page.goto(publicBase + '#number-detective');
    await waitPhase(page, 'home');
    await noOverflow(page, label);
    await tap(page, '开始看线索');
    await waitPhase(page, 'watch');
    await noOverflow(page, `${label} watch`);
    assert.equal(await page.locator('.detective-countdown').isVisible(), true, `${label}: the seconds stay visible`);
    assert.equal(await page.locator('.detective-clock').isVisible(), reducedMotion !== 'reduce');
    await page.waitForTimeout(500);
    const lids = await page.locator('.detective-lid').evaluateAll(nodes => nodes.map(node => {
      const lid = node.getBoundingClientRect();
      const field = node.parentElement.getBoundingClientRect();
      return lid.bottom <= field.top + 1;
    }));
    assert.deepEqual(lids, [true, true], `${label}: both lids are open while looking`);
    await shot(page, new URL(`${engine}-${label}-watch.png`, evidence).pathname);
    await page.clock.runFor(TRAY_LEVELS[0].watchMs + 100);
    await waitPhase(page, 'compare');
    const counts = (await save(page)).protection.rounds.at(-1).snapshot.current.counts;
    await tray(page, counts[0] > counts[1] ? 0 : 1).tap();
    await tap(page, '挑战加分');
    await waitPhase(page, 'numbers');
    await noOverflow(page, `${label} numbers`);
    const key = await page.locator('.detective-pad button').first().boundingBox();
    assert.ok(key.height >= 44 && key.width >= 44, `${label}: number keys are at least 44 px`);
    await shot(page, new URL(`${engine}-${label}-numbers.png`, evidence).pathname);
    await context.close();
  }
  assert.deepEqual(errors, []);
  results.push(`${engine} 版式：iPad 横竖屏、手机和 320 宽无横向溢出且两盘并排，数字键不小于 44 px，减少动态效果时保留秒数`);
}

async function legacyChecks(browser, engine) {
  const errors = [];
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true });
  const page = await context.newPage();
  watched(page, `${engine} legacy`, errors);
  await page.clock.install({ time: noon });
  const family = historySave(noon);
  const plan = planDetective({ mode: 'practice', difficulty: 'low' });
  const round = reserveStart(family, game, 'practice', noon - 30_000, 'nd:legacy-open', {
    difficulty: plan.difficulty, condition: plan.condition, plan, item_ids: plan.questions.map(item => item.id),
    deadline: noon + 90_000, resume_owner: 'another-tab',
  });
  round.snapshot = { index: 1, correct: 1, hints: 0, draft: 0 };
  await page.goto(publicBase);
  await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [FAMILY_SAVE_KEY, serializeFamily(family)]);
  await page.goto(publicBase + '#number-detective');
  await page.reload();
  const frame = page.locator('#new-game-play .edu-game');
  await frame.waitFor();
  for (let index = 1; index < plan.questions.length; index++) {
    if (await frame.locator('.edu-number-line input').count()) await frame.getByRole('button', { name: '确认位置' }).tap();
    else await frame.locator('.edu-controls button').first().tap();
  }
  await waitPhase(page, 'home');
  const state = await save(page);
  assert.equal(detectiveRounds(state)[0].end_reason, 'completed');
  assert.deepEqual(completions(state).map(entry => [entry.roundId, entry.points]), [['sudoku:history', 900], ['nd:legacy-open', 10]]);
  assert.match(await page.locator('.detective-quota').textContent(), /今日还可开 2 局/, 'the old round keeps its booked start');
  await context.close();
  assert.deepEqual(errors, []);
  results.push(`${engine} 旧题库在途局：续玩完成仍按原规则 10 分，占用原开局`);
}

async function hostChecks(browser, engine) {
  const errors = [];
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true });
  const [pageA, pageB] = await Promise.all([context.newPage(), context.newPage()]);
  for (const page of [pageA, pageB]) {
    watched(page, `${engine} host`, errors);
    await page.clock.install({ time: noon });
  }

  // A round left open yesterday with a right comparison still open settles from the lobby.
  const family = historySave(noon);
  const startedAt = noon - DETECTIVE_ROUND_MS - 3_600_000;
  const plan = planTrays();
  const round = reserveStart(family, game, 'practice', startedAt, 'nd:expired', {
    difficulty: plan.difficulty, condition: plan.condition, trays: plan, item_ids: [],
    deadline: startedAt + DETECTIVE_ROUND_MS, resume_owner: 'another-tab',
  });
  const engineGame = createTrayDetective(plan, { roundId: 'nd:expired', now: () => startedAt });
  for (let level = 1; level <= 3; level++) {
    const { counts } = engineGame.startWatch();
    engineGame.cover();
    engineGame.choose(counts[0] > counts[1] ? 0 : 1);
    if (level < 3) {
      engineGame.skipBonus();
      engineGame.next();
    }
  }
  round.snapshot = engineGame.snapshot();
  round.trays.attempts = engineGame.attempts;
  await pageA.goto(publicBase);
  await pageA.evaluate(([key, raw]) => localStorage.setItem(key, raw), [FAMILY_SAVE_KEY, serializeFamily(family)]);
  await pageA.reload();
  for (let step = 0; step < 20 && !detectiveRounds(await save(pageA))[0].end_reason; step++) await pageA.clock.runFor(250);
  let state = await save(pageA);
  assert.deepEqual([detectiveRounds(state)[0].end_reason, detectiveRounds(state)[0].summary.points], ['timeout', 3]);
  assert.deepEqual(completions(state).map(entry => [entry.roundId, entry.points]), [['sudoku:history', 900], ['nd:expired', 3]]);
  assert.ok(completions(state).at(-1).at < startedAt + DETECTIVE_ROUND_MS, 'booked before the deadline');

  // A round opened in one tab continues in another without booking again.
  await pageA.goto(publicBase + '#number-detective');
  await pageB.goto(publicBase + '#number-detective');
  await Promise.all([waitPhase(pageA, 'home'), waitPhase(pageB, 'home')]);
  await tap(pageA, '开始看线索');
  await waitPhase(pageA, 'watch');
  await tap(pageB, '继续这一局');
  await waitPhase(pageB, 'compare');
  assert.equal(await title(pageB), '哪一盘更多？', 'the other tab resumes with the trays covered');
  await pageA.clock.runFor(500);
  assert.match(await pageA.locator('#new-game-notice').textContent(), /另一个页面/);
  state = await save(pageB);
  assert.equal(detectiveRounds(state).length, 2, 'continuing in another tab does not open another round');
  assert.match(await pageB.locator('.detective-quota').textContent(), /今日还可开 2 局/);
  await context.close();
  assert.deepEqual(errors, []);
  results.push(`${engine} 到期与多标签：昨天未结束的局在大厅按已得 3 分结算（含待选加分那一关）；另一标签页「继续这一局」接着玩，不另扣局`);
}

// Same-origin v22 (c09cd7f3) <-> candidate cutover on both Public and Family,
// plus v22 Sites running against the new backend (Edge -> Sites deploy order).
async function cutoverChecks(browser, engine) {
  const released = 'c09cd7f3fa34b11cb6fc3bf7c88b0a7f418a5ec2';
  const root = fileURLToPath(new URL('../', import.meta.url));
  const work = await mkdtemp(join(tmpdir(), 'number-detective-cutover-'));
  execFileSync('sh', ['-c', `git archive ${released} dist private | tar -x -C "${work}"`], { cwd: root });
  const v22Dist = pathToFileURL(join(work, 'dist') + '/');
  const v22Private = pathToFileURL(join(work, 'private') + '/');

  let activeRoot = v22Dist;
  const cutoverSite = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1) || 'index.html';
    if (!/^[\w./-]+$/.test(path) || path.includes('..')) return res.writeHead(404).end();
    try {
      const body = await readFile(new URL(path.endsWith('/') ? path + 'index.html' : path, activeRoot));
      res.writeHead(200, { 'Content-Type': types[path.split('.').at(-1)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  }).listen(0, '127.0.0.1');
  await once(cutoverSite, 'listening');
  const cutoverBase = `http://127.0.0.1:${cutoverSite.address().port}/`;

  // Build the genuine v22 /play/ static shell so pageOld runs v22 code on the same HTTPS origin as the new server.
  const v22Html = (await readFile(new URL('index.html', v22Dist), 'utf8'))
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]+>/, '')
    .replace('./game.js', '/game-link.js')
    .replace('<body>', '<body><p><a href="/">家长私库</a> · <a id="paired-entry" href="/play/" hidden>已配对设备入口（可收藏）</a> · <span id="private-status" role="status">正在检查游戏会话。若无法载入，请联网后刷新。</span></p><div id="private-shell" hidden inert>')
    .replace('</body>', '</div></body>');
  const v22Portal = (await readFile(new URL('portal.html', v22Private), 'utf8'))
    .replaceAll('>家长私库<', '>家长私库 · 本机合成<')
    .replace('>删除档案<', '>删除合成档案<');
  const v22FamilyAssets = new Map([
    ['/', { type: 'text/html', data: Buffer.from(v22Portal) }],
    ['/play/', { type: 'text/html', data: Buffer.from(v22Html) }],
  ]);
  for (const name of ['portal.js', 'game-link.js', 'sudoku-observation.js', 'account-sync.js', 'client.js', 'events.js']) {
    v22FamilyAssets.set('/' + name, { type: types.js, data: await readFile(new URL(name, v22Private)) });
  }
  v22FamilyAssets.set('/play/account-evidence.js', { type: types.js, data: await readFile(new URL('account-evidence.js', v22Private)) });
  for (const name of playAssets) {
    const ext = name.split('.').at(-1);
    const raw = await readFile(new URL(name, v22Dist));
    v22FamilyAssets.set('/play/' + name, {
      type: types[ext],
      data: ext === 'js' ? Buffer.from(stageAccountPlay(name, raw.toString('utf8'))) : raw,
    });
  }

  const keyfile = join(work, 'server.key');
  const certfile = join(work, 'server.crt');
  execFileSync(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyfile, '-out', certfile], { stdio: 'ignore' });
  const tls = { key: await readFile(keyfile), cert: await readFile(certfile) };
  let now = noon;
  const store = openStore(':memory:', () => now, { accountSync: true });
  await seedSynthetic(store, now, { accountSync: true });
  const parentAuth = store.auth(store.login(roles[0]).token, 'parent');
  const [profile] = store.profiles(parentAuth);
  store.consent(parentAuth, profile.id, { enabled: true });
  assert.equal(store.importPlay(parentAuth, profile.id, JSON.parse(exportPlaySave(historySave(now)))).revision, 1);
  const server = privateServer(store, { tls }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const familyBase = `https://127.0.0.1:${server.address().port}`;

  const errors = [];
  const pubCtx = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true, serviceWorkers: 'block' });
  const famCtx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 768, height: 1024 }, hasTouch: true, serviceWorkers: 'block' });
  try {
    // 1. Public cutover: open v22 tab -> new tab opens tray round & scores -> back to v22 (visit detective + write Sudoku) -> new tab resumes & finishes.
    const [pubOld, pubNew] = [await pubCtx.newPage(), await pubCtx.newPage()];
    for (const [label, page] of [['pub-v22', pubOld], ['pub-new', pubNew]]) {
      watched(page, `${engine} ${label}`, errors);
      await page.clock.install({ time: noon });
    }
    await pubOld.goto(cutoverBase);
    await pubOld.evaluate(([key, raw]) => localStorage.setItem(key, raw), [FAMILY_SAVE_KEY, serializeFamily(historySave(noon))]);
    await pubOld.goto(cutoverBase + '#number-detective');
    await pubOld.reload();
    assert.equal(await pubOld.locator('#new-game-options').isVisible(), true, 'pubOld runs v22 form UI');
    assert.match(await pubOld.locator('#new-game-quota').textContent(), /今日剩余 3 次开局/);

    activeRoot = dist;
    await pubNew.goto(cutoverBase + '#number-detective');
    await waitPhase(pubNew, 'home');
    await playLevel(pubNew, 'exact', { expectedLevel: 1 });
    await tap(pubNew, '开始看线索');
    await waitPhase(pubNew, 'watch');
    await pubNew.clock.runFor(TRAY_LEVELS[1].watchMs + 100);
    await waitPhase(pubNew, 'compare');
    let openCounts = detectiveRounds(await save(pubNew)).at(-1).snapshot.current.counts;
    await tray(pubNew, openCounts[0] > openCounts[1] ? 0 : 1).tap();
    await waitPhase(pubNew, 'offer');
    assert.equal(await scoreOf(pubNew), 3, '3 points earned in progress on pubNew');
    const pubTrayId = detectiveRounds(await save(pubNew)).at(-1).round_id;
    assert.equal(detectiveRounds(await save(pubNew)).at(-1).plan, undefined, 'tray round omits .plan');

    // Return to the unrefreshed v22 tab: revisit #number-detective and write a Sudoku pencil mark.
    await pubOld.locator('#choose-lobby').tap();
    await pubOld.locator('#lobby a[href="#number-detective"]').tap();
    assert.match(await pubOld.locator('#new-game-quota').textContent(), /今日剩余 2 次开局/);
    assert.equal(detectiveRounds(await save(pubOld)).at(-1).end_reason, null, 'v22 tab did not end the in-progress tray round');
    await pubOld.locator('#choose-lobby').tap();
    await pubOld.locator('#lobby a[href="#sudoku"]').tap();
    await pubOld.locator('#board .cell:not(.fixed)').first().tap();
    await pubOld.locator('#notes').tap();
    await pubOld.locator('#keypad button').first().tap();
    await pubOld.waitForFunction(key => JSON.parse(localStorage.getItem(key)).rounds.warmup.marks.some(Boolean), FAMILY_SAVE_KEY);
    await pubOld.locator('#choose-lobby').tap();
    await pubOld.locator('#lobby a[href="#number-detective"]').tap();
    assert.equal(detectiveRounds(await save(pubOld)).at(-1).end_reason, null, 'v22 Sudoku save preserved the tray round');

    // Return to pubNew (and reload to prove cold resume from v22-written save), then finish all 10 levels.
    await pubNew.reload();
    await waitPhase(pubNew, 'offer');
    assert.equal(await scoreOf(pubNew), 3);
    await tap(pubNew, '跳过加分');
    await waitPhase(pubNew, 'reveal');
    await tap(pubNew, '下一关');
    for (let level = 3; level <= 10; level++) await playLevel(pubNew, 'exact', { expectedLevel: level });
    await waitPhase(pubNew, 'done');
    assert.equal(await pageScoreText(pubNew), '19 / 20');
    let pubState = await save(pubNew);
    assert.ok(pubState.rounds.warmup.marks.some(Boolean), 'v22 Sudoku mark preserved after tray settlement');
    assert.deepEqual(completions(pubState).map(entry => [entry.roundId, entry.points]), [['sudoku:history', 900], [pubTrayId, 19]]);
    assert.deepEqual(redemptions(pubState).map(entry => entry.id), ['redeem:history']);

    // v22 tab still reads the 919-point save cleanly and can settle an old-bank 10-point round.
    await pubOld.locator('#new-game-options button').tap();
    const pubLegacyFrame = pubOld.locator('#new-game-play .edu-game');
    await pubLegacyFrame.waitFor();
    const pubLegacyLen = detectiveRounds(await save(pubOld)).at(-1).plan.questions.length;
    for (let i = 0; i < pubLegacyLen; i++) {
      if (await pubLegacyFrame.locator('.edu-number-line input').count()) await pubLegacyFrame.getByRole('button', { name: '确认位置' }).tap();
      else await pubLegacyFrame.locator('.edu-controls button').first().tap();
    }
    await pubOld.waitForFunction(key => JSON.parse(localStorage.getItem(key)).protection.rounds.at(-1).end_reason === 'completed', FAMILY_SAVE_KEY);
    assert.equal(await pubOld.locator('#save-warning').isVisible(), false);
    assert.deepEqual(completions(await save(pubOld)).map(entry => entry.points), [900, 19, 10]);

    // 2. Family cutover + Edge->Sites: v22 /play/ client (paired) against new server settles old-bank 10 pts,
    //    coexists losslessly with an in-progress tray round on new /play/, and preserves history + redemptions.
    const refused = [];
    const [famOld, famNew] = [await famCtx.newPage(), await famCtx.newPage()];
    await famOld.route(url => url.origin === familyBase && !url.pathname.startsWith('/api/'), async route => {
      const path = new URL(route.request().url()).pathname;
      const asset = v22FamilyAssets.get(path);
      if (!asset) return route.continue();
      await route.fulfill({ status: 200, contentType: asset.type, headers: { 'Cache-Control': 'no-store' }, body: asset.data });
    });
    for (const [label, page] of [['fam-v22', famOld], ['fam-new', famNew]]) {
      watched(page, `${engine} ${label}`, errors);
      await page.clock.install({ time: now });
      page.on('response', async response => {
        if (response.status() >= 400) refused.push({ label, status: response.status(), url: response.url(), body: await response.text().catch(() => '') });
      });
    }
    const follow = async page => { now = Math.max(now, await page.evaluate(() => Date.now())); };
    const enterFamily = async page => {
      await page.goto(familyBase);
      await page.locator('[name=username]').fill(roles[0].username);
      await page.locator('[name=password]').fill(roles[0].password);
      await page.getByRole('button', { name: '登录' }).click();
      await page.locator('#parent:not([aria-busy])').waitFor();
      await page.getByRole('button', { name: '进入家庭游戏' }).click();
      await page.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    };
    await enterFamily(famOld);
    await famOld.locator('#lobby a[href="#number-detective"]').tap();
    await famOld.locator('#new-game-options').waitFor({ state: 'visible' });

    // Old v22 client starts and settles an old-bank round against the new backend (Edge -> Sites window).
    await famOld.locator('#new-game-options button').tap();
    const famLegacyFrame = famOld.locator('#new-game-play .edu-game');
    await famLegacyFrame.waitFor();
    const famLegacyRound = detectiveRounds(await save(famOld, true)).at(-1);
    for (let i = 0; i < famLegacyRound.plan.questions.length; i++) {
      await famOld.clock.runFor(400);
      await follow(famOld);
      if (await famLegacyFrame.locator('.edu-number-line input').count()) await famLegacyFrame.getByRole('button', { name: '确认位置' }).tap();
      else await famLegacyFrame.locator('.edu-controls button').first().tap();
    }
    await famOld.waitForFunction(() => JSON.parse(syntheticGame.storage.getItem()).protection.rounds.at(-1).end_reason === 'completed');
    await follow(famOld);
    await famOld.evaluate(() => syntheticGame.sync());
    assert.deepEqual(completions(await save(famOld, true)).map(entry => [entry.roundId, entry.points]),
      [['sudoku:history', 900], [famLegacyRound.round_id, 10]]);

    // New /play/ tab opens in the same family browser, starts a tray round, and earns 3 points in progress.
    await enterFamily(famNew);
    await famNew.locator('#lobby a[href="#number-detective"]').tap();
    await waitPhase(famNew, 'home');
    assert.match(await famNew.locator('.detective-quota').textContent(), /今日还可开 2 局/);
    await playLevel(famNew, 'exact', { expectedLevel: 1 });
    await tap(famNew, '开始看线索');
    await waitPhase(famNew, 'watch');
    await famNew.clock.runFor(TRAY_LEVELS[1].watchMs + 100);
    await waitPhase(famNew, 'compare');
    openCounts = detectiveRounds(await save(famNew, true)).at(-1).snapshot.current.counts;
    await tray(famNew, openCounts[0] > openCounts[1] ? 0 : 1).tap();
    await waitPhase(famNew, 'offer');
    assert.equal(await scoreOf(famNew), 3);
    await follow(famNew);
    await famNew.evaluate(() => syntheticGame.sync());
    const famTrayId = detectiveRounds(await save(famNew, true)).at(-1).round_id;

    // Return to famOld (v22 /play/): sync remote tray round into v22, revisit #number-detective, write a Sudoku mark, and sync back to new server.
    await famOld.evaluate(async () => {
      await syntheticGame.sync();
      await syntheticGame.refreshQuota();
    });
    assert.equal(detectiveRounds(await save(famOld, true)).at(-1).round_id, famTrayId, 'v22 /play/ adopted the remote tray round');
    await famOld.locator('#choose-lobby').tap();
    await famOld.locator('#lobby a[href="#number-detective"]').tap();
    assert.match(await famOld.locator('#new-game-quota').textContent(), /今日剩余 1 次开局/);
    assert.equal(detectiveRounds(await save(famOld, true)).at(-1).end_reason, null, 'v22 /play/ left the tray round open');
    await famOld.locator('#choose-lobby').tap();
    await famOld.locator('#lobby a[href="#sudoku"]').tap();
    await famOld.locator('#board .cell:not(.fixed)').first().tap();
    await famOld.locator('#notes').tap();
    await famOld.locator('#keypad button').first().tap();
    await famOld.locator('#choose-lobby').tap();
    await famOld.waitForFunction(() => JSON.parse(syntheticGame.storage.getItem()).rounds.warmup.marks.some(Boolean));
    await follow(famOld);
    await famOld.evaluate(() => syntheticGame.sync());
    await famOld.locator('#lobby a[href="#number-detective"]').tap();
    assert.equal(detectiveRounds(await save(famOld, true)).at(-1).end_reason, null, 'v22 /play/ server write kept the tray round');

    // Return to famNew, reload, resume Level 2 offer with 3 points intact, and settle early.
    await famNew.evaluate(() => syntheticGame.sync());
    await famNew.reload();
    await famNew.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
    await waitPhase(famNew, 'offer');
    assert.equal(await scoreOf(famNew), 3);
    await tap(famNew, '跳过加分');
    await waitPhase(famNew, 'reveal');
    await tap(famNew, '下一关');
    await follow(famNew);
    await tap(famNew, '结束本局');
    await famNew.locator('dialog.detective-sheet').getByRole('button', { name: '结束并结算' }).tap();
    await waitPhase(famNew, 'done');
    await famNew.evaluate(() => syntheticGame.sync());
    const famState = await save(famNew, true);
    assert.ok(famState.rounds.warmup.marks.some(Boolean), 'v22 /play/ Sudoku mark preserved');
    assert.deepEqual(completions(famState).map(entry => [entry.roundId, entry.points]),
      [['sudoku:history', 900], [famLegacyRound.round_id, 10], [famTrayId, 3]]);
    assert.deepEqual(redemptions(famState).map(entry => entry.id), ['redeem:history']);
    assert.deepEqual(refused, [], `zero API refusals during Edge->Sites cutover (${JSON.stringify(refused)})`);
    assert.deepEqual(errors, []);
    results.push(`${engine} 换版兼容（v22 ↔ 新版）：公开与家庭同源切回已开 v22 页并写数独笔记，新页在途 3 分不丢、续玩正常结算；新后端兼容 v22 旧题库 10 分结算，900 历史分与兑换不变`);
  } finally {
    await Promise.all([pubCtx.close(), famCtx.close()]);
    cutoverSite.close();
    server.close();
    store.close();
    await rm(work, { recursive: true, force: true });
  }
}

const pageScoreText = page => page.locator('.detective-end strong').textContent();

async function familyChecks(browser, engine) {
  const tmp = await mkdtemp(join(tmpdir(), 'number-detective-family-'));
  const keyfile = join(tmp, 'server.key');
  const certfile = join(tmp, 'server.crt');
  execFileSync(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyfile, '-out', certfile], { stdio: 'ignore' });
  const tls = { key: await readFile(keyfile), cert: await readFile(certfile) };
  await rm(tmp, { recursive: true });
  let now = noon;
  const store = openStore(':memory:', () => now, { accountSync: true });
  await seedSynthetic(store, now, { accountSync: true });
  const server = privateServer(store, { tls }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `https://127.0.0.1:${server.address().port}`;
  const errors = [];
  const refused = [];
  const contexts = await Promise.all([{ width: 768, height: 1024 }, { width: 820, height: 1180 }, { width: 1024, height: 768 }]
    .map(viewport => browser.newContext({ ignoreHTTPSErrors: true, viewport, hasTouch: true, serviceWorkers: 'block' })));
  try {
    const [pageA, pageB, pageParent] = await Promise.all(contexts.map(context => context.newPage()));
    for (const [label, page] of [['A', pageA], ['B', pageB], ['parent', pageParent]]) {
      watched(page, `${engine} family ${label}`, errors);
      await page.clock.install({ time: now });
      page.on('response', async response => {
        if (response.status() >= 400) refused.push({ label, status: response.status(), url: response.url(), body: await response.text().catch(() => '') });
      });
    }
    const settlements = [];
    pageA.on('request', request => {
      if (request.method() === 'PUT' && request.url().endsWith('/api/game/play-state') &&
        request.postDataJSON()?.snapshot?.protection?.rounds?.some(row => row.game === game && row.end_reason)) {
        settlements.push(request.postDataJSON());
      }
    });
    // The server clock follows the page clock, which moves on with every look and tap.
    const follow = async page => { now = Math.max(now, await page.evaluate(() => Date.now())); };
    const api = async (context, path, method = 'GET', data, token) => {
      const response = await context.request.fetch(base + '/api' + path, { method, data,
        headers: token ? { Authorization: 'Bearer ' + token } : {} });
      return { status: response.status(), body: await response.json() };
    };
    const login = async page => {
      await page.goto(base);
      await page.locator('[name=username]').fill(roles[0].username);
      await page.locator('[name=password]').fill(roles[0].password);
      await page.getByRole('button', { name: '登录' }).click();
      await page.locator('#parent:not([aria-busy])').waitFor();
    };
    await login(pageParent);
    await pageParent.getByRole('button', { name: '同意采集' }).click();
    await pageParent.locator('#profile').getByText(/已同意/).waitFor();
    let token = (await api(contexts[2], '/login', 'POST', roles[0])).body.token;
    const profileId = (await api(contexts[2], '/profiles', 'GET', undefined, token)).body[0].id;
    const limit = (dailyLimit, paused = false) => api(contexts[2], `/profiles/${profileId}/limits/${game}`, 'PUT',
      { daily_limit: dailyLimit, observation_limit: 1, paused }, token);
    for (const page of [pageA, pageB]) {
      await login(page);
      await page.getByRole('button', { name: '进入家庭游戏' }).click();
      await page.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
      await page.locator('#lobby a[href="#number-detective"]').tap();
      await waitPhase(page, 'home');
      assert.match(await page.locator('.detective-quota').textContent(), /今日还可开 3 局/);
    }

    // Both devices ask for the only start left: one round opens.
    assert.equal((await limit(1)).status, 200);
    await Promise.all([pageA, pageB].map(page => page.evaluate(() => syntheticGame.refreshQuota())));
    await Promise.all([pageA, pageB].map(page => tap(page, '开始看线索')));
    await Promise.all([pageA, pageB].map(page => page.waitForFunction(() =>
      document.querySelector('.detective-shell')?.dataset.phase === 'watch' || document.querySelector('#new-game-notice')?.textContent)));
    const phases = await Promise.all([pageA, pageB].map(page => shell(page).getAttribute('data-phase')));
    assert.equal(phases.filter(phase => phase === 'watch').length, 1, `exactly one device opens the last round (${phases})`);
    const [winner, loser] = phases[0] === 'watch' ? [pageA, pageB] : [pageB, pageA];
    assert.match(await loser.locator('#new-game-notice').textContent(), /次数已用完|已用完/);
    await winner.clock.runFor(TRAY_LEVELS[0].watchMs + 100);
    await waitPhase(winner, 'compare');
    let counts = (await save(winner, true)).protection.rounds.findLast(row => row.game === game).snapshot.current.counts;
    await tray(winner, counts[0] > counts[1] ? 0 : 1).tap();
    await tap(winner, '挑战加分');
    const pad = winner.locator('.detective-pad');
    await pad.getByRole('button', { name: String(counts[0]), exact: true }).tap();
    await pad.getByRole('button', { name: String(counts[1]), exact: true }).tap();
    await tap(winner, '提交两盘答案');
    await tap(winner, '下一关');
    await playLevel(winner, 'skip', { expectedLevel: 2 });
    await follow(winner);
    await tap(winner, '结束本局');
    await winner.locator('dialog.detective-sheet').getByRole('button', { name: '结束并结算' }).tap();
    await waitPhase(winner, 'done');
    await winner.evaluate(() => syntheticGame.sync());
    const roundId = detectiveRounds(await save(winner, true)).at(-1).round_id;
    await loser.evaluate(() => syntheticGame.sync());
    let shared = await save(loser, true);
    assert.deepEqual(completions(shared).filter(entry => entry.source === game).map(entry => [entry.roundId, entry.points]), [[roundId, 3]]);
    if (winner === pageA) {
      assert.ok(settlements.length, 'captured the settlement write');
      const grant = await pageA.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')).token);
      const replay = await api(contexts[0], '/game/play-state', 'PUT', settlements.at(-1), grant);
      assert.equal(replay.status, 200);
      assert.equal(replay.body.duplicate, true, 'a replayed settlement is not booked again');
    }

    // Day 2: a parent pause ends the round and keeps what was earned.
    now = Date.parse('2026-12-07T16:30:00.000Z'); // 00:30 Beijing the next day, inside the 24 h device grant
    for (const page of [pageA, pageB, pageParent]) await page.clock.setSystemTime(now);
    token = (await api(contexts[2], '/login', 'POST', roles[0])).body.token;
    assert.equal((await limit(3)).status, 200);
    await loser.evaluate(() => syntheticGame.refreshQuota());
    await loser.clock.runFor(500);
    assert.match(await loser.locator('.detective-quota').textContent(), /今日还可开 3 局/);
    await playLevel(loser, 'exact', { expectedLevel: 1 });
    await follow(loser);
    await loser.evaluate(() => syntheticGame.sync());
    assert.equal((await limit(3, true)).status, 200);
    await loser.evaluate(() => syntheticGame.refreshQuota());
    await loser.clock.runFor(500);
    await follow(loser);
    await tap(loser, '开始看线索').catch(() => {});
    await waitPhase(loser, 'done');
    assert.match(await loser.locator('.detective-detail').textContent(), /家长暂停/);
    await loser.evaluate(() => syntheticGame.sync());
    await winner.evaluate(() => syntheticGame.sync());
    shared = await save(winner, true);
    assert.deepEqual(completions(shared).filter(entry => entry.source === game).map(entry => entry.points), [3, 2]);
    assert.equal((await limit(3)).status, 200);
    const play = refused.filter(entry => entry.url.endsWith('/api/game/play-state'));
    assert.deepEqual(play, [], 'every play-state write was accepted');
    assert.deepEqual(errors, []);
    results.push(`${engine} 家庭两台 iPad：最后一局只开一台、结算 3 分只入账一次且重放不重记、跨日恢复三局、家长暂停保留 2 分`);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
    server.close();
    store.close();
  }
}

// Production-shaped Sites overlay + publicGame Edge handler (`/functions/v1/family/*`,
// `directFamily() === true`, `collect: false`, `body.epoch`, post-commit wire latency):
// covers Level 1 reload, 10-level 20/20 + immediate reload, leave during pending settlement,
// and same-round retry/replay without double-crediting.
async function edgeSettlementChecks(browser, engine) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const work = await mkdtemp(join(tmpdir(), 'number-detective-edge-'));
  const siteDir = join(work, 'site');
  const keyfile = join(work, 'server.key');
  const certfile = join(work, 'server.crt');
  execFileSync(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyfile, '-out', certfile], { stdio: 'ignore' });
  const tls = { key: await readFile(keyfile), cert: await readFile(certfile) };

  let now = noon;
  const sql = sqliteSession(':memory:');
  sql.run('CREATE TABLE public_game_accounts (user_id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, family_id TEXT NOT NULL)');
  sql.run('CREATE TABLE public_game_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL)');
  sql.run('CREATE TABLE active_parent_play_sessions (token_hash TEXT PRIMARY KEY)');
  const store = createStore(sql, () => now, {
    production: true, accountSync: true, allowCollection: false,
    retentionDays: null, manageRetentionPolicy: false, atomicSudoku: true,
  });
  await seedSynthetic(store, now, { accountSync: true });
  const parentAuth = store.auth(store.login(roles[0]).token, 'parent');
  const [profile] = store.profiles(parentAuth);
  assert.equal(store.importPlay(parentAuth, profile.id, JSON.parse(exportPlaySave(historySave(now)))).revision, 1);
  sql.run('INSERT INTO public_game_accounts VALUES (?, ?, ?)', 'synthetic-game-user', profile.id, parentAuth.family_id);

  // Serialize Edge transactions like `pg_advisory_xact_lock`, then hold PUT responses
  // briefly on the wire AFTER SQL commit so an immediate reload/navigation aborts the
  // in-flight HTTP response while `play_operations` has already recorded the commit.
  let lockChain = Promise.resolve();
  const usingStore = (clockFn, fn) => {
    const run = lockChain.then(() => fn(store, sql));
    lockChain = run.catch(() => {});
    return run;
  };
  let siteOrigin = '';
  let putWireDelayMs = 120;
  let edgeHandler;

  const edgeServer = createHttpsServer(tls, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const cors = {
      'Access-Control-Allow-Origin': siteOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-sudoku-game-grant',
      'Cache-Control': 'no-store',
    };
    if (req.url?.startsWith('/auth/v1/token')) {
      if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
      return res.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
        .end(JSON.stringify({ access_token: 'synthetic-play-jwt' }));
    }
    const edgeBase = `https://127.0.0.1:${edgeServer.address().port}`;
    const response = await edgeHandler(new Request(edgeBase + req.url, {
      method: req.method,
      headers: req.headers,
      ...(raw.length ? { body: raw } : {}),
    }));
    const text = await response.text();
    if (req.method === 'PUT' && req.url?.endsWith('/game/play-state') && putWireDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, putWireDelayMs));
    }
    const headers = Object.fromEntries(response.headers.entries());
    res.writeHead(response.status, headers).end(text);
  }).listen(0, '127.0.0.1');
  await once(edgeServer, 'listening');
  const edgeOrigin = `https://127.0.0.1:${edgeServer.address().port}`;

  const siteServer = createHttpsServer(tls, async (req, res) => {
    let pathname = decodeURIComponent(new URL(req.url, 'https://localhost').pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    const rel = pathname.slice(1);
    if (!/^[\w./-]+$/.test(rel) || rel.includes('..')) return res.writeHead(404).end();
    try {
      const body = await readFile(join(siteDir, rel));
      res.writeHead(200, {
        'Content-Type': types[rel.split('.').at(-1)] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
      }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  }).listen(0, '127.0.0.1');
  await once(siteServer, 'listening');
  siteOrigin = `https://127.0.0.1:${siteServer.address().port}`;
  edgeHandler = publicGame({
    allowedOrigin: siteOrigin,
    identity: async token => {
      assert.equal(token, 'synthetic-play-jwt');
      return 'synthetic-game-user';
    },
    usingStore,
    clockFor: () => () => now,
  });

  const configFile = join(work, 'family-config.json');
  await writeFile(configFile, JSON.stringify({ url: edgeOrigin, key: 'sb_publishable_synthetic_edge' }));
  execFileSync('node', ['scripts/stage-supabase-direct.mjs', '--site', configFile], {
    cwd: root,
    env: { ...process.env, SUDOKU_STAGE_SITE_DIRECTORY: siteDir },
  });

  const errors = [];
  const statuses = [];
  const settledBodies = [];
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 768, height: 1024 }, hasTouch: true, serviceWorkers: 'block' });
  const staleCtx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 768, height: 1024 }, hasTouch: true, serviceWorkers: 'block' });
  try {
    const page = await ctx.newPage();
    watched(page, `${engine} edge`, errors);
    await page.clock.install({ time: now });
    const follow = async target => { now = Math.max(now, await target.evaluate(() => Date.now())); };
    const track = (label, target) => {
      target.on('response', async response => {
        if (response.url().startsWith(edgeOrigin)) {
          statuses.push({ label, method: response.request().method(), url: new URL(response.url()).pathname, status: response.status() });
        }
      });
      target.on('request', request => {
        if (request.method() === 'PUT' && request.url().endsWith('/game/play-state')) {
          const json = request.postDataJSON();
          if (json?.snapshot?.protection?.rounds?.some(row => row.game === game && row.end_reason === 'completed')) {
            settledBodies.push({ token: request.headers()['x-sudoku-game-grant'], body: json });
          }
        }
      });
    };
    track('main', page);

    await page.goto(siteOrigin + '/play/#number-detective');
    await page.locator('#game-login [name=username]').fill('play@example.com');
    await page.locator('#game-login [name=password]').fill('Synthetic-Play-Pass-1!');
    await page.locator('#game-login button').click();
    await page.locator('#private-status').getByText('家庭档案已同步 · 行为采集关闭').waitFor();
    await waitPhase(page, 'home');
    assert.match(await page.locator('.detective-quota').textContent(), /今日还可开 3 局/);

    // 1. Level 1 exact (2 pts) -> immediate reload while PUT is in flight -> resumes same round & level with 2 pts.
    await tap(page, '开始看线索');
    await waitPhase(page, 'watch');
    await page.clock.runFor(TRAY_LEVELS[0].watchMs + 100);
    await waitPhase(page, 'compare');
    let counts = detectiveRounds(await save(page, true)).at(-1).snapshot.current.counts;
    await tray(page, counts[0] > counts[1] ? 0 : 1).tap();
    await waitPhase(page, 'offer');
    await tap(page, '挑战加分');
    await waitPhase(page, 'numbers');
    const pad = page.locator('.detective-pad');
    await pad.getByRole('button', { name: String(counts[0]), exact: true }).tap();
    await pad.getByRole('button', { name: String(counts[1]), exact: true }).tap();
    await follow(page);
    await tap(page, '提交两盘答案');
    await waitPhase(page, 'reveal');
    assert.equal(await scoreOf(page), 2);
    const round1Id = detectiveRounds(await save(page, true)).at(-1).round_id;
    await page.reload();
    await page.locator('#private-status').getByText('家庭档案已同步 · 行为采集关闭').waitFor();
    await waitPhase(page, 'reveal');
    assert.equal(await scoreOf(page), 2, 'Level 1 reload keeps 2 points on the same round');
    await tap(page, '下一关');

    // 2. Complete Levels 2..10 all exact -> 20 / 20 十关全通关！ -> IMMEDIATE reload while penultimate PUT committed on Edge
    //    and 20-point completion is queued in draft -> zero 409, 20 points settled on Edge!
    for (let level = 2; level <= 9; level++) {
      await playLevel(page, 'exact', { expectedLevel: level });
      await follow(page);
    }
    await tap(page, '开始看线索');
    await waitPhase(page, 'watch');
    await page.clock.runFor(TRAY_LEVELS[9].watchMs + 100);
    await waitPhase(page, 'compare');
    counts = detectiveRounds(await save(page, true)).at(-1).snapshot.current.counts;
    await tray(page, counts[0] > counts[1] ? 0 : 1).tap();
    await waitPhase(page, 'offer');
    await tap(page, '挑战加分');
    await waitPhase(page, 'numbers');
    await pad.getByRole('button', { name: String(counts[0]), exact: true }).tap();
    await pad.getByRole('button', { name: String(counts[1]), exact: true }).tap();
    await page.clock.runFor(1_000);
    await follow(page);
    await tap(page, '提交两盘答案');
    await waitPhase(page, 'reveal');
    assert.equal(await scoreOf(page), 20);
    // Wait ~30ms so `PUT op_reveal` reaches Edge and commits in SQL while its 120ms wire response is still in flight,
    // then tap `查看本局成绩` (queuing 20-pt settlement in `draft`) and IMMEDIATELY reload!
    await new Promise(resolve => setTimeout(resolve, 30));
    await page.clock.runFor(500);
    await follow(page);
    await tap(page, '查看本局成绩');
    await waitPhase(page, 'done');
    assert.equal(await pageScoreText(page), '20 / 20');
    assert.equal(await title(page), '十关全通关！');
    await page.reload();
    await page.locator('#private-status').getByText('家庭档案已同步 · 行为采集关闭').waitFor();
    await waitPhase(page, 'home');
    assert.doesNotMatch(await page.locator('#private-status').textContent(), /其他设备或家长先更新/);
    assert.match(await page.locator('.detective-quota').textContent(), /今日还可开 2 局/);
    assert.deepEqual(statuses.filter(item => item.status >= 400), [], `zero 4xx/5xx on Edge (${JSON.stringify(statuses)})`);
    let serverState = store.accountRead(store.auth(store.accountSession(parentAuth, profile.id).token, 'game'));
    assert.deepEqual(completions(serverState.snapshot).map(entry => [entry.roundId, entry.points]),
      [['sudoku:history', 900], [round1Id, 20]]);
    assert.equal(detectiveRounds(serverState.snapshot).at(-1).end_reason, 'completed');

    // 3. Leave / close page while settlement PUT is still pending -> reopening /play/ flushes queued settlement without loss.
    await playLevel(page, 'exact', { expectedLevel: 1 });
    await follow(page);
    const round2Id = detectiveRounds(await save(page, true)).at(-1).round_id;
    await tap(page, '结束本局');
    await page.locator('dialog.detective-sheet').getByRole('button', { name: '结束并结算' }).tap();
    await waitPhase(page, 'done');
    await page.goto('about:blank'); // Immediately leave /play/ before pending sync finishes!
    const reopened = await ctx.newPage();
    watched(reopened, `${engine} edge-reopen`, errors);
    await reopened.clock.install({ time: now });
    track('reopen', reopened);
    await reopened.goto(siteOrigin + '/play/#number-detective');
    await reopened.locator('#game-login [name=username]').fill('play@example.com');
    await reopened.locator('#game-login [name=password]').fill('Synthetic-Play-Pass-1!');
    await reopened.locator('#game-login button').click();
    await reopened.locator('#private-status').getByText('家庭档案已同步 · 行为采集关闭').waitFor();
    await waitPhase(reopened, 'home');
    assert.match(await reopened.locator('.detective-quota').textContent(), /今日还可开 1 局/);
    serverState = store.accountRead(store.auth(store.accountSession(parentAuth, profile.id).token, 'game'));
    assert.deepEqual(completions(serverState.snapshot).map(entry => [entry.roundId, entry.points]),
      [['sudoku:history', 900], [round1Id, 20], [round2Id, 2]]);
    assert.deepEqual(redemptions(serverState.snapshot).map(entry => entry.id), ['redeem:history']);
    assert.deepEqual(statuses.filter(item => item.status >= 400), [], 'zero 4xx/5xx after leave and reopen');

    // 4. Same-round retry / replay never double-credits:
    //    (a) Replaying the exact 20-point PUT body returns duplicate:true;
    //    (b) A second tab holding the same round before settlement and clicking finish after it settled does not double-add.
    assert.ok(settledBodies.length >= 1, 'captured 20-point Edge settlement request');
    const firstSettled = settledBodies[0];
    const replayRes = await ctx.request.fetch(edgeOrigin + '/functions/v1/family/game/play-state', {
      method: 'PUT',
      headers: {
        apikey: 'sb_publishable_synthetic_edge',
        'content-type': 'application/json',
        origin: siteOrigin,
        'x-sudoku-game-grant': firstSettled.token,
      },
      data: firstSettled.body,
    });
    assert.equal(replayRes.status(), 200);
    assert.equal((await replayRes.json()).duplicate, true);

    putWireDelayMs = 0;
    await playLevel(reopened, 'exact', { expectedLevel: 1 });
    await follow(reopened);
    await reopened.evaluate(() => syntheticGame.sync());
    const round3Id = detectiveRounds(await save(reopened, true)).at(-1).round_id;

    const stalePage = await staleCtx.newPage();
    watched(stalePage, `${engine} edge-stale`, errors);
    await stalePage.clock.install({ time: now });
    await stalePage.goto(siteOrigin + '/play/#number-detective');
    await stalePage.locator('#game-login [name=username]').fill('play@example.com');
    await stalePage.locator('#game-login [name=password]').fill('Synthetic-Play-Pass-1!');
    await stalePage.locator('#game-login button').click();
    await stalePage.locator('#private-status').getByText('家庭档案已同步 · 行为采集关闭').waitFor();
    await waitPhase(stalePage, 'ready'); // stalePage took Round 3 over at Level 2 ready (2 pts)
    const takenOver = store.accountRead(store.auth(store.accountSession(parentAuth, profile.id).token, 'game')).revision;

    // The earlier tab finishes Round 3 first from its older copy: refused, and it does not take the round back.
    const refusedSettlements = [];
    reopened.on('request', request => {
      if (request.method() === 'PUT' && request.url().endsWith('/game/play-state') &&
          request.postDataJSON()?.snapshot?.protection?.rounds?.some(row => row.round_id === round3Id && row.end_reason)) {
        refusedSettlements.push({ token: request.headers()['x-sudoku-game-grant'], body: request.postDataJSON() });
      }
    });
    const beforeEarlier = statuses.length;
    await reopened.clock.runFor(500);
    await follow(reopened);
    await tap(reopened, '结束本局');
    await reopened.locator('dialog.detective-sheet').getByRole('button', { name: '结束并结算' }).tap();
    await waitPhase(reopened, 'done');
    await reopened.evaluate(() => syntheticGame.sync());
    assert.deepEqual(statuses.slice(beforeEarlier).filter(item => item.method === 'PUT').map(item => item.status), [409]);
    assert.match(await reopened.locator('#private-status').textContent(), /其他设备或家长先更新/);
    serverState = store.accountRead(store.auth(store.accountSession(parentAuth, profile.id).token, 'game'));
    assert.equal(serverState.revision, takenOver, 'the refused tab does not write the round back to itself');
    assert.equal(detectiveRounds(serverState.snapshot).at(-1).end_reason ?? null, null);

    // The tab that took over finishes Round 3 (2 pts), credited once.
    await stalePage.clock.runFor(1_000);
    await follow(stalePage);
    await tap(stalePage, '结束本局');
    await stalePage.locator('dialog.detective-sheet').getByRole('button', { name: '结束并结算' }).tap();
    await waitPhase(stalePage, 'done');
    await stalePage.evaluate(() => syntheticGame.sync());
    serverState = store.accountRead(store.auth(store.accountSession(parentAuth, profile.id).token, 'game'));
    assert.deepEqual(completions(serverState.snapshot).map(entry => [entry.roundId, entry.points]),
      [['sudoku:history', 900], [round1Id, 20], [round2Id, 2], [round3Id, 2]]);

    // Replaying the refused settlement after Round 3 settled does not credit it again.
    assert.equal(refusedSettlements.length, 1);
    const lateRetry = await ctx.request.fetch(edgeOrigin + '/functions/v1/family/game/play-state', {
      method: 'PUT',
      headers: {
        apikey: 'sb_publishable_synthetic_edge',
        'content-type': 'application/json',
        origin: siteOrigin,
        'x-sudoku-game-grant': refusedSettlements[0].token,
      },
      data: { ...refusedSettlements[0].body, operation_id: 'late-retry-' + engine },
    });
    assert.equal(lateRetry.status(), 409);
    serverState = store.accountRead(store.auth(store.accountSession(parentAuth, profile.id).token, 'game'));
    assert.deepEqual(completions(serverState.snapshot).map(entry => [entry.roundId, entry.points]),
      [['sudoku:history', 900], [round1Id, 20], [round2Id, 2], [round3Id, 2]]);
    assert.deepEqual(errors.filter(item => !/functions\/v1\/family\/.*due to access control checks/.test(item)), []);
    results.push(`${engine} 生产形态家庭 Edge 结算（directFamily + 采集关闭 + 提交在途延迟）：首关刷新保 2 分、十关 20/20 立即刷新零 409 入账、中途离开重进不丢待结算、同局重放只入账一次；被另一标签页接手后原页结算 409 且不回抢，接手页 +2 只入账一次，被拒请求重放仍 409`);
  } finally {
    await Promise.all([ctx.close(), staleCtx.close()]);
    siteServer.close();
    edgeServer.close();
    sql.close();
    await rm(work, { recursive: true, force: true });
  }
}

try {
  for (const engine of engines) {
    const browser = await launchers[engine].launch({ headless: true });
    try {
      await publicChecks(browser, engine);
      await layoutChecks(browser, engine);
      await legacyChecks(browser, engine);
      await hostChecks(browser, engine);
      await cutoverChecks(browser, engine);
      await familyChecks(browser, engine);
      await edgeSettlementChecks(browser, engine);
    } finally {
      await browser.close();
    }
  }
} finally {
  site.close();
}
for (const line of results) console.log(line);
