import pg from "npm:pg@8.23.1";
import { createStore } from "../_generated/private/store-core.js";
import { routes } from "../_generated/private/routes.js";
import { RequestError, requireThat } from "../_generated/private/events.js";

const database = new URL(Deno.env.get("SUDOKU_EDGE_DATABASE_URL") ?? "");
const authUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
const authKey = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}").default ??
  Deno.env.get("SUPABASE_ANON_KEY");
const allowedOrigin = new URL(Deno.env.get("SUDOKU_SITE_ORIGIN") ?? "").origin;
const local = database.hostname === "db.supabase.internal" &&
  database.port === "5432" && /^https?:\/\/(kong|supabase_kong_sudoku-direct-synthetic):8000\/?$/.test(authUrl);
const directDatabase = /^db\.[a-z0-9]+\.supabase\.co$/.test(database.hostname) && database.username === "sudoku_family_edge";
const pooledDatabase = /\.pooler\.supabase\.com$/.test(database.hostname) && /^sudoku_family_edge\.[a-z0-9]+$/.test(database.username);
if (!(local ? database.username === "sudoku_family_edge" : directDatabase || pooledDatabase) ||
    !["postgres:", "postgresql:"].includes(database.protocol) || database.search || database.hash ||
    (new URL(allowedOrigin).protocol !== "https:" && !(local && allowedOrigin === "http://127.0.0.1:54630"))) {
  throw new Error("Invalid family endpoint configuration");
}
const testClock = local && Deno.env.get("SUDOKU_SYNTHETIC_CLOCK") === "1";
const pool = new pg.Pool({
  connectionString: database.toString(),
  ssl: local ? false : { rejectUnauthorized: true, ca: Deno.env.get("SUDOKU_DB_CA_PEM") },
  max: 2,
  connectionTimeoutMillis: 4000,
  idleTimeoutMillis: 10000,
  types: {
    getTypeParser(oid: number, format: "binary" | "text") {
      if (oid !== 20 || format === "binary") return pg.types.getTypeParser(oid, format);
      return (value: string) => {
        const number = Number(value);
        if (!Number.isSafeInteger(number)) throw new RangeError("Integer exceeds store range");
        return number;
      };
    },
  },
});
pool.on("error", () => console.warn("Idle family database connection closed"));

const excludedRoutes = /login|paired-device|game-session|away-slots|away-rounds/;
type FamilyStore = Awaited<ReturnType<typeof createStore>>;
type Route = [string, RegExp, "parent" | "game" | null, (
  store: FamilyStore, session: { family_id: string }, id: string | undefined,
  body: unknown, params: URLSearchParams, detail: string | undefined,
) => unknown];
const familyRoutes = (routes as Route[]).filter(([, pattern]) => !excludedRoutes.test(pattern.source));
const grantPattern = /^[a-f0-9]{64}$/;
const jwtPattern = /^[\w-]+\.[\w-]+\.[\w-]+$/;

async function parentIdentity(token: string) {
  requireThat(jwtPattern.test(token), "unauthenticated", 401);
  const response = await fetch(authUrl + "/auth/v1/user", {
    headers: { Authorization: "Bearer " + token, apikey: authKey },
    redirect: "error",
    signal: AbortSignal.timeout(3500),
  });
  requireThat(response.status < 500, "auth_unavailable", 503);
  requireThat(response.ok, "unauthenticated", 401);
  const user = await response.json();
  requireThat(user.id && !user.is_anonymous, "unauthenticated", 401);
  return user.id;
}

async function readBody(request: Request, max: number) {
  if (!["POST", "PUT"].includes(request.method) || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let raw = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    requireThat(request.headers.get("content-type")?.split(";")[0] === "application/json", "expected_json", 415);
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new RequestError(413, "payload_too_large");
    }
    raw += decoder.decode(value, { stream: true });
  }
  if (!size) return null;
  try { return JSON.parse(raw + decoder.decode()); }
  catch { throw new RequestError(400, "invalid_json"); }
}

type SqlRead = { get: <T>(statement: string, ...params: unknown[]) => Promise<T | undefined> };

