import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { webkit } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await webkit.launch({ headless: true });
const host = 'https://games-fixture.test/';
const shell = '<!doctype html><html lang="zh-CN"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"><main id="game"></main></html>';
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (!route.request().url().startsWith(host)) return route.abort();
    if (!path) return route.fulfill({ contentType: 'text/html', body: shell });
    if (!/^(?:library\/)?[a-z-]+\.(?:js|css)$/.test(path)) return route.abort();
    const body = await readFile(new URL('../dist/' + path, import.meta.url));
    return route.fulfill({ contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript', body });
  });
  await page.clock.install();
  async function mount(game, args) {
    await page.goto(host);
    return page.evaluate(async ({ game, args }) => {
      const root = document.querySelector('#game');
      window.events = [];
      window.results = [];
      window.starts = 0;
      const options = {
        roundId: 'headless-synthetic',
        onEvent: value => window.events.push(value),
        onFinish: value => window.results.push(value),
      };
      if (game === 'egg') {
        const { planEgg } = await import('/egg-delivery.js');
        const { mountEggDelivery } = await import('/egg-delivery-view.js');
        const plan = planEgg(args);
        mountEggDelivery(root, plan, options);
        return plan;
      }
      if (game === 'insect') {
        const { planInsect } = await import('/insect-light.js');
        const { mountInsectLight } = await import('/insect-light-view.js');
        const plan = planInsect(args);
        mountInsectLight(root, () => {
          window.starts++;
          return { plan, roundId: options.roundId };
        }, options);
        return plan;
      }
      const { planDetective } = await import('/number-detective.js');
      const { mountNumberDetective } = await import('/number-detective-view.js');
      const plan = planDetective(args);
      mountNumberDetective(root, plan, options);
      return plan;
    }, { game, args });
  }
  const named = name => page.getByRole('button', { name, exact: true });
  const events = () => page.evaluate(() => window.events);
  const results = () => page.evaluate(() => window.results);
  const moves = { up: '↑ 向上', down: '↓ 向下', left: '← 向左', right: '→ 向右' };
  for (const difficulty of ['low', 'high']) {
    const firstDate = '2026-12-05';
    const first = await mount('egg', { mode: 'observation', difficulty, date: firstDate });
    await named(moves[first.route.steps[0] === 'left' ? 'right' : 'left']).tap();
    for (const step of first.route.steps) await named(moves[step]).tap();
    assert.equal((await results())[0].order_errors, 1);
    assert.equal((await results())[0].points, 0);

    const second = await mount('egg', { mode: 'observation', difficulty, date: '2026-12-06', seen: [{
      item_id: first.route.id, condition: first.condition, started_shanghai_date: firstDate,
    }] });
    assert.equal(second.pair_id, first.pair_id);
    assert.equal(second.presentation_order, 2);
    assert.ok(await page.getByText('路线卡：', { exact: false }).isVisible());
    assert.ok(await named(moves[second.route.steps[0]]).isDisabled());
    await page.clock.runFor(6000);
    assert.ok(await page.getByText('路线卡已收起。').isVisible());
    for (const step of second.route.steps) await named(moves[step]).tap();
    assert.equal((await results())[0].correct_steps, second.route.length);
    assert.equal((await results())[0].include_in_game_stats, false);
    assert.ok((await events()).some(event => event.event_type === 'preview_hidden'));

    const insect = await mount('insect', { mode: 'observation', difficulty });
    assert.equal(await page.evaluate(() => window.starts), 0);
    await named('点昆虫').tap();
    await named('点昆虫').tap();
    assert.match(await page.getByRole('status').innerText(), /要等一等/);
    await named('我会等一等').tap();
    assert.deepEqual(await events(), []);
    await named('开始正式一局').tap();
    for (const [index, goal] of insect.sequence.goals.entries()) {
      assert.equal(await page.locator('.edu-insect-signal').innerText(), goal === 'go' ? '▶ 可以点' : '■ 不可以点');
      if (goal === 'stop') await named('点昆虫').tap();
      await page.clock.runFor(insect.window_ms);
      if (index + 1 < insect.trials) await page.clock.runFor(insect.gap_ms);
    }
    const [insectResult] = await results();
    assert.equal(insectResult.omissions, insect.go);
    assert.equal(insectResult.commissions, insect.trials - insect.go);
    assert.equal(insectResult.points, 0);
  }
  await mount('insect', { mode: 'practice' });
  await named('点昆虫').tap();
  await named('我会等一等').tap();
  await named('开始正式一局').tap();
  await named('结束本局').tap();
  assert.equal((await results())[0].unpresented_trials, 9);
  assert.equal((await events()).find(event => event.event_type === 'trial_result').effective_opportunity, false);

  for (const difficulty of ['low', 'high']) {
    let seen = [];
    for (const endpoint of [0, difficulty === 'low' ? 10 : 20]) {
      const plan = await mount('detective', { mode: 'observation', difficulty, seen });
      await named(String(plan.questions[0].answer)).tap();
      await named(String(plan.questions[1].answer)).press('Enter');
      const axis = page.getByRole('slider', { name: '数轴位置' });
      if (endpoint === 0) {
        const rect = await axis.boundingBox();
        await page.touchscreen.tap(rect.x + 1, rect.y + rect.height / 2);
        await named('确认位置').tap();
      } else {
        for (let unit = 0; unit < endpoint; unit++) await axis.press('ArrowRight');
        await axis.press('Enter');
      }
      const value = (await events()).find(event => event.question_type === 'number-line' && event.event_type === 'answer');
      assert.deepEqual([value.target, value.actual, value.absolute_error], [endpoint, endpoint, 0]);
      assert.equal((await results())[0].award_eligible, false);
      seen = [...seen, ...plan.questions.map(item => ({ item_id: item.id }))];
    }
  }
  await mount('detective', { mode: 'practice', difficulty: 'high' });
  await named('提示').tap();
  await named('结束本局').tap();
  assert.ok((await events()).some(event => event.event_type === 'hint'));
  assert.ok((await events()).some(event => event.event_type === 'item_interrupted'));
  assert.deepEqual(errors, []);
  console.log('PASS headless WebKit · matched egg routes · insect teaching, errors and interruption · detective touch/keyboard endpoints');
} finally {
  await browser.close();
}
