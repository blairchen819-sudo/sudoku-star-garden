// Local synthetic trial entry for STAR-SUDOKU-PARENT-1207 (parent credit + per-game reset).
// Usage: node scripts/parent-controls-acceptance.mjs   (Ctrl-C to stop; nothing is persisted)
// Public: candidate dist/ at /, with a "load synthetic save" page at /synthetic-save.html.
// Family: in-memory synthetic server with accountSync: true and TLSv1.3; profile 1 holds an old
// save (63 score, 900 earned, 1 redemption = 800 available) and 3 of 3 detective starts used today.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../private/store.js';
import { privateServer } from '../private/server.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { exportPlaySave, pinDigest, readFamily, reserveStart, serializeFamily } from '../dist/family.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift } from '../dist/rewards.js';

const dist = new URL('../dist/', import.meta.url);
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg',
  svg: 'image/svg+xml', txt: 'text/plain', json: 'application/json' };
const pin = '246810';

async function syntheticSave(at, { starts = true } = {}) {
  const save = readFamily(null, true);
  Object.assign(save, { score: 63, wins: 4 });
  recordCompletion(save.rewards, 'synthetic-sudoku-earn', 900, at - 60_000, 'sudoku');
  setGift(save.rewards, null, '合成礼物', 100);
  redeemGift(save.rewards, redemptionOffer(monthlyProgress(save.rewards, at - 30_000), save.rewards.gifts[0]), at - 30_000, 'synthetic-redeem');
  save.protection.settings['number-detective'] = { dailyLimit: 3, paused: false };
  if (starts) {
    for (let index = 0; index < 3; index += 1) {
      reserveStart(save, 'number-detective', 'practice', at - 20_000 + index, 'synthetic-nd-' + index).end_reason = 'manual_exit';
    }
  }
  save.parent.pin = { salt: 'synthetic-salt', digest: await pinDigest(pin, 'synthetic-salt') };
  return save;
}

// A same-origin page that writes the synthetic save, then opens the game. CSP-free on purpose: local only.
const loader = save => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>合成存档</title>
<p>写入合成存档（63 分、本月 900 分、已兑换 1 次 = 可兑换 800 分、数字小侦探今天 3/3 已用、家长 PIN ${pin}）。</p>
<button id="go" style="min-height:44px">写入并打开游戏</button>
<script>document.getElementById('go').onclick = () => {
  localStorage.setItem('sudoku-star-garden-v6', ${JSON.stringify(save)});
  location.assign('/');
};</script>`;

const publicSite = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1) || 'index.html';
  if (path.split('/').includes('..')) return res.writeHead(404).end();
  if (path === 'synthetic-save.html') {
    const raw = serializeFamily(await syntheticSave(Date.now()));
    return res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(loader(raw));
  }
  try {
    const body = await readFile(new URL(path.endsWith('/') ? path + 'index.html' : path, dist));
    res.writeHead(200, { 'Content-Type': types[path.split('.').at(-1)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
      .end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(Number(process.env.PUBLIC_PORT ?? 0), '127.0.0.1');
await once(publicSite, 'listening');

const directory = await mkdtemp(join(tmpdir(), 'parent-controls-acceptance-'));
const keyfile = join(directory, 'local.key');
const certfile = join(directory, 'local.crt');
execFileSync(process.env.OPENSSL_BIN ?? 'openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
  '-keyout', keyfile, '-out', certfile,
], { stdio: 'ignore' });
const store = openStore(':memory:', Date.now, { accountSync: true });
await seedSynthetic(store, Date.now(), { accountSync: true });
const parent = store.auth(store.login(roles[0]).token, 'parent');
const [profile] = store.profiles(parent);
const old = await syntheticSave(Date.now(), { starts: false });
store.importPlay(parent, profile.id, JSON.parse(exportPlaySave(old)));
store.setLimit(parent, profile.id, 'number-detective', { daily_limit: 3, observation_limit: 1, paused: false });
const device = store.auth(store.accountSession(parent, profile.id).token, 'game');
for (let index = 0; index < 3; index += 1) {
  store.start(device, { round_id: 'ui-synthetic-trial-' + index, game: 'number-detective', mode: 'play' });
}
const family = privateServer(store, { tls: { key: await readFile(keyfile), cert: await readFile(certfile) } })
  .listen(Number(process.env.FAMILY_PORT ?? 0), '127.0.0.1');
await once(family, 'listening');
await rm(directory, { recursive: true });

const publicBase = `http://127.0.0.1:${publicSite.address().port}`;
const familyBase = `https://127.0.0.1:${family.address().port}`;
console.log(`Public game:   ${publicBase}/synthetic-save.html  → 写入并打开游戏
               每日限额 → PIN ${pin} → 数字小侦探「重置今日次数」(0 → 3) · 家长加分 5 → 确认（800 + 5 = 805）
Family parent: ${familyBase}/  (self-signed TLS; accept in browser)
               synthetic parent ${roles[0].username} / ${roles[0].password}
               家长加分：5 → 给孩子加积分 → 确认加分（800 + 5 = 805）；重复点击或重试不会重复到账
               数字小侦探：剩余 0 次 → 重置今日次数 → 确认重置 → 剩余 3 次 → 进入家庭游戏开一局 → 剩余 2 次
Family game:   ${familyBase}/ → 进入家庭游戏（第二台设备用另一个浏览器窗口同样登录）
Ctrl-C stops both servers; all data stays in memory only.`);

process.on('SIGINT', () => {
  publicSite.close();
  family.close();
  store.close();
  process.exit(0);
});
