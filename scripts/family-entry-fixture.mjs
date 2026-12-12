// Synthetic Edge + SQLite for the independent new-family digit-code entry.
// OLD family keeps email play login only; NEW family has a blank save + code entry.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { join } from 'node:path';
import { exportPlaySave, readFamily } from '../dist/family.js';
import { editCell, ensureRound, puzzleForRound } from '../dist/progress.js';
import { monthlyProgress, recordCompletion, redeemGift, redemptionOffer, setGift, setGiftActive } from '../dist/rewards.js';
import { RequestError } from '../private/events.js';
import { newFamilyCode } from '../private/family-entry.js';
import { newParentCode } from '../private/family-parent-code.js';
import { publicGame } from '../private/public-game.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { sqliteSession } from '../private/sql-session.js';
import { createStore } from '../private/store-core.js';

export const SYNTHETIC_ENTRY_KEY = 'a1'.repeat(32);
export const SYNTHETIC_FAMILY_CODE = '274915';
export const SYNTHETIC_NEW_PUBLIC_ID = 'c0de'.repeat(8);
export const SYNTHETIC_EMAIL_USER = 'synthetic-game-user';
export const SYNTHETIC_PARENT_USER = 'synthetic-parent-user';
export const SYNTHETIC_PARENT_JWT = 'synthetic-parent-jwt';
export const SYNTHETIC_PARENT_EMAIL = 'parent@example.test';
export const SYNTHETIC_PARENT_PASSWORD = 'synthetic-parent-password';
export const SYNTHETIC_OLD_PARENT_USER = 'synthetic-old-parent-user';
export const SYNTHETIC_OLD_PARENT_JWT = 'synthetic-old-parent-jwt';
export const SYNTHETIC_OLD_PARENT_EMAIL = 'old-parent@example.test';
export const SYNTHETIC_OLD_PARENT_PASSWORD = 'synthetic-old-parent-password';
// Dual-assigned identity: raw parent_accounts + game_accounts, excluded from
// public_parent_accounts the same way formal parent settings exclude it.
export const SYNTHETIC_DUAL_USER = 'synthetic-dual-user';
export const SYNTHETIC_DUAL_JWT = 'synthetic-dual-jwt';

export const entrySchema = `
  CREATE TABLE public_game_accounts (user_id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, family_id TEXT NOT NULL);
  CREATE TABLE public_game_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL);
  CREATE TABLE active_parent_play_sessions (token_hash TEXT PRIMARY KEY);
  CREATE TABLE parent_accounts (user_id TEXT PRIMARY KEY, family_id TEXT NOT NULL);
  CREATE TABLE public_parent_accounts (user_id TEXT PRIMARY KEY, family_id TEXT NOT NULL);
  CREATE TABLE family_code_entries (
    public_id TEXT PRIMARY KEY, profile_id TEXT NOT NULL UNIQUE,
    salt TEXT NOT NULL, code_hash TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1, failures INTEGER NOT NULL DEFAULT 0,
    window_start TEXT, window_failures INTEGER NOT NULL DEFAULT 0, locked_until TEXT);
  CREATE TABLE family_code_sessions (token_hash TEXT PRIMARY KEY, profile_id TEXT NOT NULL, generation INTEGER NOT NULL);
  CREATE TABLE family_parent_codes (
    family_id TEXT PRIMARY KEY, salt TEXT NOT NULL, code_hash TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1, failures INTEGER NOT NULL DEFAULT 0,
    window_start TEXT, window_failures INTEGER NOT NULL DEFAULT 0, locked_until TEXT);
  CREATE TABLE family_parent_sessions (
    token_hash TEXT PRIMARY KEY, family_id TEXT NOT NULL, profile_id TEXT NOT NULL, generation INTEGER NOT NULL, expires_at TEXT NOT NULL);
  CREATE TABLE game_accounts (user_id TEXT PRIMARY KEY, profile_id TEXT, enabled INTEGER NOT NULL DEFAULT 0);
`;
export const SYNTHETIC_PARENT_CODE = '519274';
// Weak six-digit PIN used only via admin-initial path (simulates household-chosen initial).
export const SYNTHETIC_ADMIN_PARENT_CODE = '123456';
export const SYNTHETIC_ADMIN_FAMILY_ID = 'synthetic-admin-family';

