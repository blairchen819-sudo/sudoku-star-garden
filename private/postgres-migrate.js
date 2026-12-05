import { readFileSync } from 'node:fs';
import { isRestrictedPostgresRole, localPostgresUrl, lockNamespace, privateIdentifier } from './sql-session.js';

const ddl = readFileSync(new URL('./schema.postgres.sql', import.meta.url), 'utf8');
const privileges = {
  retention_policy: 'SELECT, INSERT, UPDATE',
  families: 'SELECT, INSERT',
  profiles: 'SELECT, INSERT, UPDATE, DELETE',
  sessions: 'SELECT, INSERT, DELETE',
  rounds: 'SELECT, INSERT, DELETE',
  session_rounds: 'SELECT, INSERT',
  events: 'SELECT, INSERT',
  game_limits: 'SELECT, INSERT, UPDATE',
  observation_assignments: 'SELECT, INSERT',
  dino_observation_seen: 'SELECT, INSERT',
  away_slots: 'SELECT, INSERT, UPDATE, DELETE',
  paired_devices: 'SELECT, INSERT',
  revoked_devices: 'SELECT, INSERT, DELETE',
};
const apiRoles = ['anon', 'authenticated', 'authenticator', 'service_role'];

export async function migratePostgres({ migrationUrl, schema = 'family_private', appRole }) {
  const namespace = privateIdentifier(schema);
  const app = privateIdentifier(appRole);
  if (apiRoles.includes(appRole)) throw new Error('Use a dedicated server-only role for the private store');

  const { default: pg } = await import('pg');
  const url = localPostgresUrl(migrationUrl, 'PRIVATE_STORE_PG_MIGRATION_URL');
  const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query('BEGIN');
    await lockNamespace(client, schema);
    const { rows: [migration] } = await client.query('SELECT current_user AS name');
    if (migration.name === appRole || !await isRestrictedPostgresRole(client, appRole)) {
      throw new Error('The application role must exist and have no elevated attributes or role memberships');
    }
    await client.query('CREATE SCHEMA IF NOT EXISTS ' + namespace);
    const { rows: [owner] } = await client.query(`SELECT nspowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) AS owned
      FROM pg_namespace WHERE nspname = $1`, [schema]);
    if (!owner.owned) throw new Error('The migration role must own the dedicated schema');
    await client.query('SET LOCAL search_path TO ' + namespace + ', pg_catalog, pg_temp');
    await client.query(ddl);
    const { rows: api } = await client.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1)', [apiRoles]);
    const revoked = ['PUBLIC', app, ...api.map(row => privateIdentifier(row.rolname))].join(', ');
    await client.query(`REVOKE ALL ON SCHEMA ${namespace} FROM ${revoked};
      REVOKE ALL ON ALL TABLES IN SCHEMA ${namespace} FROM ${revoked};
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${namespace} FROM ${revoked};
      GRANT USAGE ON SCHEMA ${namespace} TO ${app};`);
    for (const [table, operations] of Object.entries(privileges)) {
      await client.query(`GRANT ${operations} ON ${namespace}.${table} TO ${app}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}
