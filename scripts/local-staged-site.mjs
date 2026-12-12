// Copy a staged site (by default the committed dist/) to a local directory and point its
// family pages at a synthetic API instead of the published project.
import { cp, readFile, readdir, writeFile } from 'node:fs/promises';
import { playManifest } from './play-manifest.mjs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function stageLocalSite(target, { url, key, source = join(root, 'dist') }) {
  const published = JSON.parse((await readFile(join(source, 'family-config.js'), 'utf8'))
    .replace(/^export default /, '').replace(/;\s*$/, ''));
  const api = new URL(url);
  if (api.origin !== url || api.hostname !== '127.0.0.1') throw new Error('Use a loopback synthetic API origin');
  await cp(source, target, { recursive: true });
  await writeFile(join(target, 'family-config.js'), 'export default ' + JSON.stringify({ url, key }) + ';\n');
  for (const page of ['play/index.html', 'parent/index.html', 'family/index.html']) {
    const html = await readFile(join(target, page), 'utf8');
    if (html.split(published.url).length !== 2) throw new Error('Expected one published API origin in ' + page);
    await writeFile(join(target, page), html.replace(published.url, url));
  }
  await playManifest(pathToFileURL(target.replace(/\/$/, '') + '/'), { write: true });
  return { files: (await readdir(target, { recursive: true })).length };
}
