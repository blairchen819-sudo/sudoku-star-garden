import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { PUBLIC_STAR_ASSETS } from '../dist/games-common.js';

const starPaths = ['/play/family-stars.js', ...PUBLIC_STAR_ASSETS.map(file => '/play/' + file)];
const isStarPath = path => path === '/play/family-stars.js' || /^\/play\/(?:star-|media\/constellations\/)/.test(path);

export async function playManifest(site, { write = false, stars = false } = {}) {
  const workerUrl = new URL('play/offline-worker.js', site);
  const [head, ...rest] = (await readFile(workerUrl, 'utf8')).split('\n');
  const match = /^const OFFLINE_MANIFEST = (\{.*\});$/.exec(head);
  if (!match) throw new Error('Unexpected play/offline-worker.js header');
  const manifest = JSON.parse(match[1]);
  if (stars && write) manifest.paths = [...manifest.paths.filter(path => !isStarPath(path)), ...starPaths];
  if (stars) assert.deepEqual(manifest.paths.filter(isStarPath), starPaths);
  const worker = rest.join('\n');
  const hash = createHash('sha256');
  for (const path of manifest.paths) {
    const raw = await readFile(new URL(path === '/play/' ? 'play/index.html' : path.slice(1), site));
    hash.update(path).update('\0').update(raw).update('\0');
  }
  const version = hash.update(worker).digest('hex');
  if (write) {
    await writeFile(workerUrl, 'const OFFLINE_MANIFEST = ' + JSON.stringify({ ...manifest, version }) + ';\n' + worker);
  }
  return { staged: manifest.version, computed: version, paths: manifest.paths.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const write = process.argv.includes('--write');
  const result = await playManifest(new URL('../dist/', import.meta.url), { write, stars: true });
  console.log(JSON.stringify(result));
  if (!write && result.staged !== result.computed) process.exitCode = 1;
}
