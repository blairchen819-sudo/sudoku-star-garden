import { shuffled } from '../games-common.js';

export const INSECT_BANK_VERSION = 'insect-1';
export const INSECT_SEED = 120503;
export const INSECT_SETTINGS = Object.freeze({
  low: Object.freeze({ trials: 10, go: 5, window_ms: 1800, gap_ms: 450 }),
  high: Object.freeze({ trials: 12, go: 6, window_ms: 1200, gap_ms: 350 }),
});

export function insectBank(difficulty) {
  const { trials, go } = INSECT_SETTINGS[difficulty];
  const sequences = [];
  function build(pattern, remaining) {
    if (remaining < 0 || remaining > trials - pattern.length) return;
    if (pattern.length === trials) {
      sequences.push({ id: `insect-${pattern}`, goals: [...pattern].map(bit => bit === '1' ? 'go' : 'stop') });
      return;
    }
    build(pattern + '0', remaining);
    build(pattern + '1', remaining - 1);
  }
  build('', go);
  const ordered = shuffled(sequences, INSECT_SEED + trials);
  return { observation: ordered.slice(0, 56), practice: ordered.slice(56, 168) };
}
