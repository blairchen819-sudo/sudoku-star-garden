import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { stageAccountPlay } from './stage-sudoku-account.mjs';
import { playAssets } from '../private/play-assets.js';
import { playManifest } from './play-manifest.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const generated = new URL('supabase/functions/_generated/', root);
const siteDirectory = process.env.SUDOKU_STAGE_SITE_DIRECTORY;
const site = siteDirectory ? pathToFileURL(siteDirectory.replace(/\/$/, '') + '/') :
  new URL('output/supabase-public-parent/site/', root);
const args = process.argv.slice(2);
if (args.length && args[0] !== '--site') throw new Error('Usage: stage-supabase-direct.mjs [--site <public config JSON> [<static source directory>]]');
if (args[0] === '--site' && ![2, 3].includes(args.length)) throw new Error('Supply the path to the public config JSON');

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

for (const file of ['store-core.js', 'play-state.js', 'sql-flow.js', 'routes.js', 'events.js', 'hosted-store.js', 'edge-postgres.js', 'supabase-auth.js', 'public-game.js', 'parent-access.js']) {
  await copy(generated, 'private/' + file);
}
for (const file of playAssets.filter(file => file.endsWith('.js'))) await copy(generated, 'dist/' + file);

if (args[0] === '--site') {
  const { url, key } = JSON.parse(await readFile(args[1], 'utf8'));
  const api = new URL(url);
  const local = api.hostname === '127.0.0.1' && Boolean(api.port);
  if (api.protocol !== 'https:' || api.origin !== url || (!local && !/^[a-z\d-]+\.supabase\.co$/.test(api.hostname))) {
    throw new Error('Use the HTTPS project API origin');
  }
  const anonKey = typeof key === 'string' && key.split('.').length === 3 &&
    JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role === 'anon';
  if (!anonKey && !/^sb_publishable_[\w-]+$/.test(key ?? '')) throw new Error('Supply only a publishable or anon API key');
  const dist = args[2] ? pathToFileURL(args[2].replace(/\/$/, '') + '/') : new URL('dist/', root);
  const stagedPlay = await readFile(new URL('play/family-stars.js', dist)).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
  if (stagedPlay) {
    const configPath = 'family-config.js';
    const active = JSON.parse((await readFile(new URL(configPath, dist), 'utf8'))
      .replace(/^export default /, '').replace(/;\s*$/, ''));
    await mkdir(site, { recursive: true });
    await cp(dist, site, { recursive: true });
    await writeFile(new URL(configPath, site), 'export default ' + JSON.stringify({ url, key }) + ';\n');
    for (const page of ['play/index.html', 'parent/index.html', 'family/index.html']) {
      const path = new URL(page, site);
      const html = await readFile(path, 'utf8');
      if (html.split(active.url).length !== 2) throw new Error('Expected one family API origin in ' + page);
      await writeFile(path, html.replace(active.url, url));
    }
    await playManifest(site, { write: true, stars: true });
  } else await stageLegacySite(dist, api, url, key);
}

