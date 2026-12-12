// Regenerate dist/play/{dino,dino-view}.js from root dist with the Edge staging transform.
// Usage: node scripts/stage-play-dino.mjs [--check-ref <git-ref>] [--write]
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root = process.cwd() + '/';
const { stageAccountPlay } = await import(pathToFileURL(root + 'scripts/stage-sudoku-account.mjs').href);
const files = ['dino.js', 'dino-view.js'];
const args = process.argv.slice(2);
const refAt = args.indexOf('--check-ref');
const result = {};
for (const file of files) {
  if (refAt >= 0) {
    const ref = args[refAt + 1];
    const show = path => execFileSync('git', ['show', `${ref}:${path}`], { encoding: 'utf8', maxBuffer: 1 << 26 });
    result[`${ref}:${file}`] = stageAccountPlay(file, show('dist/' + file)) === show('dist/play/' + file);
  } else {
    const staged = stageAccountPlay(file, await readFile(root + 'dist/' + file, 'utf8'));
    const current = await readFile(root + 'dist/play/' + file, 'utf8');
    result[file] = staged === current ? 'same' : 'differs';
    if (args.includes('--write') && staged !== current) await writeFile(root + 'dist/play/' + file, staged);
  }
}
console.log(JSON.stringify(result));
