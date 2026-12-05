import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { openStore } from '../private/store.js';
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
const directory = process.env.PRIVATE_STORE_DIR ?? (production ? null : join(homedir(), ".local", "share", "sudoku-private-synthetic"));
if (!directory) throw new Error("Provide a dedicated PRIVATE_STORE_DIR for production");
const approved = process.env.PRIVATE_STORE_APPROVED_RETENTION_DAYS;
const retentionDays = production ? approved === undefined ? null : Number(approved) : 14;
if (retentionDays !== null && (!Number.isInteger(retentionDays) || retentionDays < 8 || retentionDays > 365)) {
  throw new Error("Approved retention must be an integer from 8 to 365 days");
}
mkdirSync(directory, { recursive: true, mode: 0o700 });
if (production && (statSync(directory).mode & 0o077)) throw new Error("Production store directory must have mode 0700");
const filename = join(directory, production ? "family-production.sqlite" : "synthetic.sqlite");
const marker = 1397966672;
const credentials = process.env.PRIVATE_STORE_INIT_PARENT_FILE;
let initial;
if (production && !existsSync(filename)) {
  if (!credentials || (statSync(credentials).mode & 0o077)) throw new Error("Provide a mode-0600 PRIVATE_STORE_INIT_PARENT_FILE for first setup");
  initial = JSON.parse(readFileSync(credentials, "utf8"));
  if (typeof initial.username !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(initial.username) ||
      /^synthetic-/i.test(initial.username) || typeof initial.password !== "string" ||
      initial.password.length < 16 || initial.password.length > 128) throw new Error("Invalid first parent credentials");
  closeSync(openSync(filename, "wx", 0o600));
} else if (production) {
  if (credentials) throw new Error("Remove PRIVATE_STORE_INIT_PARENT_FILE after first setup");
  const probe = new DatabaseSync(filename, { readOnly: true });
  try {
    if (probe.prepare("PRAGMA application_id").get().application_id !== marker) throw new Error("Expected initialized production database");
  } finally { probe.close(); }
}
const store = openStore(filename, Date.now, { production, retentionDays });
chmodSync(filename, 0o600);
if (initial) {
  store.transaction(() => {
    store.createFamily(initial.username, initial.password);
    store.db.exec("PRAGMA application_id = " + marker);
  });
} else if (!production) seedSynthetic(store);
store.prune();
const port = Number(process.env.PRIVATE_STORE_PORT ?? 4785);
const server = privateServer(store, { host, tls });
server.listen(port, host, () => {
  console.log(`${production ? 'Production' : 'Synthetic'} private store: ${tls ? 'https' : 'http'}://${host}:${server.address().port}/`);
});
const cleanup = setInterval(() => store.prune(), 60 * 60000);
cleanup.unref();
server.on('close', () => {
  clearInterval(cleanup);
  store.db.close();
});
