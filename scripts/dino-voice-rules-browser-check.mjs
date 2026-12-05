import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { FAMILY_SAVE_KEY } from '../dist/family.js';
import { DINO_CARDS } from '../dist/dino-album.js';
import { DINO_DAILY_COMPLETE_ROUNDS, DINO_QUESTIONS_PER_ROUND } from '../dist/dino.js';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = process.env.SUDOKU_URL || 'http://127.0.0.1:8765/';
const evidence = new URL('../output/playwright/', import.meta.url);
await mkdir(evidence, { recursive: true });

const browser = await webkit.launch({ headless: true });
const initial = Date.parse('2026-12-05T08:00:00Z');
const nextDay = Date.parse('2026-12-05T16:00:00Z');
const log = [];
const note = line => log.push(line);

async function open(width, height, { wall = initial } = {}) {
  const context = await browser.newContext({
    viewport: { width, height }, screen: { width, height },
    isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'zh-CN',
  });
  await context.addInitScript(({ wall }) => {
    Date.now = () => Number(localStorage.getItem('e2e-wall') ?? wall);
    Object.defineProperty(performance, 'now', {
      value: () => Number(localStorage.getItem('e2e-monotonic') ?? 0),
    });
    const random = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = values => values instanceof Uint32Array ? values.fill(1) : random(values);
  }, { wall });
  const page = await context.newPage();
  await page.goto(url);
  await page.locator('#board[data-puzzle-id]').waitFor({ state: 'attached' });
  await page.evaluate(value => localStorage.setItem('e2e-wall', String(value)), wall);
  return { context, page };
}

async function setWall(page, wall) {
  await page.evaluate(value => {
    localStorage.setItem('e2e-wall', String(value));
    localStorage.setItem('e2e-monotonic', String(value));
  }, wall);
}

function answerIndexes(cards, count) {
  const found = [];
  function walk(start, picked) {
    if (picked.length === count) {
      if (picked.reduce((sum, index) => sum + cards[index], 0) === 10) found.push([...picked]);
      return;
    }
    for (let index = start; index < cards.length; index += 1) walk(index + 1, [...picked, index]);
  }
  walk(0, []);
  return found;
}

async function tableCards(page) {
  return page.evaluate(() => [...document.querySelectorAll('#dino-cards button')].map(node => Number(node.textContent)));
}

async function clearCurrent(page, count) {
  const cards = await tableCards(page);
  const selected = answerIndexes(cards, count)[0];
  assert.ok(selected, 'solvable question');
  for (const index of selected) {
    const button = page.locator('#dino-cards button').nth(index);
    await button.tap();
    await button.and(page.locator('[aria-pressed="true"]')).waitFor();
  }
  const before = await page.evaluate(key => {
    const run = JSON.parse(localStorage.getItem(key)).dino.run;
    const question = run.questions.at(-1);
    return {
      score: run.score,
      answers: question.answers.length,
      number: run.questions.length,
    };
  }, FAMILY_SAVE_KEY);
  await page.locator('#dino-submit').tap();
  await page.waitForFunction(({ key, before }) => {
    const save = JSON.parse(localStorage.getItem(key));
    const run = save.dino.run;
    if (!run) return save.dino.last?.reason === 'completed';
    const question = run.questions.at(-1);
    return run.questions.length === before.number
      && (question.answers.length > before.answers || run.score > before.score);
  }, { key: FAMILY_SAVE_KEY, before });
}

async function completeTen(page, count) {
  await page.locator(count === 2 ? '#dino-two' : '#dino-three').tap();
  await page.waitForFunction(() => document.getElementById('dino-play') && !document.getElementById('dino-play').hidden);
  for (let step = 0; step < DINO_QUESTIONS_PER_ROUND; step += 1) {
    const settled = await page.evaluate(() => document.getElementById('dino-lobby')
      && !document.getElementById('dino-lobby').hidden);
    if (settled) break;
    await clearCurrent(page, count);
    const done = await page.evaluate(() => document.getElementById('dino-lobby')
      && !document.getElementById('dino-lobby').hidden);
    if (done) break;
    if (step < DINO_QUESTIONS_PER_ROUND - 1) {
      await page.locator('#dino-next').tap();
      await page.waitForFunction(() => document.getElementById('dino-play')
        && !document.getElementById('dino-play').hidden);
    }
  }
  await page.waitForFunction(() => document.getElementById('dino-lobby')
    && !document.getElementById('dino-lobby').hidden);
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)).dino.last, FAMILY_SAVE_KEY);
}

async function seedOwned(page, id = 'triceratops') {
  await page.evaluate(({ key, id }) => {
    const save = JSON.parse(localStorage.getItem(key));
    save.dino.album.counts[id] = 1;
    save.dino.album.companion = id;
    localStorage.setItem(key, JSON.stringify(save));
  }, { key: FAMILY_SAVE_KEY, id });
  await page.reload();
  await page.locator('#board[data-puzzle-id]').waitFor({ state: 'attached' });
}

