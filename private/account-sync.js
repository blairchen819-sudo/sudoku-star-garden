import { exportPlaySave, localId, readFamily } from '/play/family.js';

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
  const put = record => localStorage.setItem(key, JSON.stringify(record));
  const storage = {
    getItem: () => read().local,
    setItem(_, raw, { sudokuOpening = false } = {}) {
      const current = read();
      const snapshot = projectSave(raw);
      const serialized = JSON.stringify(snapshot);
      if (serialized !== current.projection) notice = undefined;
      // Preserve the real opening even if the next move immediately clears or
      // undoes it, while an earlier network operation is still in flight.
      const changes = sudokuOpening
        ? { openings: [...(current.openings ?? []), snapshot], draft: null }
        : { draft: serialized === current.projection ? current.draft : snapshot };
      put({ ...current, ...changes, local: raw, projection: serialized });
      void sync().catch(() => {});
    },
  };
  let pulling;
  let notice;
  let stopped = false;
  const lock = (work) => navigator.locks.request(key + ':sync', work);

  async function adopt(remote, failure, equivalent = false) {
    await beforeAdopt(remote.snapshot);
    if (stopped) return;
    const current = read();
    if (equivalent && (current.draft || current.openings?.length)) {
      // Edits made during the request still need to be sent.
      put({ ...current, revision: remote.revision, pending: null });
      return;
    }
    if (!failure && !equivalent && (hasUpdates(current) || remote.revision < current.revision)) return;
    const local = mergeDeviceLocal(remote.snapshot, current.local, Boolean(grant.collect));
    // Use the same projection for the baseline and for subsequent writes.
    put({ ...empty, revision: remote.revision, local, projection: JSON.stringify(projectSave(local)) });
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
    while (!stopped) {
      let record = read();
      if (!hasUpdates(record)) {
        const remote = await request('/game/play-state');
        if (stopped) return;
        record = read();
        if (!hasUpdates(record) && (record.local === null || remote.revision > record.revision)) await adopt(remote);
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
        if (stopped) return;
        const rebased = revision !== record.pending.revision + 1 || (duplicate && revision > record.pending.revision);
        const latest = read();
        if (rebased) {
          put({ ...latest, pending: null });
          if (!hasUpdates(read())) {
            const remote = await request('/game/play-state');
            if (!stopped && !hasUpdates(read())) await adopt(remote, undefined, true);
          }
        } else {
          put({ ...latest, revision, pending: null });
        }
      } catch (error) {
        if (![400, 409, 413].includes(error.status)) throw error;
        const remote = await request('/game/play-state');
        if (error.message === 'save_conflict' &&
            equalJson(comparable(record.pending.snapshot), comparable(remote.snapshot))) {
          await adopt(remote, undefined, true);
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
    if (read() !== empty) localStorage.removeItem(key);
  }
  return { storage, sync, clear, notice: () => notice, pending: () => hasUpdates(read()) };
}
