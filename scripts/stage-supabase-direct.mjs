import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { stageAccountPlay } from './stage-sudoku-account.mjs';
import { playAssets } from '../private/play-assets.js';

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

for (const file of ['store-core.js', 'play-state.js', 'sql-flow.js', 'routes.js', 'events.js', 'hosted-store.js', 'edge-postgres.js', 'supabase-auth.js', 'public-game.js', 'parent-access.js', 'family-entry.js']) {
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

  // The welcome page (/) and the family shell (/play/) are committed pages; only their API origin changes.
  // Older archived dist trees (pre family-entry) may lack family-config.js; stage still rewrites known URLs.
  let published;
  try {
    published = JSON.parse((await readDist('family-config.js')).replace(/^export default /, '').replace(/;\s*$/, ''));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    published = { url: 'https://whchzfmkhmfkfyiaquhq.supabase.co', key: '' };
  }
  const pointAtApi = (page, html) => {
    if (!html.includes(published.url)) return html;
    if (html.split(published.url).length !== 2) throw new Error('Expected one published API origin in ' + page);
    return html.replace(published.url, api.origin);
  };
  await writeFile(new URL('index.html', site), pointAtApi('index.html', await readDist('index.html')));
  const rootWorker = await readDist('games-common.js');
  // Current candidates must retire the public offline shell; archived baseline dist may predate it.
  if (args[2] == null && !rootWorker.includes('RETIRED_PUBLIC_CACHE_PREFIX')) {
    throw new Error('Verify the public root worker before staging');
  }
  const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\'; img-src \'self\' data:; media-src \'self\'; worker-src \'self\'; connect-src ' +
    api.origin + '; base-uri \'none\'; form-action \'none\'; object-src \'none\'">';
  let playSource;
  try {
    playSource = await readDist('play/index.html');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    playSource = await readDist('index.html');
  }
  const playHtml = pointAtApi('play/index.html', playSource);
  const parentHtml = (await read('private/portal.html'))
    .replace('<title>', policy + '\n<meta name="referrer" content="no-referrer">\n<title>')
    .replace(/  <p>家长同意后可配对[^\n]+\n  <a href="\/play\/">[^\n]+\n/, '')
    .replace('<h1>家长私库</h1>', '<h1>家长私库</h1>\n<p><a href="/">家庭欢迎页</a></p>')
    .replace('家长账号 <input', '家长邮箱 <input type="email"')
    .replace('<button>登录</button>', '<button disabled>登录</button>')
    .replace('src="/portal.js"', 'src="/parent-entry.js"');
  const files = new Map([
    ['/play/', playHtml],
    ['/family-config.js', 'export default ' + JSON.stringify({ url, key }) + ';\n'],
    ['/family-play.js', "import config from './family-config.js';\nimport { configurePrivateApi } from './client.js';\nconfigurePrivateApi(config);\nawait import('./public-game-login.js');\n"],
    ...await Promise.all(['client', 'events', 'game-link', 'account-sync', 'sudoku-observation', 'public-game-login', 'guest-archive']
      .map(async name => ['/' + name + '.js', await read('private/' + name + '.js')])),
    ['/play/account-evidence.js', await read('private/account-evidence.js')],
    ...accountAssets,
  ]);
  const parentFiles = new Map([
    ['parent/index.html', parentHtml],
    ['family/index.html', parentHtml],
    ['family-parent.js', "import './parent-entry.js';\n"],
    ['parent-entry.js', "import config from './family-config.js';\nimport { configurePrivateApi } from './client.js';\nconfigurePrivateApi(config);\nawait import('./portal.js');\n"],
    // Sites publishes committed dist/; keep staged parent UI identical to that package.
    ['portal.js', await readDist('portal.js').catch(async error => { if (error?.code !== 'ENOENT') throw error; return read('private/portal.js'); })],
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
