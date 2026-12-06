// Recompute the family /play/ offline manifest of the staged site in dist/
// with the same hash as scripts/stage-supabase-direct.mjs.
// Usage: node scripts/play-manifest.mjs [--write]  (--write also refreshes the worker body from private/)
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const workerUrl = new URL('dist/play/offline-worker.js', root);
const staged = await readFile(workerUrl, 'utf8');
const [head, ...rest] = staged.split('\n');
const match = /^const OFFLINE_MANIFEST = (\{.*\});$/.exec(head);
if (!match) throw new Error('Unexpected dist/play/offline-worker.js header');
const manifest = JSON.parse(match[1]);
const worker = await readFile(new URL('private/offline-worker.js', root), 'utf8');
const write = process.argv.includes('--write');
if (!write && rest.join('\n') !== worker) throw new Error('dist/play/offline-worker.js body differs from private/offline-worker.js');

const hash = createHash('sha256');
for (const path of manifest.paths) {
  const raw = await readFile(new URL(path === '/play/' ? 'dist/play/index.html' : 'dist' + path, root), 'utf8');
  hash.update(path).update('\0').update(raw).update('\0');
}
const version = hash.update(worker).digest('hex');
console.log(JSON.stringify({ staged: manifest.version, computed: version, paths: manifest.paths.length }));
if (write) {
  await writeFile(workerUrl, 'const OFFLINE_MANIFEST = ' + JSON.stringify({ ...manifest, version }) + ';\n' + worker);
} else if (version !== manifest.version) {
  process.exitCode = 1;
}
