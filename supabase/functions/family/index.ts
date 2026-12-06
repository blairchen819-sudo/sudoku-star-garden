import pg from "npm:pg@8.23.1";
import { edgePostgres } from "../_generated/private/edge-postgres.js";
import { supabaseAuth } from "../_generated/private/supabase-auth.js";
import { collectionActivationEnv } from "../_generated/private/hosted-store.js";
import { publicGame } from "../_generated/private/public-game.js";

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

if (!authKey) throw new Error("Missing publishable Auth key");
const { identity } = supabaseAuth({ url: authUrl, key: authKey });
const clockFor = (request: Request) => {
  const testTime = testClock ? Date.parse(request.headers.get("x-sudoku-test-clock") ?? "") : NaN;
  return Number.isFinite(testTime) ? () => testTime : Date.now;
};

Deno.serve(publicGame({
  allowedOrigin, identity, clockFor, testClock,
  logError(error: unknown) {
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    console.error("Family game request failed", error instanceof Error ? error.name : undefined, code);
  },
  usingStore: edgePostgres(pool, { production: !local, collectionActivation: () => Deno.env.get(collectionActivationEnv) }),
}));
