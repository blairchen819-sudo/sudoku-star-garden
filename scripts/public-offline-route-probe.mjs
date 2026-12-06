// Does the public offline cache become ready under each route shape?
// `plain` serves /index.html directly; `redirect` answers /index.html with 307 to / like the live host.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.env.PUBLIC_OFFLINE_BROWSER || 'webkit';
const dist = new URL(process.env.PROBE_DIST || '../dist/', import.meta.url);
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg' };

async function probe(shape) {
  const redirects = [];
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://loopback').pathname;
    if (shape === 'redirect' && path === '/index.html') {
      redirects.push(req.headers['service-worker'] || req.headers['sec-fetch-dest'] || 'request');
      return res.writeHead(307, { Location: '/' }).end();
    }
    const file = path === '/' ? 'index.html' : path.slice(1);
    try {
      const body = await readFile(new URL(file, dist));
      res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': types[file.split('.').at(-1)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await playwright[engine].launch({ headless: true });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const ready = await page.waitForFunction(() =>
      document.getElementById('public-offline-status').textContent.includes('已就绪'), null, { timeout: 15000 })
      .then(() => true, () => false);
    const caches = await page.evaluate(async () => Promise.all((await self.caches.keys())
      .map(async name => `${name.split(':')[0]}=${(await (await self.caches.open(name)).keys()).length}`)));
    return { shape, ready, caches: caches.join(' ') || 'none', redirectsServed: redirects.length };
  } finally {
    await browser.close();
    server.close();
  }
}

for (const shape of ['plain', 'redirect']) console.log(JSON.stringify({ engine, dist: dist.pathname, ...(await probe(shape)) }));
