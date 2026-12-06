// Stage the family Edge function from this checkout and from the last released
// Edge source, then compare what the function actually loads.
// Usage: node scripts/edge-artifact-check.mjs [<released Edge commit>]   (needs deno)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const released = process.argv[2] ?? '5156a82cdf9c4910c98b78c3a84e112c8bbd9465';
const entry = 'supabase/functions/family/index.ts';
const run = (command, args, cwd) => execFileSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 1 << 26 });

function graph(directory) {
  run(process.execPath, ['scripts/stage-supabase-direct.mjs'], directory);
  const { modules } = JSON.parse(run('deno', ['info', '--node-modules-dir=none', '--json', entry], directory));
  return modules.map(module => module.specifier)
    .filter(specifier => specifier.startsWith('file:'))
    .map(specifier => fileURLToPath(specifier).slice(directory.replace(/\/$/, '').length + 1)).sort();
}
const digest = async (directory, path) => createHash('sha256').update(await readFile(join(directory, path))).digest('hex');

const previous = await realpath(await mkdtemp(join(tmpdir(), 'edge-artifact-released-')));
try {
  // Needs a git checkout that holds the released commit.
  execFileSync('tar', ['-x', '-C', previous], { input: execFileSync('git', ['archive', released], { cwd: root, maxBuffer: 1 << 28 }) });
  const before = graph(previous);
  const after = graph(root);
  assert.deepEqual(after, before, 'the Edge function loads a different module set');
  assert.ok(after.every(path => !/star-|constellation|\/game\.js$|dino-view\.js$/.test(path)));
  const changed = [];
  for (const path of after) if (await digest(previous, path) !== await digest(root, path)) changed.push(path);
  run('deno', ['check', '--node-modules-dir=none', entry], root);
  console.log(JSON.stringify({ released, modules: after.length, sameModuleSet: true, changed, denoCheck: 'passed',
    migrations: run('git', ['diff', '--stat', released, 'HEAD', '--', 'supabase/migrations'], root).trim() || 'unchanged' }, null, 1));
} finally {
  await rm(previous, { recursive: true, force: true });
}
