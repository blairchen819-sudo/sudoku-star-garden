// Deno / Edge Runtime check: POST /family/entry must work without a Node Buffer global.
// Usage: deno run --allow-read --allow-env scripts/family-entry-deno-check.mjs
delete globalThis.Buffer;

const { enterFamily, newFamilyCode } = await import('../private/family-entry.js');

const key = 'a1'.repeat(32);
const code = '274915';
const { salt, code_hash, public_id } = newFamilyCode(code, key);
const rows = new Map([[public_id, {
  public_id, profile_id: 'p1', salt, code_hash, generation: 1,
  failures: 0, window_start: null, window_failures: 0, locked_until: null,
}]]);
const sql = {
  get(query, ...args) {
    if (query.includes('FROM family_code_entries') && query.includes('public_id = ?')) return rows.get(args[0]) ?? null;
    if (query.includes('FROM profiles')) return { id: 'p1', family_id: 'f1' };
    return null;
  },
  run() {},
};
const store = {
  accountSession: async () => ({
    account: true, collect: false, epoch: 1,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    profile: 'p1', queue_scope: 'q'.repeat(64), token: 't'.repeat(64),
  }),
};

const wrong = await enterFamily(store, sql, { public_id, code: '000000' }, Date.now(), key);
if (wrong.status !== 401 || wrong.body.error !== 'entry_incorrect') {
  throw new Error('expected wrong-code 401, got ' + JSON.stringify(wrong));
}
const ok = await enterFamily(store, sql, { public_id, code }, Date.now(), key);
if (ok.status !== 200 || ok.body.profile !== 'p1') {
  throw new Error('expected digit entry 200, got ' + JSON.stringify(ok));
}
console.log(JSON.stringify({
  runtime: typeof Deno !== 'undefined' ? 'deno' : 'node',
  bufferGlobal: typeof globalThis.Buffer,
  wrong: wrong.status,
  ok: ok.status,
  profile: ok.body.profile,
}));
