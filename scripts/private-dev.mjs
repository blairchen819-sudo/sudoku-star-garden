import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { openStore } from '../private/store.js';
import { seedSynthetic } from '../private/seed.js';
import { privateServer } from '../private/server.js';

process.umask(0o077);
const directory = process.env.PRIVATE_STORE_DIR ?? join(homedir(), '.local', 'share', 'sudoku-private-synthetic');
mkdirSync(directory, { recursive: true, mode: 0o700 });
const filename = join(directory, 'synthetic.sqlite');
const store = openStore(filename);
chmodSync(filename, 0o600);
seedSynthetic(store);
store.prune();
const port = Number(process.env.PRIVATE_STORE_PORT ?? 4785);
const server = privateServer(store);
server.listen(port, '127.0.0.1', () => {
  console.log('Synthetic private store: http://127.0.0.1:' + server.address().port + '/');
});
const cleanup = setInterval(() => store.prune(), 60 * 60000);
cleanup.unref();
server.on('close', () => {
  clearInterval(cleanup);
  store.db.close();
});
