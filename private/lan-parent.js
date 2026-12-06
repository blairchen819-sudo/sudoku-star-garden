import { RequestError, requireThat, shape } from './events.js';
import { hostedStore } from './hosted-store.js';
import { bearer } from './supabase-auth.js';

export const lanPrivileges = {
  parent_accounts: ['SELECT'], game_accounts: ['SELECT'], sessions: ['SELECT'], rounds: ['SELECT'],
  events: ['SELECT'], retention_policy: ['SELECT'], away_slots: ['SELECT'], observation_assignments: ['SELECT'],
  profiles: ['SELECT', 'UPDATE', 'DELETE'], play_rounds: ['SELECT', 'INSERT'],
  play_state: ['SELECT', 'INSERT', 'UPDATE'], game_limits: ['SELECT', 'INSERT', 'UPDATE'],
};

export async function lanParentService(sql, auth, { clock = Date.now, collectionActivation = () => undefined, ...options } = {}) {
  const currentStore = () => hostedStore(sql, clock, { ...options, activation: collectionActivation(), lanParent: true });
  const store = await sql.transaction(currentStore);
  async function withParent(header, work) {
    const user = await auth.identity(bearer(header));
    return sql.transaction(async () => {
      const session = await sql.get('SELECT family_id FROM parent_accounts WHERE user_id = ?', user);
      requireThat(session, 'family_not_assigned', 403);
      return work(session, await currentStore());
    });
  }
  const scope = async (session, profile) => {
    const row = await sql.get('SELECT enabled FROM profiles p LEFT JOIN game_accounts a ON p.id = a.profile_id WHERE p.family_id = ? AND p.id = ?',
      session.family_id, profile);
    if (!row) throw new RequestError(404, 'profile_not_found');
    return { assigned: row.enabled !== null, enabled: row.enabled === true };
  };
  return {
    store, withParent, policy: () => sql.transaction(async () => (await currentStore()).policy),
    async login(body) {
      const grant = await auth.login(body);
      await withParent('Bearer ' + grant.token, () => null);
      return grant;
    },
    async gameAccess(session, profile, body) {
      const state = await scope(session, profile);
      if (body === undefined) return state;
      shape(body, { enabled: value => typeof value === 'boolean' });
      requireThat(typeof body.enabled === 'boolean');
      requireThat(state.assigned, 'game_account_not_assigned', 409);
      if (state.enabled !== body.enabled) {
        await sql.run('UPDATE game_accounts SET enabled = ? WHERE profile_id = ?', body.enabled, profile);
        await sql.run('UPDATE profiles SET epoch = epoch + 1 WHERE id = ?', profile);
      }
      return { assigned: true, enabled: body.enabled };
    },
  };
}