// Optional richer NEW-family save for live preview (not used by unit tests).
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

  const oldParent = store.auth(store.login(roles[0]).token, 'parent');
  const [oldProfile] = store.profiles(oldParent);
  const newParent = store.auth(store.login(roles[1]).token, 'parent');
  const [newProfile] = store.profiles(newParent);

  // NEW profile only: blank for unit tests; household for live preview.
  const household = live ? householdSave(clock.now) : null;
  const save = household ? household.family : readFamily(null, true);
  store.importPlay(newParent, newProfile.id, JSON.parse(exportPlaySave(save)));
  if (household) {
    store.setLimit(newParent, newProfile.id, 'dino-ten', { daily_limit: 2, observation_limit: 1, paused: false });
    store.setLimit(newParent, newProfile.id, 'insect-light', { daily_limit: 3, observation_limit: 1, paused: true });
  }

  // OLD family: email play only — no family_code_entries row.
  sql.run('INSERT INTO public_game_accounts VALUES (?, ?, ?)', SYNTHETIC_EMAIL_USER, oldProfile.id, oldParent.family_id);

  // NEW + OLD public parents; dual identity stays excluded from public_parent_accounts.
  sql.run('INSERT INTO parent_accounts VALUES (?, ?)', SYNTHETIC_PARENT_USER, newParent.family_id);
  sql.run('INSERT INTO parent_accounts VALUES (?, ?)', SYNTHETIC_OLD_PARENT_USER, oldParent.family_id);
  sql.run('INSERT INTO parent_accounts VALUES (?, ?)', SYNTHETIC_DUAL_USER, newParent.family_id);
  sql.run('INSERT INTO public_parent_accounts VALUES (?, ?)', SYNTHETIC_PARENT_USER, newParent.family_id);
  sql.run('INSERT INTO public_parent_accounts VALUES (?, ?)', SYNTHETIC_OLD_PARENT_USER, oldParent.family_id);
  sql.run('INSERT INTO game_accounts VALUES (?, ?, 1)', SYNTHETIC_DUAL_USER, newProfile.id);
  sql.exec('ALTER TABLE profiles ADD COLUMN parent_play_enabled INTEGER NOT NULL DEFAULT 0');

  setFamilyCode(sql, newProfile.id, code, key);
  setParentCode(sql, newParent.family_id, SYNTHETIC_PARENT_CODE, key);

  let lockChain = Promise.resolve();
  const usingStore = (_clock, work) => {
    const run = lockChain.then(() => work(store, sql));
    lockChain = run.catch(() => {});
    return run;
  };
  const usingParentStore = usingStore;
  const errors = [];
  const edge = origin => publicGame({
    allowedOrigin: origin, familyEntryKey: key, familyEntryRootPublicId: SYNTHETIC_NEW_PUBLIC_ID,
    usingStore, usingParentStore,
    clockFor: () => () => clock.now,
    identity: async token => {
      if (token === SYNTHETIC_PARENT_JWT) return SYNTHETIC_PARENT_USER;
      if (token === SYNTHETIC_OLD_PARENT_JWT) return SYNTHETIC_OLD_PARENT_USER;
      if (token === SYNTHETIC_DUAL_JWT) return SYNTHETIC_DUAL_USER;
      if (token === 'synthetic-play-jwt') return SYNTHETIC_EMAIL_USER;
      throw new RequestError(401, 'unauthenticated');
    },
    logError: error => errors.push(error),
  });
  return {
    clock, sql, store, parentAuth: newParent, oldParentAuth: oldParent, profile: newProfile,
    oldProfile, newProfile, household, publicId: SYNTHETIC_NEW_PUBLIC_ID, edge,
    handler: edge(allowedOrigin), errors, usingStore, usingParentStore,
  };
}

// Loopback HTTPS site and Edge for a fixture. `stage(side, checkout)` stages that checkout's
// site against this Edge; `use(side)` switches what the one site origin serves.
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
      const access_token = email === SYNTHETIC_PARENT_EMAIL ? SYNTHETIC_PARENT_JWT
        : email === SYNTHETIC_OLD_PARENT_EMAIL ? SYNTHETIC_OLD_PARENT_JWT
        : 'synthetic-play-jwt';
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
  const site = (http ? createHttpServer(serve) : createHttpsServer(tls, serve)).listen(Number(process.env.SITE_PORT ?? 0), '127.0.0.1');
  await once(site, 'listening');
  siteOrigin = http ? `http://localhost:${site.address().port}` : `https://127.0.0.1:${site.address().port}`;
  handler = fixture.edge(siteOrigin);
  const config = join(work, 'family-config.json');
  await writeFile(config, JSON.stringify({
    url: edgeOrigin, key: 'sb_publishable_synthetic_entry',
  }));
  return {
    siteOrigin, edgeOrigin, requests, control,
    stage(name, checkout) {
      execFileSync(process.execPath, ['scripts/stage-supabase-direct.mjs', '--site', config], {
        cwd: checkout,
        env: {
          ...process.env,
          SUDOKU_STAGE_SITE_DIRECTORY: join(work, name),
          // Formal packages must ignore any leftover default-id env; public_id stays out of static config.
          SUDOKU_FAMILY_ENTRY_PUBLIC_ID: SYNTHETIC_NEW_PUBLIC_ID,
        },
        stdio: 'ignore',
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
  const existing = sql.get('SELECT public_id FROM family_code_entries WHERE profile_id = ?', profileId);
  const publicId = existing?.public_id ?? SYNTHETIC_NEW_PUBLIC_ID;
  sql.run(`INSERT INTO family_code_entries (public_id, profile_id, salt, code_hash) VALUES (?, ?, ?, ?)
    ON CONFLICT (profile_id) DO UPDATE SET salt = excluded.salt, code_hash = excluded.code_hash,
      enabled = 1, generation = family_code_entries.generation + 1, failures = 0, window_start = NULL,
      window_failures = 0, locked_until = NULL`, publicId, profileId, salt, hash);
  return publicId;
}

export function setParentCode(sql, familyId, code, key = SYNTHETIC_ENTRY_KEY, options = {}) {
  const { salt, code_hash: hash } = newParentCode(code, key, options);
  sql.run(`INSERT INTO family_parent_codes (family_id, salt, code_hash) VALUES (?, ?, ?)
    ON CONFLICT (family_id) DO UPDATE SET salt = excluded.salt, code_hash = excluded.code_hash,
      enabled = 1, generation = family_parent_codes.generation + 1, failures = 0, window_start = NULL,
      window_failures = 0, locked_until = NULL`, familyId, salt, hash);
}
