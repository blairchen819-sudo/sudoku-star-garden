import { exportPlaySave, localId, readFamily } from './play/family.js';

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
      // Clock-only saves keep the same projection. Uploading them makes every
      // tap wait on the family save and then reload this page's own board.
      if (sudokuOpening || serialized !== current.projection) void sync().catch(() => {});
    },
  };
  let pulling;
  let notice;
  let stopped = false;
  const lock = (work) => navigator.locks.request(key + ':sync', work);

  async function resumeRounds(snapshot) {
    try { await beforeAdopt(snapshot); } catch { /* Round recovery reports status through its callback. */ }
  }

  async function adopt(remote, failure, equivalent = false) {
    if (stopped) return;
    const current = read();
    if (!failure && remote.revision < current.revision) {
      await resumeRounds(remote.snapshot);
      return;
    }
    if (equivalent && (current.draft || current.openings?.length)) {
      // Edits made during the request still need to be sent.
      put({ ...current, revision: remote.revision, pending: null, base: remote.snapshot });
      await resumeRounds(remote.snapshot);
      return;
    }
    if (!failure && !equivalent && hasUpdates(current)) {
      await resumeRounds(remote.snapshot);
      return;
    }
    const local = mergeDeviceLocal(remote.snapshot, current.local, Boolean(grant.collect));
    // Use the same projection for the baseline and for subsequent writes.
    put({ ...empty, revision: remote.revision, local, projection: JSON.stringify(projectSave(local)), base: remote.snapshot });
    if (equivalent) notice = undefined;
    if (failure) notice = ({
      save_conflict: '其他设备或家长先更新了档案，待送的本机改动未生效。',
      settlement_expired: '本局已过结算时限，待送的本机改动未生效。',
      game_paused: '家长已暂停游戏，待送的本机改动未生效。',
      redemption_rejected: '兑换条件有变化，待送的本机改动未生效。',
    })[failure] ?? '待送存档未通过验证，已载入家庭档案。';
    changed({ rejected: Boolean(failure) });
    // Round resume talks to the server. The save is already local, so login can draw first.
    await resumeRounds(remote.snapshot);
  }

  async function exchange() {
    while (!stopped) {
      let record = read();
      if (!hasUpdates(record)) {
        const remote = await request('/game/play-state');
        if (stopped) return;
        record = read();
        let adopted = false;
        if (!hasUpdates(record) && (record.local === null || remote.revision > record.revision)) {
          await adopt(remote);
          adopted = true;
        }
        // A local opening may arrive during the remote read. Its events
        // cannot attach until the save operation has committed.
        if (!hasUpdates(read())) {
          // Same-revision reads skip adoption; a fresh page still needs to attach cached rounds.
          if (!adopted && read().local) await resumeRounds(projectSave(read().local));
          return true;
        }
        continue;
      }
      if (!record.pending) {
        const [opening, ...openings] = record.openings ?? [];
        record = { ...record, openings, draft: opening ? record.draft : null,
          pending: { operation_id: localId(), revision: record.revision, snapshot: opening ?? record.draft } };
        put(record);
      }
      try {
        const { revision, credits } = await request('/game/play-state', 'PUT', record.pending);
        if (stopped) return;
        const latest = read();
        // A receipt one past the frozen revision means this operation itself
        // committed on that revision, even when it is a replay after a lost response.
        if (revision === record.pending.revision + 1) {
          put({ ...latest, revision, pending: null, base: record.pending.snapshot });
          if (credits) {
            const remote = await request('/game/play-state');
            if (!stopped && (!hasUpdates(read()) ||
                equalJson(comparable(record.pending.snapshot), comparable(remote.snapshot)))) {
              await adopt(remote, undefined, true);
            }
          }
        } else {
          // Rebased onto another device's save. Parent-credit rebases report `credits`
          // so queued drafts can continue from that revision on both old and new tabs;
          // other rebases keep the stale revision so the server still guards newer edits.
          put({ ...latest, pending: null, ...(credits ? { revision } : {}) });
          const remote = await request('/game/play-state');
          if (stopped) return;
          if (!hasUpdates(read()) || equalJson(comparable(record.pending.snapshot), comparable(remote.snapshot))) {
            await adopt(remote, undefined, true);
          }
        }
      } catch (error) {
        if (![400, 409, 413].includes(error.status)) throw error;
        const remote = await request('/game/play-state');
        if (stopped) return;
        if (error.message === 'save_conflict' &&
            equalJson(comparable(record.pending.snapshot), comparable(remote.snapshot))) {
          await adopt(remote, undefined, true);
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
    if (read() !== empty) localStorage.removeItem(key);
  }
  return { storage, sync, clear, notice: () => notice, pending: () => hasUpdates(read()) };
}
