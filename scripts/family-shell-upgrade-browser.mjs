// Family /play/ offline shell: an installed older shell moves to this build on
// one refresh, and other open /play/ tabs follow; a first install reloads nothing.
// Usage: node scripts/family-shell-upgrade-browser.mjs [chromium|webkit] [<released Sites commit>] [<play file>:<text only in this build>]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import playwright from 'playwright';
import { stageLocalSite } from './local-staged-site.mjs';

const engine = process.argv[2] ?? 'chromium';
const released = process.argv[3] ?? '4649e65d3dc1c490df079d0dbdcd658442d81d28';
const root = fileURLToPath(new URL('../', import.meta.url));
const [markerFile, marker] = (process.argv[4] ?? 'index.html:结算时得 5 分').split(/:(.*)/s);
const evidence = new URL(process.env.FAMILY_SHELL_EVIDENCE ?? `../output/evidence/dino-fixed-score/family-shell-${engine}/`, import.meta.url);
const work = await mkdtemp(join(tmpdir(), 'family-shell-upgrade-'));
const log = [];
const note = text => { log.push(text); console.log(text); };
let browser;
let server;

try {
  await mkdir(evidence, { recursive: true });
  const source = join(work, 'released');
  await mkdir(source);
  execFileSync('sh', ['-c', `git archive ${released} dist | tar -x -C "${source}"`], { cwd: root });
  // No synthetic API is needed for the shell; the family pages point at a closed loopback port.
  const api = { url: 'http://127.0.0.1:9', key: 'sb_publishable_synthetic' };
  await stageLocalSite(join(work, 'old'), { ...api, source: join(source, 'dist') });
  await stageLocalSite(join(work, 'new'), api);
  const version = async side => /"version":"([0-9a-f]{64})"/.exec(await readFile(join(work, side, 'play/offline-worker.js'), 'utf8'))[1];
  const versions = { old: await version('old'), new: await version('new') };
  assert.notEqual(versions.old, versions.new);
  assert.ok(!(await readFile(join(work, 'old', 'play', markerFile), 'utf8')).includes(marker));
  assert.ok((await readFile(join(work, 'new', 'play', markerFile), 'utf8')).includes(marker));

  let side = 'old';
  const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg', svg: 'image/svg+xml' };
  server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const file = path.endsWith('/') ? path + 'index.html' : path;
    try {
      assert.match(file, /^\/[\w./-]+$/);
      const raw = await readFile(new URL(file.slice(1), pathToFileURL(join(work, side) + '/')));
      res.writeHead(200, { 'Content-Type': types[file.split('.').at(-1)] ?? 'text/plain', 'Cache-Control': 'no-store' }).end(raw);
    } catch { res.writeHead(404).end(); }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://localhost:' + server.address().port;
  browser = await playwright[engine].launch({ headless: true });

  async function context() {
    const ctx = await browser.newContext();
    await ctx.route(url => !url.href.startsWith(origin), route => route.abort());
    return ctx;
  }
  // What the shell serves: index.html as shown, or the marked file in the only shell cache.
  const shell = page => page.evaluate(async ([file, text]) => ({
    controller: navigator.serviceWorker.controller?.scriptURL ?? null,
    caches: (await caches.keys()).filter(name => name.startsWith('star-garden-private-shell:')),
    current: file === 'index.html' ? document.documentElement.innerHTML.includes(text)
      : Boolean(await Promise.all((await caches.keys()).filter(name => name.startsWith('star-garden-private-shell:'))
        .map(async name => (await (await caches.open(name)).match('/play/' + file))?.text()))
        .then(texts => texts.length === 1 && texts[0]?.includes(text))),
  }), [markerFile, marker]);
  async function settle(page, expect, timeout = 20000) {
    const until = Date.now() + timeout;
    for (;;) {
      try {
        const state = await shell(page);
        if (expect(state)) return state;
      } catch { /* The page is navigating. */ }
      if (Date.now() > until) throw new Error('timed out: ' + JSON.stringify(await shell(page).catch(() => null)));
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
  async function install(page) {
    await page.goto(origin + '/play/', { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => navigator.serviceWorker.register('/play/offline-worker.js', { updateViaCache: 'none' }));
    return settle(page, state => state.controller?.endsWith('/play/offline-worker.js') && state.caches.length === 1);
  }

  // Upgrade: two old tabs, one refresh.
  const ctx = await context();
  const [a, b] = [await ctx.newPage(), await ctx.newPage()];
  const before = await install(a);
  assert.deepEqual([before.caches, before.current], [['star-garden-private-shell:' + versions.old], false]);
  await b.goto(origin + '/play/', { waitUntil: 'domcontentloaded' });
  assert.equal((await settle(b, state => Boolean(state.controller))).current, false);
  note(`PASS ${engine} · released ${released.slice(0, 7)} shell installed and controlling two /play/ tabs (old rules text)`);

  side = 'new';
  const navigations = [];
  b.on('framenavigated', frame => { if (frame === b.mainFrame()) navigations.push(frame.url()); });
  await a.reload({ waitUntil: 'domcontentloaded' });
  const afterA = await settle(a, state => state.current && state.caches.length === 1 && state.caches[0].endsWith(versions.new));
  const afterB = await settle(b, state => state.current);
  assert.ok(navigations.length >= 1, 'the other open tab reloads into the new shell');
  assert.deepEqual(afterA.caches, ['star-garden-private-shell:' + versions.new]);
  await a.screenshot({ path: fileURLToPath(new URL('upgraded.png', evidence)) });
  note(`PASS ${engine} · one refresh moves the refreshed tab and the other open tab to ${versions.new.slice(0, 12)}; old shell cache removed`);
  await a.reload({ waitUntil: 'domcontentloaded' });
  assert.equal((await settle(a, state => state.current)).caches.length, 1);
  await ctx.close();

  // First install: nothing older to replace, so the page is not reloaded.
  const fresh = await context();
  const page = await fresh.newPage();
  const loads = [];
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) loads.push(frame.url()); });
  await install(page);
  await new Promise(resolve => setTimeout(resolve, 2000));
  assert.equal(loads.length, 1);
  assert.equal((await shell(page)).current, true);
  note(`PASS ${engine} · first install of the new shell keeps the open page (no reload)`);
  await fresh.close();
} finally {
  await writeFile(new URL('result.txt', evidence), log.join('\n') + '\n').catch(() => {});
  await browser?.close();
  server?.close();
  await rm(work, { recursive: true, force: true });
}
