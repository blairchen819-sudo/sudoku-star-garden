import { PostgresSetupError } from './postgres-connection.js';

export const tablePrivileges = {
  retention_policy: ['SELECT', 'INSERT', 'UPDATE'],
  families: ['SELECT', 'INSERT'],
  profiles: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  sessions: ['SELECT', 'INSERT', 'DELETE'],
  rounds: ['SELECT', 'INSERT', 'DELETE'],
  session_rounds: ['SELECT', 'INSERT'],
  events: ['SELECT', 'INSERT'],
  game_limits: ['SELECT', 'INSERT', 'UPDATE'],
  observation_assignments: ['SELECT', 'INSERT'],
  dino_observation_seen: ['SELECT', 'INSERT'],
  away_slots: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  paired_devices: ['SELECT', 'INSERT'],
  revoked_devices: ['SELECT', 'INSERT', 'DELETE'],
  account_sessions: ['SELECT', 'INSERT'],
  play_state: ['SELECT', 'INSERT', 'UPDATE'],
  play_operations: ['SELECT', 'INSERT'],
  play_rounds: ['SELECT', 'INSERT'],
  parent_credits: ['SELECT', 'INSERT'],
  quota_resets: ['SELECT', 'INSERT'],
  play_credit_rebases: ['SELECT', 'INSERT'],
};
export const apiRoles = ['anon', 'authenticated', 'authenticator', 'service_role'];

export async function isRestrictedPostgresRole(client, role) {
  const { rows: [row] } = await client.query(`SELECT rolcanlogin
      AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = roles.oid)
      AND NOT has_database_privilege(oid, current_database(), 'CREATE')
      AS restricted FROM pg_roles roles WHERE rolname = COALESCE($1, current_user)`, [role]);
  return row?.restricted === true;
}

export async function assertPrivateSchema(client, schema) {
  // Includes database and authenticator overrides. Hosted settings outside the
  // SQL catalogs require operator verification in the Data API dashboard.
  const { rowCount: exposed } = await client.query(`SELECT 1 FROM pg_db_role_setting
    CROSS JOIN LATERAL unnest(setconfig) AS s(config)
    WHERE (setdatabase = 0 OR setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database()))
      AND split_part(config, '=', 1) IN ('pgrst.db_schemas', 'pgrst.db_schema')
      AND $1 = ANY(regexp_split_to_array(trim(replace(split_part(config, '=', 2), '"', '')), '\\s*,\\s*'))`, [schema]);
  if (exposed) throw new PostgresSetupError('Remove the private schema from PostgREST Exposed schemas');

  const { rowCount: allowed } = await client.query(`WITH RECURSIVE api(oid) AS (
      (SELECT oid FROM pg_roles WHERE rolname = ANY($2) UNION ALL SELECT 0::oid)
      UNION SELECT m.roleid FROM pg_auth_members m JOIN api ON m.member = api.oid
    ), ns AS (SELECT oid FROM pg_namespace WHERE nspname = $1)
    SELECT 1 FROM api CROSS JOIN ns
    WHERE has_schema_privilege(api.oid, ns.oid, 'USAGE, CREATE')
      OR EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = ns.oid AND CASE
        WHEN c.relkind = 'S' THEN has_sequence_privilege(api.oid, c.oid, 'USAGE, SELECT, UPDATE')
        WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
          has_table_privilege(api.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
            || CASE WHEN current_setting('server_version_num')::int >= 170000 THEN ', MAINTAIN' ELSE '' END)
          OR has_any_column_privilege(api.oid, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
        ELSE false END)
      OR EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = ns.oid
        AND has_function_privilege(api.oid, p.oid, 'EXECUTE'))`, [schema, apiRoles]);
  if (allowed) throw new PostgresSetupError('Public or Data API roles have private schema or object privileges');
}

export async function assertApplicationPrivileges(client, schema, privileges = tablePrivileges, expectedRole, columnPrivileges = {}) {
  if (!await isRestrictedPostgresRole(client, null) ||
      (expectedRole && !(await client.query('SELECT current_user = $1 AS matches', [expectedRole])).rows[0].matches)) {
    throw new PostgresSetupError('Use the dedicated restricted PostgreSQL application role');
  }
  const { rows: [rights] } = await client.query(`SELECT current_user = ANY($2) AS api_role,
    has_schema_privilege(n.oid, 'USAGE') AS usage,
    has_schema_privilege(n.oid, 'CREATE, USAGE WITH GRANT OPTION') AS excessive
    FROM pg_namespace n WHERE n.nspname = $1`, [schema, apiRoles]);
  if (!rights?.usage || rights.api_role || rights.excessive) {
    throw new PostgresSetupError('The PostgreSQL application role requires only schema USAGE');
  }

  const { rows } = await client.query(`SELECT c.relname AS name,
    ARRAY(SELECT privilege FROM unnest($2::text[] ||
        CASE WHEN current_setting('server_version_num')::int >= 170000 THEN ARRAY['MAINTAIN'] ELSE ARRAY[]::text[] END) privilege
      WHERE has_table_privilege(c.oid, privilege)) AS rights,
    EXISTS (SELECT 1 FROM unnest($2::text[]) privilege
      WHERE has_table_privilege(c.oid, privilege || ' WITH GRANT OPTION'))
      OR EXISTS (SELECT 1 FROM unnest($3::text[]) privilege
        WHERE has_any_column_privilege(c.oid, privilege || ' WITH GRANT OPTION')) AS grantable,
    ARRAY(SELECT privilege FROM unnest($3::text[]) privilege
      WHERE has_any_column_privilege(c.oid, privilege)) AS column_rights
    FROM pg_class c JOIN pg_namespace n ON c.relnamespace = n.oid
    WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`, [
    schema,
    ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'],
    ['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'],
  ]);
  const expected = new Map(Object.entries(privileges));
  for (const { name, rights, grantable, column_rights } of rows) {
    const required = expected.get(name) ?? [];
    if (grantable || rights.length !== required.length || rights.some(privilege => !required.includes(privilege)) ||
        column_rights.some(privilege => !required.includes(privilege) &&
          !(privilege === 'UPDATE' && columnPrivileges[name]))) {
      throw new PostgresSetupError('The PostgreSQL application role has incorrect private table privileges');
    }
    expected.delete(name);
  }
  for (const [table, columns] of Object.entries(columnPrivileges)) {
    const { rows: columnRights } = await client.query(`SELECT a.attname AS name,
      has_column_privilege(c.oid, a.attnum, 'UPDATE') AS can_update
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped`, [schema, table]);
    if (!columns.every(column => columnRights.some(row => row.name === column && row.can_update)) ||
        columnRights.some(row => row.can_update && !columns.includes(row.name))) {
      throw new PostgresSetupError('The PostgreSQL application role has incorrect private column privileges');
    }
  }
  if (expected.size) throw new PostgresSetupError('Run the PostgreSQL schema migrations before starting');
  const { rowCount } = await client.query(`SELECT 1 FROM pg_class c JOIN pg_namespace n ON c.relnamespace = n.oid
    WHERE n.nspname = $1 AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(c.oid, 'USAGE, SELECT, UPDATE') ELSE false END
    UNION ALL SELECT 1 FROM pg_proc p JOIN pg_namespace n ON p.pronamespace = n.oid
    WHERE n.nspname = $1 AND has_function_privilege(p.oid, 'EXECUTE')`, [schema]);
  if (rowCount) throw new PostgresSetupError('The PostgreSQL application role has private routine or sequence privileges');
  await assertPrivateSchema(client, schema);
}
