// Synthetic family behind a production-shaped Edge handler (SQLite) for the family
// code entry: one approved synthetic household with points, a redemption, a board in
// progress, gift settings and parent limits, plus the family_entry tables.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { join } from 'node:path';
import { exportPlaySave, readFamily } from '../dist/family.js';
import { editCell, ensureRound, puzzleForRound } from '../dist/progress.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift, setGiftActive } from '../dist/rewards.js';
import { newFamilyCode } from '../private/family-entry.js';
import { publicGame } from '../private/public-game.js';
import { sqliteSession } from '../private/sql-session.js';
import { createStore } from '../private/store-core.js';
import { roles, seedSynthetic } from '../private/seed.js';

export const SYNTHETIC_ENTRY_KEY = 'a1'.repeat(32);
export const SYNTHETIC_FAMILY_CODE = '274915';
export const SYNTHETIC_EMAIL_USER = 'synthetic-game-user';
export const SYNTHETIC_PARENT_USER = 'synthetic-parent-user';
export const SYNTHETIC_PARENT_JWT = 'synthetic-parent-jwt';
export const SYNTHETIC_PARENT_EMAIL = 'parent@example.test';
export const SYNTHETIC_PARENT_PASSWORD = 'synthetic-parent-password';
// Dual-assigned identity: raw parent_accounts row plus a game_accounts row, so it is
// excluded from public_parent_accounts the same way formal parent settings exclude it.
export const SYNTHETIC_DUAL_USER = 'synthetic-dual-user';
export const SYNTHETIC_DUAL_JWT = 'synthetic-dual-jwt';

export const entrySchema = `
  CREATE TABLE public_game_accounts (user_id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, family_id TEXT NOT NULL);
  CREATE TABLE public_game_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL);
  CREATE TABLE active_parent_play_sessions (token_hash TEXT PRIMARY KEY);
  CREATE TABLE parent_accounts (user_id TEXT PRIMARY KEY, family_id TEXT NOT NULL);
  CREATE TABLE family_entry (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), profile_id TEXT NOT NULL,
    salt TEXT NOT NULL, code_hash TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
    failures INTEGER NOT NULL DEFAULT 0, window_start TEXT, window_failures INTEGER NOT NULL DEFAULT 0, locked_until TEXT);
  CREATE TABLE family_entry_sessions (token_hash TEXT PRIMARY KEY, profile_id TEXT NOT NULL, generation INTEGER NOT NULL);
`;

// The household's save before the upgrade: 900 + 120 points over two months, one
// redemption, two configured gifts (one off the shelf) and a 4×4 board in progress.
export function householdSave(at) {
  const family = readFamily(null, true);
  setGift(family.rewards, null, '合成贴纸', 50);
  setGift(family.rewards, null, '合成绘本', 300);
  setGiftActive(family.rewards, 2, false);
  recordCompletion(family.rewards, 'sudoku:last-month', 120, at - 40 * 86_400_000, 'sudoku');
  recordCompletion(family.rewards, 'sudoku:history', 900, at - 7_200_000, 'sudoku');
  family.score = 1020;
  const offer = redemptionOffer(monthlyProgress(family.rewards, at), family.rewards.gifts[0]);
  if (redeemGift(family.rewards, offer, at - 3_600_000, 'redeem:history') !== null) throw new Error('fixture redemption');
  family.level = 'warmup';
  const round = ensureRound(family, 'warmup');
  const puzzle = puzzleForRound('warmup', round);
  const cell = puzzle.clues.findIndex(value => !value);
  editCell(round, cell, puzzle.solution[cell]);
  return { family, board: { id: round.id, cell, value: puzzle.solution[cell] } };
}

export function guestSave(at) {
  const family = readFamily(null, true);
  setGift(family.rewards, null, '游客小奖', 40);
  recordCompletion(family.rewards, 'sudoku:guest', 820, at - 5_400_000, 'sudoku');
  family.score = 820;
  const offer = redemptionOffer(monthlyProgress(family.rewards, at), family.rewards.gifts[0]);
  if (redeemGift(family.rewards, offer, at - 1_800_000, 'redeem:guest') !== null) throw new Error('fixture guest redemption');
  return family;
}

