import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync, readFile } from 'node:fs';
import { createHash } from 'node:crypto';
import { BlockList, isIPv4 } from 'node:net';
import { RequestError, requireThat } from './events.js';
import { flow } from './sql-flow.js';
import { playAssets } from './play-assets.js';
import { routes } from './routes.js';
import { stageAccountPlay } from '../scripts/stage-sudoku-account.mjs';

const contentTypes = {
  js: 'text/javascript', css: 'text/css', json: 'application/json', webp: 'image/webp', mp3: 'audio/mpeg',
  svg: 'image/svg+xml',
};
const files = { '/portal.js': './portal.js', '/game-link.js': './game-link.js',
  '/sudoku-observation.js': './sudoku-observation.js', '/account-sync.js': './account-sync.js' };
const playPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const client = readFileSync(new URL('./client.js', import.meta.url));
const eventContract = readFileSync(new URL('./events.js', import.meta.url));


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
  assets.set('/play/account-evidence.js', { type: contentTypes.js,
    data: readFileSync(new URL('./account-evidence.js', import.meta.url)) });
  // The bundle and its puzzle libraries are static. Optional exhibit media and
  // every parent route stay outside this manifest. Scripts carry the same
  // account evidence transform as the family site.
  for (const name of playAssets) {
    const type = contentTypes[name.split('.').at(-1)];
    const data = readFileSync(new URL(name, dist));
    assets.set('/play/' + name, { type, data: type === contentTypes.js
      ? Buffer.from(stageAccountPlay(name, data.toString('utf8'))) : data });
  }
  const worker = readFileSync(new URL('./offline-worker.js', import.meta.url), 'utf8');
  const hash = createHash('sha256').update(worker);
  for (const [path, { data }] of assets) hash.update(path).update('\0').update(data).update('\0');
  const manifest = { version: hash.digest('hex'), paths: [...assets.keys()] };
  return { assets, version: manifest.version, worker: 'const OFFLINE_MANIFEST = ' + JSON.stringify(manifest) + ';\n' + worker };
}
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
  if (host !== '127.0.0.1') throw new Error('The local development server requires 127.0.0.1');
  peers.addAddress(host);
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
  const portalTemplate = readFileSync(new URL('./portal.html', import.meta.url), 'utf8');
  const portal = store.policy.production ? portalTemplate : portalTemplate
    .replaceAll('>家长私库<', '>家长私库 · 本机合成<')
    .replace('>删除档案<', '>删除合成档案<');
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
      'loopback_origin_required', 403);
      const url = new URL(req.url, origin);
      requireThat(url.origin === origin, 'invalid_request_target');
      if (req.method === 'GET' && shell && url.pathname === '/play/offline-worker.js') {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(shell.worker);
        return;
      }
      if (req.method === 'GET' && shell?.assets.has(url.pathname)) {
        const { type, data } = shell.assets.get(url.pathname);
        res.setHeader('Content-Type', type.startsWith('image/') || type.startsWith('audio/') ? type : type + '; charset=utf-8');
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
        res.end(portal);
        return;
      }
      if (req.method === 'GET' && Object.hasOwn(files, url.pathname)) {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.end(readFileSync(new URL(files[url.pathname], import.meta.url)));
        return;
      }
      const asset = /^\/play\/((?:[\w-]+\/)*[\w.-]+\.(js|css|json|webp|mp3|svg))$/.exec(url.pathname);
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
