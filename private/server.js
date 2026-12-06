import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync, readFile } from 'node:fs';
import { createHash } from 'node:crypto';
import { BlockList, isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { RequestError, requireThat } from './events.js';
import { flow } from './sql-flow.js';

const contentTypes = {
  js: 'text/javascript', css: 'text/css', json: 'application/json', webp: 'image/webp', mp3: 'audio/mpeg',
};
const files = { '/portal.js': './portal.js', '/game-link.js': './game-link.js',
  '/sudoku-observation.js': './sudoku-observation.js', '/account-sync.js': './account-sync.js' };
const playPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const client = readFileSync(new URL('./client.js', import.meta.url));
const eventContract = readFileSync(new URL('./events.js', import.meta.url));
const playAssets = [
  'style.css', 'game.js', 'games-common.js', 'lobby-host.js', 'family.js', 'progress.js', 'puzzles.js',
  'library.js', 'rewards.js', 'reward-view.js', 'dino.js', 'dino-view.js', 'dino-album.js',
  'egg-delivery.js', 'egg-delivery-view.js', 'insect-light.js', 'insect-light-view.js',
  'number-detective.js', 'number-detective-view.js',
  ...[
    'manifest', 'membership', 'membership6-new', 'warmup', 'easy', 'medium', 'hard', 'easy6', 'medium6', 'hard6',
    'easy6-new', 'medium6-new', 'hard6-new', 'dino-two', 'dino-three', 'dino-wide', 'dino-two-ext', 'dino-three-ext',
    'dino-two-observe', 'dino-three-observe', 'egg-routes', 'insect-sequences', 'detective-questions',
  ].map(name => 'library/' + name + '.js'),
];

function offlineShell() {
  const dist = new URL('../dist/', import.meta.url);
  const html = readFileSync(new URL('index.html', dist), 'utf8')
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]+>/, '')
    .replace('./game.js', '/game-link.js')
    .replace('<body>', '<body><p><a href="/">家长私库</a> · <a id="paired-entry" href="/play/" hidden>已配对设备入口（可收藏）</a> · <span id="private-status" role="status">正在检查游戏会话。若无法载入，请联网后刷新。</span></p><div id="private-shell" hidden inert>')
    .replace('</body>', '</div></body>');
  const assets = new Map([
    ['/play/', { type: 'text/html', data: html }],
    ['/client.js', { type: contentTypes.js, data: client }],
    ['/events.js', { type: contentTypes.js, data: eventContract }],
  ]);
  for (const path of ['/game-link.js', '/sudoku-observation.js', '/account-sync.js']) {
    assets.set(path, { type: contentTypes.js, data: readFileSync(new URL(files[path], import.meta.url)) });
  }
  // The bundle and its puzzle libraries are static. Optional exhibit media and
  // every parent route stay outside this manifest.
  for (const name of playAssets) {
    const type = contentTypes[name.split('.').at(-1)];
    assets.set('/play/' + name, { type, data: readFileSync(new URL(name, dist)) });
  }
  const worker = readFileSync(new URL('./offline-worker.js', import.meta.url), 'utf8');
  const hash = createHash('sha256').update(worker);
  for (const [path, { data }] of assets) hash.update(path).update('\0').update(data).update('\0');
  const manifest = { version: hash.digest('hex'), paths: [...assets.keys()] };
  return { assets, version: manifest.version, worker: 'const OFFLINE_MANIFEST = ' + JSON.stringify(manifest) + ';\n' + worker };
}
const routes = [
  ['POST', /^\/api\/login$/, null, (store, _, __, body) => store.login(body)],
  ['GET', /^\/api\/profiles$/, 'parent', (store, session) => store.profiles(session)],
  ['PUT', /^\/api\/profiles\/([\w.-]+)\/consent$/, 'parent', (store, session, id, body) => store.consent(session, id, body)],
  ['POST', /^\/api\/profiles\/([\w.-]+)\/game-session$/, 'parent', (store, session, id) => store.gameSession(session, id)],
  ['POST', /^\/api\/profiles\/([\w.-]+)\/account-session$/, 'parent', (store, session, id) => store.accountSession(session, id)],
  ['GET', /^\/api\/profiles\/([\w.-]+)\/play-state$/, 'parent', (store, session, id) => store.parentPlay(session, id)],
  ['POST', /^\/api\/profiles\/([\w.-]+)\/play-import$/, 'parent', (store, session, id, body) => store.importPlay(session, id, body)],
  ['PUT', /^\/api\/profiles\/([\w.-]+)\/play-settings$/, 'parent', (store, session, id, body) => store.playSettings(session, id, body)],
  ['GET', /^\/api\/game\/play-state$/, 'game', (store, session) => store.accountRead(session)],
  ['PUT', /^\/api\/game\/play-state$/, 'game', (store, session, _, body) => store.accountWrite(session, body)],
  ['GET', /^\/api\/profiles\/([\w.-]+)\/(events|export)$/, 'parent', (store, session, id, _, params) => store.query(session, id, params)],
  ['DELETE', /^\/api\/profiles\/([\w.-]+)$/, 'parent', (store, session, id) => {
    return store.deleteProfile(session, id);
  }],
  ['GET', /^\/api\/profiles\/([\w.-]+)\/limits$/, 'parent', (store, session, id) => store.parentLimits(session, id)],
  ['PUT', /^\/api\/profiles\/([\w.-]+)\/limits\/([\w.-]+)$/, 'parent',
    (store, session, id, body, _, game) => store.setLimit(session, id, game, body)],
  ['GET', /^\/api\/profiles\/([\w.-]+)\/paired-device$/, 'parent', (store, session, id) => store.pairedDevices(session, id)],
  ['DELETE', /^\/api\/profiles\/([\w.-]+)\/paired-device\/([a-f0-9]{64})$/, 'parent',
    (store, session, id, _, __, scope) => store.revokeDevice(session, id, scope)],
  ['POST', /^\/api\/profiles\/([\w.-]+)\/paired-device$/, 'parent', (store, session, id, body) => store.bindDevice(session, id, body)],
  ['POST', /^\/api\/game\/away-slots$/, 'game', (store, session) => store.awaySlots(session)],
  ['POST', /^\/api\/game\/away-rounds$/, 'game', (store, session, _, body) => store.redeemAway(session, body)],
  ['GET', /^\/api\/game\/limits$/, 'game', (store, session) => store.gameLimits(session)],
  ['POST', /^\/api\/game\/check$/, 'game', () => ({ authorized: true })],
  ['POST', /^\/api\/game\/rounds$/, 'game', (store, session, _, body) => store.start(session, body)],
  ['POST', /^\/api\/game\/rounds\/([\w.-]+)\/attach$/, 'game', (store, session, id) => store.attach(session, id)],
  ['GET', /^\/api\/game\/dino-seen$/, 'game', flow(function* (store, session) { return { seen: yield store.dinoSeen(session) }; })],
  ['POST', /^\/api\/game\/rounds\/([\w.-]+)\/dino-seen$/, 'game', (store, session, id, body) => store.claimDino(session, id, body)],
  ['POST', /^\/api\/game\/events$/, 'game', flow(function* (store, session, _, body) { return { receipts: yield store.submit(session, body) }; })],
];