export async function createEntryEdge({ now, live = false, allowedOrigin = '', code = SYNTHETIC_FAMILY_CODE,
  key = SYNTHETIC_ENTRY_KEY } = {}) {
  const clock = live ? { get now() { return Date.now(); } } : { now };
  const sql = sqliteSession(':memory:');
  sql.exec(entrySchema);
  const store = createStore(sql, () => clock.now, {
    production: true, accountSync: true, allowCollection: false, publicParent: true,
    retentionDays: null, manageRetentionPolicy: false, atomicSudoku: true,
  });
  await seedSynthetic(store, clock.now, { accountSync: true });
  const parentAuth = store.auth(store.login(roles[0]).token, 'parent');
  const [profile] = store.profiles(parentAuth);
  const household = householdSave(clock.now);
  store.importPlay(parentAuth, profile.id, JSON.parse(exportPlaySave(household.family)));
  store.setLimit(parentAuth, profile.id, 'dino-ten', { daily_limit: 2, observation_limit: 1, paused: false });
  store.setLimit(parentAuth, profile.id, 'insect-light', { daily_limit: 3, observation_limit: 1, paused: true });
  sql.run('INSERT INTO public_game_accounts VALUES (?, ?, ?)', SYNTHETIC_EMAIL_USER, profile.id, parentAuth.family_id);
  sql.run('INSERT INTO parent_accounts VALUES (?, ?)', SYNTHETIC_PARENT_USER, parentAuth.family_id);
  sql.run('INSERT INTO parent_accounts VALUES (?, ?)', SYNTHETIC_DUAL_USER, parentAuth.family_id);
  // Hosted parent routes and unlock both use public_parent_accounts (excludes dual identities).
  sql.exec('CREATE TABLE IF NOT EXISTS public_parent_accounts (user_id TEXT PRIMARY KEY, family_id TEXT NOT NULL)');
  sql.run('INSERT INTO public_parent_accounts VALUES (?, ?)', SYNTHETIC_PARENT_USER, parentAuth.family_id);
  // Parent settings UI reads these hosted columns/tables before rendering the unlock control.
  sql.exec('ALTER TABLE profiles ADD COLUMN parent_play_enabled INTEGER NOT NULL DEFAULT 0');
  sql.exec(`CREATE TABLE IF NOT EXISTS game_accounts (
    user_id TEXT PRIMARY KEY, profile_id TEXT, enabled INTEGER NOT NULL DEFAULT 0)`);
  sql.run('INSERT INTO game_accounts VALUES (?, ?, 1)', SYNTHETIC_DUAL_USER, profile.id);
  setFamilyCode(sql, profile.id, code, key);

  let lockChain = Promise.resolve();
  const usingStore = (_clock, work) => {
    const run = lockChain.then(() => work(store, sql));
    lockChain = run.catch(() => {});
    return run;
  };
  const errors = [];
  const edge = origin => publicGame({
    allowedOrigin: origin, familyEntryKey: key, usingStore, usingParentStore: usingStore,
    clockFor: () => () => clock.now,
    identity: async token => {
      if (token === SYNTHETIC_PARENT_JWT) return SYNTHETIC_PARENT_USER;
      if (token === SYNTHETIC_DUAL_JWT) return SYNTHETIC_DUAL_USER;
      if (token === 'synthetic-play-jwt') return SYNTHETIC_EMAIL_USER;
      throw Object.assign(new Error('unauthenticated'), { status: 401 });
    },
    logError: error => errors.push(error),
  });
  return { clock, sql, store, parentAuth, profile, household, edge, handler: edge(allowedOrigin), errors };
}

