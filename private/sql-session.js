import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const sqliteSchema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export function sqliteSession(filename) {
  const db = new DatabaseSync(filename);
  db.exec(sqliteSchema);
  return {
    driver: 'sqlite',
    db,
    get: (sql, ...params) => db.prepare(sql).get(...params),
    all: (sql, ...params) => db.prepare(sql).all(...params),
    run: (sql, ...params) => db.prepare(sql).run(...params),
    exec: sql => db.exec(sql),
    close: () => db.close(),
    access: work => work(),
    transaction(work) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = work();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

export function privateIdentifier(name) {
  if (typeof name !== 'string' || name.length > 63 || !/^[a-z][a-z0-9_]*$/.test(name) ||
      ['public', 'information_schema'].includes(name) || name.startsWith('pg_')) {
    throw new Error('Use a dedicated private PostgreSQL identifier');
  }
  return '"' + name + '"';
}

export function lockNamespace(client, schema) {
  return client.query("SELECT pg_advisory_xact_lock(hashtextextended('sudoku-private-store:' || $1, 0))", [schema]);
}

export function localPostgresUrl(value, label) {
  let url;
  try { url = new URL(value); } catch { throw new Error(label + ' must be a local PostgreSQL URL'); }
  // Disallow query parameters because pg permits them to override the URL host.
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
      !url.port || !url.username || !/^\/sudoku_private_synthetic_[a-zA-Z0-9_-]+$/.test(url.pathname) || url.search || url.hash) {
    throw new Error(label + ' must specify a user, 127.0.0.1, port and sudoku_private_synthetic_ database without URL options');
  }
  return url;
}

export async function isRestrictedPostgresRole(client, role) {
  const { rows: [row] } = await client.query(`SELECT rolcanlogin
      AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = roles.oid) AS restricted
    FROM pg_roles roles WHERE rolname = COALESCE($1, current_user)`, [role]);
  return row?.restricted === true;
}

export async function postgresSession({ databaseUrl, schema }) {
  const namespace = privateIdentifier(schema);
  const url = localPostgresUrl(databaseUrl, 'PRIVATE_STORE_DATABASE_URL');
  const { default: pg } = await import('pg');
  const types = {
    getTypeParser(oid, format) {
      if (oid !== 20 || format === 'binary') return pg.types.getTypeParser(oid, format);
      return value => {
        const number = Number(value);
        if (!Number.isSafeInteger(number)) throw new RangeError('PostgreSQL integer exceeds the store API range');
        return number;
      };
    },
  };
  const pool = new pg.Pool({ connectionString: url.href, types, connectionTimeoutMillis: 5000 });
  try {
    if (!await isRestrictedPostgresRole(pool, null)) {
      throw new Error('Use the dedicated restricted PostgreSQL application role');
    }
    const { rows: [rights] } = await pool.query(`SELECT has_schema_privilege($1, 'USAGE') AS usage,
      has_schema_privilege($1, 'CREATE') AS can_create`, [schema]);
    if (!rights.usage || rights.can_create) {
      throw new Error('The PostgreSQL application role requires schema USAGE without CREATE');
    }
  } catch (error) {
    await pool.end();
    throw error;
  }
  pool.on('error', () => console.error('Idle private PostgreSQL connection closed unexpectedly'));
  const active = new AsyncLocalStorage();
  async function transaction(work) {
    const current = active.getStore();
    if (current) return work();
    const client = await pool.connect();
    let discard;
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query('SET LOCAL search_path TO pg_catalog, ' + namespace + ', pg_temp');
      // The SQLite store serializes writers. One lock per schema also lets independent
      // server processes serialize auth, quotas, device revocations and retries.
      await lockNamespace(client, schema);
      const result = await active.run(client, work);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { discard = rollbackError; }
      throw error;
    } finally {
      client.release(discard);
    }
  }
  function query(sql, params) {
    // All placeholders in store-owned SQL are positional, never in SQL literals.
    let index = 0;
    const statement = sql.replaceAll('?', () => '$' + ++index);
    return transaction(() => active.getStore().query(statement, params));
  }
  return {
    driver: 'postgres',
    access: transaction,
    transaction,
    get: async (sql, ...params) => (await query(sql, params)).rows[0],
    all: async (sql, ...params) => (await query(sql, params)).rows,
    run: async (sql, ...params) => ({ changes: (await query(sql, params)).rowCount }),
    exec: sql => query(sql, []),
    close: () => pool.end(),
  };
}
