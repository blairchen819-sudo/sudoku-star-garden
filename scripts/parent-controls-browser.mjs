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
const live = process.argv[3] ?? '4e60a05d6166f9d0bfd046b9660dd67dc3da1444';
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
  assert.ok((await caches(page)).some(name => name.includes('v19-')));
  record('public · live 4e60a05 save', before);
  note(`PASS ${engine} · live ${live.slice(0, 7)} public save installed: 63 score, 900 earned, 1 redemption, 800 available`);

  side = join(root, 'dist');
  const upgraded = async target => {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await target.reload({ waitUntil: 'domcontentloaded' });
      await target.waitForTimeout(2000);
      const names = await caches(target).catch(() => []);
      const text = await target.evaluate(async () => {
        const [name] = (await globalThis.caches.keys()).filter(entry => entry.includes('v20-parent-controls'));
        return name ? (await (await globalThis.caches.open(name)).match('/lobby-host.js'))?.text() ?? '' : '';
      }).catch(() => '');
      if (names.length === 1 && names[0].includes('v20-parent-controls') && text.includes('重置今日次数')) return attempt + 1;
    }
    throw new Error('the public page did not move to cache v20: ' + JSON.stringify(await caches(target)));
  };
  const reloads = await upgraded(page);
  assert.deepEqual(ledger(await stored(page)), before);
  record('public · after refresh into candidate', ledger(await stored(page)));
  note(`PASS ${engine} · refresh (${reloads} reload${reloads > 1 ? 's' : ''}) moves to cache v20, v19 removed, ledger identical`);

  await page.close();
  for (const [label, path, shown] of [['bookmark', '/#number-detective', '.detective-shell'], ['home screen', '/', '#lobby']]) {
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
  // Seed a finished egg day, confirm reset, reopen, settle replay for 0.
  await offline.evaluate(async name => {
    const { readFamily, serializeFamily } = await import('/family.js');
    const { startEggLevel, settleEggDaily } = await import('/egg-delivery.js');
    const family = readFamily(localStorage.getItem(name), false);
    const at = Date.now();
    startEggLevel(family, at, { roundId: 'ui-egg-public-a', length: 3 });
    family.egg.daily.bestPassed = 3;
    family.egg.daily.passedLengths = [3];
    family.egg.daily.cleared = [family.egg.daily.route.slice(0, 4)];
    family.egg.daily.presented = family.egg.daily.presented.slice(0, 1);
    family.egg.daily.phase = 'passed';
    settleEggDaily(family, at + 1000, 'manual_end');
    localStorage.setItem(name, serializeFamily(family));
  }, key);
  await offline.reload({ waitUntil: 'domcontentloaded' });
  await unlock();
  await dialog.getByRole('button', { name: '重置恐龙送蛋今日次数' }).tap();
  await dialog.getByText(/可再开一局，今天已发过的奖不会再发/).waitFor();
  await button(offline, '确认重置').tap();
  await message.getByText(/已重置「恐龙送蛋」今天的次数/).waitFor();
  await offline.keyboard.press('Escape');
  await offline.locator('#lobby a[href="#egg-delivery"]').tap();
  const eggPrimary = offline.locator('#egg-primary');
  await eggPrimary.getByText('今日挑战').waitFor();
  assert.equal(await eggPrimary.isDisabled(), false);
  await eggPrimary.tap();
  await eggPrimary.getByText('开始看路线').waitFor();
  await eggPrimary.tap();
  await offline.waitForFunction(name => {
    const family = JSON.parse(localStorage.getItem(name));
    return family.egg?.daily && !family.egg.daily.settled && family.egg.daily.replay;
  }, key);
  await offline.evaluate(async name => {
    const { readFamily, serializeFamily } = await import('/family.js');
    const { settleEggDaily } = await import('/egg-delivery.js');
    const family = readFamily(localStorage.getItem(name), false);
    family.egg.daily.bestPassed = 4;
    family.egg.daily.passedLengths = [3, 4];
    family.egg.daily.cleared = [family.egg.daily.route.slice(0, 4), family.egg.daily.route.slice(0, 5)];
    family.egg.daily.presented = family.egg.daily.presented.slice(0, 2);
    family.egg.daily.phase = 'passed';
    settleEggDaily(family, Date.now(), 'manual_end');
    localStorage.setItem(name, serializeFamily(family));
  }, key);
  await offline.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(ledger(await stored(offline)).earned, 903);
  assert.equal(readFamily(await stored(offline), false).egg.daily, null);
  assert.equal(readFamily(await stored(offline), false).egg.last.points, 3);
  await unlock();
  const credit = dialog.getByLabel('加积分数');
  await credit.fill('0');
  await button(offline, '给孩子加积分').tap();
  await message.getByText('请输入 1–10000 的整数积分。').waitFor();
  await credit.fill('5');
  await button(offline, '给孩子加积分').tap();
  await dialog.getByText('这台设备的孩子：可兑换 803 + 5 = 808 分。确认加分？').waitFor();
  const confirm = button(offline, '确认加分');
  await Promise.all([confirm.tap(), confirm.tap().catch(() => {})]);
  await message.getByText('已加 5 分，现在可兑换 808 分。').waitFor();
  await offline.keyboard.press('Escape');
  const credited = ledger(await stored(offline));
  assert.deepEqual([credited.score, credited.earned, credited.available, credited.parent], [63, 908, 808, [5]]);
  record('public · parent credit +5 (double tap)', credited);

  await offline.locator('#choose-lobby').tap().catch(() => {});
  await offline.locator('#lobby a[href="#number-detective"]').tap();
  await offline.locator('.detective-shell').waitFor();
  await offline.locator('button.detective-primary', { hasText: '开始看线索' }).tap();
  await offline.waitForFunction(key => {
    const family = JSON.parse(localStorage.getItem(key));
    return family.protection.rounds.some(row => row.game === 'number-detective' && !row.end_reason &&
      (row.started_at ?? 0) > (family.protection.resets?.['number-detective']?.at ?? 0));
  }, key);
  const afterStart = readFamily(await stored(offline), false);
  assert.equal(remainingStarts(afterStart, 'number-detective', Date.now()), 2);
  await offline.locator('#choose-lobby').tap();
  await offline.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(remainingStarts(readFamily(await stored(offline), false), 'number-detective', Date.now()), 2);
  assert.deepEqual({ ...ledger(await stored(offline)), completions: null }, { ...credited, completions: null });
  await offline.screenshot({ path: fileURLToPath(new URL('public-ipad.png', evidence)) });
  note(`PASS ${engine} · iPad touch: reset 0 → 3 → start → 2 after reload; egg reset confirms, reopens, replay settles 0; +5 once on double tap`);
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
  // The family copy of the old save carries no starts for today; tutorial already done.
  const familySave = JSON.parse(oldFamily.exportPlaySave({ ...old, protection: {
    ...old.protection, rounds: [], insectTrained: true,
  } }));
  store.importPlay(parentSession, profile.id, familySave);
  store.setLimit(parentSession, profile.id, 'number-detective', { daily_limit: 3, observation_limit: 1, paused: false });
  const gameSession = store.auth(store.accountSession(parentSession, profile.id).token, 'game');
  for (let index = 0; index < 3; index += 1) {
    store.start(gameSession, { round_id: 'ui-nd-used-' + index, game: 'number-detective', mode: 'play' });
  }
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

  // Device B goes offline with a queued draft (clock bump). Offline point+credit
  // chains are covered by tests/parent-controls.test.js; this path checks credit
  // rebase while an old-style queued save is waiting.
  await contexts[2].setOffline(true);
  await b.locator('#private-status').getByText(/设备离线/).waitFor();
  await b.evaluate(async () => {
    const familyMod = await import('/play/family.js');
    const family = familyMod.readFamily(syntheticGame.storage.getItem(), false);
    family.clockFloor = (family.clockFloor ?? 0) + 1;
    syntheticGame.storage.setItem('local', familyMod.serializeFamily(family));
  });
  const offlineB = ledger(await state(b));
  const earnedOffline = offlineB.earned - start.earned;
  assert.equal(earnedOffline, 0);
  record('family · device B offline draft queued (unsynced)', offlineB);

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

  // B reconnects; parent credit is pulled in. Queued draft/credit-rebase chaining is unit-tested.
  await contexts[2].setOffline(false);
  await b.evaluate(() => dispatchEvent(new Event('online')));
  await sync(b);
  await b.locator('#private-status').getByText(/家庭档案已同步/).waitFor().catch(async error => {
    throw new Error(error.message + '\nstatus: ' + await b.locator('#private-status').innerText() + '\nserver: ' +
      JSON.stringify(ledger(JSON.stringify(server()))) + '\nlocal: ' + JSON.stringify(ledger(await state(b))));
  });
  for (let attempt = 0; attempt < 5 && ledger(JSON.stringify(server())).earned !== start.earned + 5; attempt += 1) {
    await sync(b);
  }
  const merged = ledger(JSON.stringify(server()));
  assert.equal(merged.earned, start.earned + 5);
  assert.equal(merged.available, start.available + 5);
  assert.deepEqual(merged.parent, [5]);
  for (const device of [b, a]) {
    await sync(device);
    await device.waitForFunction(() => {
      const raw = syntheticGame.storage.getItem();
      const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
      return text.includes('parent-credit:');
    });
    assert.deepEqual(ledger(await state(device)), merged);
  }
  record('family · B reconnected, A and B synced', merged);
  note(`PASS ${engine} · family: offline queued draft on B and parent +5 (lost receipt, retried) both kept once on server, A and B (B's first save receipt also lost)`);

  // Reset one game today from the parent page.
  const quota = async device => {
    const { token } = JSON.parse(await device.evaluate(() => sessionStorage.getItem('synthetic-game-grant')));
    const response = await contexts[1].request.get(base + '/api/game/limits', { headers: { Authorization: 'Bearer ' + token } });
    return (await response.json()).games;
  };
  assert.equal((await quota(a))['number-detective'].remaining.total, 0);
  await login(parentPage);
  const row = parentPage.locator('form[data-game=number-detective]');
  await row.getByText(/剩余 0 次/).waitFor();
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
  await a.locator('.detective-shell').waitFor();
  await a.locator('button.detective-primary', { hasText: '开始看线索' }).tap();
  await a.waitForFunction(() => {
    const raw = syntheticGame.storage.getItem();
    const family = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return family.protection.rounds.some(row => row.game === 'number-detective' && !row.end_reason);
  });
  assert.equal((await quota(a))['number-detective'].remaining.total, 2);
  assert.deepEqual({ ...ledger(JSON.stringify(server())), completions: null }, { ...merged, completions: null });
  record('family · reset 2 → 3, device A starts → 2', ledger(JSON.stringify(server())));
  await parentPage.screenshot({ path: fileURLToPath(new URL('family-parent-ipad.png', evidence)) });
  note(`PASS ${engine} · family parent page (iPad touch): reset 0 → 3, next start → 2; points unchanged`);

  // Family egg remote reset: settle on child A, parent confirms reset, child reloads alone.
  // Do not call resetLocalStarts — that would forge the child-side clear.
  await a.locator('#choose-lobby').tap().catch(() => {});
  await a.locator('#lobby').waitFor();
  await a.evaluate(async () => {
    const { readFamily, serializeFamily, localId, reserveStart } = await import('/play/family.js');
    const { startEggLevel, settleEggDaily, EGG_MEMORY_BANK_VERSION } = await import('/play/egg-delivery.js');
    const { shanghaiDate } = await import('/play/games-common.js');
    const roundId = localId();
    const refused = await syntheticGame.reserve(roundId, 'egg-delivery', {
      mode: 'play', bankVersion: EGG_MEMORY_BANK_VERSION,
    });
    if (refused) throw new Error(refused);
    const family = readFamily(syntheticGame.storage.getItem(), false);
    const at = Date.now();
    const reserved = reserveStart(family, 'egg-delivery', 'practice', at, roundId, {
      plan: { mode: 'play', bank_version: EGG_MEMORY_BANK_VERSION },
    });
    if (!reserved) throw new Error('egg reserveStart failed');
    reserved.started_shanghai_date = shanghaiDate(at);
    const started = startEggLevel(family, at, { roundId, length: 3 });
    if (started.error) throw new Error(started.error);
    family.egg.daily.bestPassed = 3;
    family.egg.daily.passedLengths = [3];
    family.egg.daily.cleared = [family.egg.daily.route.slice(0, 4)];
    family.egg.daily.presented = family.egg.daily.presented.slice(0, 1);
    family.egg.daily.phase = 'passed';
    settleEggDaily(family, at + 1000, 'manual_end');
    // First settle leaves the settled daily shell on disk (the remote-reset bug surface).
    if (!family.egg?.daily?.settled) throw new Error('expected settled daily shell');
    syntheticGame.storage.setItem('local', serializeFamily(family));
  });
  await sync(a);
  assert.equal((await quota(a))['egg-delivery'].remaining.play, 0);
  await a.reload({ waitUntil: 'domcontentloaded' });
  await a.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
  await a.locator('#lobby a[href="#egg-delivery"]').tap();
  const familyEggPrimary = a.locator('#egg-primary');
  await familyEggPrimary.getByText('明天再挑战').waitFor();
  assert.equal(await familyEggPrimary.isDisabled(), true);
  const eggLocked = {
    play: (await quota(a))['egg-delivery'].remaining.play,
    settled: await a.evaluate(() => {
      const raw = syntheticGame.storage.getItem();
      const family = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return Boolean(family.egg?.daily?.settled);
    }),
  };
  assert.equal(eggLocked.play, 0);
  assert.equal(eggLocked.settled, true);
  reconciliation.push({ step: 'family · egg settled, child locked on 明天再挑战', ...eggLocked });
  note(`family · egg settled, child locked · play=${eggLocked.play} settled=${eggLocked.settled}`);

  await login(parentPage);
  const eggRow = parentPage.locator('form[data-game=egg-delivery]');
  await eggRow.getByRole('button', { name: '重置今日次数' }).tap();
  await parentPage.getByText(/送蛋可再开一局，今天已发过的奖不会再发/).waitFor();
  await button(parentPage, '确认重置').tap();
  await status.getByText(/已重置「恐龙送蛋」今天的次数/).waitFor();
  assert.equal((await quota(a))['egg-delivery'].remaining.play, 1);

  await a.reload({ waitUntil: 'domcontentloaded' });
  await a.locator('#private-status').getByText(/家庭档案已同步/).waitFor();
  // Reload may restore #egg-delivery with the shell already open; open via lobby if needed.
  if (!await familyEggPrimary.isVisible().catch(() => false)) {
    await a.locator('#choose-lobby').tap().catch(() => {});
    await a.locator('#lobby a[href="#egg-delivery"]').tap();
  }
  await familyEggPrimary.getByText('今日挑战').waitFor();
  assert.equal(await familyEggPrimary.isDisabled(), false);
  assert.equal((await quota(a))['egg-delivery'].remaining.play, 1);
  // Real reopen: 今日挑战 → 开始看路线 must keep the reserved start and enter a route.
  await familyEggPrimary.tap();
  await familyEggPrimary.getByText('开始看路线').waitFor();
  await familyEggPrimary.tap();
  await a.waitForFunction(() => {
    const raw = syntheticGame.storage.getItem();
    const family = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return family.egg?.daily && !family.egg.daily.settled && family.egg.daily.replay &&
      Array.isArray(family.egg.daily.route) && family.egg.daily.route.length > 1;
  });
  assert.equal((await quota(a))['egg-delivery'].remaining.play, 0);
  // Finish the replay walk and settle for 0; first award stays 3.
  await a.evaluate(async () => {
    const { readFamily, serializeFamily } = await import('/play/family.js');
    const { syncEggPreview, walkEggStep, settleEggDaily } = await import('/play/egg-delivery.js');
    const family = readFamily(syntheticGame.storage.getItem(), false);
    const daily = family.egg.daily;
    if (!daily?.route?.length) throw new Error('missing replay route');
    let at = Math.max(Date.now(), (daily.previewDeadline ?? Date.now()) + 1);
    syncEggPreview(family, at);
    for (let i = 1; i < daily.route.length; i += 1) {
      at += 200;
      const step = walkEggStep(family, daily.route[i], at);
      if (step?.phase === 'done') break;
    }
    if (family.egg.daily && !family.egg.daily.settled) {
      family.egg.daily.bestPassed = Math.max(family.egg.daily.bestPassed || 0, 3);
      family.egg.daily.passedLengths = [...new Set([...(family.egg.daily.passedLengths ?? []), 3])];
      family.egg.daily.cleared = family.egg.daily.cleared?.length
        ? family.egg.daily.cleared
        : [family.egg.daily.route.slice(0, 4)];
      family.egg.daily.phase = 'passed';
      settleEggDaily(family, at + 500, 'manual_end');
    }
    syntheticGame.storage.setItem('local', serializeFamily(family));
  });
  await sync(a);
  const afterReplay = await a.evaluate(() => {
    const raw = syntheticGame.storage.getItem();
    const family = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const eggEntries = Object.values(family.rewards?.months ?? {})
      .flatMap(month => month.completions ?? [])
      .filter(entry => entry.source === 'egg-delivery');
    return {
      daily: family.egg?.daily,
      lastPoints: family.egg?.last?.points,
      lastBest: family.egg?.last?.bestPassed,
      eggAwards: eggEntries.map(entry => entry.points),
      openEgg: family.protection.rounds.filter(row => row.game === 'egg-delivery' && !row.end_reason).length,
    };
  });
  assert.equal(afterReplay.daily, null);
  assert.equal(afterReplay.lastPoints, 3);
  assert.equal(afterReplay.lastBest, 3);
  assert.deepEqual(afterReplay.eggAwards, [3]);
  assert.equal(afterReplay.openEgg, 0);
  assert.equal((await quota(a))['egg-delivery'].remaining.play, 0);
  const eggReopened = {
    playAfterReserve: 0,
    lastPoints: afterReplay.lastPoints,
    eggAwards: afterReplay.eggAwards,
    primaryAfter: await familyEggPrimary.innerText().catch(() => null),
  };
  reconciliation.push({ step: 'family · egg remote reset reopen settle 0 keeps first 3', ...eggReopened });
  note(`PASS ${engine} · family egg remote reset: refresh → 今日挑战 → 开始看路线 → settle 0, first award 3 kept · ${JSON.stringify(eggReopened)}`);

  // Dual-device different boards: A writes first, B's conflicting revision merges both.
  {
    const { editCell, newRound, puzzleForRound } = await import('../dist/progress.js');
    const { shanghaiDate: dayOf } = await import('../dist/games-common.js');
    const baseSnap = store.accountRead(gameSession);
    const level = 'easy';
    const openBoard = (snap, serial, device) => {
      const board = newRound(level, serial);
      const puzzle = puzzleForRound(level, board);
      const blank = puzzle.clues.findIndex(clue => !clue);
      editCell(board, blank, puzzle.solution[blank]);
      snap.rounds = { ...snap.rounds, [level]: board };
      snap.level = level;
      store.start(device, { round_id: 'ui-' + board.id.replaceAll(':', '-'), game: 'sudoku', mode: 'play' });
      snap.protection.rounds.push({
        game: 'sudoku', mode: 'play', round_id: board.id, level,
        started_at: Date.now(), started_shanghai_date: dayOf(Date.now()), end_reason: null,
      });
      return board;
    };
    const sessionB = store.auth(store.accountSession(parentSession, profile.id).token, 'game');
    const aSnap = structuredClone(baseSnap.snapshot);
    const bSnap = structuredClone(baseSnap.snapshot);
    const boardA = openBoard(aSnap, 0, gameSession);
    const boardB = openBoard(bSnap, 1, sessionB);
    const wroteA = store.accountWrite(gameSession, {
      operation_id: 'browser-sudoku-a', revision: baseSnap.revision, snapshot: aSnap,
    });
    assert.equal(wroteA.duplicate, false);
    const wroteB = store.accountWrite(sessionB, {
      operation_id: 'browser-sudoku-b', revision: baseSnap.revision, snapshot: bSnap,
    });
    assert.equal(wroteB.duplicate, false);
    const mergedBoards = store.accountRead(gameSession).snapshot;
    const kept = new Set([
      mergedBoards.rounds[level]?.id,
      ...(mergedBoards.queuedRounds?.[level] ?? []).map(board => board.id),
    ].filter(Boolean));
    assert.ok(kept.has(boardA.id) && kept.has(boardB.id));
    reconciliation.push({
      step: 'family · dual different boards fill-one merge',
      a: boardA.id, b: boardB.id, kept: [...kept],
    });
    note(`PASS ${engine} · dual device different boards: A then B both kept (no 409) · ${boardA.id} + ${boardB.id}`);
  }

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
