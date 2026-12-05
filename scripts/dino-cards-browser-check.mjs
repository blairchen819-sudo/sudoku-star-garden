import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { FAMILY_SAVE_KEY } from '../dist/family.js';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = process.env.SUDOKU_URL || 'http://127.0.0.1:8765/';
const evidence = new URL('../output/playwright/', import.meta.url);
await mkdir(evidence, { recursive: true });

const browser = await webkit.launch({ headless: true });
const initial = Date.parse('2026-12-05T08:00:00Z');
const log = [];
const note = line => log.push(line);

async function open(width, height) {
  const context = await browser.newContext({
    viewport: { width, height }, screen: { width, height },
    isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'zh-CN',
    reducedMotion: 'reduce',
  });
  await context.addInitScript(({ initial }) => {
    Date.now = () => Number(localStorage.getItem('e2e-wall') ?? initial);
    Object.defineProperty(performance, 'now', {
      value: () => Number(localStorage.getItem('e2e-monotonic') ?? 0),
    });
  }, { initial });
  const page = await context.newPage();
  await page.goto(url);
  await page.locator('#board[data-puzzle-id]').waitFor({ state: 'attached' });
  await page.evaluate(wall => localStorage.setItem('e2e-wall', String(wall)), initial);
  return { context, page };
}

async function settleTwoCard(page) {
  await page.locator('#choose-dino').tap();
  await page.locator('#dino-two').tap();
  await page.waitForFunction(() => document.getElementById('dino-play') && !document.getElementById('dino-play').hidden);
  const picked = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('#dino-cards button')];
    const values = buttons.map(button => Number(button.textContent));
    for (let left = 0; left < values.length; left += 1) {
      for (let right = left + 1; right < values.length; right += 1) {
        if (values[left] + values[right] === 10) return [left, right];
      }
    }
    return null;
  });
  assert.ok(picked, 'expected a summing pair');
  for (const index of picked) {
    await page.locator('#dino-cards button').nth(index).tap();
  }
  await page.locator('#dino-submit').tap();
  await page.locator('#dino-finish').tap();
  await page.waitForFunction(() => document.getElementById('dino-lobby') && !document.getElementById('dino-lobby').hidden);
  const draw = await page.evaluate(key => {
    const save = JSON.parse(localStorage.getItem(key));
    return save.dino.last?.draw || null;
  }, FAMILY_SAVE_KEY);
  assert.ok(draw?.id, 'settlement must draw one card');
  note(`draw ${draw.id} first=${draw.first} count=${draw.count}`);
  return draw;
}

