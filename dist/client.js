import { dayMs, eventRow, games, modes } from './events.js';

export class PrivateStoreError extends Error {
  constructor(status, code, apiCode) {
    super(code);
    this.status = status;
    this.apiCode = apiCode;
  }
}

let directConfig;
export function configurePrivateApi(config) { directConfig = config; }
export const directFamily = () => Boolean(directConfig);

export function privateApi({ base = '', token, fetcher = globalThis.fetch, timeout, headers: extraHeaders } = {}) {
  return async function request(path, method = 'GET', body) {
    const headers = { ...(extraHeaders ?? {}) };
    const directLogin = directConfig && path === '/login';
    let url = base + '/api' + path;
    if (directConfig) {
      headers.apikey = directConfig.key;
      url = directConfig.url + (directLogin ? '/auth/v1/token?grant_type=password' : '/functions/v1/family' + path);
      if (directLogin) body = { email: body.username, password: body.password };
    }
    if (token) {
      if (directConfig && /^[a-f0-9]{64}$/.test(token)) headers['X-Sudoku-Game-Grant'] = token;
      else headers.Authorization = 'Bearer ' + token;
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const signal = timeout ? AbortSignal.timeout(timeout) : undefined;
    let result;
    let payload;
    try {
      result = await fetcher(url, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'omit', cache: 'no-store', redirect: 'error',
        ...(signal && { signal }),
      });
      payload = await result.json();
    } catch (error) {
      if (!signal?.aborted || error instanceof SyntaxError) throw error;
      if (result && !result.ok) throw new PrivateStoreError(result.status, result.statusText || 'http_error');
      // A browser may reject fetch or JSON parsing with a generic abort error.
      throw signal.reason ?? error;
    }
    if (!result.ok) {
      if (directLogin) throw new PrivateStoreError(result.status, '登录失败，请核对账号和密码。');
      const code = payload.error;
      const type = result.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
      const apiCode = type === 'application/json' && typeof code === 'string' && code.length > 0 ? code : undefined;
      throw new PrivateStoreError(result.status, code, apiCode);
    }
    if (directLogin) return { token: payload.access_token };
    return payload;
  };
}

export const queuePrefix = 'private-synthetic-v1:';
export const profilePrefix = profile => 'synthetic-profile:' + profile + ':';
const markerKey = profile => profilePrefix(profile) + 'revocation';
export function localGrantClosed(storage, grant) {
  if (!grant.profile) return false;
  const marker = storage.getItem(markerKey(grant.profile));
  return marker === 'deleted' || (marker != null && Number(marker) > grant.epoch);
}

export const starBackupKey = saveKey => saveKey + ':constellation-backup';

export function backupFamilyStars(storage, saveKey, accountEpoch) {
  const keys = saveKey === undefined ? Array.from({ length: storage.length }, (_, index) => storage.key(index)) : [saveKey];
  for (const key of keys) {
    const profile = /^synthetic-profile:([\w.-]+):account:sudoku-star-garden-v6$/.exec(key)?.[1];
    if (!profile) continue;
    let source;
    let epoch;
    try {
      const record = JSON.parse(storage.getItem(key));
      epoch = record?.epoch;
      if (accountEpoch !== undefined && accountEpoch !== epoch) continue;
      if (!Number.isSafeInteger(epoch) || epoch < 0 || localGrantClosed(storage, { profile, epoch })) continue;
      source = JSON.parse(record.local)?.constellations ?? record.starHistory;
    } catch { continue; }
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    const target = starBackupKey(key);
    let archived;
    let migrated;
    try { archived = JSON.parse(storage.getItem(target)); } catch {}
    try { migrated = JSON.parse(storage.getItem(key + ':constellations')); } catch {}
    if (archived?.epoch >= epoch || migrated?.epoch >= epoch) continue;
    const { counts, draws, last, seed, pending } = source;
    storage.setItem(target, JSON.stringify({ epoch, legacy: { counts, draws, last, seed, pending } }));
  }
}

