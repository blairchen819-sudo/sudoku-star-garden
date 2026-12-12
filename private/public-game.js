import { bearer } from './supabase-auth.js';
import { RequestError, requireThat } from './events.js';
import {
  enterFamily, familyCodeAuthorized, familyEntryForParent, unlockFamilyEntry, validEntryKey, validEntryPublicId,
} from './family-entry.js';
import {
  openParentGate, PARENT_GRANT_HEADER, parentDigitSession, unlockParentCode, validParentGrant,
} from './family-parent-code.js';
import { gameAccess, parentPlayAccess, parentPlaySession } from './parent-access.js';
import { routes } from './routes.js';

const gameRoutes = routes.filter(([, pattern, role]) => role === 'game' && !pattern.source.includes('away-'));
const parentRoutes = [
  ['GET', /^\/api\/policy$/, 'parent', store => store.policy],
  ...routes.filter(([, pattern, role]) => role === 'parent' &&
    !/game-session|account-session|paired-device/.test(pattern.source)),
  ['GET', /^\/api\/profiles\/([\w.-]+)\/game-access$/, 'parent', null],
  ['PUT', /^\/api\/profiles\/([\w.-]+)\/game-access$/, 'parent', null],
  ['GET', /^\/api\/profiles\/([\w.-]+)\/parent-play$/, 'parent', null],
  ['PUT', /^\/api\/profiles\/([\w.-]+)\/parent-play$/, 'parent', null],
  ['POST', /^\/api\/profiles\/([\w.-]+)\/account-session$/, 'parent', null],
];
const grantPattern = /^[a-f0-9]{64}$/;

function loopbackOrigin(value) {
  if (typeof value !== 'string' || value !== value.trim()) return false;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    return url.origin === value && (url.protocol === 'http:' || url.protocol === 'https:') &&
      (host === '127.0.0.1' || host === 'localhost' || host === '::1');
  } catch {
    return false;
  }
}
// Browsers send these POSTs without a body or Content-Type; hosted Deno still
// exposes an empty stream. Every other route keeps requiring JSON.
const bodyless = /^\/(?:profiles\/[\w.-]+\/account-session|game\/check|game\/rounds\/[\w.-]+\/attach)$/;

async function readBody(request, max, emptyAllowed = false) {
  if (!['POST', 'PUT'].includes(request.method) || !request.body) return null;
  const json = request.headers.get('content-type')?.split(';')[0] === 'application/json';
  requireThat(json || emptyAllowed, 'expected_json', 415);
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let raw = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new RequestError(413, 'payload_too_large');
    }
    raw += decoder.decode(value, { stream: true });
  }
  if (!size) return null;
  requireThat(json, 'expected_json', 415);
  try { return JSON.parse(raw + decoder.decode()); }
  catch { throw new RequestError(400, 'invalid_json'); }
}

/** @param {{allowedOrigin: string, identity: (token: string) => Promise<string>,
 * usingStore: ReturnType<import('./edge-postgres.js').edgePostgres>,
 * usingParentStore?: ReturnType<import('./edge-postgres.js').edgePostgres> | null,
 * clockFor?: (request: Request) => () => number, testClock?: boolean, logError?: (error: unknown) => void,
 * familyEntryKey?: string, familyEntryRootPublicId?: string, legacyStarHold?: () => boolean}} options */
