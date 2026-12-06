// Local synthetic acceptance entry for the fixed 5-point Dino round.
// Usage: node scripts/dino-fixed-score-acceptance.mjs   (Ctrl-C to stop; nothing is kept)
// Public: the candidate dist/ as a static site. Family: an in-memory synthetic
// account server whose save writes go through private/play-state.js.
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
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg', json: 'application/json', txt: 'text/plain' };
const publicSite = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1) || 'index.html';
  if (path.split('/').includes('..')) return res.writeHead(404).end();
  try {
    const body = await readFile(new URL(path.endsWith('/') ? path + 'index.html' : path, dist));
    res.writeHead(200, { 'Content-Type': types[path.split('.').at(-1)] ?? 'text/html', 'Cache-Control': 'no-store' }).end(body);
  } catch { res.writeHead(404).end(); }
}).listen(Number(process.env.PUBLIC_PORT ?? 0), '127.0.0.1');
await once(publicSite, 'listening');

const directory = await mkdtemp(join(tmpdir(), 'dino-fixed-score-acceptance-'));
const keyfile = join(directory, 'local.key');
const certfile = join(directory, 'local.crt');
execFileSync(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyfile, '-out', certfile], { stdio: 'ignore' });
const store = openStore(':memory:', Date.now, { accountSync: true });
await seedSynthetic(store, Date.now(), { accountSync: true });
const family = privateServer(store, { tls: { key: await readFile(keyfile), cert: await readFile(certfile) } })
  .listen(Number(process.env.FAMILY_PORT ?? 0), '127.0.0.1');
await once(family, 'listening');
await rm(directory, { recursive: true });

console.log(`Public game:  http://127.0.0.1:${publicSite.address().port}/#dino
Family game:  https://127.0.0.1:${family.address().port}/  (self-signed certificate; accept it in the browser)
              synthetic parent ${roles[0].username} / ${roles[0].password} → 进入家庭游戏 → 恐龙凑十
Steps: play 入门 or 进阶 to the end, fast or slow. The balance does not change through question 9;
the second distinct combination of question 10 adds exactly 5 points and one card and uses one of today's 3 rounds.
Let a question run past 20 seconds: the round ends with 0 points, no card, and the start is available again at once.
Reloading after a finished round adds nothing. Ctrl-C stops both servers; all data is in memory only.`);
process.on('SIGINT', () => { publicSite.close(); family.close(); store.close(); process.exit(0); });
