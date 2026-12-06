import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { playAssets } from '../private/play-assets.js';

const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const generated = new URL('supabase/functions/_generated/', root);
const site = new URL('output/supabase-direct/site/', root);
const args = process.argv.slice(2);
if (args.length && args[0] !== '--site') throw new Error('Usage: stage-supabase-direct.mjs [--site <public config JSON>]');
if (args[0] === '--site' && args.length !== 2) throw new Error('Supply the path to the public config JSON');

async function copy(origin, path) {
  const dest = new URL(path, origin);
  const source = await readFile(new URL(path, root));
  const previous = await readFile(dest).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (previous?.equals(source)) return;
  await mkdir(new URL('./', dest), { recursive: true });
  await writeFile(dest, source);
}

for (const file of ['store-core.js', 'play-state.js', 'sql-flow.js', 'routes.js', 'events.js']) {
  await copy(generated, 'private/' + file);
}
for (const file of playAssets.filter(file => file.endsWith('.js'))) await copy(generated, 'dist/' + file);

if (args[0] === '--site') {
  const { url, key } = JSON.parse(await readFile(args[1], 'utf8'));
  const api = new URL(url);
  const local = api.origin === 'https://127.0.0.1:54621';
  if (api.protocol !== 'https:' || api.origin !== url || (!local && !/^[a-z\d-]+\.supabase\.co$/.test(api.hostname))) {
    throw new Error('Use the HTTPS project API origin');
  }
  const anonKey = typeof key === 'string' && key.split('.').length === 3 &&
    JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role === 'anon';
  if (!anonKey && !/^sb_publishable_[\w-]+$/.test(key ?? '')) throw new Error('Supply only a publishable or anon API key');
  await mkdir(site, { recursive: true });
  await cp(new URL('dist/', root), site, { recursive: true });
  const play = new URL('play/', site);
  const family = new URL('family/', site);
  await mkdir(play, { recursive: true });
  await mkdir(family, { recursive: true });

  const index = await read('dist/index.html');
  const siteIndex = index.replace('<p id="public-offline-status"',
    '<p class="lobby-note"><a href="/family/">家长家庭档案</a></p>\n    <p id="public-offline-status"');
  await writeFile(new URL('index.html', site), siteIndex);
  const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\'; img-src \'self\' data:; media-src \'self\'; worker-src \'self\'; connect-src ' +
    api.origin + '; base-uri \'none\'; form-action \'none\'; object-src \'none\'">';
  const playHtml = index.replace(/<meta http-equiv="Content-Security-Policy"[^>]+>/, policy)
    .replace('./game.js', '/family-play.js')
    .replace('<body>', '<body><p><a href="/family/">家长私库</a> <a id="paired-entry" href="/play/" hidden>设备入口</a> · <span id="private-status" role="status">正在检查游戏会话。</span></p><div id="private-shell" hidden inert>')
    .replace('</body>', '</div></body>');
  const portalHtml = (await read('private/portal.html'))
    .replace('<title>', policy + '\n<meta name="referrer" content="no-referrer">\n<link rel="stylesheet" href="/style.css">\n<title>')
    .replace(/  <p>家长同意后可配对[^\n]+\n  <a href="\/play\/">[^\n]+\n/, '')
    .replace('<input name="username"', '<input type="email" name="username"')
    .replace('<button>登录</button>', '<button disabled>登录</button>')
    .replace('家长账号', '家长邮箱')
    .replace('<h1>', '<a href="/">公开游戏</a>\n<h1>')
    .replace('/portal.js', '/family-parent.js');
  const files = new Map([
    ['/play/', playHtml],
    ['/family-config.js', 'export default ' + JSON.stringify({ url, key }) + ';\n'],
    ['/family-play.js', "import config from './family-config.js';\nimport { configurePrivateApi } from './client.js';\nconfigurePrivateApi(config);\nawait import('./game-link.js');\n"],
    ...await Promise.all(['client', 'events', 'game-link', 'account-sync', 'sudoku-observation']
      .map(async name => ['/' + name + '.js', await read('private/' + name + '.js')])),
    ...await Promise.all(playAssets.map(async file => ['/play/' + file, await read('dist/' + file)])),
  ]);
  await writeFile(new URL('index.html', family), portalHtml);
  await writeFile(new URL('portal.js', site), await read('private/portal.js'));
  await writeFile(new URL('family-parent.js', site), "import config from './family-config.js';\nimport { configurePrivateApi } from './client.js';\nconfigurePrivateApi(config);\ntry { await import('./portal.js'); } catch { document.querySelector('#status').textContent = '暂时无法连接家庭档案，请检查网络后刷新。'; }\n");
  await cp(new URL('dist/media/', root), new URL('media/', play), { recursive: true });
  const hash = createHash('sha256');
  for (const [path, raw] of files) {
    hash.update(path).update('\0').update(raw).update('\0');
    const dest = new URL(path === '/play/' ? 'play/index.html' : path.slice(1), site);
    await mkdir(new URL('./', dest), { recursive: true });
    await writeFile(dest, raw);
  }
  const worker = await read('private/offline-worker.js');
  const manifest = { version: hash.update(worker).digest('hex'), paths: [...files.keys()] };
  await writeFile(new URL('offline-worker.js', play), 'const OFFLINE_MANIFEST = ' + JSON.stringify(manifest) + ';\n' + worker);
}
