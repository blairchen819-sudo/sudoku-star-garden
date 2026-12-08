// Copy a staged site (by default the committed dist/) to a local directory and point its
// family pages at a synthetic API instead of the published project.
import { cp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function stageLocalSite(target, { url, key, source = join(root, 'dist') }) {
  const published = JSON.parse((await readFile(join(source, 'family-config.js'), 'utf8'))
    .replace(/^export default /, '').replace(/;\s*$/, ''));
  const api = new URL(url);
  if (api.origin !== url || api.hostname !== '127.0.0.1') throw new Error('Use a loopback synthetic API origin');
  await cp(source, target, { recursive: true });
  await writeFile(join(target, 'family-config.js'), 'export default ' + JSON.stringify({ url, key }) + ';\n');
  for (const page of ['index.html', 'play/index.html', 'parent/index.html', 'family/index.html']) {
    const html = await readFile(join(target, page), 'utf8');
    // Sites before the family welcome page served the public game at / without an API origin.
    if (page === 'index.html' && !html.includes(published.url)) continue;
    if (html.split(published.url).length !== 2) throw new Error('Expected one published API origin in ' + page);
    await writeFile(join(target, page), html.replace(published.url, url));
  }
  const workerPath = join(target, 'play/offline-worker.js');
  const [head, ...rest] = (await readFile(workerPath, 'utf8')).split('\n');
  const manifest = JSON.parse(/^const OFFLINE_MANIFEST = (\{.*\});$/.exec(head)[1]);
  const hash = createHash('sha256');
  for (const path of manifest.paths) {
    const raw = await readFile(join(target, path === '/play/' ? 'play/index.html' : path.slice(1)), 'utf8');
    hash.update(path).update('\0').update(raw).update('\0');
  }
  const worker = rest.join('\n');
  manifest.version = hash.update(worker).digest('hex');
  await writeFile(workerPath, 'const OFFLINE_MANIFEST = ' + JSON.stringify(manifest) + ';\n' + worker);
  return { files: (await readdir(target, { recursive: true })).length };
}
