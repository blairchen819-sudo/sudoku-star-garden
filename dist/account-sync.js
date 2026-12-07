import { exportPlaySave, localId, readFamily } from '/play/family.js';
import { backupFamilyStars, localGrantClosed, starBackupKey } from './client.js';

function equalJson(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' ||
      Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && equalJson(left[key], right[key]));
}

function comparable(snapshot) {
  // The server owns quota settings, and device clock floors stay local.
  return { ...snapshot, clockFloor: 0, wallFloor: 0, protection: { ...snapshot.protection, settings: null } };
}

const isEgg = item => item?.game === 'egg-delivery' || item?.source === 'egg-delivery';

function months(rewards, keep) {
  return Object.fromEntries(Object.entries(rewards?.months ?? {})
    .map(([month, record]) => [month, { ...record, completions: (record.completions ?? []).filter(keep) }])
    .filter(([, record]) => record.completions.length || record.redemptions?.length));
}

function withoutEgg(snapshot) {
  const base = comparable(snapshot);
  return { ...base, egg: null, rewards: { ...base.rewards, months: months(base.rewards, entry => !isEgg(entry)) },
    protection: { ...base.protection, rounds: base.protection.rounds.filter(row => !isEgg(row)) } };
}

// Egg progress from this device placed over another device's newer save. Only
// used when this device has no other changes since the save it last confirmed.
function eggOver(local, remote) {
  const next = structuredClone(remote);
  next.clockFloor = local.clockFloor;
  next.wallFloor = local.wallFloor;
  next.egg = structuredClone(local.egg);
  next.protection = { ...next.protection, settings: local.protection.settings,
    rounds: [...remote.protection.rounds.filter(row => !isEgg(row)), ...structuredClone(local.protection.rounds.filter(isEgg))] };
  const known = new Set(ledgerEntries(remote.rewards).map(entry => entry.roundId));
  for (const [month, record] of Object.entries(local.rewards?.months ?? {})) {
    for (const entry of record.completions ?? []) {
      if (!isEgg(entry) || known.has(entry.roundId)) continue;
      next.rewards.months[month] ??= { completions: [], redemptions: [] };
      next.rewards.months[month].completions.push(structuredClone(entry));
    }
  }
  return next;
}

function ledgerEntries(rewards) {
  return Object.values(rewards?.months ?? {}).flatMap(record => record.completions ?? []);
}

function withMissingAuthority(legacy, authority) {
  return { ...authority, ...legacy,
    protection: { ...authority.protection, ...legacy.protection } };
}

function projectSave(raw) {
  const snapshot = JSON.parse(exportPlaySave(readFamily(raw, false), { includeOnline: true })).save;
  // Clock checks and observation-only changes stay local.
  snapshot.clockFloor = 0;
  snapshot.wallFloor = 0;
  return snapshot;
}

const isObservationRow = row => row?.mode === 'observation' || row?.plan?.mode === 'observation';

function mergeDeviceLocal(remoteSnapshot, previousLocalRaw, collecting) {
  if (!collecting || !previousLocalRaw) return JSON.stringify(remoteSnapshot);
  try {
    const prior = readFamily(previousLocalRaw, false);
    const next = structuredClone(remoteSnapshot);
    const obsRows = prior.protection.rounds.filter(isObservationRow);
    if (obsRows.length) {
      const existingIds = new Set(next.protection.rounds.map(row => row.round_id));
      for (const row of obsRows) {
        if (!existingIds.has(row.round_id)) next.protection.rounds.push(row);
      }
    }
    if (prior.egg?.obsSeen?.length && next.egg) {
      next.egg.obsSeen = [...new Set([...(next.egg.obsSeen ?? []), ...prior.egg.obsSeen])];
    }
    if (prior.dino?.observationDay && next.dino && !next.dino.observationDay) {
      next.dino.observationDay = prior.dino.observationDay;
    }
    if (prior.dino?.run?.variant === 'observation' && next.dino && !next.dino.run) {
      next.dino.run = prior.dino.run;
    }
    return JSON.stringify(next);
  } catch {
    return JSON.stringify(remoteSnapshot);
  }
}

const hasUpdates = record => Boolean(record.draft || record.pending || record.openings?.length);

function cachedSnapshot(raw) {
  try { return JSON.parse(raw); }
  catch { return null; }
}

function withoutConsumed(entries, ids) {
  const remaining = { ...entries };
  for (const id of ids) delete remaining[id];
  return remaining;
}

