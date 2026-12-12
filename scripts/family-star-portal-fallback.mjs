import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import playwright from 'playwright';

const engine = process.argv[2] ?? 'webkit';
const dist = new URL('../dist/', import.meta.url);
const doors = ['parent', 'family'];
const baseline = new Map(doors.map(door => [door + '/index.html',
  execFileSync('git', ['show', '22456caa:dist/' + door + '/index.html'], { cwd: new URL('../', import.meta.url) })]));
const media = { js: 'text/javascript', html: 'text/html', css: 'text/css' };
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const { pathname: path } = url;
  if (path === '/play/') return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<h1>家庭入口已到达</h1>');
  if (!/^\/[\w./-]+$/.test(path) || path.includes('..')) return response.writeHead(404).end();
  const old = path.startsWith('/baseline/');
  let file = path.slice(old ? '/baseline/'.length : 1);
  if (file.endsWith('/')) file += 'index.html';
  try {
    const source = old ? baseline.get(file) : await readFile(new URL(file, dist));
    if (!source) return response.writeHead(404).end();
    const body = url.searchParams.has('no-module')
      ? source.toString('utf8').replace(/<script type="module"[^>]*><\/script>/g, '') : source;
    response.writeHead(200, { 'Content-Type': media[file.split('.').at(-1)] ?? 'text/plain', 'Cache-Control': 'no-store' }).end(body);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    response.writeHead(404).end();
  }
}).listen(0, '127.0.0.1');

let browser;
try {
  await once(server, 'listening');
  browser = await playwright[engine].launch({ headless: true });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const modes = ['baseline-noscript', 'noscript', 'no-module', 'entry-404', 'client-404', 'slow-module', 'slow-worker', 'no-worker'];
  for (const door of doors) {
    for (const mode of modes) {
      const context = await browser.newContext({ ...playwright.devices['iPad Mini'], javaScriptEnabled: !mode.endsWith('noscript') });
      await context.route(url => url.origin !== origin, route => route.abort());
      const page = await context.newPage();
      const link = page.getByRole('link', { name: '家庭玩法账号' });
      const login = page.locator('#login button');
      let releaseModule;
      const gate = new Promise(resolve => { releaseModule = resolve; });
      let observedDependency;
      try {
        if (mode.endsWith('404')) {
          const script = mode === 'entry-404' ? 'parent-entry.js' : 'client.js';
          await page.route('**/' + script, route => route.fulfill({ status: 404, body: '' }));
          observedDependency = page.waitForResponse(res => new URL(res.url()).pathname === '/' + script && res.status() === 404);
        }
        if (mode === 'slow-module') {
          await page.route('**/client.js', async route => {
            await gate;
            await route.continue().catch(() => {});
          });
          observedDependency = page.waitForRequest('**/client.js');
        }
        if (mode === 'no-worker') await page.addInitScript(() =>
          Object.defineProperty(navigator, 'serviceWorker', { value: undefined }));
        if (mode === 'slow-worker') await page.addInitScript(() =>
          Object.defineProperty(navigator, 'serviceWorker', { value: {
            async getRegistration(scope) {
              return { scope, update() { window.workerStart = Date.now(); return new Promise(() => {}); } };
            },
          } }));
        const url = origin + (mode === 'baseline-noscript' ? '/baseline/' : '/') + door + '/' +
          (mode === 'no-module' ? '?no-module' : '');
        await page.goto(url, { waitUntil: 'commit' });
        await link.waitFor({ state: 'visible', timeout: 3000 });
        assert.equal(await link.getAttribute('href'), '/play/');
        if (mode === 'slow-worker' || mode === 'no-worker') {
          await page.locator('#login button:enabled').waitFor({ timeout: 2900 });
        } else {
          assert.equal(await login.isDisabled(), true, 'v21 native login waits for its module');
        }
        await observedDependency;
        const workerStart = mode === 'slow-worker' ? await page.evaluate(() => window.workerStart) : null;
        const started = Date.now();
        await link.click({ timeout: 1000 });
        await page.waitForURL(origin + '/play/', { timeout: workerStart ? 6200 : 2500 });
        await page.getByRole('heading', { name: '家庭入口已到达' }).waitFor();
        const elapsed = Date.now() - (workerStart ?? started);
        if (workerStart) assert.ok(elapsed >= 4750 && elapsed < 6450, 'bounded worker wait before navigation');
        console.log(engine, '/' + door + '/', mode, 'visible link navigated', elapsed + ' ms',
          workerStart ? 'login was enabled while update hung' : 'native destination intact');
      } finally {
        releaseModule();
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
