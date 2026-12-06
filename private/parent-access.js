import { requireThat, shape } from './events.js';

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
