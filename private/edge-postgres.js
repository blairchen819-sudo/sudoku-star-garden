import { hostedStore } from './hosted-store.js';

/** @param {{production?: boolean, publicParent?: boolean, collectionActivation?: () => string | undefined}} options */
export function edgePostgres(pool, options = {}) {
  const { production = true, publicParent = false, collectionActivation = () => undefined } = options;

  return async (clock, work, { write = true } = {}) => {
    const client = await pool.connect();
    let discard;
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL search_path TO pg_catalog, family_direct, pg_temp");
      await client.query("SET LOCAL statement_timeout TO '8s'");
      // Reads skip the family-wide lock so login can fetch the save while a write is open.
      if (write) {
        await client.query("SET LOCAL lock_timeout TO '3s'");
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('sudoku-private-store:family_direct', 0))");
      }
      function query(statement, params) {
        let index = 0;
        return client.query(statement.replaceAll("?", () => "$" + ++index), params);
      }
      const access = work => work();
      const sql = {
        driver: "postgres", access, transaction: access,
        get: async (statement, ...params) => (await query(statement, params)).rows[0],
        all: async (statement, ...params) => (await query(statement, params)).rows,
        run: async (statement, ...params) => ({ changes: (await query(statement, params)).rowCount }),
      };
      const store = await hostedStore(sql, clock, { production, publicParent, activation: collectionActivation() });
      const result = await work(store, sql);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch (rollbackError) { discard = rollbackError instanceof Error ? rollbackError : new Error("Rollback failed"); }
      throw error;
    } finally {
      client.release(discard);
    }
  };
}
