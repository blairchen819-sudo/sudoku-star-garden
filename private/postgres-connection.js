import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';

export class PostgresSetupError extends Error {}

function parseUrl(value, label, production) {
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const { username, password, pathname } = url;
    const validOptions = !url.search || (production && url.search === '?sslmode=verify-full');
    if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
        !(isIP(host) || /^[a-z0-9][a-z0-9.-]*$/i.test(host)) ||
        !username || (production && !password) || !/^\/[^/]+$/.test(pathname) || !validOptions || url.hash ||
        (url.port && Number(url.port) === 0)) throw new Error();
    const fields = [username, password, pathname.slice(1)].map(decodeURIComponent);
    if (fields.some(field => field.includes('\0')) || fields[2].includes('/')) throw new Error();
    if (!production && (host !== '127.0.0.1' || !url.port ||
        !/^sudoku_private_synthetic_[a-zA-Z0-9_-]+$/.test(fields[2]))) throw new Error();
    return { host, port: Number(url.port || 5432), user: fields[0], password: fields[1], database: fields[2] };
  } catch {
    throw new PostgresSetupError(production
      ? label + ' requires a PostgreSQL URL with user, password, host and database (only sslmode=verify-full is allowed)'
      : label + ' requires user, 127.0.0.1, port and a sudoku_private_synthetic_ database without URL options');
  }
}

export function postgresConnection(value, label, { production = false, caFile } = {}) {
  const config = parseUrl(value, label, production);
  let ca;
  if (caFile) {
    try { ca = readFileSync(caFile); }
    catch { throw new PostgresSetupError('Cannot read the configured PostgreSQL CA certificate'); }
  }
  const tls = production || Boolean(ca);
  return {
    ...config,
    // Keep URL and PGSSLMODE from overriding the TLS policy. The check binds the
    // peer certificate to the configured host, including when that host is an IP.
    ssl: tls ? {
      ca, rejectUnauthorized: true, minVersion: 'TLSv1.2',
      checkServerIdentity: (_host, cert) => checkServerIdentity(config.host, cert),
    } : false,
    sslnegotiation: 'postgres',
    connectionTimeoutMillis: 5000,
  };
}

export function postgresSetupMessage(error) {
  if (error instanceof PostgresSetupError) return error.message;
  if (error.code === 'ERR_TLS_CERT_ALTNAME_INVALID') return 'PostgreSQL TLS hostname verification failed';
  if (/CERT|ISSUER|SELF_SIGNED|UNABLE_TO_VERIFY/.test(String(error.code))) return 'PostgreSQL TLS certificate trust verification failed';
  if (error.code === '28P01' || error.code === '28000') return 'PostgreSQL authentication failed';
  if (error.message === 'The server does not support SSL connections') return 'PostgreSQL server did not negotiate required TLS';
  if (error.code === '42501') return 'PostgreSQL operation denied by database permissions';
  return 'PostgreSQL operation failed. Check database reachability, TLS configuration and schema migration.';
}