try {
  const voiceDir = new URL('../dist/media/dino/voice/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('../docs/dino-voice-sha256.json', import.meta.url), 'utf8'));
  const files = await readdir(voiceDir);
  assert.equal(files.filter(name => name.endsWith('.mp3')).length, 30);
  for (const card of DINO_CARDS) {
    const bytes = await readFile(new URL(`../dist/media/dino/voice/${card.id}.mp3`, import.meta.url));
    const digest = createHash('sha256').update(bytes).digest('hex');
    const track = manifest.tracks.find(entry => entry.id === card.id);
    assert.equal(digest, track.sha256, card.id);
  }
  note('assets 30/30 sha matched');

  const portrait = await open(834, 1194);
  await portrait.page.locator('#choose-dino').tap();
  await portrait.page.waitForFunction(() => document.getElementById('dino') && !document.getElementById('dino').hidden);
  assert.match(await portrait.page.locator('#dino-quota').innerText(), new RegExp(`今日还剩 ${DINO_DAILY_COMPLETE_ROUNDS}`));

  // Incomplete early end: no draw.
  await portrait.page.locator('#dino-two').tap();
  await clearCurrent(portrait.page, 2);
  await portrait.page.locator('#dino-finish').tap();
  await portrait.page.waitForFunction(() => document.getElementById('dino-lobby')
    && !document.getElementById('dino-lobby').hidden);
  let last = await portrait.page.evaluate(key => JSON.parse(localStorage.getItem(key)).dino.last, FAMILY_SAVE_KEY);
  assert.equal(last.reason, 'ended');
  assert.equal(last.draw, null);
  assert.equal(last.credited, false);
  const incompleteText = await portrait.page.locator('#dino-result-text').innerText();
  assert.match(incompleteText, /未完成/);
  assert.match(incompleteText, /不入账|不记入月积分/);
  const earnedAfterIncomplete = await portrait.page.evaluate(key => {
    const save = JSON.parse(localStorage.getItem(key));
    return Object.values(save.rewards.months).flatMap(month => month.completions)
      .filter(entry => entry.source === 'dino').reduce((sum, entry) => sum + entry.points, 0);
  }, FAMILY_SAVE_KEY);
  assert.equal(earnedAfterIncomplete, 0);
  await portrait.page.screenshot({ path: new URL('dino-incomplete-no-draw.png', evidence).pathname, fullPage: true });
  note('incomplete end: no draw, no credit');

  // Questions 9 and 10 path + settlement draw.
  last = await completeTen(portrait.page, 2);
  assert.equal(last.reason, 'completed');
  assert.equal(last.completed, 10);
  assert.equal(last.credited, true);
  assert.ok(last.draw?.id);
  assert.ok(last.score > 0);
  const earnedAfterComplete = await portrait.page.evaluate(key => {
    const save = JSON.parse(localStorage.getItem(key));
    return Object.values(save.rewards.months).flatMap(month => month.completions)
      .filter(entry => entry.source === 'dino');
  }, FAMILY_SAVE_KEY);
  assert.equal(earnedAfterComplete.length, 1);
  assert.equal(earnedAfterComplete[0].points, last.score);
  await portrait.page.screenshot({ path: new URL('dino-complete-draw-portrait.png', evidence).pathname, fullPage: true });
  note(`completed draw ${last.draw.id} credited ${last.score}`);

  // Refresh and a second tab keep the same single draw record.
  const runId = last.id;
  const drawId = last.draw.id;
  await portrait.page.reload();
  await portrait.page.locator('#board[data-puzzle-id]').waitFor({ state: 'attached', timeout: 60_000 });
  await portrait.page.locator('#choose-dino').tap();
  const afterReload = await portrait.page.evaluate(key => {
    const save = JSON.parse(localStorage.getItem(key));
    return {
      lastId: save.dino.last.id,
      drawId: save.dino.last.draw.id,
      count: save.dino.album.counts[save.dino.last.draw.id],
      recorded: Boolean(save.dino.album.draws[save.dino.last.id]),
    };
  }, FAMILY_SAVE_KEY);
  assert.equal(afterReload.lastId, runId);
  assert.equal(afterReload.drawId, drawId);
  assert.equal(afterReload.count, 1);
  assert.equal(afterReload.recorded, true);
  const tab = await portrait.context.newPage();
  await tab.goto(url);
  await tab.locator('#board[data-puzzle-id]').waitFor({ state: 'attached', timeout: 60_000 });
  const crossTab = await tab.evaluate(key => {
    const save = JSON.parse(localStorage.getItem(key));
    return {
      count: save.dino.album.counts[save.dino.last.draw.id],
      lastId: save.dino.last.id,
      drawId: save.dino.last.draw.id,
    };
  }, FAMILY_SAVE_KEY);
  assert.equal(crossTab.lastId, runId);
  assert.equal(crossTab.drawId, drawId);
  assert.equal(crossTab.count, 1);
  await tab.close();
  note('refresh/cross-tab idempotent draw held');

  // Second and third complete rounds, then fourth rejected.
  await completeTen(portrait.page, 3);
  await completeTen(portrait.page, 2);
  assert.match(await portrait.page.locator('#dino-quota').innerText(), /今日还剩 0/);
  assert.equal(await portrait.page.locator('#dino-two').isDisabled(), true);
  assert.equal(await portrait.page.locator('#dino-three').isDisabled(), true);
  await portrait.page.screenshot({ path: new URL('dino-fourth-blocked.png', evidence).pathname, fullPage: true });
  note('third complete blocks fourth');

  // Cross-day restore.
  await setWall(portrait.page, nextDay);
  await portrait.page.reload();
  await portrait.page.locator('#board[data-puzzle-id]').waitFor({ state: 'attached' });
  await portrait.page.locator('#choose-dino').tap();
  assert.match(await portrait.page.locator('#dino-quota').innerText(), new RegExp(`今日还剩 ${DINO_DAILY_COMPLETE_ROUNDS}`));
  assert.equal(await portrait.page.locator('#dino-two').isDisabled(), false);
  note('shanghai day rollover restored 3');

  // Voice play / stop on unlocked detail; locked cards stay without the button.
  await seedOwned(portrait.page, 'triceratops');
  await portrait.page.locator('#choose-dino').tap();
  await portrait.page.locator('#dino-album-open').tap();
  await portrait.page.waitForFunction(() => document.getElementById('dino-album')?.open
    && document.querySelectorAll('.dino-album-card[data-owned="true"]').length > 0);
  await portrait.page.locator('.dino-album-card[data-owned="true"]').first().tap();
  await portrait.page.waitForFunction(() => !document.getElementById('dino-album-detail')?.hidden
    && document.querySelector('#dino-album-detail .dino-voice-play'));
  const play = portrait.page.locator('#dino-album-detail .dino-voice-play');
  await play.tap();
  await portrait.page.waitForFunction(() => {
    const node = document.querySelector('#dino-album-detail .dino-voice-play');
    return node && node.textContent === '停止英文配音' && node.getAttribute('aria-pressed') === 'true';
  });
  await portrait.page.screenshot({ path: new URL('dino-voice-detail-portrait.png', evidence).pathname });
  await play.tap();
  await portrait.page.waitForFunction(() => {
    const node = document.querySelector('#dino-album-detail .dino-voice-play');
    return node && node.textContent === '播放英文配音';
  });
  await portrait.page.locator('#dino-album-back').tap();
  await portrait.page.locator('.dino-album-card[data-owned="false"]').first().tap();
  await portrait.page.waitForFunction(() => !document.getElementById('dino-album-detail')?.hidden);
  assert.equal(await portrait.page.locator('#dino-album-detail .dino-voice-play').count(), 0);
  note('voice play/stop and locked detail ok');

  // Parent settings entries (礼物 / 每月挑战 → reward-dialog).
  if (await portrait.page.locator('#dino-album').evaluate(node => node.open)) {
    await portrait.page.locator('#dino-album-close').tap();
    await portrait.page.waitForFunction(() => !document.getElementById('dino-album')?.open);
  }
  for (const opener of ['#gifts', '#monthly']) {
    await portrait.page.locator(opener).tap();
    await portrait.page.waitForFunction(() => document.getElementById('reward-dialog')?.open);
    await portrait.page.getByRole('button', { name: '家长设置' }).tap();
    await portrait.page.waitForFunction(() => {
      const title = document.getElementById('reward-title')?.innerText || '';
      const body = document.getElementById('reward-content')?.innerText || '';
      return /家长/.test(title) || /家长/.test(body) || /PIN/.test(body);
    });
    const text = await portrait.page.evaluate(() =>
      `${document.getElementById('reward-title')?.innerText || ''}\n${document.getElementById('reward-content')?.innerText || ''}`);
    assert.match(text, /家长首次设置 PIN|家长设置|PIN/);
    await portrait.page.locator('#reward-close').tap();
    await portrait.page.waitForFunction(() => !document.getElementById('reward-dialog')?.open);
  }
  note('parent entries from gifts and monthly present');

  // Landscape smoke.
  const landscape = await open(1194, 834);
  await seedOwned(landscape.page, 'triceratops');
  await landscape.page.locator('#choose-dino').tap();
  await landscape.page.locator('#dino-album-open').tap();
  await landscape.page.locator('.dino-album-card[data-owned="true"]').first().tap();
  await landscape.page.waitForFunction(() => document.querySelector('#dino-album-detail .dino-voice-play'));
  await landscape.page.locator('#dino-album-detail .dino-voice-play').tap();
  await landscape.page.screenshot({ path: new URL('dino-voice-detail-landscape.png', evidence).pathname });
  await landscape.context.close();
  await portrait.context.close();

  await writeFile(new URL('dino-voice-rules-acceptance.txt', evidence), log.join('\n') + '\n');
  console.log(log.join('\n'));
  console.log('PASS dino-voice-rules-browser-check');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
