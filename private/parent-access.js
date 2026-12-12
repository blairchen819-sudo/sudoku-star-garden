import { createHash, randomBytes } from 'node:crypto';
import { requireThat, shape } from './events.js';

export async function parentPlayAccess(sql, session, profile, body) {
  const row = await sql.get('SELECT parent_play_enabled AS enabled, epoch FROM profiles WHERE family_id = ? AND id = ?',
    session.family_id, profile);
  requireThat(row, 'profile_not_found', 404);
  if (body === undefined) return row;
  shape(body, { enabled: value => typeof value === 'boolean' });
  requireThat(typeof body.enabled === 'boolean');
  if (row.enabled === body.enabled) return row;
  await sql.run('UPDATE profiles SET parent_play_enabled = ?, epoch = epoch + 1 WHERE id = ?', body.enabled, profile);
  return { enabled: body.enabled, epoch: row.epoch + 1 };
}

export async function parentPlaySession(store, sql, session, user, profile) {
  requireThat(store.policy.accountSync, 'account_sync_disabled', 403);
  const { enabled } = await parentPlayAccess(sql, session, profile);
  requireThat(enabled, 'account_sync_disabled', 403);
  const token = randomBytes(32).toString('hex');
  const queue_scope = createHash('sha256').update(token).digest('hex');
  const grant = await sql.get('SELECT * FROM issue_parent_play(?, ?, ?)', user, profile, queue_scope);
  requireThat(grant, 'session_revoked', 403);
  return { token, queue_scope, profile, account: true, epoch: grant.epoch, expires_at: grant.expires_at,
    collect: store.policy.collectionEnabled && Boolean(grant.consent) };
}

export async function gameAccess(sql, session, profile, body) {
  const row = await sql.get(`SELECT a.enabled FROM profiles p LEFT JOIN game_accounts a ON p.id = a.profile_id
    WHERE p.family_id = ? AND p.id = ?`, session.family_id, profile);
  requireThat(row, 'profile_not_found', 404);
  const state = { assigned: row.enabled !== null, enabled: row.enabled === true };
  if (body === undefined) return state;
  shape(body, { enabled: value => typeof value === 'boolean' });
  requireThat(typeof body.enabled === 'boolean');
  requireThat(state.assigned, 'game_account_not_assigned', 409);
  if (state.enabled !== body.enabled) {
    await sql.run('UPDATE game_accounts SET enabled = ? WHERE profile_id = ?', body.enabled, profile);
    await sql.run('UPDATE profiles SET epoch = epoch + 1 WHERE id = ?', profile);
  }
  return { assigned: true, enabled: body.enabled };
}