export function clearProfileQueues(storage, profile, { epoch, deleted, queue_scopes = [] }) {
  const marker = markerKey(profile);
  const previous = storage.getItem(marker);
  if (deleted || previous !== 'deleted') {
    storage.setItem(marker, deleted ? 'deleted' : String(Math.max(Number(previous), epoch)));
  }
  const scopedPrefixes = queue_scopes.map(scope => queuePrefix + scope + ':');
  for (const key of Array.from({ length: storage.length }, (_, index) => storage.key(index))) {
    if (deleted && key !== marker && key.startsWith(profilePrefix(profile))) storage.removeItem(key);
    if (!deleted && key.startsWith(profilePrefix(profile) + 'account:')) {
      try {
        const cached = JSON.parse(storage.getItem(key));
        if (cached?.epoch < epoch || (/:(?:constellations|constellation-backup)$/.test(key) && !Number.isSafeInteger(cached?.epoch))) {
          storage.removeItem(key);
        }
      } catch { storage.removeItem(key); }
    }
    if (!key.startsWith(queuePrefix)) continue;
    let entry;
    try { entry = JSON.parse(storage.getItem(key)); } catch { continue; }
    const belongsToProfile = entry?.profile === profile && (deleted || entry.epoch < epoch);
    const belongsToLegacyGrant = !entry?.profile && scopedPrefixes.some(prefix => key.startsWith(prefix));
    if (belongsToProfile || belongsToLegacyGrant) storage.removeItem(key);
  }
}

// Store the opaque token in the current tab. The caller must explicitly restore the same
// grant after a reload to use its queue; a new grant never reads an older queue.
export function createGameQueue({ request, storage, scope, expiresAt, profile, epoch, beforeBatch, roundKeepUntil,
  onExpiredRound, recoverProfile = false, clock = Date.now }) {
  if (!storage || !/^[a-f0-9]{64}$/.test(scope) || !Number.isFinite(Date.parse(expiresAt))) {
    throw new TypeError('queue grant required');
  }
  const prefix = queuePrefix;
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
      if (!entry || (entry.keepUntil == null && entry.expires <= clock() &&
          (!key.startsWith(scopedPrefix) || !Number.isFinite(roundKeepUntil?.(entry.event.round_id))))) {
        storage.removeItem(key);
      } else if (key.startsWith(scopedPrefix) ||
          (recoverProfile && entry.account && entry.profile === profile && entry.epoch === epoch)) {
        pending.push({ key, raw, ...entry });
      }
    }
    return pending.sort((a, b) => a.event.round_id.localeCompare(b.event.round_id) ||
      (recoverProfile ? (a.event.occurred_at_utc ?? '').localeCompare(b.event.occurred_at_utc ?? '') : 0) ||
      a.event.seq - b.event.seq);
  }

  function discardRound(id) {
    for (const { key, raw, event } of entries()) {
      if (event.round_id === id && storage.getItem(key) === raw) storage.removeItem(key);
    }
    onExpiredRound?.(id);
  }

  function discardExpiredRounds() {
    const expired = new Set();
    for (const { event, keepUntil, expires } of entries()) {
      const deadline = keepUntil ?? roundKeepUntil?.(event.round_id);
      if (Number.isFinite(deadline) && (clock() > deadline || (keepUntil != null && clock() > expires))) {
        expired.add(event.round_id);
      }
    }
    for (const id of expired) discardRound(id);
  }

  function discard() {
    stopped = true;
    for (const { key } of entries()) storage.removeItem(key);
  }

  const closed = () => stopped || localGrantClosed(storage, { profile, epoch }) || clock() >= Date.parse(expiresAt);

  function enqueue(event, round, { keepUntil } = {}) {
    if (closed()) {
      discard();
      throw new Error('queue_grant_closed');
    }
    if (round?.round_id !== event?.round_id || !games.includes(round.game) || !modes.includes(round.mode)) {
      throw new TypeError('authorized round required');
    }
    eventRow(event, round, new Date(clock()).toISOString());
    discardExpiredRounds();
    const pending = entries();
    const key = scopedPrefix + event.event_id;
    const existing = storage.getItem(key);
    if (existing) {
      if (JSON.stringify(JSON.parse(existing).event) !== JSON.stringify(event)) throw new Error('queue_event_conflict');
      return;
    }
    if (pending.length >= 500) throw new Error('queue_full');
    if (keepUntil != null && clock() > keepUntil) throw new Error('away_window_expired');
    storage.setItem(key, JSON.stringify({
      event, profile, epoch, keepUntil, ...(recoverProfile ? { account: true } : {}),
      expires: Math.min(Date.parse(expiresAt), keepUntil ?? (clock() + 7 * dayMs)),
    }));
  }

  async function replay() {
    if (closed()) {
      discard();
      return { sent: 0, revoked: true };
    }
    let sent = 0;
    try {
      discardExpiredRounds();
      await request('/game/check', 'POST', {});
      while (!closed()) {
        discardExpiredRounds();
        let batch = entries().slice(0, 10);
        if (!batch.length) break;
        await beforeBatch?.(batch.map(({ event }) => event), discardRound);
        discardExpiredRounds();
        if (closed()) break;
        batch = batch.filter(({ key, raw }) => storage.getItem(key) === raw);
        if (!batch.length) continue;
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
      if (closed()) discard();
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
