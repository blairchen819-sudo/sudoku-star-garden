import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { postgresConnection } from '../private/postgres-connection.js';

process.umask(0o077);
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
const adminPassword = secret();
const ownerPassword = secret();
const ownerRole = 'sudoku_migration';
const adminRole = 'sudoku_test_admin';
const caFile = join(directory, 'certificate.pem');
const keyFile = join(directory, 'key.pem');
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
  await writeFile(passwordFile, adminPassword + '\n', { mode: 0o600 });
  run(pgCommand('initdb'), ['-D', data, '-U', adminRole, '--auth-host=scram-sha-256', '--auth-local=trust',
    '--pwfile=' + passwordFile, '--locale=C', '--encoding=UTF8']);
  await rm(passwordFile);
  run(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-out', caFile, '-keyout', keyFile]);
  await chmod(keyFile, 0o600);
  const hba = join(data, 'pg_hba.conf');
  await writeFile(hba, 'hostnossl all all all reject\n' + await readFile(hba, 'utf8'));
  const pgLog = join(directory, 'postgres.log');
  try {
    run(pgCommand('pg_ctl'), ['-D', data, '-l', pgLog,
      '-o', `-h 127.0.0.1,::1 -p ${port} -k ${directory} -c ssl=on -c ssl_cert_file=${caFile} -c ssl_key_file=${keyFile}`,
      '-w', 'start']);
  } catch (error) {
    // No roles or passwords have been sent to the server at this point.
    console.error(await readFile(pgLog, 'utf8').catch(() => 'PostgreSQL did not create a startup log'));
    throw error;
  }
  started = true;
  const connection = (user, password, db) => `postgresql://${user}:${password}@127.0.0.1:${port}/${db}`;
  const admin = new pg.Client(postgresConnection(connection(adminRole, adminPassword, 'postgres'),
    'test admin', { production: true, caFile }));
  await admin.connect();
  try {
    await admin.query(`CREATE ROLE ${ownerRole} LOGIN PASSWORD '${ownerPassword}'`);
    await admin.query(`CREATE ROLE ${appRole} LOGIN PASSWORD '${appPassword}'`);
    for (const role of ['anon', 'authenticated', 'authenticator', 'service_role']) await admin.query('CREATE ROLE ' + role);
    await admin.query('CREATE DATABASE ' + database);
    await admin.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC;
      GRANT CONNECT, CREATE ON DATABASE ${database} TO ${ownerRole};
      GRANT CONNECT ON DATABASE ${database} TO ${appRole}`);
  } finally { await admin.end(); }
  const migrationUrl = connection(ownerRole, ownerPassword, database);
  const databaseUrl = connection(appRole, appPassword, database);
  const env = {
    ...process.env,
    PRIVATE_TEST_PG_URL: databaseUrl,
    PRIVATE_TEST_PG_OWNER_URL: migrationUrl,
    PRIVATE_TEST_PG_APP_ROLE: appRole,
    PRIVATE_TEST_PG_CA_FILE: caFile,
    PRIVATE_TEST_PG_ADMIN_URL: connection(adminRole, adminPassword, database),
  };
  if (process.env.PRIVATE_TEST_HOSTED === '1') {
    run(process.execPath, ['scripts/supabase-public-parent-check.mjs'], env);
  } else {
    const migrationEnv = {
      ...env, PRIVATE_STORE_MODE: 'production', PRIVATE_STORE_PG_SCHEMA: 'family_private_browser',
      PRIVATE_STORE_PG_APP_ROLE: appRole, PRIVATE_STORE_PG_CA_FILE: caFile,
      PRIVATE_STORE_PG_MIGRATION_URL: migrationUrl.replace('@127.0.0.1:', '@localhost:') + '?sslmode=verify-full',
    };
    if (process.env.PRIVATE_TEST_ACCOUNT !== 'only') {
      run(process.execPath, ['scripts/private-postgres-migrate.mjs'], migrationEnv);
      run(process.execPath, ['scripts/private-postgres-migrate.mjs'], migrationEnv);
      run(process.execPath, ['--test', 'tests/private-store.test.js', 'tests/private-postgres.test.js'], env);
    }
    if (['1', 'only'].includes(process.env.PRIVATE_TEST_ACCOUNT)) {
      run(process.execPath, ['scripts/private-postgres-migrate.mjs'], {
        ...migrationEnv, PRIVATE_STORE_PG_SCHEMA: 'family_private_account',
      });
      run(process.execPath, ['scripts/account-sync-browser.mjs'], env);
    } else {
      run(process.execPath, ['scripts/private-away-browser.mjs', 'chromium'], {
        ...env, PRIVATE_AWAY_OUTPUT: '../output/evidence/supabase-connect/',
      });
    }
  }
} finally {
  if (started) {
    run(pgCommand('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop']);
    stopped = true;
  }
  await rm(directory, { recursive: true, force: true });
  if (stopped) console.log('Removed disposable PostgreSQL cluster and all synthetic schemas');
}
