export const STAR_LEDGER_KEY = 'star-results';

function emptyLedger() {
  return { draws: {}, counts: {}, last: null, pending: [] };
}

// Stored in the existing version-1 object store, under a key v18 never writes.
export function transactStarLedger(connection, update) {
  if (!connection) return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const transaction = connection.transaction('writes', 'readwrite');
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

// Each transition runs inside the readwrite transaction. A pending entry means
// the Sudoku award had already been saved but could not yet be settled.
export function updateStarLedger(previous, roundIds, makeDraw) {
  const pending = [...new Set([...previous.pending, ...roundIds])]
    .filter(id => !Object.hasOwn(previous.draws, id));
  const applied = new Map();
  if (!pending.length && !previous.pending.length) return { ledger: previous, applied };

  if (!makeDraw) {
    const unchanged = pending.length === previous.pending.length && pending.every((id, i) => id === previous.pending[i]);
    return { ledger: unchanged ? previous : { ...previous, pending }, applied };
  }

  const ledger = { ...previous, counts: { ...previous.counts }, draws: { ...previous.draws }, pending: [] };
  for (const roundId of pending) {
    const draw = { ...makeDraw(roundId, ledger), rule: 'v2' };
    ledger.draws[roundId] = draw;
    applied.set(roundId, draw);
    if (draw.id) {
      ledger.counts[draw.id] = (ledger.counts[draw.id] ?? 0) + 1;
      ledger.last = { ...draw, roundId };
    }
  }
  return { ledger, applied };
}

export function starLedgerProjection(ledger, pending = []) {
  const owed = [...new Set([...ledger.pending, ...pending])].filter(id => !Object.hasOwn(ledger.draws, id));
  if (!Object.keys(ledger.draws).length) return owed.length ? { pending: owed } : undefined;

  // Keep the local save's display shape compatible with existing readers.
  const draws = Object.fromEntries(Object.entries(ledger.draws).map(([id, { rule, ...draw }]) =>
    [id, draw.id ? draw : { id: null }]));
  const last = ledger.last && { id: ledger.last.id, first: ledger.last.first, count: ledger.last.count,
    roundId: ledger.last.roundId };
  return { counts: ledger.counts, draws, last, ...(owed.length ? { pending: owed } : {}) };
}
