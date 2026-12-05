import { eventRow, games, modes } from './events.js';

export class PrivateStoreError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

export function privateApi({ base = '', token, fetcher = globalThis.fetch } = {}) {
  return async function request(path, method = 'GET', body) {
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const result = await fetcher(base + '/api' + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit', cache: 'no-store', redirect: 'error',
    });
    const payload = await result.json();
    if (!result.ok) throw new PrivateStoreError(result.status, payload.error);
    return payload;
  };
}

// Store the opaque token in memory. The caller must explicitly restore the same
// grant after a reload to use its queue; a new grant never reads an older queue.
export function createGameQueue({ request, storage, scope, expiresAt, clock = Date.now }) {
  if (!storage || !/^[a-f0-9]{64}$/.test(scope) || !Number.isFinite(Date.parse(expiresAt))) {
    throw new TypeError('queue grant required');
  }
  const prefix = 'private-synthetic-v1:';
  const scopedPrefix = prefix + scope + ':';
  let stopped = false;
  let flushing;

  function entries() {
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    const pending = [];
    for (const key of keys) {
      if (!key?.startsWith(prefix)) continue;
      const raw = storage.getItem(key);
      let entry;
      try {
        entry = JSON.parse(raw);
      } catch {
        storage.removeItem(key);
        continue;
      }
      if (!entry || entry.expires <= clock()) {
        storage.removeItem(key);
      } else if (key.startsWith(scopedPrefix)) {
        pending.push({ key, raw, ...entry });
      }
    }
    return pending.sort((a, b) => a.event.round_id.localeCompare(b.event.round_id) || a.event.seq - b.event.seq);
  }

  function discard() {
    stopped = true;
    for (const { key } of entries()) storage.removeItem(key);
  }

  function enqueue(event, round) {
    if (stopped || clock() >= Date.parse(expiresAt)) {
      discard();
      throw new Error('queue_grant_closed');
    }
    if (round?.round_id !== event?.round_id || !games.includes(round.game) || !modes.includes(round.mode)) {
      throw new TypeError('authorized round required');
    }
    eventRow(event, round, new Date(clock()).toISOString());
    const pending = entries();
    const key = scopedPrefix + event.event_id;
    const existing = storage.getItem(key);
    if (existing) {
      if (JSON.stringify(JSON.parse(existing).event) !== JSON.stringify(event)) throw new Error('queue_event_conflict');
      return;
    }
    if (pending.length >= 500) throw new Error('queue_full');
    storage.setItem(key, JSON.stringify({ event, expires: Date.parse(expiresAt) }));
  }

  async function replay() {
    if (stopped || clock() >= Date.parse(expiresAt)) {
      discard();
      return { sent: 0, revoked: true };
    }
    let sent = 0;
    try {
      await request('/game/check', 'POST');
      while (!stopped) {
        const batch = entries().slice(0, 10);
        if (!batch.length) break;
        const response = await request('/game/events', 'POST', batch.map(({ event }) => event));
        if (response.receipts?.length !== batch.length || batch.some(({ event }, index) => {
          const receipt = response.receipts[index];
          return receipt.event_id !== event.event_id || receipt.seq !== event.seq || receipt.round_id !== event.round_id;
        })) throw new Error('inconsistent_receipt');
        for (const { key, raw } of batch) {
          if (storage.getItem(key) === raw) storage.removeItem(key);
        }
        sent += batch.length;
      }
      return { sent, revoked: stopped };
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        discard();
        return { sent, revoked: true };
      }
      throw error;
    }
  }

  return {
    enqueue, discard, pending: () => entries().length,
    flush() {
      flushing ??= replay().finally(() => { flushing = undefined; });
      return flushing;
    },
  };
}
