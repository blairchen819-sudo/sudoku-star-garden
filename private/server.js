import { createServer } from 'node:http';
import { readFileSync, readFile } from 'node:fs';
import { RequestError, requireThat } from './events.js';

const contentTypes = {
  js: 'text/javascript', css: 'text/css', json: 'application/json', webp: 'image/webp', mp3: 'audio/mpeg',
};
const files = { '/portal.js': './portal.js', '/game-link.js': './game-link.js', '/sudoku-observation.js': './sudoku-observation.js' };
const playPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const client = readFileSync(new URL('./client.js', import.meta.url));
const eventContract = readFileSync(new URL('./events.js', import.meta.url));
const routes = [
  ['POST', /^\/api\/login$/, null, (store, _, __, body) => store.login(body)],
  ['GET', /^\/api\/profiles$/, 'parent', (store, session) => store.profiles(session)],
  ['PUT', /^\/api\/profiles\/([\w.-]+)\/consent$/, 'parent', (store, session, id, body) => store.consent(session, id, body)],
  ['POST', /^\/api\/profiles\/([\w.-]+)\/game-session$/, 'parent', (store, session, id) => store.gameSession(session, id)],
  ['GET', /^\/api\/profiles\/([\w.-]+)\/(events|export)$/, 'parent', (store, session, id, _, params) => store.query(session, id, params)],
  ['DELETE', /^\/api\/profiles\/([\w.-]+)$/, 'parent', (store, session, id) => {
    return store.deleteProfile(session, id);
  }],
  ['GET', /^\/api\/profiles\/([\w.-]+)\/limits$/, 'parent', (store, session, id) => store.parentLimits(session, id)],
  ['PUT', /^\/api\/profiles\/([\w.-]+)\/limits\/([\w.-]+)$/, 'parent',
    (store, session, id, body, _, game) => store.setLimit(session, id, game, body)],
  ['GET', /^\/api\/game\/limits$/, 'game', (store, session) => store.gameLimits(session)],
  ['POST', /^\/api\/game\/check$/, 'game', () => ({ authorized: true })],
  ['POST', /^\/api\/game\/rounds$/, 'game', (store, session, _, body) => store.start(session, body)],
  ['POST', /^\/api\/game\/rounds\/([\w.-]+)\/attach$/, 'game', (store, session, id) => store.attach(session, id)],
  ['GET', /^\/api\/game\/dino-seen$/, 'game', (store, session) => ({ seen: store.dinoSeen(session) })],
  ['POST', /^\/api\/game\/rounds\/([\w.-]+)\/dino-seen$/, 'game', (store, session, id, body) => store.claimDino(session, id, body)],
  ['POST', /^\/api\/game\/events$/, 'game', (store, session, _, body) => ({ receipts: store.submit(session, body) })],
];

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 65536) {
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

export function privateServer(store) {
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      const host = '127.0.0.1:' + server.address().port;
      requireThat(req.headers.host === host && (!req.headers.origin || req.headers.origin === 'http://' + host),
        'loopback_origin_required', 403);
      const url = new URL(req.url, 'http://' + host);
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
      if (req.method === 'GET' && url.pathname === '/play/') {
        const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Security-Policy', playPolicy);
        res.end(html.replace(/<meta http-equiv="Content-Security-Policy"[^>]+>/, '')
          .replace('./game.js', '/game-link.js')
          .replace('<body>', '<body><p><a href="/">家长私库</a> · <span id="private-status" role="status">检查游戏会话…</span></p>'));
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
        const body = ['POST', 'PUT'].includes(method) ? await readBody(req) : null;
        store.prune();
        const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
        const session = role ? store.auth(token, role) : null;
        const result = handler(store, session, match[1], body, url.searchParams, match[2]);
        if (match[2] === 'export') res.setHeader('Content-Disposition', 'attachment; filename="private-events.json"');
        res.end(JSON.stringify(result));
        return;
      }
      throw new RequestError(404, 'route_not_found');
    } catch (error) {
      res.statusCode = error instanceof RequestError ? error.status : 500;
      res.end(JSON.stringify({ error: error instanceof RequestError ? error.message : 'internal_error' }));
    }
  });
  return server;
}
