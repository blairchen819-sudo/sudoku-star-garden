import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.env.RESUME_BROWSER || 'chromium';
let disconnected = false;
const server = createServer(async (req, res) => {
  if (disconnected) return req.socket.destroy();
  const path = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  try {
    if (!/^[\w./-]+$/.test(path) || path.includes('..')) throw new Error('Invalid path');
    const body = await readFile(new URL('../dist/' + path, import.meta.url));
    const types = { js: 'text/javascript', html: 'text/html', css: 'text/css' };
    res.writeHead(200, { 'Content-Type': types[path.split('.').at(-1)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await playwright[engine].launch({ headless: true });
const key = 'sudoku-star-garden-v6';
const games = ['egg-delivery', 'insect-light', 'number-detective'];
const errors = [];
try {
  for (const game of games) {
    const context = await browser.newContext();
    context.setDefaultTimeout(8000);
    const createPage = async time => {
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.clock.install({ time });
      return page;
    };
    const page = await createPage(new Date('2026-12-06T02:00:00Z'));
    const rows = p => p.evaluate(({ key, game }) =>
      JSON.parse(localStorage.getItem(key)).protection.rounds.filter(row => row.game === game), { key, game });
    const current = async p => (await rows(p)).at(-1);
    const wait = (p, predicate, value) => p.waitForFunction(({ key, game, predicate, value }) => {
      const row = JSON.parse(localStorage.getItem(key) ?? '{}').protection?.rounds.filter(row => row.game === game).at(-1);
      if (!row) return false;
      if (predicate === 'step') return row.snapshot?.step === value;
      if (predicate === 'trial') return (row.snapshot?.active?.trial ?? 0) >= value;
      if (predicate === 'tapped') return row.snapshot?.active?.tapped;
      if (predicate === 'question') return row.snapshot?.index === value;
      if (predicate === 'end') return row.end_reason === value;
    }, { key, game, predicate, value });
    const play = p => p.locator('#new-game-play');
    const named = (p, name) => play(p).getByRole('button', { name, exact: true });
    const startGame = p => p.locator('#new-game-options button').click();
    const notice = p => p.locator('#new-game-notice');
    const moves = { up: '↑ 向上', down: '↓ 向下', left: '← 向左', right: '→ 向右' };

    await page.goto(base + '#' + game);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.selectOption('#new-game-mode', 'observation');
    if (game === 'egg-delivery') {
      // The matched second observation is the route with a limited preview.
      const prior = await page.evaluate(async () => {
        const { planEgg } = await import('/egg-delivery.js');
        return planEgg({ mode: 'observation', date: '2026-12-05' });
      });
      await page.evaluate(({ key, game, prior }) => {
        const family = JSON.parse(localStorage.getItem(key));
        family.protection.rounds.push({
          game, round_id: 'prior-observation', mode: 'observation',
          started_shanghai_date: '2026-12-05', item_ids: [prior.route.id],
          condition: prior.condition, end_reason: 'completed',
        });
        localStorage.setItem(key, JSON.stringify(family));
      }, { key, game, prior });
      await page.reload();
      await page.selectOption('#new-game-mode', 'observation');
    }
    await startGame(page);
    if (game === 'insect-light') {
      await named(page, '点昆虫').click();
      await named(page, '我会等一等').click();
      await named(page, '开始正式一局').click();
      await wait(page, 'trial', 1);
      await named(page, '点昆虫').click();
      await wait(page, 'tapped');
    } else if (game === 'egg-delivery') {
      await wait(page, 'step', 0);
      assert.equal((await current(page)).plan.condition, 'preview-hidden');
      await page.clock.fastForward(6100);
      await play(page).getByText('路线卡已收起。').waitFor();
      await named(page, moves[(await current(page)).plan.route.steps[0]]).click();
      await wait(page, 'step', 1);
    } else {
      await wait(page, 'question', 0);
      await named(page, String((await current(page)).plan.questions[0].answer)).click();
      await wait(page, 'question', 1);
    }
    const original = await current(page);
    const before = (await rows(page)).length;
    const verify = async p => {
      await notice(p).getByText('已继续上一局。', { exact: true }).waitFor();
      const row = await current(p);
      for (const field of ['round_id', 'deadline', 'plan', 'condition', 'mode', 'difficulty']) {
        assert.deepEqual(row[field], original[field], field);
      }
      assert.equal((await rows(p)).length, before);
      assert.equal(new Set(row.events.map(event => event.event_id)).size, row.events.length);
      if (game === 'egg-delivery') {
        assert.equal(row.snapshot.step, 1);
        assert.equal(await play(p).locator('.edu-route-cell').count(), 0);
        assert.equal(row.events.filter(event => event.event_type === 'preview_started').length, 1);
        assert.equal(row.events.filter(event => event.event_type === 'preview_hidden').length, 1);
      } else if (game === 'number-detective') {
        assert.equal(row.snapshot.index, 1);
        assert.equal(row.events.filter(event => event.event_type === 'answer').length, 1);
        assert.equal(row.events.filter(event => event.event_type === 'item_presented').length, 2);
      }
    };
    await page.reload();
    await verify(page);
    if (game === 'insect-light') {
      await wait(page, 'trial', 2);
      const interrupted = (await current(page)).events.filter(event => event.event_type === 'trial_result' && event.trial === 1);
      assert.equal(interrupted.length, 1);
      assert.equal(interrupted[0].outcome, 'interrupted');
      assert.equal(interrupted[0].effective_opportunity, false);
      assert.equal(interrupted[0].response, 'tap');
    }

    // WebKit's emulated offline mode blocks the navigation before its service worker.
    // Cut the actual origin connection there and verify the page still reopens.
    if (engine === 'webkit') disconnected = true;
    else await context.setOffline(true);
    await page.reload();
    if (engine !== 'webkit') assert.equal(await page.evaluate(() => navigator.onLine), false);
    await verify(page);
    await page.locator('#choose-lobby').click();
    await page.locator(`#lobby a[href="#${game}"]`).click();
    await verify(page);
    disconnected = false;
    if (engine !== 'webkit') await context.setOffline(false);

    const tab = await createPage(new Date(await page.evaluate(() => Date.now()) + 1000));
    await tab.goto(base + '#' + game);
    try { await verify(tab); } catch (error) {
      console.error(game, await notice(tab).textContent(), (await current(tab))?.end_reason);
      throw error;
    }
    await page.locator('#new-game-play .edu-game').waitFor({ state: 'detached' });
    if (engine === 'webkit') await tab.locator('#choose-lobby').click();
    await tab.clock.fastForward(121000);
    if (engine === 'webkit') await tab.locator(`#lobby a[href="#${game}"]`).click();
    await wait(tab, 'end', 'timeout');
    let ended = await current(tab);
    assert.equal(ended.events.filter(event => event.event_type === 'round_end').length, 1);
    if (game === 'number-detective') {
      assert.equal(ended.events.filter(event => event.event_type === 'answer').length, 1);
      assert.equal(ended.events.filter(event => event.event_type === 'item_interrupted').length, 1);
    } else if (game === 'insect-light') {
      for (const event of ended.events.filter(event => event.event_type === 'trial_result')) {
        assert.equal(event.effective_opportunity, false);
        assert.notEqual(event.outcome, 'omission');
      }
      const results = ended.events.filter(event => event.event_type === 'trial_result');
      assert.equal(new Set(results.map(event => event.trial)).size, results.length);
    }
    await tab.reload();
    assert.deepEqual((await current(tab)).events, ended.events);
    assert.equal((await rows(tab)).length, before);
    console.log(`PASS ${engine} ${game} · reload, offline reload, lobby reentry, cross-tab ownership, timeout`);
    await context.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