async function usingStore<T>(clock: () => number, work: (store: FamilyStore, sql: SqlRead) => Promise<T>) {
  const client = await pool.connect();
  let discard: Error | undefined;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL search_path TO pg_catalog, family_direct, pg_temp");
    await client.query("SET LOCAL statement_timeout TO '4s'");
    await client.query("SET LOCAL lock_timeout TO '3s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('sudoku-private-store:family_direct', 0))");
    function query(statement: string, params: unknown[]) {
      let index = 0;
      return client.query(statement.replaceAll("?", () => "$" + ++index), params);
    }
    const access = <T>(work: () => T) => work();
    const sql = {
      driver: "postgres", access, transaction: access,
      get: async <T>(statement: string, ...params: unknown[]): Promise<T | undefined> => (await query(statement, params)).rows[0],
      all: async (statement: string, ...params: unknown[]) => (await query(statement, params)).rows,
      run: async (statement: string, ...params: unknown[]) => ({ changes: (await query(statement, params)).rowCount }),
    };
    const retentionDays = (await sql.get<{ approved_days: number }>(
      "SELECT approved_days FROM retention_policy WHERE singleton = 1"))?.approved_days ?? null;
    const allowCollection = clock !== Date.now || Deno.env.get("SUDOKU_COLLECTION_ENABLED") === "1";
    const store = await createStore(sql, clock, { accountSync: true, production: !local,
      manageRetentionPolicy: false, allowCollection, retentionDays });
    const result = await work(store, sql);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) { discard = rollbackError instanceof Error ? rollbackError : new Error("Rollback failed"); }
    throw error;
  } finally {
    client.release(discard);
  }
}

Deno.serve(async request => {
  const headers = new Headers({
    "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-sudoku-game-grant" +
      (testClock ? ", x-sudoku-test-clock" : ""),
    "Vary": "Origin",
  });
  const reply = (value: unknown, status = 200) => Response.json(value, { status, headers });
  try {
    const origin = request.headers.get("origin");
    requireThat(!origin || origin === allowedOrigin, "origin_denied", 403);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const url = new URL(request.url);
    const path = url.pathname.replace(/^(?:\/functions\/v1)?\/family(?=\/)/, "");
    const testTime = testClock ? Date.parse(request.headers.get("x-sudoku-test-clock") ?? "") : NaN;
    const clock = Number.isFinite(testTime) ? () => testTime : Date.now;
    if (path === "/policy" && request.method === "GET") {
      return reply(await usingStore(clock, async store => store.policy));
    }
    for (const [method, pattern, role, handler] of familyRoutes) {
      const match = pattern.exec("/api" + path);
      if (method !== request.method || !match) continue;
      const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1] ?? "";
      const grant = request.headers.get("x-sudoku-game-grant") ?? "";
      if (role === "parent") requireThat(!grant && !grantPattern.test(token), "wrong_role", 403);
      const user = role === "parent" ? await parentIdentity(token) : null;
      if (role === "game") {
        requireThat(Boolean(grant) || !jwtPattern.test(token), "wrong_role", 403);
        requireThat(grantPattern.test(grant), "unauthenticated", 401);
      }
      const body = await readBody(request, path.endsWith("/play-import") || path === "/game/play-state" ? 5_000_000 : 65536);
      // Parent identity mapping, profile auth and every business action share one transaction.
      const result = await usingStore(clock, async (store, sql) => {
        if (role === "game") {
          const session = await store.auth(grant, "game");
          requireThat(session.account, "account_session_required", 403);
          return await handler(store, session, match[1], body, url.searchParams, match[2]);
        }
        requireThat(user, "unauthenticated", 401);
        const membership = await sql.get<{ family_id: string }>("SELECT family_id FROM parent_accounts WHERE user_id = ?", user);
        if (!membership) throw new RequestError(403, "family_not_assigned");
        if (path.endsWith("/account-session") || match[2] === "events" || match[2] === "export") await store.prune();
        return await handler(store, membership, match[1], body, url.searchParams, match[2]);
      });
      return reply(result);
    }
    throw new RequestError(404, "route_not_found");
  } catch (error) {
    if (error instanceof RequestError) return reply({ error: error.message }, error.status);
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    console.error("Family request failed", error instanceof Error ? error.name : undefined, code);
    return reply({ error: "internal_error" }, 500);
  }
});
