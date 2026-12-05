import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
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
const directory = process.env.PRIVATE_STORE_DIR ?? join(homedir(), '.local', 'share', 'sudoku-private-synthetic');
mkdirSync(directory, { recursive: true, mode: 0o700 });
const filename = join(directory, 'synthetic.sqlite');
const store = openStore(filename);
chmodSync(filename, 0o600);
seedSynthetic(store);
store.prune();
const port = Number(process.env.PRIVATE_STORE_PORT ?? 4785);
const server = privateServer(store, { host, tls });
server.listen(port, host, () => {
  console.log(`Synthetic private store: ${tls ? 'https' : 'http'}://${host}:${server.address().port}/`);
});
const cleanup = setInterval(() => store.prune(), 60 * 60000);
cleanup.unref();
server.on('close', () => {
  clearInterval(cleanup);
  store.db.close();
});
