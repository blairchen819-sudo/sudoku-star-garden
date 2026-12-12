import { shuffled } from '../games-common.js';

export const DETECTIVE_BANK_VERSION = 'detective-1';
export const DETECTIVE_SEED = 120504;
export const DETECTIVE_TYPES = Object.freeze(['quantity', 'comparison', 'number-line']);

export function detectiveBank(difficulty) {
  const max = difficulty === 'low' ? 10 : 20;
  const banks = Object.fromEntries(DETECTIVE_TYPES.map(type => [type, []]));
  function add(type, key, fields) {
    banks[type].push({ id: `detective-${max}-${type}-${key}`, type, range: [0, max], ...fields });
  }
  for (let a = 0; a <= max; a++) {
    for (let b = a + 1; b <= max; b++) {
      for (let c = b + 1; c <= max; c++) {
        for (const answer of [a, b, c]) {
          const options = [a, b, c];
          add('quantity', `${answer}-${options.join('-')}`, { answer, options });
        }
        for (const rule of ['larger', 'smaller']) {
          const options = [a, b, c];
          add('comparison', `${rule}-${options.join('-')}`, {
            rule, answer: rule === 'larger' ? c : a, options,
          });
        }
      }
    }
    for (let anchor = 1; anchor < max; anchor++) {
      // The second interior label follows the same spacing rule for every item.
      const second = anchor + (difficulty === 'low' ? 2 : 6);
      if (second >= max) continue;
      if (a > 0 && a < max && (a === anchor || a === second)) continue;
      add('number-line', `${a}-${anchor}-${second}`, {
        target: a, tick_interval: 1, labels: [0, anchor, second, max],
      });
    }
  }
  // Start each pool with explicit endpoint items. Each mode owns distinct item IDs.
  return Object.fromEntries(DETECTIVE_TYPES.map((type, index) => {
    let ordered = shuffled(banks[type], DETECTIVE_SEED + max + index);
    if (type === 'number-line') {
      const edges = [0, max, 0, max].map(target => {
        const position = ordered.findIndex(item => item.target === target);
        return ordered.splice(position, 1)[0];
      });
      const observation = [...edges.slice(0, 2), ...ordered.slice(0, 26)];
      const practice = [...edges.slice(2), ...ordered.slice(26)];
      return [type, { observation, practice }];
    }
    return [type, { observation: ordered.slice(0, 28), practice: ordered.slice(28, 112) }];
  }));
}
