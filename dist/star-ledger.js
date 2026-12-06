import { recordCompletion } from './rewards.js';

export const STAR_LEDGER_KEY = 'star-results';

function emptyLedger() {
  return { draws: {}, counts: {}, last: null, pending: [], intents: {}, legacyWitnesses: {}, receipts: {} };
}

// Stored in the existing version-1 object store, under a key v18 never writes.
export function transactStarLedger(connection, update, heldTransaction = null) {
  if (!connection && !heldTransaction) return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const transaction = heldTransaction ?? connection.transaction('writes', 'readwrite');
      const store = transaction.objectStore('writes');
      const request = store.get(STAR_LEDGER_KEY);
      let result;
      request.onsuccess = () => {
        try {
          const previous = request.result ?? emptyLedger();
          result = update(previous);
          if (result.ledger !== previous) store.put(result.ledger, STAR_LEDGER_KEY);
        } catch {
          transaction.abort();
        }
      };
      transaction.oncomplete = () => resolve(result ?? null);
      transaction.onabort = transaction.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

// Preserve a qualified v18 draw observed in a storage event even if a stale
// current tab subsequently writes a save that lacks that historical draw.
export function recordLegacyWitnesses(previous, witnesses) {
  const fresh = [...witnesses].filter(([id]) =>
    !Object.hasOwn(previous.draws, id) && !Object.hasOwn(previous.legacyWitnesses ?? {}, id));
  if (!fresh.length) return previous;
  return { ...previous, legacyWitnesses: { ...previous.legacyWitnesses, ...Object.fromEntries(fresh) } };
}

// On the Web Locks path the same exclusive lock protects this commit and the
// subsequent score save. This also lets the IndexedDB lock path reuse its active transaction.
export function registerStarIntent(previous, intent) {
  const { roundId } = intent;
  if (Object.hasOwn(previous.draws, roundId) || Object.hasOwn(previous.intents ?? {}, roundId)) {
    return { ledger: previous };
  }
  return { ledger: { ...previous, intents: { ...previous.intents, [roundId]: intent } } };
}

// Keep the score receipt after the temporary eligibility receipt is consumed.
export function recordStarScore(previous, receipt) {
  const { roundId } = receipt;
  const ledger = { ...previous };
  if (receipt.identity && previous.scoreReceipts?.[roundId]?.identity !== receipt.identity) {
    ledger.scoreReceipts = { ...previous.scoreReceipts, [roundId]: receipt };
  }
  if (!Object.hasOwn(previous.draws, roundId) && !previous.pending.includes(roundId) &&
      !Object.hasOwn(previous.receipts ?? {}, roundId)) {
    ledger.receipts = { ...previous.receipts, [roundId]: { roundId, scoreAfter: receipt.scoreAfter, at: receipt.at } };
  }
  return { ledger: ledger.scoreReceipts !== previous.scoreReceipts || ledger.receipts !== previous.receipts ? ledger : previous };
}

export function missingStarScores(ledger, family, identity) {
  if (!identity) return [];
  const receipts = Object.values(ledger.scoreReceipts ?? {});
  if (!receipts.length) return [];
  const awarded = new Set(Object.values(family.rewards.months).flatMap(month =>
    month.completions.map(row => row.roundId)));
  const completed = new Set(family.completed);
  return receipts.filter(receipt => receipt.identity === identity &&
    !completed.has(receipt.roundId) && !awarded.has(receipt.roundId));
}

export function restoreStarScores(family, receipts) {
  for (const { roundId, level, award, hardWins, at, round } of receipts) {
    family.score += award;
    family.wins += 1;
    family.hardWins += hardWins;
    family.completed.push(roundId);
    recordCompletion(family.rewards, roundId, award, at);
    if (family.rounds[level]?.id === roundId) family.rounds[level] = structuredClone(round);
    const queued = family.queuedRounds[level];
    if (queued?.some(entry => entry.id === roundId)) {
      const remaining = queued.filter(entry => entry.id !== roundId);
      if (remaining.length) family.queuedRounds[level] = remaining;
      else delete family.queuedRounds[level];
    }
  }
}

// A preview intent has to be corroborated by the saved score before becoming pending.
// Keep the intent separate from pending until verification. Older pending arrays still load.
export function reconcileStarIntents(previous, hasAward, canDiscard) {
  const pending = new Set(previous.pending);
  const intents = { ...previous.intents };
  const pendingTimes = { ...previous.pendingTimes };
  const receipts = Object.keys(previous.receipts ?? {});
  for (const id of receipts) {
    if (!Object.hasOwn(previous.draws, id)) {
      pending.add(id);
      const at = previous.receipts[id].at;
      if (Number.isFinite(at)) pendingTimes[id] ??= at;
    }
    delete intents[id];
  }
  let changed = receipts.length > 0;
  for (const [id, intent] of Object.entries(intents)) {
    if (hasAward(id)) {
      pending.add(id);
      if (Number.isFinite(intent.at)) pendingTimes[id] ??= intent.at;
    } else if (!canDiscard(intent)) continue;
    delete intents[id];
    changed = true;
  }
  return changed ? { ...previous, pending: [...pending], pendingTimes, intents, receipts: {} } : previous;
}

export function updateStarLedger(previous, roundIds, makeDraw) {
  const pending = [...new Set([...previous.pending, ...roundIds])]
    .filter(id => !Object.hasOwn(previous.draws, id));
  const applied = new Map();
  if (!pending.length && !previous.pending.length) return { ledger: previous, applied };

  if (!makeDraw) {
    const unchanged = pending.length === previous.pending.length && pending.every((id, i) => id === previous.pending[i]);
    return { ledger: unchanged ? previous : { ...previous, pending }, applied };
  }

  const ledger = { ...previous, counts: { ...previous.counts }, draws: { ...previous.draws }, legacyWitnesses: { ...previous.legacyWitnesses }, pending: [], pendingTimes: { ...previous.pendingTimes } };
  for (const roundId of pending) {
    const selected = makeDraw(roundId, ledger);
    if (!selected) {
      ledger.pending.push(roundId);
      continue;
    }
    const draw = { rule: 'v2', ...selected };
    const at = ledger.pendingTimes[roundId];
    if (draw.rule === 'v2' && Number.isFinite(at)) draw.at = at;
    delete ledger.pendingTimes[roundId];
    ledger.draws[roundId] = draw;
    delete ledger.legacyWitnesses[roundId];
    applied.set(roundId, draw);
    if (draw.id && draw.rule === 'v2') {
      ledger.counts[draw.id] = (ledger.counts[draw.id] ?? 0) + 1;
      ledger.last = { ...draw, roundId };
    }
  }
  const unchanged = !applied.size && ledger.pending.length === previous.pending.length &&
    ledger.pending.every((id, index) => id === previous.pending[index]);
  return { ledger: unchanged ? previous : ledger, applied };
}

export function starLedgerProjection(ledger, pending = []) {
  const owed = [...new Set([...ledger.pending, ...pending])].filter(id => !Object.hasOwn(ledger.draws, id));
  if (!Object.keys(ledger.draws).length) return owed.length ? { pending: owed } : undefined;

  // Keep the local save's display shape compatible with existing readers.
  const draws = Object.fromEntries(Object.entries(ledger.draws).map(([id, { rule, ...draw }]) =>
    [id, rule === 'legacy' ? { ...draw, rule } : draw.id ? draw : { id: null, ...(Number.isFinite(draw.at) ? { at: draw.at } : {}) }]));
  const last = ledger.last && { id: ledger.last.id, first: ledger.last.first, count: ledger.last.count,
    roundId: ledger.last.roundId, ...(Number.isFinite(ledger.last.at) ? { at: ledger.last.at } : {}) };
  return { counts: ledger.counts, draws, last, ...(owed.length ? { pending: owed } : {}) };
}