try {
  const portrait = await open(834, 1194);
  const draw = await settleTwoCard(portrait.page);
  await portrait.page.screenshot({
    path: new URL('dino-cards-draw-portrait.png', evidence).pathname, fullPage: true,
  });
  await portrait.page.locator('#dino-open-from-result').tap();
  await portrait.page.waitForFunction(() => document.getElementById('dino-album')?.open
    && !document.getElementById('dino-album-detail')?.hidden
    && document.getElementById('dino-album-grid')?.hidden);
  const portraitDetail = await portrait.page.evaluate(() => {
    const detail = document.getElementById('dino-album-detail');
    const rect = detail.getBoundingClientRect();
    const dialog = document.getElementById('dino-album').getBoundingClientRect();
    return {
      text: detail.innerText,
      top: rect.top,
      visibleTop: rect.top >= dialog.top - 2 && rect.top < dialog.bottom,
      gridHidden: document.getElementById('dino-album-grid').hidden,
      source: detail.querySelector('a[href*="commons.wikimedia.org"], a[href*="wikimedia"]')?.textContent || '',
    };
  });
  assert.equal(portraitDetail.gridHidden, true);
  assert.ok(portraitDetail.visibleTop, 'detail must start on first screen without scrolling');
  assert.match(portraitDetail.text, /植食|肉食/);
  assert.match(portraitDetail.text, /馆方详情|在博物馆查看图片/);
  assert.match(portraitDetail.text, /原始开放授权图|本地暂无同馆开放授权图/);
  note(`portrait detail top=${Math.round(portraitDetail.top)} source=${portraitDetail.source || 'fallback'}`);
  await portrait.page.screenshot({
    path: new URL('dino-cards-detail-portrait.png', evidence).pathname,
  });
  await portrait.page.locator('#dino-album-back').tap();
  await portrait.page.waitForFunction(() => !document.getElementById('dino-album-grid')?.hidden);
  const exclusiveLabel = await portrait.page.locator('.dino-album-card[data-exclusive="true"][data-owned="false"]').first().innerText();
  assert.match(exclusiveLabel, /三张牌专属/);
  await portrait.page.screenshot({
    path: new URL('dino-cards-album-portrait.png', evidence).pathname, fullPage: true,
  });
  await portrait.page.locator(`.dino-album-card[data-owned="true"]`).first().tap();
  await portrait.page.waitForFunction(() => !document.getElementById('dino-album-detail')?.hidden);
  await portrait.context.close();

  const landscape = await open(1194, 834);
  await landscape.page.locator('#choose-dino').tap();
  // Restore prior album via same origin storage is fresh; draw again then open album.
  await settleTwoCard(landscape.page);
  await landscape.page.locator('#dino-open-from-result').tap();
  await landscape.page.waitForFunction(() => document.getElementById('dino-album')?.open
    && !document.getElementById('dino-album-detail')?.hidden);
  const landscapeDetail = await landscape.page.evaluate(() => {
    const detail = document.getElementById('dino-album-detail');
    const rect = detail.getBoundingClientRect();
    const dialog = document.getElementById('dino-album').getBoundingClientRect();
    return {
      visibleTop: rect.top >= dialog.top - 2 && rect.top < dialog.bottom,
      gridHidden: document.getElementById('dino-album-grid').hidden,
    };
  });
  assert.equal(landscapeDetail.gridHidden, true);
  assert.ok(landscapeDetail.visibleTop, 'landscape detail must start on first screen');
  await landscape.page.screenshot({
    path: new URL('dino-cards-detail-landscape.png', evidence).pathname,
  });
  await landscape.page.locator('#dino-album-back').tap();
  await landscape.page.waitForFunction(() => !document.getElementById('dino-album-grid')?.hidden);
  const columns = await landscape.page.evaluate(() =>
    getComputedStyle(document.getElementById('dino-album-grid')).gridTemplateColumns.split(' ').length);
  note(`landscape album columns=${columns}`);
  assert.ok(columns >= 3);
  await landscape.page.screenshot({
    path: new URL('dino-cards-album-landscape.png', evidence).pathname, fullPage: true,
  });
  await landscape.page.locator('#dino-album-close').tap();
  await landscape.page.locator('#dino-three').tap();
  await landscape.page.waitForFunction(() => document.getElementById('dino-play') && !document.getElementById('dino-play').hidden);
  await landscape.page.locator('#dino-finish').tap();
  const threeDraw = await landscape.page.evaluate(key => {
    const save = JSON.parse(localStorage.getItem(key));
    return save.dino.last?.draw || null;
  }, FAMILY_SAVE_KEY);
  assert.ok(threeDraw?.id);
  note(`three-card draw ${threeDraw.id} pool=${threeDraw.pool}`);
  await landscape.page.screenshot({
    path: new URL('dino-cards-draw-landscape.png', evidence).pathname, fullPage: true,
  });

  // Idempotent reload keeps the same draw for the settled run.
  const before = await landscape.page.evaluate(key => JSON.parse(localStorage.getItem(key)).dino.last, FAMILY_SAVE_KEY);
  await landscape.page.reload();
  await landscape.page.locator('#board[data-puzzle-id]').waitFor({ state: 'attached' });
  await landscape.page.locator('#choose-dino').tap();
  const after = await landscape.page.evaluate(key => JSON.parse(localStorage.getItem(key)).dino.last, FAMILY_SAVE_KEY);
  assert.equal(after.id, before.id);
  assert.equal(after.draw.id, before.draw.id);
  assert.equal(after.draw.count, before.draw.count);
  note('reload preserved settled draw');

  // License rows for owned cards with local images.
  const licenses = await landscape.page.evaluate(async () => {
    const mod = await import('./dino-album.js');
    return Object.keys(mod.DINO_IMAGE_LICENSE).length;
  });
  assert.equal(licenses, 30);
  note(`licensed images registered=${licenses}`);

  await landscape.context.close();
  await writeFile(new URL('dino-cards-acceptance.txt', evidence), `${log.join('\n')}\n`);
  console.log(log.join('\n'));
  console.log('dino-cards browser check passed');
} finally {
  await browser.close();
}
