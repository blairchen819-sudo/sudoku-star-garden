import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { solutions } from '../dist/dino.js';
import { DINO_TWO_BANK } from '../dist/library/dino-two.js';
import { DINO_THREE_BANK } from '../dist/library/dino-three.js';

export const ORIGINAL = { 2: DINO_TWO_BANK, 3: DINO_THREE_BANK };
export const VERSION = 'v10-supply-1';
const MODES = [2, 3];
const RESERVE_SIZE = 10;
const names = { 2: 'two', 3: 'three' };

export const cardKey = cards => [...cards].sort((a, b) => a - b).join('+');
export const difficulty = (cards, mode) =>
  [mode, solutions(cards, mode).size, new Set(cards).size].join('/');

export function* enumerate(mode, length = 6, high = mode === 2 ? 9 : 8) {
  function* walk(cards, minimum) {
    if (cards.length === length) {
      const answers = solutions(cards, mode).size;
      if (new Set(cards).size >= 4 && (answers === 2 || (mode === 3 && answers === 3))) {
        yield cards;
      }
      return;
    }
    for (let value = minimum; value <= high; value += 1) yield* walk([...cards, value], value);
  }
  yield* walk([], 1);
}

export function buildPools() {
  const theory = Object.fromEntries(MODES.map(mode => [mode, [...enumerate(mode)]]));
  return Object.fromEntries(MODES.map(mode => {
    const other = mode === 2 ? 3 : 2;
    const otherKeys = new Set(theory[other].map(cardKey));
    const originalKeys = new Set(ORIGINAL[mode].map(row => cardKey(row.cards)));
    const originalProfiles = new Set(ORIGINAL[mode].map(row => difficulty(row.cards, mode)));
    const remaining = theory[mode].filter(cards => !originalKeys.has(cardKey(cards)));
    const eligible = remaining
      .filter(cards => !otherKeys.has(cardKey(cards)) && originalProfiles.has(difficulty(cards, mode)))
      .map(cards => ({
        cards,
        profile: difficulty(cards, mode),
        rank: createHash('sha256').update(`${VERSION}/${mode}/${cardKey(cards)}`).digest('hex'),
      }))
      .sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0);
    const firstOfProfile = new Map();
    for (const row of eligible) {
      if (!firstOfProfile.has(row.profile)) firstOfProfile.set(row.profile, row);
    }
    const preferred = new Set(firstOfProfile.values());
    const reserved = [...preferred, ...eligible.filter(row => !preferred.has(row))]
      .slice(0, RESERVE_SIZE).map(row => row.cards);
    assert.equal(reserved.length, RESERVE_SIZE, `mode ${mode} reserve`);
    const reserveKeys = new Set(reserved.map(cardKey));
    return [mode, {
      theory: theory[mode],
      remaining,
      extension: remaining.filter(cards => !reserveKeys.has(cardKey(cards))),
      reserved: remaining.filter(cards => reserveKeys.has(cardKey(cards))),
    }];
  }));
}

// The caller must commit this exposure key in a shared learner ledger before revealing cards.
export function pickObservation({ mode, reference, pool, seenKeys, practiceKeys }) {
  const profile = difficulty(reference, mode);
  const matching = pool.filter(row => difficulty(row.cards, mode) === profile);
  if (matching.length === 0) return { status: 'no-matching-profile' };
  const item = matching.find(row => {
    const key = cardKey(row.cards);
    return !seenKeys.has(key) && !practiceKeys.has(key);
  });
  if (!item) return { status: 'exhausted' };
  return { status: 'selected', version: VERSION, item, exposureKey: cardKey(item.cards) };
}

function formatBank(mode, suffix, rows) {
  const name = `DINO_${names[mode].toUpperCase()}_${suffix.toUpperCase()}_BANK`;
  const entries = rows.map(cards => {
    const id = `${VERSION}-${mode}-${suffix}-${cardKey(cards)}`;
    return `  Object.freeze({ id: '${id}', cards: Object.freeze([${cards.join(', ')}]) }),`;
  });
  return `// ${VERSION} · node scripts/dino-supply-pools.mjs generate\nexport const ${name} = Object.freeze([\n${entries.join('\n')}\n]);\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command = 'verify'] = process.argv.slice(2);
  assert.ok(['verify', 'generate'].includes(command), 'Use generate or verify');
  const pools = buildPools();
  for (const mode of MODES) {
    for (const [suffix, rows] of [['ext', pools[mode].extension], ['observe', pools[mode].reserved]]) {
      const file = new URL(`../dist/library/dino-${names[mode]}-${suffix}.js`, import.meta.url);
      const expected = formatBank(mode, suffix, rows);
      if (command === 'generate') await writeFile(file, expected);
      else assert.equal(await readFile(file, 'utf8'), expected, `${file.pathname} drifted`);
      console.log(`${names[mode]}-${suffix}: ${rows.length} items, sha256 ${createHash('sha256').update(expected).digest('hex')}`);
    }
  }
}
