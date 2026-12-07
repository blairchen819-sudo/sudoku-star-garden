import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { lookAndPick, openObservation } from './detective-driver.mjs';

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
    const types = { js: 'text/javascript', html: 'text/html', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg', svg: 'image/svg+xml', txt: 'text/plain' };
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
// The egg daily memory challenge has its own resume matrix in egg-memory-webkit-check.mjs.
// number-detective:trays is a normal round; plain number-detective is the 0-point observation round.
const games = ['insect-light', 'number-detective', 'number-detective:trays'];
const errors = [];
try {
  for (const entry of games) {
    const [game, variant] = entry.split(':');
    const trays = variant === 'trays';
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
      if (predicate === 'trial') return (row.snapshot?.active?.trial ?? 0) >= value;
      if (predicate === 'tapped') return row.snapshot?.active?.tapped;
      if (predicate === 'question') return row.snapshot?.index === value;
      if (predicate === 'end') return row.end_reason === value;
    }, { key, game, predicate, value });
    const play = p => p.locator('#new-game-play');
    const named = (p, name) => play(p).getByRole('button', { name, exact: true });
    const startGame = p => p.locator('#new-game-options button').click();
    const notice = p => p.locator('#new-game-notice');

    await page.goto(base + '#' + game);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    if (game === 'egg-delivery') await page.selectOption('#new-game-mode', 'observation');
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
    if (game === 'insect-light') {
      await named(page, '家长观察').click();
      await named(page, '进入观察').click();
      await named(page, '开始').click();
      await play(page).locator('.insect-target[data-live]').waitFor();
      await wait(page, 'trial', 1);
      await play(page).locator('.insect-target').click();
      assert.equal((await current(page)).snapshot.active.tapped, undefined);
    } else if (trays) {
      await lookAndPick(page);
    } else if (game === 'number-detective') {
      await openObservation(page);
      await wait(page, 'question', 0);
      await named(page, String((await current(page)).plan.questions[0].answer)).click();
      await wait(page, 'question', 1);
    } else {
      await startGame(page);
      if (game === 'egg-delivery') {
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
    }
    const original = await current(page);
    const before = (await rows(page)).length;
    const verify = async p => {
      await notice(p).getByText('已继续上一局。', { exact: true }).waitFor();
      const row = await current(p);
      for (const field of ['round_id', 'deadline', 'plan', 'trays', 'condition', 'mode', 'difficulty']) {
        assert.deepEqual(row[field], original[field], field);
      }
      assert.equal((await rows(p)).length, before);
      assert.equal(row.events, undefined);
      assert.equal(row.snapshot.active?.latency, undefined);
      if (trays) {
        // A right pick stays open until the bonus is answered or skipped;
        // `plan` stays absent so an unrefreshed v22 tab leaves the round alone.
        assert.equal(row.plan, undefined);
        assert.equal(row.snapshot.phase, 'offer');
        assert.ok(row.snapshot.choice === 0 || row.snapshot.choice === 1);
        assert.deepEqual(row.trays.attempts, []);
        await p.locator('.detective-shell[data-phase="offer"]').waitFor();
      } else if (game === 'number-detective') {
        assert.equal(row.snapshot.index, 1);
      }
    };
    await page.reload();
    await verify(page);
    if (game === 'insect-light') {
      await named(page, '继续').click();
      await wait(page, 'trial', 2);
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
    // The first tab lets go of the round; the detective screen falls back to its start page.
    await page.locator('#new-game-play .edu-game, #new-game-play .insect-shell, #new-game-play .detective-shell:not([data-phase="home"])')
      .waitFor({ state: 'detached' });
    if (engine === 'webkit') await tab.locator('#choose-lobby').click();
    await tab.clock.fastForward(game === 'insect-light' ? 301000 : trays ? 86_401_000 : 121000);
    if (engine === 'webkit') await tab.locator(`#lobby a[href="#${game}"]`).click();
    await wait(tab, 'end', 'timeout');
    const ended = await current(tab);
    assert.equal(ended.events, undefined);
    assert.equal(ended.snapshot, undefined);
    if (trays) {
      const earned = await tab.evaluate(({ key, id }) => Object.values(JSON.parse(localStorage.getItem(key)).rewards.months)
        .flatMap(month => month.completions).filter(item => item.roundId === id).map(item => item.points), { key, id: ended.round_id });
      assert.deepEqual(earned, [1], 'the open right pick is kept at the 24 h timeout');
    }
    await tab.reload();
    assert.deepEqual(await current(tab), ended);
    assert.equal((await rows(tab)).length, before);
    console.log(`PASS ${engine} ${entry} · reload, offline reload, lobby reentry, cross-tab ownership, timeout`);
    await context.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
