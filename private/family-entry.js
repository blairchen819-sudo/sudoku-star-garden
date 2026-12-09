import { Buffer } from 'node:buffer';
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { requireThat } from './events.js';

// Independent digit-code entry for one configured family profile. Other families
// keep email play login and parent settings unchanged. The DB stores only a
// salted scrypt hash of HMAC(key, code); the key stays in Edge secrets.
export const FAMILY_CODE_LENGTH = 6;
export const ENTRY_FREE_FAILURES = 5;
export const ENTRY_BASE_LOCK_MS = 30_000;
export const ENTRY_MAX_LOCK_MS = 15 * 60_000;
export const ENTRY_WINDOW_MS = 3_600_000;
export const ENTRY_WINDOW_FAILURES = 30;

const codePattern = new RegExp(`^[0-9]{${FAMILY_CODE_LENGTH}}$`);
const keyPattern = /^[a-f0-9]{64}$/;
const publicIdPattern = /^[a-f0-9]{32}$/;
const iso = ms => new Date(ms).toISOString();

export const validFamilyCode = code => typeof code === 'string' && codePattern.test(code);
export const validEntryKey = key => typeof key === 'string' && keyPattern.test(key);
export const validEntryPublicId = id => typeof id === 'string' && publicIdPattern.test(id);

export function weakFamilyCode(code) {
  if (!validFamilyCode(code)) return true;
  const digits = [...code].map(Number);
  const steps = new Set(digits.slice(1).map((digit, index) => (digit - digits[index] + 10) % 10));
  const repeats = period => digits.every((digit, index) => index < period || digit === digits[index - period]);
  return (steps.size === 1 && [0, 1, 9].includes([...steps][0])) || new Set(digits).size < 3 || repeats(2) || repeats(3);
}

export function familyCodeHash(code, salt, key) {
  requireThat(validFamilyCode(code) && /^[a-f0-9]{32}$/.test(salt) && validEntryKey(key), 'invalid_input');
  const peppered = createHmac('sha256', Buffer.from(key, 'hex')).update(code).digest();
  return scryptSync(peppered, Buffer.from(salt, 'hex'), 64).toString('hex');
}

export function newFamilyCode(code, key) {
  const salt = randomBytes(16).toString('hex');
  return { salt, code_hash: familyCodeHash(code, salt, key), public_id: randomBytes(16).toString('hex') };
}

export function entryLockMs(failures) {
  if (failures < ENTRY_FREE_FAILURES) return 0;
  return Math.min(ENTRY_MAX_LOCK_MS, ENTRY_BASE_LOCK_MS * 2 ** (failures - ENTRY_FREE_FAILURES));
}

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

const clearEntryGuard = (sql, publicId) => sql.run(
  `UPDATE family_code_entries SET failures = 0, window_start = NULL, window_failures = 0, locked_until = NULL
   WHERE public_id = ?`, publicId);

// Parent-authenticated recovery for entries that belong to the parent's family.
// Uses the same public_parent_accounts gate as parent settings. The public site
// never ships a family public_id; parents discover only their own entry.
export async function familyEntryForParent(sql, familyId) {
  requireThat(typeof familyId === 'string' && familyId, 'family_not_assigned', 403);
  const row = await sql.get(`SELECT e.public_id FROM family_code_entries e
    JOIN profiles p ON p.id = e.profile_id
    WHERE e.enabled AND p.family_id = ?
    ORDER BY e.public_id LIMIT 1`, familyId);
  return { public_id: row?.public_id ?? null };
}

export async function unlockFamilyEntry(sql, familyId, publicId) {
  requireThat(typeof familyId === 'string' && familyId, 'family_not_assigned', 403);
  requireThat(validEntryPublicId(publicId), 'invalid_input');
  const row = await sql.get(`SELECT e.public_id FROM family_code_entries e
    JOIN profiles p ON p.id = e.profile_id
    WHERE e.public_id = ? AND e.enabled AND p.family_id = ?`, publicId, familyId);
  requireThat(row, 'family_not_assigned', 403);
  await clearEntryGuard(sql, publicId);
  return { unlocked: true };
}

export async function enterFamily(store, sql, body, now, key, rootPublicId = '') {
  requireThat(validEntryKey(key), 'family_entry_unavailable', 503);
  requireThat(body && typeof body === 'object' && !Array.isArray(body) && validFamilyCode(body.code), 'invalid_input');
  const keys = Object.keys(body);
  let publicId = '';
  if (keys.length === 2 && Object.hasOwn(body, 'public_id') && Object.hasOwn(body, 'code') &&
      validEntryPublicId(body.public_id)) {
    // Explicit /join/?e=… keeps targeting one configured profile.
    publicId = body.public_id;
  } else if (keys.length === 1 && keys[0] === 'code') {
    // Formal site root posts only the digit code. The bound public_id stays in
    // Edge secrets (SUDOKU_FAMILY_ENTRY_ROOT_PUBLIC_ID) and never ships in static files.
    requireThat(validEntryPublicId(rootPublicId), 'family_entry_unavailable', 503);
    publicId = rootPublicId;
  } else {
    requireThat(false, 'invalid_input');
  }
  const row = await sql.get(`SELECT public_id, profile_id, salt, code_hash, generation, failures, window_start,
    window_failures, locked_until FROM family_code_entries WHERE public_id = ? AND enabled`, publicId);
  requireThat(row, 'family_entry_unavailable', 503);
  if (row.locked_until && Date.parse(row.locked_until) <= now && row.failures) {
    await sql.run('UPDATE family_code_entries SET failures = 0, locked_until = NULL WHERE public_id = ?', row.public_id);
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
    await sql.run(`UPDATE family_code_entries SET failures = ?, window_start = ?, window_failures = ?, locked_until = ?
      WHERE public_id = ?`, next.failures, next.window_start, next.window_failures, next.locked_until, row.public_id);
    return { status: 401, body: { error: 'entry_incorrect',
      ...(next.locked_until && { retry_after_s: retryAfter(next.locked_until, now) }) } };
  }
  if (row.failures) await sql.run('UPDATE family_code_entries SET failures = 0 WHERE public_id = ?', row.public_id);
  const profile = await sql.get('SELECT id, family_id FROM profiles WHERE id = ?', row.profile_id);
  requireThat(profile, 'family_entry_unavailable', 503);
  const grant = await store.accountSession({ family_id: profile.family_id }, profile.id);
  await sql.run('INSERT INTO family_code_sessions (token_hash, profile_id, generation) VALUES (?, ?, ?)',
    grant.queue_scope, profile.id, row.generation);
  return { status: 200, body: grant };
}

export const familyCodeAuthorized = (sql, session) => sql.get(`SELECT 1 FROM family_code_sessions s
  JOIN family_code_entries e ON e.profile_id = s.profile_id AND e.generation = s.generation
  WHERE s.token_hash = ? AND s.profile_id = ? AND e.enabled`, session.token_hash, session.profile_id);
