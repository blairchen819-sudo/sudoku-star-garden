import { readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { postgresSession } from '../private/sql-session.js';
import { privateServer } from '../private/server.js';
import { supabaseAuth } from '../private/supabase-auth.js';
import { collectionActivationEnv } from '../private/hosted-store.js';
import { lanParentService, lanPrivileges } from '../private/lan-parent.js';

const env = process.env;
try {
  const { SUDOKU_LAN_HOST: host, SUDOKU_LAN_PORT: port, SUDOKU_LAN_TLS_CERT: cert, SUDOKU_LAN_TLS_KEY: key,
    SUDOKU_LAN_AUTH_URL: authUrl, SUDOKU_LAN_AUTH_PUBLISHABLE_KEY: authKey } = env;
  if (!isIPv4(host) || host.startsWith('127.') || !/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535) {
    throw new Error('Invalid LAN listener settings');
  }
  const api = new URL(authUrl);
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(api.origin) || api.origin !== authUrl ||
      !/^sb_publishable_[\w-]+$/.test(authKey ?? '')) throw new Error('Invalid Supabase Auth settings');
  const db = await postgresSession({
    databaseUrl: env.SUDOKU_LAN_DATABASE_URL, caFile: env.SUDOKU_LAN_DB_CA_FILE, schema: 'family_direct',
    production: true, expectedRole: 'sudoku_family_lan', privileges: lanPrivileges,
    columnPrivileges: { game_accounts: ['enabled'] },
  });
  try {
    const auth = supabaseAuth({ url: authUrl, key: authKey });
    const lanParent = await lanParentService(db, auth, { collectionActivation: () => env[collectionActivationEnv] });
    const server = privateServer(lanParent.store, { host, tls: { cert: readFileSync(cert), key: readFileSync(key) }, lanParent });
    server.once('error', () => { console.error('LAN HTTPS listener failed'); void db.close(); process.exitCode = 1; });
    server.listen(+port, host, () => console.log('Family parent LAN HTTPS listener ready'));
  } catch (error) {
    await db.close();
    throw error;
  }
} catch {
  console.error('LAN parent startup failed. Check listener, TLS, Auth, database and role settings.');
  process.exitCode = 1;
}
