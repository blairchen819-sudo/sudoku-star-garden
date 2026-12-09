import { Buffer } from 'node:buffer';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { requireThat } from './events.js';
import {
  FAMILY_CODE_LENGTH, familyCodeHash, failedEntry, validEntryKey, validFamilyCode, weakFamilyCode,
} from './family-entry.js';

// Independent parent digit gate for lobby settings. Separate from the family play
// entry code and from email parent login. Play grants may open the gate; only the
// resulting parent ticket may call parent write routes.
export const PARENT_CODE_LENGTH = FAMILY_CODE_LENGTH;
export const PARENT_TICKET_TTL_MS = 15 * 60_000;
export const PARENT_GRANT_HEADER = 'x-sudoku-parent-grant';

const grantPattern = /^[a-f0-9]{64}$/;
const iso = ms => new Date(ms).toISOString();

export const validParentGrant = token => typeof token === 'string' && grantPattern.test(token);
export { validFamilyCode as validParentCode, weakFamilyCode as weakParentCode };

// Default rejects guessable codes. Restricted admin-initial for one family may pass
// { allowWeak: true } so Peter can set a household-chosen six-digit PIN once.
export function newParentCode(code, key, options = {}) {
  const allowWeak = options?.allowWeak === true;
  requireThat(validFamilyCode(code) && validEntryKey(key) && (allowWeak || !weakFamilyCode(code)), 'invalid_input');
  const salt = randomBytes(16).toString('hex');
  return { salt, code_hash: familyCodeHash(code, salt, key) };
}

const retryAfter = (until, now) => Math.max(1, Math.ceil((Date.parse(until) - now) / 1000));

const clearParentGuard = (sql, familyId) => sql.run(
  `UPDATE family_parent_codes SET failures = 0, window_start = NULL, window_failures = 0, locked_until = NULL
   WHERE family_id = ?`, familyId);

export async function unlockParentCode(sql, familyId) {
  requireThat(typeof familyId === 'string' && familyId, 'family_not_assigned', 403);
  const row = await sql.get('SELECT family_id FROM family_parent_codes WHERE family_id = ? AND enabled', familyId);
  requireThat(row, 'parent_code_unavailable', 503);
  await clearParentGuard(sql, familyId);
  return { unlocked: true };
}

export async function openParentGate(sql, gameSession, body, now, key) {
  requireThat(validEntryKey(key), 'parent_code_unavailable', 503);
  requireThat(gameSession?.family_id && gameSession.profile_id, 'account_session_required', 403);
  requireThat(body && typeof body === 'object' && !Array.isArray(body) &&
    Object.keys(body).length === 1 && validFamilyCode(body.code), 'invalid_input');
  const row = await sql.get(`SELECT family_id, salt, code_hash, generation, failures, window_start,
    window_failures, locked_until FROM family_parent_codes WHERE family_id = ? AND enabled`, gameSession.family_id);
  requireThat(row, 'parent_code_unavailable', 503);
  if (row.locked_until && Date.parse(row.locked_until) <= now && row.failures) {
    await sql.run('UPDATE family_parent_codes SET failures = 0, locked_until = NULL WHERE family_id = ?', row.family_id);
    row.failures = 0;
    row.locked_until = null;
  }
  if (row.locked_until && Date.parse(row.locked_until) > now) {
    return { status: 429, body: { error: 'parent_locked', retry_after_s: retryAfter(row.locked_until, now) } };
  }
  const expected = Buffer.from(row.code_hash, 'hex');
  const actual = Buffer.from(familyCodeHash(body.code, row.salt, key), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(actual, expected)) {
    const next = failedEntry(row, now);
    await sql.run(`UPDATE family_parent_codes SET failures = ?, window_start = ?, window_failures = ?, locked_until = ?
      WHERE family_id = ?`, next.failures, next.window_start, next.window_failures, next.locked_until, row.family_id);
    return { status: 401, body: { error: 'parent_incorrect',
      ...(next.locked_until && { retry_after_s: retryAfter(next.locked_until, now) }) } };
  }
  if (row.failures) await clearParentGuard(sql, row.family_id);
  const token = randomBytes(32).toString('hex');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const expiresAt = iso(now + PARENT_TICKET_TTL_MS);
  await sql.run(`INSERT INTO family_parent_sessions (token_hash, family_id, generation, expires_at, profile_id)
    VALUES (?, ?, ?, ?, ?)`, tokenHash, row.family_id, row.generation, expiresAt, gameSession.profile_id);
  return {
    status: 200,
    body: { token, family_id: row.family_id, profile: gameSession.profile_id, expires_at: expiresAt, parent: true },
  };
}

export async function parentDigitSession(sql, token, now) {
  requireThat(validParentGrant(token), 'unauthenticated', 401);
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const row = await sql.get(`SELECT s.family_id, s.profile_id, s.expires_at FROM family_parent_sessions s
    JOIN family_parent_codes c ON c.family_id = s.family_id AND c.generation = s.generation
    WHERE s.token_hash = ? AND c.enabled`, tokenHash);
  requireThat(row, 'session_revoked', 403);
  requireThat(Date.parse(row.expires_at) > now, 'session_revoked', 403);
  return { family_id: row.family_id, profile_id: row.profile_id, digit: true };
}