async function readBody(req, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      req.resume();
      throw new RequestError(413, 'payload_too_large');
    }
    chunks.push(chunk);
  }
  if (!size) return null;
  requireThat(req.headers['content-type']?.split(';')[0] === 'application/json', 'expected_json', 415);
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new RequestError(400, 'invalid_json');
  }
}

export function privateListener(host = '127.0.0.1') {
  const peers = new BlockList();
  if (host === '127.0.0.1') {
    peers.addAddress(host);
    return peers;
  }
  const octets = host.split('.').map(Number);
  const [a, b] = octets;
  const privateBits = a === 10 ? 8 : a === 172 && b >= 16 && b <= 31 ? 12 : a === 192 && b === 168 ? 16 : 0;
  const address = Object.values(networkInterfaces()).flat().find(entry => entry.address === host && !entry.internal);
  if (!isIPv4(host) || !privateBits || !address?.cidr) throw new Error('Bind to 127.0.0.1 or an assigned private IPv4 LAN address');
  const bits = Number(address.cidr.split('/')[1]);
  if (!Number.isInteger(bits) || bits < privateBits || bits > 32) throw new Error('Invalid private interface subnet');
  const network = octets.map((value, index) => {
    const count = Math.max(0, Math.min(8, bits - index * 8));
    return value & (256 - 2 ** (8 - count));
  }).join('.');
  peers.addSubnet(network, bits);
  return peers;
}

