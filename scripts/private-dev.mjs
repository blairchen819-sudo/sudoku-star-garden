import { chmodSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { openPostgresStore, openStore } from '../private/store.js';
import { postgresConnection, postgresSetupMessage, PostgresSetupError } from '../private/postgres-connection.js';
import { id } from '../private/events.js';
import { migratePostgres } from '../private/postgres-migrate.js';
import { seedSynthetic } from '../private/seed.js';
import { privateListener, privateServer } from '../private/server.js';

process.umask(0o077);
const host = process.env.PRIVATE_STORE_HOST ?? '127.0.0.1';
privateListener(host);
const { PRIVATE_STORE_TLS_CERT: cert, PRIVATE_STORE_TLS_KEY: key } = process.env;
if (Boolean(cert) !== Boolean(key)) throw new Error('Provide both PRIVATE_STORE_TLS_CERT and PRIVATE_STORE_TLS_KEY');
const tls = cert ? { cert: readFileSync(cert), key: readFileSync(key) } : undefined;
const mode = process.env.PRIVATE_STORE_MODE ?? "synthetic";
if (!["synthetic", "production"].includes(mode)) throw new Error("Unknown private store mode");
const production = mode === "production";
if (production && host !== "127.0.0.1" && !tls) throw new Error("Production LAN requires HTTPS");
const driver = process.env.PRIVATE_STORE_DRIVER ?? 'sqlite';
if (!['sqlite', 'postgres'].includes(driver)) throw new Error('Unknown private store driver');
const approved = process.env.PRIVATE_STORE_APPROVED_RETENTION_DAYS;
const retentionDays = production ? approved === undefined ? null : Number(approved) : 14;
if (retentionDays !== null && (!Number.isInteger(retentionDays) || retentionDays < 8 || retentionDays > 365)) {
  throw new Error("Approved retention must be an integer from 8 to 365 days");
}
const accountSync = process.env.PRIVATE_STORE_ACCOUNT_SYNC === '1';
const publicOrigin = process.env.PRIVATE_STORE_PUBLIC_ORIGIN;
const options = { production, retentionDays, accountSync };
const credentials = process.env.PRIVATE_STORE_INIT_PARENT_FILE;

function initializeParent(existing) {
  if (existing) {
    if (credentials) throw new PostgresSetupError('Remove PRIVATE_STORE_INIT_PARENT_FILE after first setup');
    return;
  }
  const fileError = 'Provide a regular mode-0600 PRIVATE_STORE_INIT_PARENT_FILE for first setup';
  if (!credentials) throw new PostgresSetupError(fileError);
  let fd;
  let contents;
  try {
    fd = openSync(credentials, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o7777) !== 0o600 || stat.size > 4096) throw new Error();
    contents = readFileSync(fd, 'utf8');
  } catch {
    throw new PostgresSetupError(fileError);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  let initial;
  try { initial = JSON.parse(contents); } catch { /* Report an error without the file contents. */ }
  if (!id(initial?.username) || /^synthetic-/i.test(initial.username) || typeof initial.password !== 'string' ||
      initial.password.length < 16 || initial.password.length > 128) {
    throw new PostgresSetupError('Invalid first parent credentials');
  }
  return initial;
}

function openSqlite() {
  const directory = process.env.PRIVATE_STORE_DIR ?? (production ? null : join(homedir(), ".local", "share", "sudoku-private-synthetic"));
  if (!directory) throw new Error("Provide a dedicated PRIVATE_STORE_DIR for production");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (production && (statSync(directory).mode & 0o077)) throw new Error("Production store directory must have mode 0700");
  const filename = join(directory, production ? "family-production.sqlite" : "synthetic.sqlite");
  const marker = 1397966672;
  let initial;
  if (production && !existsSync(filename)) {
    initial = initializeParent(false);
    closeSync(openSync(filename, "wx", 0o600));
  } else if (production) {
    initializeParent(true);
    const probe = new DatabaseSync(filename, { readOnly: true });
    try {
      if (probe.prepare("PRAGMA application_id").get().application_id !== marker) throw new Error("Expected initialized production database");
    } finally { probe.close(); }
  }
  const store = openStore(filename, Date.now, options);
  chmodSync(filename, 0o600);
  if (initial) {
    store.transaction(() => {
      store.createFamily(initial.username, initial.password);
      store.sql.exec("PRAGMA application_id = " + marker);
    });
  }
  return store;
}

async function openPostgres() {
  const { PRIVATE_STORE_DATABASE_URL: databaseUrl, PRIVATE_STORE_PG_SCHEMA: schema,
    PRIVATE_STORE_PG_MIGRATION_URL: migrationUrl, PRIVATE_STORE_PG_CA_FILE: caFile } = process.env;
  if (!production) {
    if (credentials) throw new PostgresSetupError('Initial parent credentials require production mode');
    const database = postgresConnection(databaseUrl, 'PRIVATE_STORE_DATABASE_URL', { caFile });
    const migration = postgresConnection(migrationUrl, 'PRIVATE_STORE_PG_MIGRATION_URL', { caFile });
    if (migration.port !== database.port || migration.database !== database.database) {
      throw new PostgresSetupError('Migration and application URLs must target the same synthetic database');
    }
    await migratePostgres({ schema, appRole: database.user, migrationUrl, caFile });
  }
  return openPostgresStore({ schema, databaseUrl, caFile }, Date.now, { ...options, initializeParent });
}

async function start() {
  const store = driver === 'postgres' ? await openPostgres() : openSqlite();
  try {
    if (!production) await seedSynthetic(store, Date.now(), { accountSync });
    await store.prune();
  } catch (error) {
    await store.close();
    throw error;
  }
  const port = Number(process.env.PRIVATE_STORE_PORT ?? 4785);
  const server = privateServer(store, { host, tls, publicOrigin });
  server.listen(port, host, () => {
    const address = publicOrigin ?? `${tls ? 'https' : 'http'}://${host}:${server.address().port}`;
    console.log(`${production ? 'Production' : 'Synthetic'} private store: ${address}/`);
  });
  const cleanup = setInterval(async () => {
    try { await store.prune(); }
    catch { console.error('Private store retention cleanup failed'); }
  }, 60 * 60000);
  cleanup.unref();
  server.on('close', () => {
    clearInterval(cleanup);
    void store.close();
  });
}

try {
  await start();
} catch (error) {
  if (driver !== 'postgres') throw error;
  console.error('Private PostgreSQL startup failed: ' + postgresSetupMessage(error));
  process.exitCode = 1;
}
