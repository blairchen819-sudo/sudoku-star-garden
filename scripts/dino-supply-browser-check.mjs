import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ORIGINAL, cardKey } from './dino-supply-pools.mjs';
import { RESERVE } from './dino-supply-audit.mjs';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await webkit.launch({ headless: true });
const url = process.env.SUDOKU_URL || 'http://127.0.0.1:8765/';
try {
  for (const [mode, name] of [[2, 'two'], [3, 'three']]) {
    const page = await browser.newPage();
    await page.goto(url);
    await page.locator('#board[data-puzzle-id]').waitFor({ state: 'attached' });
    await page.locator('#lobby a[href="#dino"]').click();
    await page.locator(`#dino-${name}`).click();
    const buttons = page.locator('#dino-cards button');
    await buttons.nth(5).waitFor();
    const cards = (await buttons.allTextContents()).map(Number);
    const key = cardKey(cards);
    assert.equal(cards.length, 6);
    assert.ok(ORIGINAL[mode].some(row => cardKey(row.cards) === key));
    assert.ok([2, 3].every(n => RESERVE[n].every(row => cardKey(row.cards) !== key)));
    await page.locator('#dino-finish').click();
    console.log(`WebKit ${name}: showed V10 key ${key}, outside both reserved pools; finished via UI`);
    await page.close();
  }
} finally {
  await browser.close();
}
