import pg from "npm:pg@8.23.1";
import { edgePostgres } from "../_generated/private/edge-postgres.js";
import { supabaseAuth } from "../_generated/private/supabase-auth.js";
import { collectionActivationEnv } from "../_generated/private/hosted-store.js";
import { publicGame } from "../_generated/private/public-game.js";

const authUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
const authKey = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}").default ??
  Deno.env.get("SUPABASE_ANON_KEY");
const allowedOrigin = new URL(Deno.env.get("SUDOKU_SITE_ORIGIN") ?? "").origin;
const localAuth = /^https?:\/\/(kong|supabase_kong_sudoku-direct-synthetic):8000\/?$/.test(authUrl);

function databasePool(database: URL, role: string, local: boolean, max = 2) {
  const direct = /^db\.[a-z0-9]+\.supabase\.co$/.test(database.hostname) && database.username === role;
  const pooled = /\.pooler\.supabase\.com$/.test(database.hostname) &&
    database.username.startsWith(role + ".") && /^[a-z0-9]+$/.test(database.username.slice(role.length + 1));
  const validRole = local ? database.hostname === "db.supabase.internal" &&
    database.port === "5432" && database.username === role : direct || pooled;
  if (!validRole || !["postgres:", "postgresql:"].includes(database.protocol) || database.search || database.hash) {
    throw new Error("Invalid family database configuration");
  }
  const pool = new pg.Pool({
    connectionString: database.toString(),
    ssl: local ? false : { rejectUnauthorized: true, ca: Deno.env.get("SUDOKU_DB_CA_PEM") },
    max,
    connectionTimeoutMillis: 8000,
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
  return pool;
}
const database = new URL(Deno.env.get("SUDOKU_EDGE_DATABASE_URL") ?? "");
const local = localAuth && database.hostname === "db.supabase.internal";
if (new URL(allowedOrigin).protocol !== "https:" && !(local && allowedOrigin === "http://127.0.0.1:54630")) {
  throw new Error("Invalid family site origin");
}
const testClock = local && Deno.env.get("SUDOKU_SYNTHETIC_CLOCK") === "1";
// Login fires the save read together with round resume. This cap is ours, not Supabase's.
const pool = databasePool(database, "sudoku_family_edge", local, 6);
const parentDatabaseUrl = Deno.env.get("SUDOKU_PARENT_DATABASE_URL");
const parentPool = parentDatabaseUrl && databasePool(new URL(parentDatabaseUrl), "sudoku_family_parent_edge", local);

if (!authKey) throw new Error("Missing publishable Auth key");
const { identity } = supabaseAuth({ url: authUrl, key: authKey });
const clockFor = (request: Request) => {
  const testTime = testClock ? Date.parse(request.headers.get("x-sudoku-test-clock") ?? "") : NaN;
  return Number.isFinite(testTime) ? () => testTime : Date.now;
};

const storeOptions = { production: !local, collectionActivation: () => Deno.env.get(collectionActivationEnv) };
Deno.serve(publicGame({
  allowedOrigin, identity, clockFor, testClock,
  familyEntryKey: Deno.env.get("SUDOKU_FAMILY_ENTRY_KEY"),
  legacyStarHold: () => Deno.env.get("SUDOKU_LEGACY_STAR_HOLD") === "1",
  // Bound only in Edge secrets for the formal root keypad — never stage into static files.
  familyEntryRootPublicId: Deno.env.get("SUDOKU_FAMILY_ENTRY_ROOT_PUBLIC_ID") ?? "",
  logError(error: unknown) {
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    console.error("Family game request failed", error instanceof Error ? error.name : undefined, code);
  },
  usingStore: edgePostgres(pool, storeOptions),
  usingParentStore: parentPool ? edgePostgres(parentPool, { ...storeOptions, publicParent: true }) : null,
}));
