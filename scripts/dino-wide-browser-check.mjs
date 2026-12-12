import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { solutions } from '../dist/dino.js';
import { FAMILY_SAVE_KEY } from '../dist/family.js';
import { DINO_EXTENDED_BANKS, DINO_OBSERVATION_BANKS } from '../dist/library/dino-wide.js';
import { privateApi } from '../private/client.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { privateServer } from '../private/server.js';
import { openStore } from '../private/store.js';
import { cardKey, ORIGINAL } from './dino-supply-pools.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const firstDay = Date.parse('2026-12-05T15:56:00Z');
const secondDay = Date.parse('2026-12-05T16:01:00Z');
let now = firstDay;
const store = openStore(':memory:', () => now);
seedSynthetic(store, now);
const server = privateServer(store).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const api = privateApi({ base });
const browser = await chromium.launch({ headless: true, executablePath: process.env.PRIVATE_CHROMIUM });
const evidence = [];
const output = 'output/evidence/dino-fix/';

try {
  for (const [index, count] of [2, 3].entries()) {
    now = firstDay;
    const parent = privateApi({ base, token: (await api('/login', 'POST', roles[index])).token });
    const profile = '/profiles/' + (await parent('/profiles'))[0].id;
    await parent(profile + '/consent', 'PUT', { enabled: true });
    const context = await browser.newContext({ viewport: { width: 768, height: 1024 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(7000);
    await page.clock.install({ time: new Date(now) });
    await page.goto(base);
    const byId = id => page.locator('#' + id);
    const startButton = byId(count === 2 ? 'dino-two' : 'dino-three');
    const cards = page.locator('#dino-cards button');
    const flush = () => page.waitForFunction(() =>
      document.querySelector('#private-status')?.textContent.includes('流水已同步'));
    const readSave = () => page.evaluate(key => {
      const name = globalThis.syntheticGame.savePrefix + key;
      return JSON.parse(localStorage.getItem(name) ?? sessionStorage.getItem(name));
    }, FAMILY_SAVE_KEY);
    async function launch() {
      const grant = await parent(profile + '/game-session', 'POST');
      await page.evaluate(value => sessionStorage.setItem('synthetic-game-grant', JSON.stringify(value)), grant);
      await page.goto(base + '/play/#dino');
      await flush();
    }
    async function start(variant, width) {
      await byId('dino-variant').selectOption(variant);
      await startButton.click();
      await cards.nth(width - 1).waitFor();
      assert.equal(await cards.count(), width);
    }
    // Timed ten-question rounds need two distinct combinations per question (auto-advance);
    // observation keeps one combination and the next button.
    async function solveRound(length, needed = 2) {
      const keys = [];
      for (let number = 1; number <= length; number += 1) {
        await page.waitForFunction(expected =>
          document.querySelector('#dino-position').textContent.includes(`第 ${expected} 题`), number);
        const values = (await cards.allTextContents()).map(Number);
        keys.push(cardKey(values));
        const answers = [...solutions(values, count)].slice(0, needed);
        assert.equal(answers.length, needed);
        for (const [round, combination] of answers.entries()) {
          const selected = new Set();
          for (const digit of combination.split('+').map(Number)) {
            const position = values.findIndex((value, i) => value === digit && !selected.has(i));
            await cards.nth(position).click();
            selected.add(position);
          }
          await byId('dino-submit').click();
          if (round < needed - 1) await page.locator('#dino-position').getByText('本题已找到 1 / 2 组').waitFor();
        }
        if (needed === 1 && number < length) await byId('dino-next').click();
      }
      await byId('dino-result-text').waitFor();
      await flush();
      return keys;
    }
    const width = count + 5;
    await launch();
    await start('classic', 6);
    assert.match(await byId('dino-time').innerText(), /^[1-6][0-9]$/);
    const classic = await solveRound(10);
    assert.ok(classic.every(key => ORIGINAL[count].some(row => cardKey(row.cards) === key)));
    await byId('dino-draw').waitFor();
    await start('extended', width);
    const extended = await solveRound(10);
    assert.equal(new Set(extended).size, 10);
    assert.ok(extended.every(key => DINO_EXTENDED_BANKS[count].some(row => cardKey(row.cards) === key)));
    const observed = [];
    for (const timestamp of [firstDay, secondDay]) {
      if (timestamp !== firstDay) {
        now = timestamp;
        await page.clock.setSystemTime(new Date(now));
        await launch();
      }
      await start('observation', width);
      observed.push(...await solveRound(4, 1));
      assert.match(await byId('dino-result-text').innerText(), /4 \/ 4.*0 分.*无抽卡/);
      assert.ok(await byId('dino-draw').isHidden());
    }
    assert.equal(new Set(observed).size, 8);
    assert.ok(observed.every(key => DINO_OBSERVATION_BANKS[count].some(row => cardKey(row.cards) === key)));
    await startButton.click();
    await page.waitForFunction(() => !document.querySelector('#dino-notice').hidden);
    assert.match(await byId('dino-notice').innerText(), /机会已用完|开局次数已用完/);
    const { events } = await parent(profile + '/events?from=2026-12-05&to=2026-12-06&game=dino-ten&mode=observation');
    assert.equal(events.length, 20);
    assert.deepEqual([...new Set(events.map(row => row.shanghai_date))], ['2026-12-05', '2026-12-06']);
    assert.ok(events.every(row => row.mode === 'observation' && row.category === 'observation' && row.phase === 'formal'));
    const presentations = events.filter(row => row.event_type === 'present');
    assert.deepEqual(presentations.map(row => cardKey(row.details.cards)), observed);
    for (const day of ['2026-12-05', '2026-12-06']) {
      const trace = events.filter(row => row.shanghai_date === day);
      assert.deepEqual(trace.map(row => row.event_type),
        ['start', 'present', 'answer', 'present', 'answer', 'present', 'answer', 'present', 'answer', 'end']);
      assert.ok(trace.every(row => row.frozen_ref === row.item_id));
    }
    assert.equal(new Set(presentations.map(row => row.difficulty)).size, 1);
    assert.equal(new Set(presentations.map(row => row.condition)).size, 1);
    const save = await readSave();
    assert.equal(save.protection.rounds.filter(row => row.game === 'dino-ten' && row.mode === 'observation').length, 2);
    assert.deepEqual(errors, []);
    evidence.push({ count, width, classic, extended, observed, events });
    await context.close();
  }
  await mkdir(output, { recursive: true });
  await writeFile(output + 'private-two-days.json', JSON.stringify(evidence, null, 2) + '\n');
  console.log('Headless Chromium: both classic and extended rounds, eight distinct observation items and 20 stored events per tier over two Shanghai dates and renewed grants.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  store.db.close();
}
