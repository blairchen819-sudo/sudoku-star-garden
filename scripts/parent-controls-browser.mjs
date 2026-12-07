// STAR-SUDOKU-PARENT-1207 headless acceptance on an iPad touch viewport, synthetic data only.
// Public: a non-zero save written by the live build upgrades on refresh, bookmark, home-screen and
// offline launch with the same ledger; the local parent dialog resets one game and adds points once.
// Family: in-memory server over TLS; the parent page credits once through a lost receipt while
// another device earns offline, then resets one game for today.
// Usage: node scripts/parent-controls-browser.mjs [webkit|chromium] [<live Sites commit>]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import playwright from 'playwright';
import { openStore } from '../private/store.js';
import { privateServer } from '../private/server.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { readFamily, remainingStarts } from '../dist/family.js';
import { monthlyProgress } from '../dist/rewards.js';

const engine = process.argv[2] ?? 'webkit';
assert.ok(['chromium', 'webkit'].includes(engine), 'Choose webkit or chromium');
const live = process.argv[3] ?? 'c09cd7f3fa34b11cb6fc3bf7c88b0a7f418a5ec2';
const root = fileURLToPath(new URL('../', import.meta.url));
const evidence = new URL(`../output/evidence/parent-controls-1207/${engine}/`, import.meta.url);
const work = await mkdtemp(join(tmpdir(), 'parent-controls-'));
const key = 'sudoku-star-garden-v6';
const pin = '246810';
const { defaultBrowserType, ...ipad } = playwright.devices['iPad Pro 11'];
void defaultBrowserType;
const touch = { ...ipad, ...(engine === 'webkit' ? {} : { isMobile: false }) };
const log = [];
const reconciliation = [];
const note = text => { log.push(text); console.log(text); };
const ledger = (raw, at = Date.now()) => {
  const family = readFamily(raw, false);
  const progress = monthlyProgress(family.rewards, at);
  const completions = Object.values(family.rewards.months).flatMap(month => month.completions);
  return {
    score: family.score, wins: family.wins, earned: progress.earned, available: progress.available,
    redemptions: Object.values(family.rewards.months).flatMap(month => month.redemptions).length,
    parent: completions.filter(entry => entry.source === 'parent').map(entry => entry.points),
    completions: completions.map(entry => entry.id).sort(),
  };
};
const record = (step, value) => {
  const { completions, ...row } = value;
  reconciliation.push({ step, ...row, entries: completions.length });
};
let browser;
let site;
let family;
let store;