export function publicGame({ allowedOrigin, identity, usingStore, usingParentStore = null, clockFor = _request => Date.now, testClock = false,
  logError = _error => {}, familyEntryKey, familyEntryRootPublicId = '', legacyStarHold = () => false }) {
  const allowedRoutes = usingParentStore ? [...gameRoutes, ...parentRoutes] : gameRoutes;
  return async request => {
    const requestOrigin = request.headers.get('origin');
    const responseOrigin = loopbackOrigin(requestOrigin) ? requestOrigin : allowedOrigin;
    const headers = {
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': responseOrigin, 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-sudoku-game-grant, ' + PARENT_GRANT_HEADER +
        (testClock ? ', x-sudoku-test-clock' : ''), Vary: 'Origin',
    };
    const reply = (value, status = 200) => Response.json(value, { status, headers });
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/^(?:\/functions\/v1)?\/family(?=\/)/, '');
      const login = path === '/game/login' && ['POST', 'OPTIONS'].includes(request.method);
      const entry = path === '/family/entry' && ['POST', 'OPTIONS'].includes(request.method);
      const entryStatus = path === '/family/entry' && request.method === 'GET';
      const unlock = path === '/family/entry/unlock' && ['POST', 'OPTIONS'].includes(request.method);
      const parentGate = path === '/family/parent-gate' && ['POST', 'OPTIONS'].includes(request.method);
      const parentUnlock = path === '/family/parent-gate/unlock' && ['POST', 'OPTIONS'].includes(request.method);
      const route = allowedRoutes.find(([method, pattern]) =>
        (request.method === 'OPTIONS' || method === request.method) && pattern.test('/api' + path));
      requireThat(login || entry || entryStatus || unlock || parentGate || parentUnlock || route, 'route_not_found', 404);
      const origin = requestOrigin;
      requireThat(!origin || origin === allowedOrigin || loopbackOrigin(origin), 'origin_denied', 403);
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      // A cached v4 portal reads these public capabilities before login.
      if (path === '/policy' && !request.headers.has('authorization') && !request.headers.has('x-sudoku-game-grant')) {
        return reply({ accountSync: true, production: true, collectionEnabled: false, retentionDays: null });
      }
      const clock = clockFor(request);
      if (entry) {
        // Root posts {code}; /join/?e= posts {public_id, code}. Email play login stays open.
        requireThat(!request.headers.has('authorization') && !request.headers.has('x-sudoku-game-grant') &&
          !request.headers.has(PARENT_GRANT_HEADER), 'wrong_role', 403);
        requireThat(validEntryKey(familyEntryKey), 'family_entry_unavailable', 503);
        const body = await readBody(request, 256);
        const result = await usingStore(clock, (store, sql) =>
          enterFamily(store, sql, body, clock(), familyEntryKey, familyEntryRootPublicId));
        return reply(result.body, result.status);
      }
      if (parentGate) {
        // Lobby parent settings: play grant + independent digit code → short parent ticket.
        requireThat(!request.headers.has('authorization') && !request.headers.has(PARENT_GRANT_HEADER), 'wrong_role', 403);
        requireThat(validEntryKey(familyEntryKey), 'parent_code_unavailable', 503);
        const grant = request.headers.get('x-sudoku-game-grant') ?? '';
        requireThat(grantPattern.test(grant), 'unauthenticated', 401);
        const body = await readBody(request, 256);
        const result = await usingStore(clock, async (store, sql) => {
          const session = await store.auth(grant, 'game');
          const authorized = await familyCodeAuthorized(sql, session) || await sql.get(`SELECT 1 FROM public_game_sessions s
            JOIN public_game_accounts a USING (user_id)
            WHERE s.token_hash = ? AND a.profile_id = ? AND a.family_id = ?`,
          session.token_hash, session.profile_id, session.family_id);
          requireThat(session.account && authorized, 'account_session_required', 403);
          return openParentGate(sql, session, body, clock(), familyEntryKey);
        });
        return reply(result.body, result.status);
      }
      if (parentUnlock) {
        requireThat(!request.headers.has('x-sudoku-game-grant'), 'wrong_role', 403);
        requireThat(usingParentStore, 'family_not_assigned', 403);
        const token = bearer(request.headers.get('authorization'));
        requireThat(token, 'unauthenticated', 401);
        const user = await identity(token);
        return reply(await usingParentStore(clock, async (_store, sql) => {
          const membership = await sql.get('SELECT family_id FROM public_parent_accounts WHERE user_id = ?', user);
          requireThat(membership, 'family_not_assigned', 403);
          return unlockParentCode(sql, membership.family_id);
        }));
      }
      if (entryStatus) {
        // Only the logged-in parent's own family entry id — never a site-wide default.
        requireThat(!request.headers.has('x-sudoku-game-grant'), 'wrong_role', 403);
        requireThat(usingParentStore, 'family_not_assigned', 403);
        const token = bearer(request.headers.get('authorization'));
        requireThat(token, 'unauthenticated', 401);
        const user = await identity(token);
        return reply(await usingParentStore(clock, async (_store, sql) => {
          const membership = await sql.get('SELECT family_id FROM public_parent_accounts WHERE user_id = ?', user);
          requireThat(membership, 'family_not_assigned', 403);
          return familyEntryForParent(sql, membership.family_id);
        }));
      }
      if (unlock) {
        requireThat(!request.headers.has('x-sudoku-game-grant'), 'wrong_role', 403);
        requireThat(usingParentStore, 'family_not_assigned', 403);
        const token = bearer(request.headers.get('authorization'));
        requireThat(token, 'unauthenticated', 401);
        const user = await identity(token);
        const body = await readBody(request, 256);
        requireThat(body && typeof body === 'object' && validEntryPublicId(body.public_id) && Object.keys(body).length === 1,
          'invalid_input');
        const membership = await usingParentStore(clock, (_store, sql) =>
          sql.get('SELECT family_id FROM public_parent_accounts WHERE user_id = ?', user));
        requireThat(membership, 'family_not_assigned', 403);
        return reply(await usingStore(clock, (_store, sql) =>
          unlockFamilyEntry(sql, membership.family_id, body.public_id)));
      }
      if (login) {
        // Original email play login is unchanged; digit entry does not gate it.
        const user = await identity(bearer(request.headers.get('authorization')));
        return reply(await usingStore(clock, async (store, sql) => {
          const membership = await sql.get('SELECT profile_id, family_id FROM public_game_accounts WHERE user_id = ?', user);
          requireThat(membership, 'game_account_not_authorized', 403);
          const grant = await store.accountSession(membership, membership.profile_id);
          await sql.run('INSERT INTO public_game_sessions (token_hash, user_id) VALUES (?, ?)', grant.queue_scope, user);
          return grant;
        }));
      }
      const [, pattern, role, handler] = route;
      const match = pattern.exec('/api' + path);
      if (role === 'parent') {
        requireThat(!request.headers.has('x-sudoku-game-grant'), 'wrong_role', 403);
        const parentGrant = request.headers.get(PARENT_GRANT_HEADER) ?? '';
        const body = await readBody(request, path.endsWith('/play-import') ? 5_000_000 : 65536, bodyless.test(path));
        if (validParentGrant(parentGrant)) {
          // Digit parent ticket from lobby gate — only settings writes for this family.
          requireThat(!request.headers.has('authorization'), 'wrong_role', 403);
          requireThat(usingParentStore || usingStore, 'family_not_assigned', 403);
          const parentStore = usingParentStore ?? usingStore;
          return reply(await parentStore(clock, async (store, sql) => {
            const session = await parentDigitSession(sql, parentGrant, clock());
            requireThat(handler, 'route_not_found', 404);
            requireThat(!path.endsWith('/account-session') && !path.endsWith('/parent-play') &&
              !path.endsWith('/game-access') && !path.endsWith('/paired-device') &&
              !/\/(events|export)$/.test(path) && request.method !== 'DELETE', 'wrong_role', 403);
            return handler(store, session, match[1], body, url.searchParams, match[2]);
          }, { write: request.method !== 'GET' }));
        }
        const user = await identity(bearer(request.headers.get('authorization')));
        requireThat(!request.headers.has(PARENT_GRANT_HEADER), 'wrong_role', 403);
        return reply(await usingParentStore(clock, async (store, sql) => {
          const session = await sql.get('SELECT family_id FROM public_parent_accounts WHERE user_id = ?', user);
          requireThat(session, 'family_not_assigned', 403);
          if (handler) return handler(store, session, match[1], body, url.searchParams, match[2]);
          if (path.endsWith('/account-session')) return parentPlaySession(store, sql, session, user, match[1]);
          const access = path.endsWith('/parent-play') ? parentPlayAccess : gameAccess;
          return access(sql, session, match[1], request.method === 'PUT' ? body : undefined);
        }, { write: request.method !== 'GET' }));
      }
      const grant = request.headers.get('x-sudoku-game-grant') ?? '';
      requireThat(grantPattern.test(grant), 'unauthenticated', 401);
      let body = await readBody(request, path === '/game/play-state' ? 5_000_000 : 65536, bodyless.test(path));
      return reply(await usingStore(clock, async (store, sql) => {
        const session = await store.auth(grant, 'game');
        const parentPlay = session.account && await sql.get('SELECT 1 FROM active_parent_play_sessions WHERE token_hash = ?',
          session.token_hash);
        const authorized = parentPlay || await sql.get(`SELECT 1 FROM public_game_sessions s
          JOIN public_game_accounts a USING (user_id)
          WHERE s.token_hash = ? AND a.profile_id = ? AND a.family_id = ?`,
        session.token_hash, session.profile_id, session.family_id) || await familyCodeAuthorized(sql, session);
        requireThat(session.account && authorized, 'account_session_required', 403);
        if (path === '/game/play-state' && request.method === 'GET' && legacyStarHold()) {
          requireThat(url.searchParams.get('stars') === 'v2', 'shell_upgrade_required', 503);
        }
        if (path === '/game/play-state' && request.method === 'PUT') {
          // v4 clients omit epoch. The parent-issued grant has already passed
          // the same profile epoch check in store.auth and in the binding view.
          requireThat(body && (body.epoch === session.epoch || (parentPlay && !Object.hasOwn(body, 'epoch'))),
            'operation_epoch_mismatch', 409);
          const { epoch, ...operation } = body;
          body = operation;
        }
        return handler(store, session, match[1], body, url.searchParams, match[2]);
      }, { write: request.method !== 'GET' }));
    } catch (error) {
      if (error instanceof RequestError) return reply({ error: error.message }, error.status);
      if (['55P03', '57014'].includes(error?.code)) return reply({ error: 'store_busy' }, 503);
      logError(error);
      return reply({ error: 'internal_error' }, 500);
    }
  };
}
