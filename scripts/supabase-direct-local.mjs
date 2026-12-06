import assert from 'node:assert/strict';
import { randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { collectionActivationEnv } from '../private/hosted-store.js';

export const apiOrigin = 'https://127.0.0.1:54621';
export const siteOrigin = 'http://127.0.0.1:54630';
const internalHost = 'db.supabase.internal';
const certPath = 'output/supabase-direct/kong.crt';

export function localStatus() {
  const status = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { stdio: ['ignore', 'pipe', 'ignore'] }));
  const db = new URL(status.DB_URL);
  assert.equal(db.hostname, '127.0.0.1');
  assert.equal(db.port, '54622');
  assert.ok(status.ANON_KEY && status.SERVICE_ROLE_KEY);
  return status;
}

export async function localFetch(path, { key, token, data, method = 'GET', ...custom } = {}) {
  // Browser tests trust the isolated self-signed gateway only in their contexts.
  // Provisioning and readbacks pin the locally generated Kong certificate.
  const { readFile } = await import('node:fs/promises');
  const ca = await readFile(certPath);
  return new Promise((resolve, reject) => {
    const headers = { ...(key && { apikey: key }), ...(token && { Authorization: 'Bearer ' + token }), ...custom.headers };
    const body = data === undefined ? undefined : JSON.stringify(data);
    if (body !== undefined) Object.assign(headers, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
    const request = httpsRequest(apiOrigin + path, { method, headers, ca, checkServerIdentity: (_, cert) => {
      if (!cert.raw.equals(new X509Certificate(ca).raw)) return new Error('Unexpected local TLS certificate');
    } }, response => {
      const tls = response.socket.getProtocol();
      response.setEncoding('utf8');
      let raw = '';
      response.on('data', chunk => { raw += chunk; });
      response.on('end', () => {
        try { resolve({ status: response.statusCode, body: JSON.parse(raw), tls }); }
        catch (error) { reject(new Error(`Unexpected response for ${path}: ${response.statusCode}`, { cause: error })); }
      });
    });
    request.on('error', reject);
    request.setTimeout(12000, () => request.destroy(new Error('Local TLS request timed out')));
    request.end(body);
  });
}

export async function localDatabase(status, readOnly, work) {
  const client = new Client({ connectionString: status.DB_URL });
  await client.connect();
  try {
    if (readOnly) await client.query('BEGIN READ ONLY');
    return await work(client);
  } finally {
    if (readOnly) await client.query('ROLLBACK');
    await client.end();
  }
}

async function prepare() {
  // This subcommand runs before CLI start, so the CLI passes the isolated
  // credential through to its own Edge Runtime.
  const password = randomBytes(24).toString('hex');
  const parentPassword = randomBytes(24).toString('hex');
  await mkdir('output/supabase-direct', { recursive: true });
  await writeFile('supabase/functions/.env', [
    'SUDOKU_EDGE_DATABASE_URL=postgres://sudoku_family_edge:' + password + '@' + internalHost + ':5432/postgres',
    'SUDOKU_PARENT_DATABASE_URL=postgres://sudoku_family_parent_edge:' + parentPassword + '@' + internalHost + ':5432/postgres',
    'SUDOKU_SITE_ORIGIN=' + siteOrigin,
    'SUDOKU_SYNTHETIC_CLOCK=1',
    collectionActivationEnv + '=' + randomUUID(),
    '',
  ].join('\n'), { mode: 0o600, flag: 'wx' });
}

async function provision() {
  for (const [service, port] of [['kong', '8443'], ['db', '5432']]) {
    const bind = execFileSync('docker', ['port', 'supabase_' + service + '_sudoku-direct-synthetic', port], {
      encoding: 'utf8',
    }).trim();
    assert.match(bind, /^127\.0\.0\.1:5462[12]$/, 'Apply the synthetic loopback bindings before provisioning');
  }
  const status = localStatus();
  const { readFile } = await import('node:fs/promises');
  const envFile = await readFile('supabase/functions/.env', 'utf8');
  const { password, hostname } = new URL(envFile.match(/^SUDOKU_EDGE_DATABASE_URL=(.+)$/m)[1]);
  const parent = new URL(envFile.match(/^SUDOKU_PARENT_DATABASE_URL=(.+)$/m)[1]);
  assert.equal(parent.hostname, internalHost);
  assert.equal(parent.username, 'sudoku_family_parent_edge');
  assert.match(parent.password, /^[a-f0-9]{48}$/);
  const activation = envFile.split('\n').find(line => line.startsWith(collectionActivationEnv + '='))?.split('=')[1];
  assert.equal(hostname, internalHost);
  assert.match(password, /^[a-f0-9]{48}$/);
  await localDatabase(status, false, async db => {
    await db.query("ALTER ROLE sudoku_family_edge LOGIN PASSWORD '" + password + "'");
    await db.query("ALTER ROLE sudoku_family_parent_edge LOGIN PASSWORD '" + parent.password + "'");
    await db.query(`INSERT INTO family_direct.retention_policy (singleton, approved_days, collection_activation)
      VALUES (1, 14, $1) ON CONFLICT (singleton) DO UPDATE SET collection_activation = excluded.collection_activation`,
    [activation ?? null]);
  });
  const cert = execFileSync('openssl', ['s_client', '-showcerts', '-connect', '127.0.0.1:54621'], {
    input: '', stdio: ['pipe', 'pipe', 'ignore'],
  }).toString().match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)[0];
  await writeFile(certPath, cert + '\n');
  const config = 'output/supabase-direct/local-public.json';
  await writeFile(config, JSON.stringify({ url: apiOrigin, key: status.ANON_KEY }));
  execFileSync(process.execPath, ['scripts/stage-supabase-direct.mjs', '--site', config], { stdio: 'inherit',
    env: { ...process.env, SUDOKU_STAGE_SITE_DIRECTORY: fileURLToPath(new URL('../output/supabase-direct/site/', import.meta.url)) } });
}

if (process.argv[2] === 'prepare') await prepare();
if (process.argv[2] === 'provision') await provision();