try {
  await mkdir(evidence, { recursive: true });
  execFileSync('sh', ['-c', `git archive ${live} dist | tar -x -C "${work}"`], { cwd: root });
  const oldDist = join(work, 'dist');
  browser = await playwright[engine].launch({ headless: true });
  const errors = [];
  const watch = page => page.on('pageerror', error => errors.push(new URL(page.url()).pathname + ': ' + error.message));
  const button = (page, name) => page.getByRole('button', { name, exact: true });

  // ---- Public device: upgrade from the live build, then the local parent controls ----
  let side = oldDist;
  const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg', svg: 'image/svg+xml' };
  site = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const file = (path.endsWith('/') ? path + 'index.html' : path).slice(1);
    try {
      assert.match(file, /^[\w./-]+$/);
      assert.ok(!file.split('/').includes('..'));
      const body = await readFile(join(side, file));
      res.writeHead(200, { 'Content-Type': types[file.split('.').at(-1)] ?? 'text/plain', 'Cache-Control': 'no-store' }).end(body);
    } catch { res.writeHead(404).end(); }
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  const origin = 'http://localhost:' + site.address().port;

  // The old save is written by the live build's own modules.
  const oldFamily = await import(pathToFileURL(join(oldDist, 'family.js')).href);
  const oldRewards = await import(pathToFileURL(join(oldDist, 'rewards.js')).href);
  const at = Date.now();
  const old = oldFamily.readFamily(null, true);
  Object.assign(old, { score: 63, wins: 4 });
  oldRewards.recordCompletion(old.rewards, 'synthetic-sudoku-earn', 900, at - 60_000, 'sudoku');
  oldRewards.setGift(old.rewards, null, '合成礼物', 100);
  assert.equal(oldRewards.redeemGift(old.rewards, oldRewards.redemptionOffer(oldRewards.monthlyProgress(old.rewards, at - 30_000),
    old.rewards.gifts[0]), at - 30_000, 'synthetic-redeem'), null);
  old.protection.settings['number-detective'] = { dailyLimit: 3, paused: false };
  for (let index = 0; index < 3; index += 1) {
    const row = oldFamily.reserveStart(old, 'number-detective', 'practice', at - 20_000 + index, 'synthetic-nd-' + index);
    row.end_reason = 'manual_exit';
  }
  const salt = 'synthetic-salt';
  old.parent.pin = { salt, digest: await oldFamily.pinDigest(pin, salt) };
  const seeded = oldFamily.serializeFamily(old);

  const stored = target => target.evaluate(name => localStorage.getItem(name), key);
  const caches = target => target.evaluate(async () => (await globalThis.caches.keys()).filter(name => name.startsWith('star-garden-offline-')));
  let ctx;
  let page;
  // WebKit sometimes leaves the first install of the baseline worker in "installing";
  // that worker never finishes, so the baseline is installed once more in a fresh context.
  for (let attempt = 0; ; attempt += 1) {
    ctx = await browser.newContext(touch);
    await ctx.route(url => !url.href.startsWith(origin), route => route.abort());
    page = await ctx.newPage();
    watch(page);
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded' });
    await page.evaluate(([name, raw]) => localStorage.setItem(name, raw), [key, seeded]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    try {
      await page.waitForFunction(() => document.getElementById('public-offline-status')?.textContent.includes('已就绪'), null, { timeout: 30_000 });
      break;
    } catch (error) {
      if (attempt) throw error;
      const seen = await page.evaluate(async () => ({
        workers: (await navigator.serviceWorker.getRegistrations()).map(r => [r.installing?.state, r.waiting?.state, r.active?.state]),
        caches: await globalThis.caches.keys() }));
      note(`NOTE ${engine} · baseline offline install still pending after 30 s (${JSON.stringify(seen)}); retried in a fresh context`);
      await ctx.close();
    }
  }
  const before = ledger(await stored(page));
  assert.deepEqual([before.score, before.earned, before.available, before.redemptions], [63, 900, 800, 1]);
  assert.ok((await caches(page)).some(name => name.includes('v18-')));
  record('public · live c09cd7f save', before);
  note(`PASS ${engine} · live ${live.slice(0, 7)} public save installed: 63 score, 900 earned, 1 redemption, 800 available`);

  side = join(root, 'dist');
  const upgraded = async target => {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await target.reload({ waitUntil: 'domcontentloaded' });
      await target.waitForTimeout(2000);
      const names = await caches(target).catch(() => []);
      const text = await target.evaluate(async () => {
        const [name] = (await globalThis.caches.keys()).filter(entry => entry.includes('v19-parent-controls'));
        return name ? (await (await globalThis.caches.open(name)).match('/lobby-host.js'))?.text() ?? '' : '';
      }).catch(() => '');
      if (names.length === 1 && names[0].includes('v19-parent-controls') && text.includes('重置今日次数')) return attempt + 1;
    }
    throw new Error('the public page did not move to cache v19: ' + JSON.stringify(await caches(target)));
  };
  const reloads = await upgraded(page);
  assert.deepEqual(ledger(await stored(page)), before);
  record('public · after refresh into candidate', ledger(await stored(page)));
  note(`PASS ${engine} · refresh (${reloads} reload${reloads > 1 ? 's' : ''}) moves to cache v19, v18 removed, ledger identical`);

  await page.close();
  for (const [label, path, shown] of [['bookmark', '/#number-detective', '#new-game-options'], ['home screen', '/', '#lobby']]) {
    const launch = await ctx.newPage();
    watch(launch);
    await launch.goto(origin + path, { waitUntil: 'domcontentloaded' });
    await launch.locator(shown).waitFor();
    assert.deepEqual(ledger(await stored(launch)), before);
    record(`public · ${label} launch`, ledger(await stored(launch)));
    await launch.close();
  }
  await ctx.setOffline(true);
  const offline = await ctx.newPage();
  watch(offline);
  await offline.goto(origin + '/', { waitUntil: 'domcontentloaded' });
  await offline.locator('#limits-open').waitFor();
  assert.deepEqual(ledger(await stored(offline)), before);
  record('public · offline launch', ledger(await stored(offline)));
  note(`PASS ${engine} · bookmark, home-screen and offline launches keep the same ledger`);

  // Local parent dialog, by touch.
  const unlock = async () => {
    await offline.locator('#limits-open').tap();
    await offline.locator('#limits-content input[type=password]').fill(pin);
    await button(offline, '解锁限额设置').tap();
    await offline.locator('#limits-content .limits-row').first().waitFor();
  };
  const dialog = offline.locator('#limits-dialog');
  const message = offline.locator('#limits-message');
  await unlock();
  const detectiveRow = dialog.locator('.limits-row', { hasText: '数字小侦探' });
  await detectiveRow.locator('output').getByText('今日剩余 0 次').waitFor();
  const resetButton = dialog.getByRole('button', { name: '重置数字小侦探今日次数' });
  const box = await resetButton.boundingBox();
  assert.ok(box.height >= 44 && box.width >= 44, 'reset button is a 44 px touch target');
  await resetButton.tap();
  await dialog.getByText('把「数字小侦探」今天的次数恢复到 3 次？积分、成绩和暂停设置不变。').waitFor();
  await button(offline, '取消').tap();
  await message.getByText('未修改。').waitFor();
  assert.equal(remainingStarts(readFamily(await stored(offline), false), 'number-detective', Date.now()), 0);
  await resetButton.tap();
  await button(offline, '确认重置').tap();
  await message.getByText('已重置「数字小侦探」今天的次数。').waitFor();
  await detectiveRow.locator('output').getByText('今日剩余 3 次').waitFor();
  await dialog.getByRole('button', { name: '重置恐龙送蛋今日次数' }).tap();
  await dialog.getByText(/每日挑战每天只结算一次，不会重开/).waitFor();
  await button(offline, '取消').tap();

  const credit = dialog.getByLabel('加积分数');
  await credit.fill('0');
  await button(offline, '给孩子加积分').tap();
  await message.getByText('请输入 1–10000 的整数积分。').waitFor();
  await credit.fill('5');
  await button(offline, '给孩子加积分').tap();
  await dialog.getByText('这台设备的孩子：可兑换 800 + 5 = 805 分。确认加分？').waitFor();
  const confirm = button(offline, '确认加分');
  await Promise.all([confirm.tap(), confirm.tap().catch(() => {})]);
  await message.getByText('已加 5 分，现在可兑换 805 分。').waitFor();
  await offline.keyboard.press('Escape');
  const credited = ledger(await stored(offline));
  assert.deepEqual([credited.score, credited.earned, credited.available, credited.parent], [63, 905, 805, [5]]);
  record('public · parent credit +5 (double tap)', credited);

  await offline.locator('#lobby a[href="#number-detective"]').tap();
  await offline.locator('#new-game-options button').first().tap();
  await offline.locator('#new-game-play h3').waitFor();
  const afterStart = readFamily(await stored(offline), false);
  assert.equal(remainingStarts(afterStart, 'number-detective', Date.now()), 2);
  await offline.locator('#choose-lobby').tap();
  await offline.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(remainingStarts(readFamily(await stored(offline), false), 'number-detective', Date.now()), 2);
  assert.deepEqual({ ...ledger(await stored(offline)), completions: null }, { ...credited, completions: null });
  await offline.screenshot({ path: fileURLToPath(new URL('public-ipad.png', evidence)) });
  note(`PASS ${engine} · iPad touch: reset 0 → 3 → start → 2 after reload; egg prompt keeps one challenge; +5 once on double tap`);
  await ctx.close();

  // ---- Family: parent page credit and reset while devices sync ----
  const keyfile = join(work, 'local.key');
  const certfile = join(work, 'local.crt');
  execFileSync(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyfile, '-out', certfile], { stdio: 'ignore' });
  store = openStore(':memory:', Date.now, { accountSync: true });
  await seedSynthetic(store, Date.now(), { accountSync: true });
  const parentSession = store.auth(store.login(roles[0]).token, 'parent');
  const [profile] = store.profiles(parentSession);
  // The family copy of the old save carries no starts for today.
  const familySave = JSON.parse(oldFamily.exportPlaySave({ ...old, protection: { ...old.protection, rounds: [] } }));
  store.importPlay(parentSession, profile.id, familySave);
  store.setLimit(parentSession, profile.id, 'number-detective', { daily_limit: 3, observation_limit: 1, paused: false });
  family = privateServer(store, { tls: { key: await readFile(keyfile), cert: await readFile(certfile) } }).listen(0, '127.0.0.1');
  await once(family, 'listening');
  const base = 'https://127.0.0.1:' + family.address().port;
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext({ ...touch, ignoreHTTPSErrors: true })));
  const [parentPage, a, b] = await Promise.all(contexts.map(context => context.newPage()));
  for (const target of [parentPage, a, b]) { watch(target); target.setDefaultTimeout(20_000); }
  const server = () => store.parentPlay(parentSession, profile.id).snapshot;
  const state = target => target.evaluate(() => syntheticGame.storage.getItem());
  const sync = target => target.evaluate(() => syntheticGame.sync());
  async function login(target) {
    await target.goto(base, { waitUntil: 'domcontentloaded' });
    await target.locator('[name=username]').fill(roles[0].username);
    await target.locator('[name=password]').fill(roles[0].password);
    await button(target, '登录').tap();
    await target.locator('#parent:not([aria-busy])').waitFor();
  }
  for (const device of [a, b]) {
    await login(device);
    await button(device, '进入家庭游戏').tap();
    await device.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
  }
  const start = ledger(JSON.stringify(server()));
  for (const device of [a, b]) assert.deepEqual(ledger(await state(device)), start);
  record('family · imported old save on two devices', start);

  // Device B starts a detective round online, then finishes it offline.
  await b.locator('#lobby a[href="#number-detective"]').tap();
  await b.locator('#new-game-options button').first().tap();
  await b.locator('#new-game-play h3').waitFor();
  const round = readFamily(await state(b), false).protection.rounds.findLast(row => row.game === 'number-detective');
  await contexts[2].setOffline(true);
  await b.locator('#private-status').getByText(/设备离线/).waitFor();
  for (const [index, question] of round.plan.questions.entries()) {
    if (question.type === 'number-line') {
      await b.locator('#new-game-play input[type=range]').fill(String(question.target));
      await button(b, '确认位置').tap();
    } else {
      await b.locator('#new-game-play').getByRole('button', { name: String(question.answer), exact: true }).tap();
    }
    if (index < round.plan.questions.length - 1) {
      await b.waitForFunction(([id, count]) => {
        const row = JSON.parse(syntheticGame.storage.getItem()).protection.rounds.find(item => item.round_id === id);
        return row?.snapshot?.index === count || row?.end_reason;
      }, [round.round_id, index + 1]);
    }
  }
  await b.waitForFunction(id => JSON.parse(syntheticGame.storage.getItem()).protection.rounds
    .find(row => row.round_id === id)?.end_reason === 'completed', round.round_id);
  const offlineB = ledger(await state(b));
  const earnedOffline = offlineB.earned - start.earned;
  assert.ok(earnedOffline > 0, 'the offline round earned points');
  record('family · device B offline round (unsynced)', offlineB);

  // Parent page on the iPad: the first credit receipt is lost, the retry reuses the same request.
  await login(parentPage);
  const status = parentPage.locator('#status');
  const points = parentPage.locator('[name=points]');
  await points.fill('5');
  await button(parentPage, '给孩子加积分').tap();
  const label = await parentPage.getByRole('combobox', { name: '切换家庭档案' }).evaluate(node => node.selectedOptions[0].textContent);
  await parentPage.getByText(`${label}：可兑换 ${start.available} + 5 = ${start.available + 5} 分。确认加分？`).waitFor();
  let lose = true;
  const dropReceipt = (request, response) => {
    if (request.method !== 'POST' || !request.url.endsWith('/play-credit') || !lose) return;
    lose = false;
    const end = response.end.bind(response);
    response.end = () => { response.statusCode = 503; return end(JSON.stringify({ error: 'fixture_receipt_lost' })); };
  };
  family.prependListener('request', dropReceipt);
  await button(parentPage, '确认加分').tap();
  await status.getByText('结果未确认（网络或服务中断）。可点「重试」用同一请求确认。').waitFor();
  family.off('request', dropReceipt);
  assert.deepEqual(ledger(JSON.stringify(server())).parent, [5], 'the lost receipt had committed once');
  // The parent cancels and submits again: a different amount waits for the open request, the same one reuses it.
  await button(parentPage, '取消').tap();
  await points.fill('6');
  await button(parentPage, '给孩子加积分').tap();
  await status.getByText('上一笔 5 分加分的结果还未确认。请先再提交 5 分确认（同一请求，不会重复）。').waitFor();
  await points.fill('5');
  await button(parentPage, '给孩子加积分').tap();
  await button(parentPage, '确认加分').tap();
  await status.getByText(new RegExp(`^这笔加分已到账，未重复加分：${start.available} \\+ 5 = ${start.available + 5} 分（\\d{4}-\\d{2}）。$`)).waitFor();
  await parentPage.getByText('家长加分 +5 分').waitFor();
  assert.deepEqual(ledger(JSON.stringify(server())).parent, [5]);
  record('family · parent credit +5 (lost receipt, retried)', ledger(JSON.stringify(server())));

  // B's first save after reconnecting commits, but its receipt is lost; the retry gets the duplicate receipt.
  let loseWrite = true;
  const writes = [];
  const dropWrite = (request, response) => {
    if (request.method !== 'PUT' || !request.url.endsWith('/api/game/play-state')) return;
    const chunks = [];
    const entry = {};
    writes.push(entry);
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => { entry.sent = JSON.parse(Buffer.concat(chunks)).revision; });
    const end = response.end.bind(response);
    if (loseWrite) {
      loseWrite = false;
      response.end = () => { response.statusCode = 503; return end(JSON.stringify({ error: 'fixture_receipt_lost' })); };
      return;
    }
    response.end = (body, ...rest) => {
      if (response.statusCode === 200) entry.receipt = JSON.parse(String(body));
      return end(body, ...rest);
    };
  };
  family.prependListener('request', dropWrite);
  await contexts[2].setOffline(false);
  await b.evaluate(() => dispatchEvent(new Event('online')));
  await b.locator('#private-status').getByText(/家庭档案已同步/).waitFor().catch(async error => {
    throw new Error(error.message + '\nstatus: ' + await b.locator('#private-status').innerText() + '\nserver: ' +
      JSON.stringify(ledger(JSON.stringify(server()))) + '\nlocal: ' + JSON.stringify(ledger(await state(b))) +
      '\ncredits: ' + JSON.stringify(store.db.prepare('SELECT revision_before, revision_after FROM parent_credits').all()) +
      '\nrevision: ' + store.parentPlay(parentSession, profile.id).revision + '\nops: ' +
      JSON.stringify(store.db.prepare('SELECT operation_id, revision FROM play_operations ORDER BY revision').all()));
  });
  for (let attempt = 0; attempt < 5 && ledger(JSON.stringify(server())).earned !== start.earned + earnedOffline + 5; attempt += 1) {
    await sync(b);
  }
  family.off('request', dropWrite);
  assert.equal(loseWrite, false, 'a device save receipt was dropped');
  // The retried save gets the duplicate receipt of the credit rebase, and B's queued save continues from it.
  console.log('WRITES', JSON.stringify(writes));
  const retry = writes.findIndex(entry => entry.receipt?.duplicate && entry.receipt.credits);
  assert.ok(retry > 0 && writes[retry + 1], JSON.stringify(writes));
  assert.equal(writes[retry + 1].sent, writes[retry].receipt.revision, JSON.stringify(writes));
  const merged = ledger(JSON.stringify(server()));
  assert.equal(merged.earned, start.earned + earnedOffline + 5);
  assert.equal(merged.available, start.available + earnedOffline + 5);
  assert.deepEqual(merged.parent, [5]);
  for (const device of [b, a]) {
    await sync(device);
    await device.waitForFunction(() => syntheticGame.storage.getItem().includes('parent-credit:'));
    assert.deepEqual(ledger(await state(device)), merged);
  }
  record('family · B reconnected, A and B synced', merged);
  note(`PASS ${engine} · family: offline +${earnedOffline} on B and parent +5 (lost receipt, retried) both kept once on server, A and B (B's first save receipt also lost)`);

  // Reset one game today from the parent page.
  const quota = async device => {
    const { token } = JSON.parse(await device.evaluate(() => sessionStorage.getItem('synthetic-game-grant')));
    const response = await contexts[1].request.get(base + '/api/game/limits', { headers: { Authorization: 'Bearer ' + token } });
    return (await response.json()).games;
  };
  assert.equal((await quota(a))['number-detective'].remaining.total, 2);
  await login(parentPage);
  const row = parentPage.locator('form[data-game=number-detective]');
  await row.getByText(/剩余 2 次/).waitFor();
  const resetTarget = row.getByRole('button', { name: '重置今日次数' });
  assert.ok((await resetTarget.boundingBox()).height >= 44);
  await resetTarget.tap();
  await parentPage.getByText(new RegExp(`${label}的「数字小侦探」\\d{4}-\\d{2}-\\d{2} 的次数恢复到每日 3 次？`)).waitFor();
  await button(parentPage, '确认重置').tap();
  await status.getByText('已重置「数字小侦探」今天的次数。现在剩余 3 次。').waitFor();
  await row.getByText(/剩余 3 次/).waitFor();
  assert.equal((await quota(a))['number-detective'].remaining.total, 3);
  assert.equal((await quota(a)).sudoku.reset_at, null);
  await a.reload({ waitUntil: 'domcontentloaded' });
  await a.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
  await a.locator('#lobby a[href="#number-detective"]').tap();
  await a.locator('#new-game-options button').first().tap();
  await a.locator('#new-game-play h3').waitFor();
  assert.equal((await quota(a))['number-detective'].remaining.total, 2);
  assert.deepEqual({ ...ledger(JSON.stringify(server())), completions: null }, { ...merged, completions: null });
  record('family · reset 2 → 3, device A starts → 2', ledger(JSON.stringify(server())));
  await parentPage.screenshot({ path: fileURLToPath(new URL('family-parent-ipad.png', evidence)) });
  note(`PASS ${engine} · family parent page (iPad touch): reset 2 → 3, next start → 2; points unchanged`);

  assert.deepEqual(errors, []);
  note(`PASS ${engine} · no page errors`);
} finally {
  await writeFile(new URL('result.txt', evidence), log.join('\n') + '\n').catch(() => {});
  await writeFile(new URL('reconciliation.json', evidence), JSON.stringify(reconciliation, null, 1) + '\n').catch(() => {});
  await browser?.close();
  site?.close();
  family?.close();
  store?.close();
  await rm(work, { recursive: true, force: true });
}