export function privateServer(store, { host = '127.0.0.1', tls, publicOrigin } = {}) {
  const originUrl = publicOrigin && new URL(publicOrigin);
  if (originUrl && (originUrl.protocol !== 'https:' || originUrl.origin !== publicOrigin || host !== '127.0.0.1')) {
    throw new Error('Public HTTPS origin requires a loopback listener behind the HTTPS reverse proxy');
  }
  if (store.policy.accountSync && !tls && !originUrl) throw new Error('Account synchronization requires HTTPS');
  const peers = privateListener(host);
  const shell = offlineShell();
  const scheme = tls ? 'https://' : 'http://';
  const handle = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      const port = server.address().port;
      const authority = originUrl?.host ?? host + (port === (tls ? 443 : 80) ? '' : ':' + port);
      const origin = originUrl?.origin ?? scheme + authority;
      const landing = store.policy.accountSync && req.method === 'GET' && req.url === '/' &&
        req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
      requireThat(req.socket.localAddress === host && isIPv4(req.socket.remoteAddress) &&
        peers.check(req.socket.remoteAddress) && req.headers.host === authority &&
        (req.headers.origin === undefined || req.headers.origin === origin) &&
        (landing || !req.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(req.headers['sec-fetch-site'])),
      host === '127.0.0.1' ? 'loopback_origin_required' : 'lan_origin_required', 403);
      const url = new URL(req.url, origin);
      requireThat(url.origin === origin, 'invalid_request_target');
      if (req.method === 'GET' && url.pathname === '/play/offline-worker.js') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(shell.worker);
        return;
      }
      if (req.method === 'GET' && shell.assets.has(url.pathname)) {
        const { type, data } = shell.assets.get(url.pathname);
        res.setHeader('Content-Type', type + '; charset=utf-8');
        res.setHeader('X-Private-Shell-Version', shell.version);
        if (url.pathname === '/play/') res.setHeader('Content-Security-Policy', playPolicy);
        res.end(data);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/policy') {
        res.end(JSON.stringify(store.policy));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(readFileSync(new URL('./portal.html', import.meta.url)));
        return;
      }
      if (req.method === 'GET' && Object.hasOwn(files, url.pathname)) {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(readFileSync(new URL(files[url.pathname], import.meta.url)));
        return;
      }
      const asset = /^\/play\/((?:[\w-]+\/)*[\w.-]+\.(js|css|json|webp|mp3))$/.exec(url.pathname);
      if (req.method === 'GET' && asset) {
        const data = await new Promise((resolve, reject) => {
          readFile(new URL('../dist/' + asset[1], import.meta.url), (error, bytes) => {
            if (error?.code === 'ENOENT') resolve(null);
            else if (error) reject(error);
            else resolve(bytes);
          });
        });
        requireThat(data, 'route_not_found', 404);
        res.setHeader('Content-Type', contentTypes[asset[2]]);
        res.end(data);
        return;
      }
      if (req.method === 'GET' && ['/private-client.js', '/client.js', '/events.js'].includes(url.pathname)) {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(url.pathname === '/events.js' ? eventContract : client);
        return;
      }
      for (const [method, pattern, role, handler] of routes) {
        const match = pattern.exec(url.pathname);
        if (method !== req.method || !match) continue;
        const savePayload = url.pathname.endsWith('/play-import') || url.pathname === '/api/game/play-state';
        const body = ['POST', 'PUT'].includes(method) ? await readBody(req, savePayload ? 5_000_000 : 65536) : null;
        await store.prune();
        const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
        const access = store.policy.accountSync ? store.transaction : store.access;
        const result = await access(flow(function* () {
          const session = role ? yield store.auth(token, role) : null;
          return yield handler(store, session, match[1], body, url.searchParams, match[2]);
        }));
        if (match[2] === 'export') res.setHeader('Content-Disposition', 'attachment; filename="private-events.json"');
        res.end(JSON.stringify(result));
        return;
      }
      throw new RequestError(404, 'route_not_found');
    } catch (error) {
      res.statusCode = error instanceof RequestError ? error.status : 500;
      res.end(JSON.stringify({ error: error instanceof RequestError ? error.message : 'internal_error' }));
    }
  };
  const server = tls ? createHttpsServer(tls, handle) : createHttpServer(handle);
  return server;
}