// The cached save and its outbox are written together. One frozen operation can
// be retried after a lost response while newer local play coalesces into a draft.
export function createAccountSync({ request, key, grant, beforeAdopt, changed }) {
  const empty = { epoch: grant.epoch, revision: 0, local: null, draft: null, pending: null };
  const read = () => {
    try {
      const record = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (record?.epoch === grant.epoch) return record;
    } catch { /* A damaged cache must be rehydrated from the server. */ }
    return empty;
  };
  const albumKey = key + ':constellations';
  const backupKey = starBackupKey(key);
  const active = () => !stopped && !localGrantClosed(localStorage, grant);
  function privateCopy(copyKey) {
    const copy = cachedSnapshot(localStorage.getItem(copyKey));
    return copy?.epoch === grant.epoch ? copy : undefined;
  }
  function clearPrivateCopy(copyKey) {
    const epoch = cachedSnapshot(localStorage.getItem(copyKey))?.epoch;
    if (!Number.isSafeInteger(epoch) || epoch <= grant.epoch) localStorage.removeItem(copyKey);
  }
  const put = record => {
    if (!active()) return false;
    localStorage.setItem(key, JSON.stringify(record));
    return true;
  };
  const storage = {
    getItem: () => read().local,
    setItem(_, raw, { sudokuOpening = false, starRoundId } = {}) {
      const current = read();
      const snapshot = projectSave(raw);
      const serialized = JSON.stringify(snapshot);
      if (serialized !== current.projection) notice = undefined;
      // Preserve the real opening even if the next move immediately clears or
      // undoes it, while an earlier network operation is still in flight.
      const changes = sudokuOpening
        ? { openings: [...(current.openings ?? []), snapshot], draft: null }
        : { draft: serialized === current.projection ? current.draft : snapshot };
      const starPending = starRoundId ? { ...current.starPending, [starRoundId]: true } : current.starPending;
      put({ ...current, ...changes, local: raw, projection: serialized, starPending });
      void sync().catch(() => {});
    },
  };
  function starState(record, local = cachedSnapshot(record.local), backup = privateCopy(backupKey)) {
    return { legacy: local?.constellations ?? record.starHistory ?? backup?.legacy ??
      privateCopy(albumKey)?.base, confirmed: { ...backup?.confirmed, ...record.starConfirmed },
      pending: { ...backup?.pending, ...record.starPending } };
  }

  function confirmStars(current, snapshot, discard = false) {
    const { legacy, pending, confirmed } = starState(current);
    const next = { ...confirmed };
    const waiting = discard ? {} : { ...pending };
    const completed = new Set(snapshot.completed);
    const awards = new Map(Object.values(snapshot.rewards.months).flatMap(month => month.completions
      .filter(row => row.source === 'sudoku' && row.points > 0).map(row => [row.roundId, row.at])));
    const legacyIds = new Set(Array.isArray(legacy?.pending) ? legacy.pending : []);
    for (const id of new Set([...Object.keys(pending), ...legacyIds])) {
      if (!completed.has(id) || !awards.has(id)) continue;
      next[id] = { at: awards.get(id), legacy: legacyIds.has(id) };
      delete waiting[id];
    }
    return { starConfirmed: next, starPending: waiting, starHistory: legacy };
  }

  function readStars() {
    const record = read();
    const local = cachedSnapshot(record.local);
    const receipt = Object.hasOwn(record, 'base') ? record.base : local;
    if (!Array.isArray(receipt?.completed) || !receipt.rewards?.months || hasUpdates(record)) return starState(record, local);
    const { starHistory, starConfirmed, starPending } = confirmStars(record, receipt);
    return { legacy: starHistory, confirmed: starConfirmed, pending: starPending };
  }

  function clearStars(ids) {
    if (!active()) return;
    const record = read();
    const rawBackup = localStorage.getItem(backupKey);
    const copy = cachedSnapshot(rawBackup);
    const backup = copy?.epoch === grant.epoch ? copy : null;
    if (record !== empty && (backup || ids.length)) {
      const { legacy, confirmed, pending } = starState(record, undefined, backup);
      if (!put({ ...record, starHistory: legacy, starConfirmed: withoutConsumed(confirmed, ids),
        starPending: withoutConsumed(pending, ids) })) return;
    }
    if (!active() || localStorage.getItem(backupKey) !== rawBackup) return;
    if (!backup) {
      clearPrivateCopy(backupKey);
      return;
    }
    const { legacy, confirmed, pending, ...remaining } = backup;
    if (record === empty) {
      const owed = withoutConsumed(confirmed, ids);
      const waiting = withoutConsumed(pending, ids);
      if (legacy !== undefined) remaining.legacy = legacy;
      if (Object.keys(owed).length) remaining.confirmed = owed;
      if (Object.keys(waiting).length) remaining.pending = waiting;
    }
    if (Object.keys(remaining).length === 1) localStorage.removeItem(backupKey);
    else if (!equalJson(remaining, backup)) localStorage.setItem(backupKey, JSON.stringify(remaining));
  }

  let pulling;
  let notice;
  let stopped = false;
  const lock = (work) => navigator.locks.request(key + ':sync', work);

  async function adopt(remote, failure, equivalent = false) {
    await beforeAdopt(remote.snapshot);
    if (!active()) return;
    const current = read();
    if (equivalent && (current.draft || current.openings?.length)) {
      // Edits made during the request still need to be sent.
      put({ ...current, ...confirmStars(current, remote.snapshot), revision: remote.revision, pending: null, base: remote.snapshot });
      return;
    }
    if (!failure && !equivalent && (hasUpdates(current) || remote.revision < current.revision)) return;
    const local = mergeDeviceLocal(remote.snapshot, current.local, Boolean(grant.collect));
    // Use the same projection for the baseline and for subsequent writes.
    put({ ...empty, ...confirmStars(current, remote.snapshot, Boolean(failure)),
      revision: remote.revision, local, projection: JSON.stringify(projectSave(local)), base: remote.snapshot });
    if (equivalent) notice = undefined;
    if (failure) notice = ({
      save_conflict: '其他设备或家长先更新了档案，待送的本机改动未生效。',
      settlement_expired: '本局已过结算时限，待送的本机改动未生效。',
      game_paused: '家长已暂停游戏，待送的本机改动未生效。',
      redemption_rejected: '兑换条件有变化，待送的本机改动未生效。',
    })[failure] ?? '待送存档未通过验证，已载入家庭档案。';
    changed();
  }

  async function exchange() {
    if (active()) backupFamilyStars(localStorage, key, grant.epoch);
    while (active()) {
      let record = read();
      if (!hasUpdates(record)) {
        const remote = await request('/game/play-state');
        if (!active()) return;
        record = read();
        if (!hasUpdates(record) && (!cachedSnapshot(record.local) || remote.revision > record.revision)) await adopt(remote);
        // A local opening may arrive during the remote read. Its events
        // cannot attach until the save operation has committed.
        if (!hasUpdates(read())) return true;
        continue;
      }
      if (!record.pending) {
        const [opening, ...openings] = record.openings ?? [];
        record = { ...record, openings, draft: opening ? record.draft : null,
          pending: { operation_id: localId(), revision: record.revision, snapshot: opening ?? record.draft } };
        put(record);
      }
      try {
        const { revision, duplicate } = await request('/game/play-state', 'PUT', record.pending);
        if (!active()) return;
        const rebased = revision !== record.pending.revision + 1 || (duplicate && revision > record.pending.revision);
        if (rebased) {
          let remote;
          if (duplicate && revision === record.pending.revision + 1) {
            remote = await request('/game/play-state');
            if (!active()) return;
            if (remote.revision === revision &&
                equalJson(comparable(record.pending.snapshot), comparable(remote.snapshot))) {
              await adopt(remote, undefined, true);
              continue;
            }
          }
          const latest = read();
          put({ ...latest, pending: null, base: latest.base ?? null });
          if (!hasUpdates(read())) {
            remote ??= await request('/game/play-state');
            if (active() && !hasUpdates(read())) await adopt(remote, undefined, true);
          }
        } else {
          const latest = read();
          const acceptedStars = confirmStars(latest, record.pending.snapshot);
          put({ ...latest, ...acceptedStars, revision, pending: null, base: record.pending.snapshot });
          if (!equalJson(latest.starConfirmed ?? {}, acceptedStars.starConfirmed)) changed();
        }
      } catch (error) {
        if (!active()) return;
        if (![400, 409, 413].includes(error.status)) throw error;
        const remote = await request('/game/play-state');
        if (!active()) return;
        if (error.message === 'save_conflict' &&
            equalJson(comparable(record.pending.snapshot), comparable(remote.snapshot))) {
          await adopt(remote, undefined, true);
        } else if (error.status === 409 && error.message === 'round_history_changed' &&
            remote.revision === record.pending.revision && remote.snapshot.egg &&
            !Object.hasOwn(record.pending.snapshot, 'egg')) {
          const legacy = record.pending.snapshot;
          const snapshot = eggOver(remote.snapshot, withMissingAuthority(legacy, remote.snapshot));
          snapshot.clockFloor = legacy.clockFloor;
          snapshot.wallFloor = legacy.wallFloor;
          const latest = read();
          const raw = cachedSnapshot(latest.local);
          const local = raw ? JSON.stringify(withMissingAuthority(raw, remote.snapshot)) : latest.local;
          put({ ...latest, local, pending: { operation_id: localId(), revision: remote.revision, snapshot } });
        } else if (error.message === 'save_conflict' && record.base &&
            equalJson(withoutEgg(record.pending.snapshot), withoutEgg(record.base)) &&
            !equalJson(withoutEgg(record.pending.snapshot), withoutEgg(remote.snapshot))) {
          // Send the egg progress again on top of the other device's changes;
          // the base stays, so a second conflict is not rebased again.
          put({ ...read(), pending: { operation_id: localId(), revision: record.pending.revision,
            snapshot: eggOver(record.pending.snapshot, remote.snapshot) } });
        } else {
          await adopt(remote, error.message);
          return false;
        }
      }
    }
  }

  function sync() {
    pulling ??= lock(exchange).finally(() => { pulling = undefined; });
    return pulling;
  }
  function clear() {
    stopped = true;
    if (!localGrantClosed(localStorage, grant)) return;
    if (read() !== empty) localStorage.removeItem(key);
    for (const copyKey of [albumKey, backupKey]) clearPrivateCopy(copyKey);
  }
  return { storage, sync, clear, readStars, clearStars, notice: () => notice, pending: () => hasUpdates(read()) };
}
