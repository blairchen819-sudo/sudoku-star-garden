import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { postgresConnection, PostgresSetupError } from './postgres-connection.js';
import { assertApplicationPrivileges } from './postgres-policy.js';

const sqliteSchema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export function sqliteSession(filename) {
  const db = new DatabaseSync(filename);
  db.exec(sqliteSchema);
  let active = false;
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
      if (active) return work();
      db.exec('BEGIN IMMEDIATE');
      active = true;
      try {
        const result = work();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      } finally {
        active = false;
      }
    },
  };
}

export function privateIdentifier(name) {
  if (typeof name !== 'string' || name.length > 63 || !/^[a-z][a-z0-9_]*$/.test(name) ||
      ['public', 'information_schema'].includes(name) || name.startsWith('pg_')) {
    throw new PostgresSetupError('Use a dedicated private PostgreSQL identifier');
  }
  return '"' + name + '"';
}

export function lockNamespace(client, schema) {
  return client.query("SELECT pg_advisory_xact_lock(hashtextextended('sudoku-private-store:' || $1, 0))", [schema]);
}

export async function postgresSession({ databaseUrl, schema, production, caFile, privileges, expectedRole, columnPrivileges }) {
  const namespace = privateIdentifier(schema);
  const config = postgresConnection(databaseUrl, 'PRIVATE_STORE_DATABASE_URL', { production, caFile });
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
  const pool = new pg.Pool({ ...config, types });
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
      await client.query("SET LOCAL statement_timeout TO '8s'");
      await client.query("SET LOCAL lock_timeout TO '5s'");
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
  try {
    await transaction(() => assertApplicationPrivileges(active.getStore(), schema, privileges, expectedRole, columnPrivileges));
  } catch (error) {
    await pool.end();
    throw error;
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
