import { postgresSession, sqliteSession } from './sql-session.js';
import { createStore } from './store-core.js';

export function openStore(filename, clock = Date.now, options) {
  const sql = sqliteSession(filename);
  try { return createStore(sql, clock, options); }
  catch (error) { sql.close(); throw error; }
}

export async function openPostgresStore({ databaseUrl, schema = 'family_private', caFile }, clock = Date.now, options) {
  const sql = await postgresSession({ databaseUrl, schema, caFile, production: options?.production });
  try { return await createStore(sql, clock, options); }
  catch (error) { await sql.close(); throw error; }
}
