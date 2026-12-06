import { createStore } from './store-core.js';

export async function hostedStore(sql, clock, { production = true, allowCollection = false, lanParent = false } = {}) {
  const retentionDays = (await sql.get('SELECT approved_days FROM retention_policy WHERE singleton = 1'))?.approved_days ?? null;
  return createStore(sql, clock, { production, accountSync: true, allowCollection, retentionDays,
    manageRetentionPolicy: false, atomicSudoku: true, lanParent });
}
