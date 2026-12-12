// Local synthetic acceptance entry for EDU-INSECT-LIGHT-1207-01.
// Usage: node scripts/insect-light-acceptance.mjs   (Ctrl-C to stop; nothing is persisted)
// Public: candidate dist/ at /#insect-light.
// Family: in-memory synthetic server with accountSync: true and TLSv1.3.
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
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  webp: 'image/webp',
  mp3: 'audio/mpeg',
  svg: 'image/svg+xml',
  txt: 'text/plain',
  json: 'application/json',
};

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
}).listen(Number(process.env.PUBLIC_PORT ?? 0), '127.0.0.1');
await once(publicSite, 'listening');

const directory = await mkdtemp(join(tmpdir(), 'insect-light-acceptance-'));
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

console.log(`Public game:  http://127.0.0.1:${publicSite.address().port}/#insect-light
Family game:  https://127.0.0.1:${family.address().port}/  (self-signed TLS; accept in browser)
              synthetic parent ${roles[0].username} / ${roles[0].password} → 同意采集 → 进入家庭游戏 → 昆虫红绿灯
Steps:
  1. Open Public or Family -> 昆虫红绿灯 -> 今日挑战 -> complete 1 Go tap + 1 Stop hold tutorial (practice early tap retry if desired).
  2. Play Level 1 (12 insects: 9 green / 3 red, 1.8s window, 0.45s gap). Need >= 8 green hits & 0 red taps to pass.
  3. Continue Level 2 (1.6s), Level 3 (1.4s), Level 4 (1.2s), Level 5+ (1.2s longer runs). First failed level ends today's challenge and credits 1 point per passed level (no speed bonus).
  4. Open 家长观察 for the fixed 24-insect (18 green / 6 red, 1.8s) observation pool; parent portal queries mode=observation & mode=play separately.
Ctrl-C stops both servers; all data stays in memory only.`);

process.on('SIGINT', () => {
  publicSite.close();
  family.close();
  store.close();
  process.exit(0);
});
