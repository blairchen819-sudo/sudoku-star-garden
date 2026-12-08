import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { requireThat } from './events.js';

// One family digit code opens the family's game profile. The database keeps a
// salted scrypt hash of HMAC(key, code); the key stays in the Edge secrets, so
// a copied row or SQL history alone cannot be searched for the short code.
export const FAMILY_CODE_LENGTH = 6;
export const ENTRY_FREE_FAILURES = 5;
export const ENTRY_BASE_LOCK_MS = 30_000;
export const ENTRY_MAX_LOCK_MS = 15 * 60_000;
export const ENTRY_WINDOW_MS = 3_600_000;
export const ENTRY_WINDOW_FAILURES = 30;

const codePattern = new RegExp(`^[0-9]{${FAMILY_CODE_LENGTH}}$`);
const keyPattern = /^[a-f0-9]{64}$/;
const iso = ms => new Date(ms).toISOString();

export const validFamilyCode = code => typeof code === 'string' && codePattern.test(code);
export const validEntryKey = key => typeof key === 'string' && keyPattern.test(key);

// Codes a child could guess from the keypad layout.
export function weakFamilyCode(code) {
  if (!validFamilyCode(code)) return true;
  const digits = [...code].map(Number);
  const steps = new Set(digits.slice(1).map((digit, index) => (digit - digits[index] + 10) % 10));
  const repeats = period => digits.every((digit, index) => index < period || digit === digits[index - period]);
  // Runs (123456, 987654), few distinct digits (111111, 121212, 112211) and repeated blocks (123123).
  return (steps.size === 1 && [0, 1, 9].includes([...steps][0])) || new Set(digits).size < 3 || repeats(2) || repeats(3);
}

export function familyCodeHash(code, salt, key) {
  requireThat(validFamilyCode(code) && /^[a-f0-9]{32}$/.test(salt) && validEntryKey(key), 'invalid_input');
  const peppered = createHmac('sha256', Buffer.from(key, 'hex')).update(code).digest();
  return scryptSync(peppered, Buffer.from(salt, 'hex'), 64).toString('hex');
}

export function newFamilyCode(code, key) {
  const salt = randomBytes(16).toString('hex');
  return { salt, code_hash: familyCodeHash(code, salt, key) };
}

export function entryLockMs(failures) {
  if (failures < ENTRY_FREE_FAILURES) return 0;
  return Math.min(ENTRY_MAX_LOCK_MS, ENTRY_BASE_LOCK_MS * 2 ** (failures - ENTRY_FREE_FAILURES));
}

// Guard state after one more wrong code at `now`: consecutive failures back off
// exponentially, and the rolling hour caps total guesses from any source.
export function failedEntry(row, now) {
  const failures = row.failures + 1;
  const fresh = !row.window_start || Date.parse(row.window_start) + ENTRY_WINDOW_MS <= now;
  const windowStart = fresh ? now : Date.parse(row.window_start);
  const windowFailures = (fresh ? 0 : row.window_failures) + 1;
  let lockedUntil = entryLockMs(failures) ? now + entryLockMs(failures) : 0;
  if (windowFailures >= ENTRY_WINDOW_FAILURES) lockedUntil = Math.max(lockedUntil, windowStart + ENTRY_WINDOW_MS);
  return {
    failures, window_start: iso(windowStart), window_failures: windowFailures,
    locked_until: lockedUntil ? iso(lockedUntil) : null,
  };
}

const retryAfter = (until, now) => Math.max(1, Math.ceil((Date.parse(until) - now) / 1000));

export const familyEntryActive = sql => sql.get('SELECT 1 FROM family_entry WHERE singleton = 1 AND enabled');

const clearEntryGuard = sql => sql.run(
  'UPDATE family_entry SET failures = 0, window_start = NULL, window_failures = 0, locked_until = NULL WHERE singleton = 1');

// Parent-authenticated recovery: clears the shared guess budget without comparing
// the anonymous code. Uses the existing parent_accounts membership the game Edge
// can already SELECT; no new collection and no new role grants.
export async function unlockFamilyEntry(sql, userId) {
  requireThat(typeof userId === 'string' && userId, 'unauthenticated', 401);
  const row = await sql.get(`SELECT e.failures, e.locked_until FROM family_entry e
    JOIN profiles p ON p.id = e.profile_id
    JOIN parent_accounts a ON a.family_id = p.family_id
    WHERE e.singleton = 1 AND e.enabled AND a.user_id = ?`, userId);
  requireThat(row, 'family_not_assigned', 403);
  await clearEntryGuard(sql);
  return { unlocked: true };
}

// Runs inside the Edge request transaction. Refusals are returned rather than
// thrown so the guard update commits with them.
export async function enterFamily(store, sql, body, now, key) {
  requireThat(validEntryKey(key), 'family_entry_unavailable', 503);
  requireThat(body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 1 &&
    validFamilyCode(body.code), 'invalid_input');
  const row = await sql.get(`SELECT profile_id, salt, code_hash, generation, failures, window_start, window_failures,
    locked_until FROM family_entry WHERE singleton = 1 AND enabled`);
  requireThat(row, 'family_entry_unavailable', 503);
  // After a lock ends, consecutive failures start over so a waiting family is not
  // immediately re-locked by one more wrong guess. The rolling hour still caps total tries.
  if (row.locked_until && Date.parse(row.locked_until) <= now && row.failures) {
    await sql.run('UPDATE family_entry SET failures = 0, locked_until = NULL WHERE singleton = 1');
    row.failures = 0;
    row.locked_until = null;
  }
  // Budget check before any password work: locked requests never reach scrypt.
  if (row.locked_until && Date.parse(row.locked_until) > now) {
    return { status: 429, body: { error: 'entry_locked', retry_after_s: retryAfter(row.locked_until, now) } };
  }
  const expected = Buffer.from(row.code_hash, 'hex');
  const actual = Buffer.from(familyCodeHash(body.code, row.salt, key), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(actual, expected)) {
    const next = failedEntry(row, now);
    await sql.run(`UPDATE family_entry SET failures = ?, window_start = ?, window_failures = ?, locked_until = ?
      WHERE singleton = 1`, next.failures, next.window_start, next.window_failures, next.locked_until);
    return { status: 401, body: { error: 'entry_incorrect',
      ...(next.locked_until && { retry_after_s: retryAfter(next.locked_until, now) }) } };
  }
  if (row.failures) await sql.run('UPDATE family_entry SET failures = 0 WHERE singleton = 1');
  const profile = await sql.get('SELECT id, family_id FROM profiles WHERE id = ?', row.profile_id);
  requireThat(profile, 'family_entry_unavailable', 503);
  const grant = await store.accountSession({ family_id: profile.family_id }, profile.id);
  await sql.run('INSERT INTO family_entry_sessions (token_hash, profile_id, generation) VALUES (?, ?, ?)',
    grant.queue_scope, profile.id, row.generation);
  return { status: 200, body: grant };
}

export const familyEntryAuthorized = (sql, session) => sql.get(`SELECT 1 FROM family_entry_sessions s
  JOIN family_entry e ON e.profile_id = s.profile_id AND e.generation = s.generation
  WHERE s.token_hash = ? AND s.profile_id = ? AND e.enabled`, session.token_hash, session.profile_id);
