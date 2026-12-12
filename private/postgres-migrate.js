import { readFileSync, readdirSync } from 'node:fs';
import { postgresConnection, PostgresSetupError } from './postgres-connection.js';
import { assertPrivateSchema, apiRoles, isRestrictedPostgresRole, tablePrivileges } from './postgres-policy.js';
import { lockNamespace, privateIdentifier } from './sql-session.js';

const migrationDirectory = new URL('./migrations/', import.meta.url);
const migrations = readdirSync(migrationDirectory).filter(name => /^\d{3}-[a-z0-9-]+\.sql$/.test(name)).sort();

export async function migratePostgres({ migrationUrl, schema = 'family_private', appRole, production, caFile }) {
  const namespace = privateIdentifier(schema);
  const app = privateIdentifier(appRole);
  if (apiRoles.includes(appRole)) throw new PostgresSetupError('Use a dedicated server-only role for the private store');

  const { default: pg } = await import('pg');
  const client = new pg.Client(postgresConnection(migrationUrl, 'PRIVATE_STORE_PG_MIGRATION_URL', { production, caFile }));
  try {
    await client.connect();
    await client.query('BEGIN');
    await client.query('SET LOCAL search_path TO pg_catalog, pg_temp');
    await lockNamespace(client, schema);
    const { rows: [migration] } = await client.query('SELECT current_user AS name');
    if (migration.name === appRole || !await isRestrictedPostgresRole(client, appRole)) {
      throw new PostgresSetupError('Use distinct migration and restricted application roles');
    }
    const { rows: [owner] } = await client.query(`SELECT nspowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) AS owned
      FROM pg_namespace WHERE nspname = $1`, [schema]);
    if (!owner) await client.query('CREATE SCHEMA ' + namespace);
    else if (!owner.owned) throw new PostgresSetupError('The migration role must own the dedicated schema');

    await client.query('SET LOCAL search_path TO pg_catalog, ' + namespace + ', pg_temp');
    const ledger = namespace + '.schema_migrations';
    await client.query(`CREATE TABLE IF NOT EXISTS ${ledger} (
      version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    const { rows: applied } = await client.query('SELECT version FROM ' + ledger + ' ORDER BY version');
    if (applied.some(({ version }, index) => version !== migrations[index])) {
      throw new PostgresSetupError('Database migration history does not match this version of the private store');
    }
    // Unqualified CREATE statements in the migration belong in the private schema.
    await client.query('SET LOCAL search_path TO ' + namespace + ', pg_catalog, pg_temp');
    for (const filename of migrations.slice(applied.length)) {
      await client.query(readFileSync(new URL(filename, migrationDirectory), 'utf8'));
      await client.query('INSERT INTO ' + ledger + ' (version) VALUES ($1)', [filename]);
    }
    await client.query('SET LOCAL search_path TO pg_catalog, ' + namespace + ', pg_temp');

    const { rows: api } = await client.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1)', [apiRoles]);
    const revoked = ['PUBLIC', app, ...api.map(row => privateIdentifier(row.rolname))].join(', ');
    await client.query(`REVOKE ALL ON SCHEMA ${namespace} FROM ${revoked};
      REVOKE ALL ON ALL TABLES IN SCHEMA ${namespace} FROM ${revoked};
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${namespace} FROM ${revoked};
      REVOKE ALL ON ALL ROUTINES IN SCHEMA ${namespace} FROM ${revoked};
      GRANT USAGE ON SCHEMA ${namespace} TO ${app};`);
    // Table-level REVOKE does not remove explicit column ACLs.
    const { rows: columnRevokes } = await client.query(`SELECT format('REVOKE ALL (%s) ON %I.%I FROM %s',
        string_agg(quote_ident(a.attname), ', '), n.nspname, c.relname, $2::text) AS statement
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
      GROUP BY n.nspname, c.relname`, [schema, revoked]);
    for (const { statement } of columnRevokes) await client.query(statement);
    for (const [table, operations] of Object.entries(tablePrivileges)) {
      await client.query(`GRANT ${operations.join(', ')} ON ${namespace}.${table} TO ${app}`);
    }
    await assertPrivateSchema(client, schema);
    await client.query('COMMIT');
  } finally {
    // Closing a failed connection or transaction also rolls back partial migrations.
    await client.end();
  }
}
