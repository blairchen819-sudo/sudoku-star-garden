import { createStore } from './store-core.js';

export const collectionActivationEnv = 'SUDOKU_COLLECTION_ACTIVATION';
const activationId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function hostedStore(sql, clock, { production = true, activation, publicParent = false } = {}) {
  // Read both gates in the request transaction. Older schemas lack the
  // activation column and naturally return a closed collection policy.
  const row = await sql.get(`SELECT approved_days, to_jsonb(p)->>'collection_activation' AS activation
    FROM retention_policy p WHERE singleton = 1`);
  const days = row?.approved_days;
  const retentionDays = Number.isInteger(days) && days >= 8 && days <= 365 ? days : null;
  const allowCollection = activationId.test(activation ?? '') && activation === row?.activation;
  return createStore(sql, clock, { production, accountSync: true, allowCollection, retentionDays,
    manageRetentionPolicy: false, atomicSudoku: true, publicParent });
}
