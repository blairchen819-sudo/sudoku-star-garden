import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { migratePostgres } from '../private/postgres-migrate.js';

const directory = await mkdtemp(join(tmpdir(), 'sudoku-pg-'));
const data = join(directory, 'data');
const passwordFile = join(directory, 'password');
const binaries = process.env.PRIVATE_TEST_PG_BIN;
function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Command failed: ' + command);
}
const pgCommand = name => binaries ? join(binaries, name) : name;
const secret = () => randomBytes(24).toString('hex');
const ownerPassword = secret();
const appPassword = secret();
const appRole = 'sudoku_store';
const database = 'sudoku_private_synthetic_check';
let started = false;
let stopped = false;
try {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  await writeFile(passwordFile, ownerPassword + '\n', { mode: 0o600 });
  run(pgCommand('initdb'), ['-D', data, '-U', 'sudoku_migration', '--auth-host=scram-sha-256', '--auth-local=trust',
    '--pwfile=' + passwordFile, '--locale=C', '--encoding=UTF8']);
  await rm(passwordFile);
  run(pgCommand('pg_ctl'), ['-D', data, '-l', join(directory, 'postgres.log'),
    '-o', `-h 127.0.0.1 -p ${port} -k ${directory}`, '-w', 'start']);
  started = true;
  const connection = (user, password, db) => `postgresql://${user}:${password}@127.0.0.1:${port}/${db}`;
  const admin = new pg.Client({ connectionString: connection('sudoku_migration', ownerPassword, 'postgres') });
  await admin.connect();
  try {
    await admin.query(`CREATE ROLE ${appRole} LOGIN PASSWORD '${appPassword}'`);
    for (const role of ['anon', 'authenticated', 'authenticator', 'service_role']) await admin.query('CREATE ROLE ' + role);
    await admin.query('CREATE DATABASE ' + database);
  } finally { await admin.end(); }
  const migrationUrl = connection('sudoku_migration', ownerPassword, database);
  const databaseUrl = connection(appRole, appPassword, database);
  const env = {
    ...process.env,
    PRIVATE_TEST_PG_URL: databaseUrl,
    PRIVATE_TEST_PG_OWNER_URL: migrationUrl,
    PRIVATE_TEST_PG_APP_ROLE: appRole,
  };
  await migratePostgres({ migrationUrl, appRole, schema: 'family_private_browser' });
  run(process.execPath, ['--test', 'tests/private-store.test.js', 'tests/private-postgres.test.js'], env);
  run(process.execPath, ['scripts/private-away-browser.mjs', 'chromium'], {
    ...env, PRIVATE_AWAY_OUTPUT: '../output/evidence/supabase-postgres-prep/',
  });
} finally {
  if (started) {
    run(pgCommand('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop']);
    stopped = true;
  }
  await rm(directory, { recursive: true, force: true });
  if (stopped) console.log('Removed disposable PostgreSQL cluster and all synthetic schemas');
}
