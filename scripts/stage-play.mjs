// Regenerate the family /play/ copies in dist/play/ from the root dist/ files with the
// same transforms the Edge staging applies, then report which files differ.
// Usage: node scripts/stage-play.mjs [--write]   (then: node scripts/play-manifest.mjs --write)
import { readFile, writeFile } from 'node:fs/promises';
import { playAssets } from '../private/play-assets.js';
import { stageAccountPlay } from './stage-sudoku-account.mjs';

const dist = new URL('../dist/', import.meta.url);
const write = process.argv.includes('--write');
const differs = [];
for (const file of playAssets) {
  const raw = await readFile(new URL(file, dist));
  const staged = !file.endsWith('.js') ? raw
    : Buffer.from(file === 'reward-view.js'
      ? raw.toString('utf8').replace("location.assign('/');", "location.assign('/parent/');")
      : stageAccountPlay(file, raw.toString('utf8')));
  const target = new URL('play/' + file, dist);
  const current = await readFile(target).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (current?.equals(staged)) continue;
  differs.push(file);
  if (write) await writeFile(target, staged);
}
console.log(JSON.stringify({ assets: playAssets.length, [write ? 'written' : 'differs']: differs }));
if (!write && differs.length) process.exitCode = 1;