async function stageLegacySite(dist, api, url, key) {
  const readDist = async file => readFile(new URL(file, dist), 'utf8');
  const accountAssets = [];
  for (const file of playAssets) {
    try {
      const raw = await readDist(file);
      accountAssets.push([
        '/play/' + file,
        file === 'reward-view.js'
          ? raw.replace("location.assign('/');", "location.assign('/parent/');")
          : stageAccountPlay(file, raw),
      ]);
    } catch (error) {
      if (!(args[2] && error.code === 'ENOENT' && file.startsWith('media/'))) throw error;
    }
  }
  await mkdir(site, { recursive: true });
  await cp(dist, site, { recursive: true });
  const play = new URL('play/', site);
  await mkdir(play, { recursive: true });

  const index = await readDist('index.html');
  const siteIndex = index.replace('<p id="public-offline-status"',
    '<p class="lobby-note"><a href="/play/">使用家庭玩法账号</a> · <a href="/parent/">家长私库</a></p>\n    <p id="public-offline-status"');
  await writeFile(new URL('index.html', site), siteIndex);
  const rootWorker = await readDist('games-common.js');
  // Only the staged overlay changes this cache key. Keep the root URL fix and
  // load the new root HTML when upgrading an already cached v12 installation.
  const legacyKey = /cachePrefix \+ 'v([0-9]+):' \+ scope/;
  const generationKey = /`\$\{cachePrefix\}v\$\{cacheGeneration\}(-[a-z0-9-]+)?:\$\{scope\}`/;
  if (!legacyKey.test(rootWorker) && !(generationKey.test(rootWorker) && /const cacheGeneration = [0-9]+;/.test(rootWorker))) {
    throw new Error('Verify the public root cache version before staging');
  }
  await writeFile(new URL('games-common.js', site), legacyKey.test(rootWorker)
    ? rootWorker.replace(legacyKey, (_, version) => "cachePrefix + 'v" + version + "-family-parent:' + scope")
    : rootWorker.replace(generationKey, (_, label = '') => '`${cachePrefix}v${cacheGeneration}' + label + '-family-parent:${scope}`'));
  const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\'; img-src \'self\' data:; media-src \'self\'; worker-src \'self\'; connect-src ' +
    api.origin + '; base-uri \'none\'; form-action \'none\'; object-src \'none\'">';
  const playHtml = index.replace(/<meta http-equiv="Content-Security-Policy"[^>]+>/, policy)
    .replace('./game.js', '/family-play.js')
    .replace('<body>', `<body><p><a href="/">公开游戏</a> · <a href="/parent/">家长私库</a> · <button id="change-game-account" hidden>切换玩法账号</button>
    <a id="paired-entry" href="/play/" hidden></a> · <span id="private-status" role="status">正在检查游戏会话。</span></p>
    <form id="game-login" method="post" hidden>
      <label>玩法邮箱 <input type="email" name="username" autocomplete="username" required></label>
      <label>密码 <input type="password" name="password" autocomplete="current-password" required></label>
      <button disabled>登录玩法账号</button>
    </form><div id="private-shell" hidden inert>`)
    .replace('</body>', '</div></body>');
  const parentHtml = (await read('private/portal.html'))
    .replace('<title>', policy + '\n<meta name="referrer" content="no-referrer">\n<title>')
    .replace(/  <p>家长同意后可配对[^\n]+\n  <a href="\/play\/">[^\n]+\n/, '')
    .replace('<h1>家长私库</h1>', '<h1>家长私库</h1>\n<p><a href="/play/">家庭玩法账号</a></p>')
    .replace('家长账号 <input', '家长邮箱 <input type="email"')
    .replace('<button>登录</button>', '<button disabled>登录</button>')
    .replace('src="/portal.js"', 'src="/parent-entry.js"');
  const files = new Map([
    ['/play/', playHtml],
    ['/family-config.js', 'export default ' + JSON.stringify({ url, key }) + ';\n'],
    ['/family-play.js', "import config from './family-config.js';\nimport { configurePrivateApi } from './client.js';\nconfigurePrivateApi(config);\nawait import('./public-game-login.js');\n"],
    ...await Promise.all(['client', 'events', 'game-link', 'account-sync', 'sudoku-observation', 'public-game-login']
      .map(async name => ['/' + name + '.js', await read('private/' + name + '.js')])),
    ['/play/account-evidence.js', await read('private/account-evidence.js')],
    ...accountAssets,
  ]);
  const parentFiles = new Map([
    ['parent/index.html', parentHtml],
    ['family/index.html', parentHtml],
    ['family-parent.js', "import './parent-entry.js';\n"],
    ['parent-entry.js', "import config from './family-config.js';\nimport { configurePrivateApi } from './client.js';\nconfigurePrivateApi(config);\nawait import('./portal.js');\n"],
    ['portal.js', await read('private/portal.js')],
  ]);
  await Promise.all(['parent/', 'family/'].map(path => mkdir(new URL(path, site), { recursive: true })));
  for (const [path, raw] of parentFiles) await writeFile(new URL(path, site), raw);
  await cp(new URL('media/', dist), new URL('media/', play), { recursive: true });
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
