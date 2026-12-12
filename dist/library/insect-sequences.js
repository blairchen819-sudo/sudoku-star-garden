import {
  generateInsectSequences,
  INSECT_BANK_VERSION,
  INSECT_OBS_SEED,
  insectLevelRules,
  insectObservationBank,
  insectSignatureToGoals,
  validInsectSignature,
} from '../games-common.js';

export { INSECT_BANK_VERSION, insectLevelRules, validInsectSignature };
export const INSECT_SEED = 120701;
export const INSECT_SETTINGS = Object.freeze({
  observation: Object.freeze(insectLevelRules(1, 'observation')),
  low: Object.freeze(insectLevelRules(1, 'practice')),
  high: Object.freeze(insectLevelRules(4, 'practice')),
});

const bankCache = new Map();

export function insectSignature(value) {
  if (typeof value === 'string') {
    if (/^[GR]+$/.test(value)) return value;
    const tail = value.split('-').at(-1);
    return /^[GR]+$/.test(tail) ? tail : '';
  }
  if (Array.isArray(value)) return value.map(goal => goal === 'go' ? 'G' : 'R').join('');
  if (value?.signature) return insectSignature(value.signature);
  if (value?.goals) return insectSignature(value.goals);
  if (value?.item_id) return insectSignature(value.item_id);
  if (value?.id) return insectSignature(value.id);
  return '';
}

function normalizeSeenSignatures(seen) {
  const signatures = new Set();
  for (const entry of seen ?? []) {
    const sig = insectSignature(entry);
    if (sig) signatures.add(sig);
  }
  return signatures;
}

export function insectBank(levelOrTier = 1) {
  const level = typeof levelOrTier === 'number'
    ? Math.max(1, Math.trunc(levelOrTier))
    : levelOrTier === 'high' ? 4 : 1;
  if (!bankCache.has(level)) {
    const rules = insectLevelRules(level, 'practice');
    const practice = Object.freeze(generateInsectSequences({
      green: rules.go,
      red: rules.stop,
      maxRun: rules.maxRun,
      seed: INSECT_SEED + level * 1009,
      limit: 64,
      idPrefix: `insect-l${level}`,
    }).map(item => Object.freeze({ id: item.id, signature: item.signature, goals: Object.freeze(item.goals) })));
    bankCache.set(level, Object.freeze({ practice, observation: insectObservationBank() }));
  }
  return bankCache.get(level);
}

function cryptoRandom() {
  if (globalThis.crypto?.getRandomValues) {
    const buffer = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buffer);
    return buffer[0] / 4294967296;
  }
  return Math.random();
}

export function nextUnseenInsectSequence({
  mode = 'practice',
  level = 1,
  seen = [],
  random = cryptoRandom,
  fallbackSeed = null,
} = {}) {
  const seenSignatures = normalizeSeenSignatures(seen);
  if (mode === 'observation') {
    const pool = insectObservationBank();
    const unseen = pool.filter(item => !seenSignatures.has(item.signature));
    if (unseen.length) return unseen[Math.floor(random() * unseen.length) % unseen.length];
    const [generated] = generateInsectSequences({
      green: 18,
      red: 6,
      maxRun: 8,
      seed: fallbackSeed ?? (INSECT_OBS_SEED + 7919),
      limit: 1,
      idPrefix: 'insect-obs',
      exclude: seenSignatures,
    });
    return generated ?? null;
  }
  const tier = Math.max(1, Number(level) || 1);
  const rules = insectLevelRules(tier, 'practice');
  const pool = insectBank(tier).practice;
  const unseen = pool.filter(item => !seenSignatures.has(item.signature));
  if (unseen.length) return unseen[Math.floor(random() * unseen.length) % unseen.length];
  const [generated] = generateInsectSequences({
    green: rules.go,
    red: rules.stop,
    maxRun: rules.maxRun,
    seed: fallbackSeed ?? (INSECT_SEED + tier * 7919),
    limit: 1,
    idPrefix: `insect-l${tier}`,
    exclude: seenSignatures,
  });
  return generated ? {
    id: generated.id,
    signature: generated.signature,
    goals: generated.goals ?? insectSignatureToGoals(generated.signature),
  } : null;
}
