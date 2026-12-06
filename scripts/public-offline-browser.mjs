import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.env.PUBLIC_OFFLINE_BROWSER || 'chromium';
const privateRequests = [];
const preloadCredentials = [];
const validTypes = { js: 'text/javascript', html: 'text/html', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg' };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (path.startsWith('api/') || /^(play|portal|private-client)([/.]|$)/.test(path)) {
    privateRequests.push(path);
    return res.writeHead(503, { 'Cache-Control': 'no-store' }).end('Private service down');
  }
  if (req.headers['sec-fetch-dest'] === 'empty' && (req.headers.cookie || req.headers.authorization)) {
    preloadCredentials.push(req.url);
  }
  try {
    if (!/^[\w./-]+$/.test(path) || path.includes('..')) throw new Error('Invalid path');
    const body = await readFile(new URL('../dist/' + path, import.meta.url));
    res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': validTypes[path.split('.').at(-1)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
const listen = port => new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
await listen(0);
const { port } = server.address();
const base = `http://127.0.0.1:${port}/`;
const outageEvidence = engine === "chromium" ? "origin unavailable + browser offline" : "origin unavailable";
console.log(`Testing ${engine} with ${outageEvidence}`);
const browser = await playwright[engine].launch({ headless: true });
const key = 'sudoku-star-garden-v6';
const games = ['egg-delivery', 'insect-light', 'number-detective'];
const errors = [];
async function waitForCache(page) {
  try {
    await page.waitForFunction(() => document.getElementById('public-offline-status').textContent.includes('已就绪'));
  } catch (error) {
    console.error(await page.evaluate(async () => ({
      controller: navigator.serviceWorker.controller?.scriptURL,
      registrations: (await navigator.serviceWorker.getRegistrations()).map(r => [r.active?.state, r.installing?.state]),
      caches: await Promise.all((await caches.keys()).map(async name => [name, (await (await caches.open(name)).keys()).length])),
    })));
    throw error;
  }
}

function stopOrigin() {
  if (!server.listening) return;
  return new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

async function disconnect(context) {
  // WebKit's browser-level offline emulation blocks navigation before the worker.
  await stopOrigin();
  assert.equal(server.listening, false);
  if (engine === 'chromium') await context.setOffline(true);
}

try {
  for (const game of games) {
    const context = await browser.newContext();
    context.setDefaultTimeout(8000);
    const createPage = async time => {
      const page = await context.newPage();
      page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text()); });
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
      if (predicate === 'question') return row.snapshot?.index === value;
      if (predicate === 'end') return row.end_reason === value;
    }, { key, game, predicate, value });
    const play = p => p.locator('#new-game-play');
    const named = (p, name) => play(p).getByRole('button', { name, exact: true });
    const startGame = p => p.locator('#new-game-options button').click();
    const notice = p => p.locator('#new-game-notice');
    const moves = { up: '↑ 向上', down: '↓ 向下', left: '← 向左', right: '→ 向右' };

    await page.goto(base);
    await waitForCache(page);
    await page.locator(`#lobby a[href="#${game}"]`).click();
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
      assert.equal((await current(page)).snapshot.active?.tapped, undefined);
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
      assert.equal(row.events, undefined);
      if (game === "egg-delivery") {
        assert.equal(row.snapshot.step, 1);
        assert.equal(await play(p).locator(".edu-route-cell").count(), 0);
      } else if (game === "number-detective") {
        assert.equal(row.snapshot.index, 1);
        assert.equal(row.snapshot.correct, 1);
      }
    };
    await page.reload();
    await verify(page);
    if (game === 'insect-light') {
      await wait(page, 'trial', 2);
      assert.equal((await current(page)).events, undefined);
    }

    await disconnect(context);
    await page.reload();
    await verify(page);
    await page.locator('#choose-lobby').click();
    await page.locator(`#lobby a[href="#${game}"]`).click();
    await verify(page);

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
    const ended = await current(tab);
    assert.equal(ended.events, undefined);
    assert.equal(ended.snapshot, undefined);
    await tab.reload();
    assert.deepEqual(await current(tab), ended);
    assert.equal(ended.summary.points, 0);
    assert.equal(await tab.evaluate(key => Object.values(JSON.parse(localStorage.getItem(key)).rewards.months)
      .flatMap(month => month.completions).length, key), 0);
    assert.equal((await rows(tab)).length, before);
    console.log(`PASS ${engine} ${game} · reload, offline reload, lobby reentry, cross-tab ownership, timeout`);
    await context.close();
    await listen(port);
  }
  for (const game of ['sudoku', 'dino']) {
    const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true });
    context.setDefaultTimeout(10000);
    await context.addInitScript(() => {
      const NativeAudio = window.Audio;
      window.Audio = function (src) {
        const audio = new NativeAudio(src);
        audio.addEventListener('playing', () => { window.offlineVoicePlayed = true; });
        return audio;
      };
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const save = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
    const lobby = () => page.locator('#choose-lobby').click();
    const open = () => page.locator(`#lobby a[href="#${game}"]`).click();
    const completions = state => Object.values(state.rewards.months).flatMap(row => row.completions);
    await context.addCookies([{ name: 'fixture-only', value: 'public-offline-check', url: base }]);
    await page.goto(base);
    await waitForCache(page);
    const entries = await page.evaluate(async () => {
      const names = await caches.keys();
      const cache = await caches.open(names.find(name => name.startsWith('star-garden-offline-v4:')));
      return (await cache.keys()).map(request => new URL(request.url).pathname.slice(1)).sort();
    });
    assert.equal(entries.length, 118);
    assert.ok(entries.every(path => /^(index\.html|style\.css|star-cards\.css|[a-z-]+\.js|library\/[a-z0-9-]+\.js|media\/dino\/(?:[a-z]+\.webp|voice\/[a-z]+\.mp3)|media\/constellations\/constellation-[a-z]{3}\.webp)$/.test(path)));
    assert.equal(entries.filter(path => path.startsWith('media/constellations/')).length, 12);
    assert.equal(await page.locator('#lobby a:visible').count(), 5);
    await open();
    let verify;
    let finish;
    let id;
    if (game === 'sudoku') {
      await page.locator('#sudoku-start').click();
      const puzzle = await page.evaluate(async key => {
        const { loadLibrary } = await import('/library.js');
        const { puzzleForRound } = await import('/progress.js');
        const state = JSON.parse(localStorage.getItem(key));
        await loadLibrary(state.level);
        return puzzleForRound(state.level, state.rounds[state.level]);
      }, key);
      const blanks = puzzle.clues.flatMap((digit, index) => digit ? [] : [index]);
      const enter = async index => {
        await page.locator(`#board [data-index="${index}"]`).click();
        await page.locator('#keypad button').getByText(String(puzzle.solution[index]), { exact: true }).click();
      };
      await enter(blanks[0]);
      await page.waitForFunction(({ key, index, digit }) =>
        JSON.parse(localStorage.getItem(key)).rounds.warmup.values[index] === digit,
      { key, index: blanks[0], digit: puzzle.solution[blanks[0]] });
      const original = (await save()).rounds.warmup;
      assert.equal(original.values[blanks[0]], puzzle.solution[blanks[0]]);
      id = original.id;
      verify = async () => {
        await page.locator(`#board[data-puzzle-id="${puzzle.id}"]:visible`).waitFor();
        assert.deepEqual((await save()).rounds.warmup, original);
      };
      finish = async () => {
        for (const index of blanks.slice(1)) await enter(index);
        await page.getByText(/过关啦！获得/).first().waitFor();
        await page.waitForFunction(() => document.getElementById('star-card-dialog')?.open &&
          document.querySelector('#star-card-body .star-picture')?.naturalWidth > 0);
        assert.equal(Object.keys((await save()).constellations.draws).length, 1);
        await page.locator('#star-card-close').click();
      };
    } else {
      await page.locator('#dino-two').click();
      const cards = page.locator('#dino-cards button');
      const solve = async () => {
        await cards.nth(5).waitFor();
        const values = (await cards.allTextContents()).map(Number);
        const first = values.findIndex((value, index) => values.slice(index + 1).includes(10 - value));
        const second = values.findIndex((value, index) => index > first && value + values[first] === 10);
        assert.ok(first >= 0 && second > first);
        await cards.nth(first).click();
        await cards.nth(first).and(page.locator('[aria-pressed="true"]')).waitFor();
        await cards.nth(second).click();
        await cards.nth(second).and(page.locator('[aria-pressed="true"]')).waitFor();
        await page.locator('#dino-submit').click();
      };
      await solve();
      await page.locator('#dino-next:enabled').waitFor();
      const original = (await save()).dino.run;
      assert.ok(original.score > 0);
      id = original.id;
      verify = async () => {
        await cards.nth(5).waitFor();
        assert.deepEqual((await save()).dino.run, original);
      };
      finish = async () => {
        for (let question = 2; question <= 10; question++) {
          await page.locator('#dino-next').click();
          await page.waitForFunction(({ key, question }) =>
            JSON.parse(localStorage.getItem(key)).dino.run?.questions.length === question, { key, question });
          await page.locator('#dino-position').getByText(`第 ${question} 题`).waitFor();
          await solve();
        }
        await page.locator('#dino-result-text').getByText(/完成了 10 题/).waitFor();
        const result = (await save()).dino.last;
        assert.equal(result.reason, 'completed');
        assert.equal(result.completed, 10);
        await page.locator('#dino-open-from-result').click();
        const image = page.locator('#dino-album img').first();
        await image.waitFor();
        await page.waitForFunction(() => document.querySelector('#dino-album img')?.naturalWidth > 0);
        await page.locator('.dino-voice-play').click();
        await page.waitForFunction(() => window.offlineVoicePlayed === true);
        await page.locator('#dino-album-close').click();
      };
    }
    await disconnect(context);
    await page.reload();
    await verify();
    await lobby();
    await open();
    await verify();
    await finish();
    const earned = completions(await save());
    assert.equal(earned.filter(entry => entry.roundId === id).length, 1);
    await page.reload();
    await lobby();
    await open();
    assert.deepEqual(completions(await save()), earned);
    await context.close();
    await listen(port);
    console.log(`PASS ${engine} ${game} · offline reload, lobby reentry, exact saved state, one completion credit`);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(privateRequests, []);
  assert.deepEqual(preloadCredentials, []);
  const cold = await browser.newContext();
  const probe = await cold.newPage();
  const down = await probe.goto(base + 'api/game/limits');
  assert.equal(down.status(), 503);
  await disconnect(cold);
  await assert.rejects(probe.goto(base, { timeout: 5000 }));
  await cold.close();
  console.log(`PASS ${engine} · private endpoint 503, no app calls to private routes, credential-free allowlist, cold offline unavailable`);
} finally {
  await browser.close();
  await stopOrigin();
}