// Loopback HTTPS site and Edge for a fixture. `stage(side, checkout)` stages that checkout's
// site against this Edge; `use(side)` switches what the one site origin serves, so an
// upgrade keeps the browser's storage and service workers.
export async function serveEntry(fixture, work, { http = false } = {}) {
  execFileSync(process.env.OPENSSL_BIN ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', join(work, 'server.key'), '-out', join(work, 'server.crt')], { stdio: 'ignore' });
  const tls = { key: await readFile(join(work, 'server.key')), cert: await readFile(join(work, 'server.crt')) };
  let handler;
  let side = null;
  let siteOrigin = '';
  const requests = [];
  const control = { entryDelayMs: 0 };
  const edge = createHttpsServer(tls, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    requests.push({ method: req.method, path: req.url, body: raw.toString('utf8') });
    if (req.url?.startsWith('/auth/v1/token')) {
      const cors = { 'Access-Control-Allow-Origin': siteOrigin, 'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Cache-Control': 'no-store' };
      if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
      let email = '';
      try { email = JSON.parse(raw.toString('utf8')).email ?? ''; } catch { /* ignore */ }
      const access_token = email === SYNTHETIC_PARENT_EMAIL ? SYNTHETIC_PARENT_JWT : 'synthetic-play-jwt';
      return res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }).end(JSON.stringify({ access_token }));
    }
    if (req.method === 'POST' && req.url?.endsWith('/family/entry') && control.entryDelayMs) {
      await new Promise(resolve => setTimeout(resolve, control.entryDelayMs));
    }
    const response = await handler(new Request(`https://127.0.0.1:${edge.address().port}${req.url}`, {
      method: req.method, headers: req.headers, ...(raw.length ? { body: raw } : {}),
    }));
    res.writeHead(response.status, Object.fromEntries(response.headers.entries())).end(await response.text());
  }).listen(0, '127.0.0.1');
  await once(edge, 'listening');
  const edgeOrigin = `https://127.0.0.1:${edge.address().port}`;
  const serve = async (req, res) => {
    let pathname = decodeURIComponent(new URL(req.url, 'https://localhost').pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    const rel = pathname.slice(1);
    if (!side || !/^[\w./-]+$/.test(rel) || rel.includes('..')) return res.writeHead(404).end();
    try {
      const body = await readFile(join(work, side, rel));
      res.writeHead(200, { 'Content-Type': types[rel.split('.').at(-1)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
        .end(body);
    } catch {
      res.writeHead(404).end();
    }
  };
  // Plain http://localhost is a secure context with real service workers; self-signed HTTPS is not.
  const site = (http ? createHttpServer(serve) : createHttpsServer(tls, serve)).listen(Number(process.env.SITE_PORT ?? 0), '127.0.0.1');
  await once(site, 'listening');
  siteOrigin = http ? `http://localhost:${site.address().port}` : `https://127.0.0.1:${site.address().port}`;
  handler = fixture.edge(siteOrigin);
  const config = join(work, 'family-config.json');
  await writeFile(config, JSON.stringify({ url: edgeOrigin, key: 'sb_publishable_synthetic_entry' }));
  return {
    siteOrigin, edgeOrigin, requests, control,
    stage(name, checkout) {
      execFileSync(process.execPath, ['scripts/stage-supabase-direct.mjs', '--site', config], {
        cwd: checkout, env: { ...process.env, SUDOKU_STAGE_SITE_DIRECTORY: join(work, name) }, stdio: 'ignore',
      });
    },
    use(name) { side = name; },
    async close() {
      await Promise.all([edge, site].map(server => new Promise(resolve => server.close(resolve))));
    },
  };
}

const types = {
  html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp3: 'audio/mpeg',
  svg: 'image/svg+xml', txt: 'text/plain', json: 'application/json', png: 'image/png',
};

export function setFamilyCode(sql, profileId, code, key = SYNTHETIC_ENTRY_KEY) {
  const { salt, code_hash: hash } = newFamilyCode(code, key);
  sql.run(`INSERT INTO family_entry (singleton, profile_id, salt, code_hash) VALUES (1, ?, ?, ?)
    ON CONFLICT (singleton) DO UPDATE SET profile_id = excluded.profile_id, salt = excluded.salt, code_hash = excluded.code_hash,
      enabled = 1, generation = family_entry.generation + 1, failures = 0, window_start = NULL, window_failures = 0,
      locked_until = NULL`, profileId, salt, hash);
}
