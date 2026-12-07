// Local synthetic acceptance entry for W2-261207-53DBF7A0 (Number Detective trays).
// Usage: node scripts/number-detective-acceptance.mjs   (Ctrl-C to stop; nothing is persisted)
// Public: the candidate dist/ at /#number-detective. PUBLIC_HOST=<LAN IPv4> also serves it to an iPad
// on the same Wi-Fi (plain HTTP: play works, the public parent PIN needs HTTPS or loopback).
// Family: in-memory synthetic server with accountSync and TLS, loopback only.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../private/store.js';
import { privateServer } from '../private/server.js';
import { roles, seedSynthetic } from '../private/seed.js';

const dist = new URL('../dist/', import.meta.url);
const types = {
  html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg',
  svg: 'image/svg+xml', txt: 'text/plain', json: 'application/json',
};
const publicHost = process.env.PUBLIC_HOST ?? '127.0.0.1';

const publicSite = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1) || 'index.html';
  if (path.split('/').includes('..')) return res.writeHead(404).end();
  try {
    const body = await readFile(new URL(path.endsWith('/') ? path + 'index.html' : path, dist));
    res.writeHead(200, {
      'Content-Type': types[path.split('.').at(-1)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    }).end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(Number(process.env.PUBLIC_PORT ?? 0), publicHost);
await once(publicSite, 'listening');

const directory = await mkdtemp(join(tmpdir(), 'number-detective-acceptance-'));
const keyfile = join(directory, 'local.key');
const certfile = join(directory, 'local.crt');
execFileSync(process.env.OPENSSL_BIN ?? 'openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
  '-keyout', keyfile, '-out', certfile,
], { stdio: 'ignore' });
const store = openStore(':memory:', Date.now, { accountSync: true });
await seedSynthetic(store, Date.now(), { accountSync: true });
const family = privateServer(store, { tls: { key: await readFile(keyfile), cert: await readFile(certfile) } })
  .listen(Number(process.env.FAMILY_PORT ?? 0), '127.0.0.1');
await once(family, 'listening');
await rm(directory, { recursive: true });

console.log(`Public game:  http://${publicHost}:${publicSite.address().port}/#number-detective
Family game:  https://127.0.0.1:${family.address().port}/  (self-signed TLS; accept in browser)
              synthetic parent ${roles[0].username} / ${roles[0].password} → 同意采集 → 进入家庭游戏 → 数字小侦探
Steps:
  1. 开始看线索: both trays open together for the level's time (6 s at level 1 down to 2.3 s at level 10) with 还可看 X 秒.
  2. Trays cover together. Tap the tray with more shapes: +1. A wrong pick shows both trays and retries the level with a new pair.
  3. After a right pick: 挑战加分 (pick both exact counts on the 1–20 pad, both right +1) or 跳过加分.
  4. Ten levels make a round (20 points max). Normal play opens at most 3 rounds per Beijing day; retries, refresh and resume
     do not open another. The 4th round is refused. 家长观察 keeps the previous question rounds at 0 points.
Ctrl-C stops both servers; all data stays in memory only.`);

process.on('SIGINT', () => {
  publicSite.close();
  family.close();
  store.close();
  process.exit(0);
});
