import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ENTRY_FREE_FAILURES, ENTRY_MAX_LOCK_MS, ENTRY_WINDOW_FAILURES, ENTRY_WINDOW_MS, FAMILY_CODE_LENGTH,
  entryLockMs, failedEntry, familyCodeHash, validFamilyCode, weakFamilyCode,
} from '../private/family-entry.js';
import { publicGame } from '../private/public-game.js';
import {
  createEntryEdge, setFamilyCode, setParentCode, SYNTHETIC_ADMIN_FAMILY_ID, SYNTHETIC_ADMIN_PARENT_CODE,
  SYNTHETIC_ENTRY_KEY, SYNTHETIC_FAMILY_CODE, SYNTHETIC_NEW_PUBLIC_ID,
  SYNTHETIC_DUAL_JWT, SYNTHETIC_OLD_PARENT_JWT, SYNTHETIC_PARENT_CODE, SYNTHETIC_PARENT_JWT,
} from '../scripts/family-entry-fixture.mjs';
import {
  newParentCode, PARENT_GRANT_HEADER, PARENT_TICKET_TTL_MS, weakParentCode,
} from '../private/family-parent-code.js';

const origin = 'https://family-site.test';
const base = 'https://api.test/functions/v1/family';
const noon = Date.parse('2026-12-07T04:00:00.000Z');
const json = { origin, 'Content-Type': 'application/json' };

function client(handler) {
  const enter = (body, headers = json) => handler(new Request(base + '/family/entry', {
    method: 'POST', headers, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  }));
  const game = (token, path, method = 'GET') => handler(new Request(base + path, {
    method, headers: { origin, 'X-Sudoku-Game-Grant': token },
  }));
  const unlock = (token, publicId = SYNTHETIC_NEW_PUBLIC_ID) => handler(new Request(base + '/family/entry/unlock', {
    method: 'POST',
    headers: token
      ? { origin, 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
      : { ...json },
    body: JSON.stringify({ public_id: publicId }),
  }));
  const entryStatus = token => handler(new Request(base + '/family/entry', {
    method: 'GET',
    headers: token ? { origin, Authorization: `Bearer ${token}` } : { origin },
  }));
  const login = () => handler(new Request(base + '/game/login', {
    method: 'POST', headers: { origin, Authorization: 'Bearer synthetic-play-jwt' },
  }));
  return { enter, game, unlock, entryStatus, login };
}

test('family code hashing does not rely on a global Buffer (Deno Edge)', () => {
  const previous = globalThis.Buffer;
  // Deno Deploy / Supabase Edge do not provide Node's Buffer global.
  delete globalThis.Buffer;
  try {
    assert.equal(globalThis.Buffer, undefined);
    const salt = 'ab'.repeat(16);
    const hash = familyCodeHash('274915', salt, SYNTHETIC_ENTRY_KEY);
    assert.match(hash, /^[a-f0-9]{128}$/);
    assert.equal(hash, familyCodeHash('274915', salt, SYNTHETIC_ENTRY_KEY));
  } finally {
    globalThis.Buffer = previous;
  }
});

test('family code length matches the join keypad and rejects guessable codes', () => {
  const welcome = readFileSync(new URL('../dist/welcome.js', import.meta.url), 'utf8');
  assert.equal(Number(/const CODE_LENGTH = (\d+);/.exec(welcome)[1]), FAMILY_CODE_LENGTH);
  assert.match(readFileSync(new URL('../dist/join/index.html', import.meta.url), 'utf8'),
    new RegExp(`输入 ${FAMILY_CODE_LENGTH} 位数字`));
  const portal = readFileSync(new URL('../dist/portal.js', import.meta.url), 'utf8');
  assert.match(portal, /清除家庭入口试错锁定/);
  assert.match(portal, /\/family\/entry\/unlock/);
  assert.match(portal, /\/join\/\?e=/);
  assert.doesNotMatch(portal, /familyEntryPublicId/);
  assert.equal(portal, readFileSync(new URL('../private/portal.js', import.meta.url), 'utf8'));
  const welcomeSrc = readFileSync(new URL('../dist/welcome.js', import.meta.url), 'utf8');
  assert.doesNotMatch(welcomeSrc, /config\.familyEntryPublicId/);
  assert.match(welcomeSrc, /URLSearchParams\(location\.search\)\.get\('e'\)/);
  for (const code of ['274915', '000123', '908172']) assert.ok(validFamilyCode(code) && !weakFamilyCode(code), code);
  for (const code of ['111111', '123456', '654321', '890123', '098765', '121212', '122121', '123123']) {
    assert.ok(weakFamilyCode(code), code);
  }
  for (const code of ['12345', '1234567', '12345a', 123456, ' 274915']) assert.ok(!validFamilyCode(code), String(code));
  const salt = 'ab'.repeat(16);
  assert.equal(familyCodeHash('274915', salt, SYNTHETIC_ENTRY_KEY), familyCodeHash('274915', salt, SYNTHETIC_ENTRY_KEY));
  assert.notEqual(familyCodeHash('274915', salt, SYNTHETIC_ENTRY_KEY), familyCodeHash('274915', salt, 'b2'.repeat(32)));
});

test('wrong codes back off and the rolling hour caps all guesses', () => {
  assert.deepEqual([0, 1, 4].map(entryLockMs), [0, 0, 0]);
  assert.deepEqual([5, 6, 7, 9, 10, 40].map(entryLockMs),
    [30_000, 60_000, 120_000, 480_000, ENTRY_MAX_LOCK_MS, ENTRY_MAX_LOCK_MS]);
  let row = { failures: 0, window_start: null, window_failures: 0 };
  for (let index = 1; index < ENTRY_FREE_FAILURES; index++) {
    row = failedEntry(row, noon + index);
    assert.equal(row.locked_until, null);
  }
  row = failedEntry(row, noon + 10);
  assert.equal(row.locked_until, new Date(noon + 10 + 30_000).toISOString());
  assert.equal(row.window_start, new Date(noon + 1).toISOString());

  const capped = failedEntry({
    failures: 0, window_start: new Date(noon).toISOString(), window_failures: ENTRY_WINDOW_FAILURES - 1,
  }, noon + 600_000);
  assert.equal(capped.locked_until, new Date(noon + ENTRY_WINDOW_MS).toISOString());
  const fresh = failedEntry({
    failures: 0, window_start: new Date(noon).toISOString(), window_failures: ENTRY_WINDOW_FAILURES - 1,
  }, noon + ENTRY_WINDOW_MS);
  assert.deepEqual([fresh.window_failures, fresh.locked_until], [1, null]);
});

test('correct code opens NEW profile only; lockout refuses before password work; email OLD stays open', async () => {
  const fixture = await createEntryEdge({ now: noon, allowedOrigin: origin });
  const { enter, game, unlock, login } = client(fixture.handler);
  const body = code => ({ public_id: SYNTHETIC_NEW_PUBLIC_ID, code });
  const guard = () => fixture.sql.get(
    'SELECT failures, window_failures, locked_until, salt FROM family_code_entries WHERE public_id = ?',
    SYNTHETIC_NEW_PUBLIC_ID);

  for (let index = 1; index < ENTRY_FREE_FAILURES; index++) {
    const response = await enter(body('000000'));
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'entry_incorrect' });
  }
  let response = await enter(body('000000'));
  assert.deepEqual([response.status, await response.json()], [401, { error: 'entry_incorrect', retry_after_s: 30 }]);
  response = await enter(body(SYNTHETIC_FAMILY_CODE));
  assert.deepEqual([response.status, await response.json()], [429, { error: 'entry_locked', retry_after_s: 30 }]);
  assert.equal(guard().failures, ENTRY_FREE_FAILURES, 'a locked request is not checked or counted');

  // Corrupt the salt so any password comparison would throw; the lock must still
  // answer 429, proving the budget gate runs before scrypt.
  const goodSalt = guard().salt;
  fixture.sql.run('UPDATE family_code_entries SET salt = ? WHERE public_id = ?', 'zz'.repeat(16), SYNTHETIC_NEW_PUBLIC_ID);
  response = await enter(body(SYNTHETIC_FAMILY_CODE));
  assert.deepEqual([response.status, await response.json()], [429, { error: 'entry_locked', retry_after_s: 30 }]);
  assert.deepEqual(fixture.errors, []);
  fixture.sql.run('UPDATE family_code_entries SET salt = ? WHERE public_id = ?', goodSalt, SYNTHETIC_NEW_PUBLIC_ID);

  assert.equal((await enter(body(SYNTHETIC_FAMILY_CODE))).status, 429);
  assert.equal(guard().window_failures, ENTRY_FREE_FAILURES);

  // Dual / play JWTs cannot unlock; only the NEW family's public parent can.
  assert.ok(fixture.sql.get('SELECT 1 FROM parent_accounts WHERE user_id = ?', 'synthetic-dual-user'));
  assert.equal(fixture.sql.get('SELECT 1 FROM public_parent_accounts WHERE user_id = ?', 'synthetic-dual-user'), undefined);
  assert.equal((await unlock(SYNTHETIC_DUAL_JWT)).status, 403);
  assert.equal((await unlock('synthetic-play-jwt')).status, 403);
  assert.equal((await unlock(null)).status, 401);
  assert.equal((await unlock(SYNTHETIC_OLD_PARENT_JWT)).status, 403);
  const { entryStatus } = client(fixture.handler);
  const newStatus = await entryStatus(SYNTHETIC_PARENT_JWT);
  assert.deepEqual([newStatus.status, await newStatus.json()], [200, { public_id: SYNTHETIC_NEW_PUBLIC_ID }]);
  const oldStatus = await entryStatus(SYNTHETIC_OLD_PARENT_JWT);
  assert.deepEqual([oldStatus.status, await oldStatus.json()], [200, { public_id: null }]);
  assert.equal((await entryStatus(null)).status, 401);
  assert.ok(guard().locked_until);
  const unlocked = await unlock(SYNTHETIC_PARENT_JWT);
  assert.deepEqual([unlocked.status, await unlocked.json()], [200, { unlocked: true }]);
  assert.equal(guard().failures, 0);
  assert.equal(guard().window_failures, 0);
  assert.equal(guard().locked_until, null);

  response = await enter(body(SYNTHETIC_FAMILY_CODE));
  assert.equal(response.status, 200);
  const grant = await response.json();
  assert.deepEqual(Object.keys(grant).sort(), ['account', 'collect', 'epoch', 'expires_at', 'profile', 'queue_scope', 'token']);
  assert.equal(grant.profile, fixture.newProfile.id);
  assert.notEqual(grant.profile, fixture.oldProfile.id);
  assert.equal(grant.account, true);

  const state = await (await game(grant.token, '/game/play-state')).json();
  assert.equal(state.revision, 1, 'entering does not write the family save');
  assert.equal(state.snapshot.score, 0);

  // OLD email login stays available while the NEW entry is enabled.
  const email = await login();
  assert.equal(email.status, 200);
  const emailGrant = await email.json();
  assert.equal(emailGrant.profile, fixture.oldProfile.id);
  assert.notEqual(emailGrant.profile, fixture.newProfile.id);
  assert.equal((await game(emailGrant.token, '/game/check', 'POST')).status, 200);
  // OLD email grant is bound to OLD profile — it cannot read the NEW blank save.
  const oldState = await (await game(emailGrant.token, '/game/play-state')).json();
  assert.equal(oldState.revision, 0);
  assert.notEqual(oldState.revision, state.revision);
  assert.equal(fixture.sql.get('SELECT profile_id FROM play_state').profile_id, fixture.newProfile.id);

  // Wrong public_id does not open any profile.
  response = await enter({ public_id: 'ab'.repeat(16), code: SYNTHETIC_FAMILY_CODE });
  assert.deepEqual([response.status, await response.json()], [503, { error: 'family_entry_unavailable' }]);

  assert.equal((await game(grant.token, '/game/check', 'POST')).status, 200);
  assert.deepEqual(fixture.errors, []);
});

test('malformed or credentialed entry requests are refused without counting a guess', async () => {
  const fixture = await createEntryEdge({ now: noon, allowedOrigin: origin });
  const { enter } = client(fixture.handler);
  const ok = { public_id: SYNTHETIC_NEW_PUBLIC_ID, code: SYNTHETIC_FAMILY_CODE };
  for (const [body, headers, status] of [
    [{ public_id: SYNTHETIC_NEW_PUBLIC_ID, code: '27491' }, json, 400],
    [{ public_id: SYNTHETIC_NEW_PUBLIC_ID, code: '2749150' }, json, 400],
    [{ public_id: SYNTHETIC_NEW_PUBLIC_ID, code: 274915 }, json, 400],
    [{ code: SYNTHETIC_FAMILY_CODE, extra: true }, json, 400],
    [{ ...ok, profile: fixture.profile.id }, json, 400],
    [undefined, json, 400], ['[]', json, 400],
    [JSON.stringify(ok), { origin, 'Content-Type': 'text/plain' }, 415],
    ['x'.repeat(300), json, 413],
    [ok, { ...json, Authorization: 'Bearer synthetic-play-jwt' }, 403],
    [ok, { ...json, 'X-Sudoku-Game-Grant': 'a'.repeat(64) }, 403],
    [ok, { ...json, origin: 'https://elsewhere.test' }, 403],
  ]) {
    const response = await enter(body, headers);
    assert.equal(response.status, status, JSON.stringify([body, headers]));
    assert.doesNotMatch(await response.text(), new RegExp(SYNTHETIC_FAMILY_CODE));
  }
  assert.equal(fixture.sql.get('SELECT failures FROM family_code_entries').failures, 0);
  // Formal root posts {code} only — Edge binds the root public_id from secrets.
  const root = await enter({ code: SYNTHETIC_FAMILY_CODE });
  assert.equal(root.status, 200);
  assert.equal((await root.json()).profile, fixture.newProfile.id);
  const noRoot = publicGame({
    allowedOrigin: origin, familyEntryKey: SYNTHETIC_ENTRY_KEY, familyEntryRootPublicId: '',
    identity: () => assert.fail(), usingStore: fixture.usingStore, usingParentStore: fixture.usingParentStore,
  });
  const bareRoot = await client(noRoot).enter({ code: SYNTHETIC_FAMILY_CODE });
  assert.deepEqual([bareRoot.status, await bareRoot.json()], [503, { error: 'family_entry_unavailable' }]);
  const unconfigured = publicGame({ allowedOrigin: origin, identity: () => assert.fail(), usingStore: () => assert.fail() });
  const response = await client(unconfigured).enter(ok);
  assert.deepEqual([response.status, await response.json()], [503, { error: 'family_entry_unavailable' }]);
  assert.deepEqual(fixture.errors, []);
});

test('changing the family code bumps generation and closes old grants; email OLD stays open', async () => {
  const fixture = await createEntryEdge({ now: noon, allowedOrigin: origin });
  const { enter, game, login } = client(fixture.handler);
  const body = code => ({ public_id: SYNTHETIC_NEW_PUBLIC_ID, code });

  const old = await (await enter(body(SYNTHETIC_FAMILY_CODE))).json();
  assert.equal((await game(old.token, '/game/check', 'POST')).status, 200);
  setFamilyCode(fixture.sql, fixture.newProfile.id, '908172');
  assert.equal(fixture.sql.get('SELECT generation FROM family_code_entries').generation, 2);
  assert.equal((await game(old.token, '/game/check', 'POST')).status, 403);
  assert.equal((await enter(body(SYNTHETIC_FAMILY_CODE))).status, 401);
  const renewed = await (await enter(body('908172'))).json();
  assert.equal((await game(renewed.token, '/game/check', 'POST')).status, 200);

  // Email play for the OLD family is independent of the NEW entry generation.
  const email = await login();
  assert.equal(email.status, 200);
  assert.equal((await game((await email.json()).token, '/game/check', 'POST')).status, 200);

  // Disabling the NEW entry closes password grants; email OLD still works.
  fixture.sql.run(
    'UPDATE family_code_entries SET enabled = 0, generation = generation + 1 WHERE public_id = ?',
    SYNTHETIC_NEW_PUBLIC_ID);
  assert.equal((await game(renewed.token, '/game/check', 'POST')).status, 403);
  const closed = await enter(body('908172'));
  assert.deepEqual([closed.status, await closed.json()], [503, { error: 'family_entry_unavailable' }]);
  const restored = await (await login()).json();
  assert.equal((await game(restored.token, '/game/check', 'POST')).status, 200);
});

test('the configuration script prints only a salted keyed hash of the code', () => {
  const script = fileURLToPath(new URL('../scripts/family-entry-code.mjs', import.meta.url));
  const run = (input, ...args) => spawnSync(process.execPath, [script, ...args], {
    input, encoding: 'utf8', env: { ...process.env, SUDOKU_FAMILY_ENTRY_KEY: SYNTHETIC_ENTRY_KEY },
  });
  const ok = run('908172\n908172\n', '--profile', 'synthetic-profile', '--stdin');
  assert.equal(ok.status, 0, ok.stderr);
  assert.doesNotMatch(ok.stdout + ok.stderr, /908172/);
  const [, publicId, salt, hash] = /'([a-f0-9]{32})', 'synthetic-profile', '([a-f0-9]{32})', '([a-f0-9]{128})'/.exec(ok.stdout);
  assert.equal(hash, familyCodeHash('908172', salt, SYNTHETIC_ENTRY_KEY));
  assert.match(publicId, /^[a-f0-9]{32}$/);
  assert.match(ok.stdout, /generation = family_direct\.family_code_entries\.generation \+ 1/);
  assert.equal(run('123456\n123456\n', '--profile', 'synthetic-profile', '--stdin').status, 1);
  assert.equal(run('908172\n908173\n', '--profile', 'synthetic-profile', '--stdin').status, 1);
  assert.equal(run('', '--profile', "x'; DROP TABLE x; --", '--stdin').status, 1);
  assert.match(run('', '--new-key').stdout, /^[a-f0-9]{64}\n$/);
  assert.match(run('', '--unlock', '--public-id', SYNTHETIC_NEW_PUBLIC_ID).stdout,
    new RegExp(`WHERE public_id = '${SYNTHETIC_NEW_PUBLIC_ID}';`));
  assert.match(run('', '--disable', '--public-id', SYNTHETIC_NEW_PUBLIC_ID).stdout,
    /SET enabled = false, generation = generation \+ 1/);
  assert.equal(run('', '--disable').status, 1);
  assert.equal(run('', '--unlock', '--public-id', 'not-hex').status, 1);
});

test('lobby parent digit gate issues a ticket; play grants cannot write parent ops', async () => {
  const fixture = await createEntryEdge({ now: noon, allowedOrigin: origin });
  const handler = fixture.handler;
  const enter = await handler(new Request(base + '/family/entry', {
    method: 'POST', headers: json, body: JSON.stringify({ public_id: SYNTHETIC_NEW_PUBLIC_ID, code: SYNTHETIC_FAMILY_CODE }),
  }));
  assert.equal(enter.status, 200);
  const grant = await enter.json();
  const gate = (code, headers = {}) => handler(new Request(base + '/family/parent-gate', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json', 'X-Sudoku-Game-Grant': grant.token, ...headers },
    body: JSON.stringify({ code }),
  }));
  assert.equal((await gate('000000')).status, 401);
  const opened = await gate(SYNTHETIC_PARENT_CODE);
  assert.equal(opened.status, 200);
  const ticket = await opened.json();
  assert.match(ticket.token, /^[a-f0-9]{64}$/);
  assert.equal(ticket.profile, fixture.newProfile.id);
  const credit = await handler(new Request(base + `/profiles/${fixture.newProfile.id}/play-credit`, {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json', [PARENT_GRANT_HEADER]: ticket.token },
    body: JSON.stringify({ credit_id: 'credit-parent-digit-1', points: 5 }),
  }));
  assert.equal(credit.status, 200);
  const playWrite = await handler(new Request(base + `/profiles/${fixture.newProfile.id}/play-credit`, {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json', 'X-Sudoku-Game-Grant': grant.token },
    body: JSON.stringify({ credit_id: 'credit-play-denied', points: 5 }),
  }));
  assert.equal(playWrite.status, 403);
  assert.doesNotMatch(JSON.stringify(ticket), new RegExp(SYNTHETIC_PARENT_CODE));
});

test('admin-initial parent code allows one household-chosen weak PIN; default path still rejects', () => {
  assert.ok(weakParentCode(SYNTHETIC_ADMIN_PARENT_CODE));
  assert.throws(() => newParentCode(SYNTHETIC_ADMIN_PARENT_CODE, SYNTHETIC_ENTRY_KEY), /invalid_input/);
  const stored = newParentCode(SYNTHETIC_ADMIN_PARENT_CODE, SYNTHETIC_ENTRY_KEY, { allowWeak: true });
  assert.match(stored.salt, /^[a-f0-9]{32}$/);
  assert.match(stored.code_hash, /^[a-f0-9]{128}$/);

  const script = fileURLToPath(new URL('../scripts/family-parent-code.mjs', import.meta.url));
  const run = (input, env, ...args) => spawnSync(process.execPath, [script, ...args], {
    input, encoding: 'utf8', env: { ...process.env, SUDOKU_FAMILY_ENTRY_KEY: SYNTHETIC_ENTRY_KEY, ...env },
  });
  assert.equal(run(`${SYNTHETIC_ADMIN_PARENT_CODE}\n${SYNTHETIC_ADMIN_PARENT_CODE}\n`, {},
    '--family', SYNTHETIC_ADMIN_FAMILY_ID, '--stdin').status, 1);
  const denied = run(`${SYNTHETIC_ADMIN_PARENT_CODE}\n${SYNTHETIC_ADMIN_PARENT_CODE}\n`,
    { SUDOKU_PARENT_CODE_ADMIN_FAMILY_ID: 'other-family' },
    '--admin-initial', '--family', SYNTHETIC_ADMIN_FAMILY_ID, '--stdin');
  assert.equal(denied.status, 1);
  const ok = run(`${SYNTHETIC_ADMIN_PARENT_CODE}\n${SYNTHETIC_ADMIN_PARENT_CODE}\n`,
    { SUDOKU_PARENT_CODE_ADMIN_FAMILY_ID: SYNTHETIC_ADMIN_FAMILY_ID },
    '--admin-initial', '--family', SYNTHETIC_ADMIN_FAMILY_ID, '--stdin');
  assert.equal(ok.status, 0, ok.stderr);
  assert.doesNotMatch(ok.stdout + ok.stderr, new RegExp(SYNTHETIC_ADMIN_PARENT_CODE));
  assert.match(ok.stdout, new RegExp(`VALUES \\('${SYNTHETIC_ADMIN_FAMILY_ID}', '[a-f0-9]{32}', '[a-f0-9]{128}'\\)`));
});

test('admin-initial weak parent PIN still issues tickets with role isolation', async () => {
  const fixture = await createEntryEdge({ now: noon, allowedOrigin: origin });
  setParentCode(fixture.sql, fixture.parentAuth.family_id,
    SYNTHETIC_ADMIN_PARENT_CODE, SYNTHETIC_ENTRY_KEY, { allowWeak: true });
  const handler = fixture.handler;
  const enter = await handler(new Request(base + '/family/entry', {
    method: 'POST', headers: json, body: JSON.stringify({ public_id: SYNTHETIC_NEW_PUBLIC_ID, code: SYNTHETIC_FAMILY_CODE }),
  }));
  assert.equal(enter.status, 200);
  const grant = await enter.json();
  const opened = await handler(new Request(base + '/family/parent-gate', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json', 'X-Sudoku-Game-Grant': grant.token },
    body: JSON.stringify({ code: SYNTHETIC_ADMIN_PARENT_CODE }),
  }));
  assert.equal(opened.status, 200);
  const ticket = await opened.json();
  const credit = await handler(new Request(base + `/profiles/${fixture.newProfile.id}/play-credit`, {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json', [PARENT_GRANT_HEADER]: ticket.token },
    body: JSON.stringify({ credit_id: 'credit-admin-initial-1', points: 3 }),
  }));
  assert.equal(credit.status, 200);
  assert.equal((await handler(new Request(base + `/profiles/${fixture.newProfile.id}/play-credit`, {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json', 'X-Sudoku-Game-Grant': grant.token },
    body: JSON.stringify({ credit_id: 'credit-admin-denied', points: 3 }),
  }))).status, 403);
});

test('digit parent ticket binds to issued profile; peer/cross-family/expiry/out-of-scope rejected', async () => {
  const fixture = await createEntryEdge({ now: noon, allowedOrigin: origin });
  const familyId = fixture.parentAuth.family_id;
  const peerId = 'synthetic-new-peer';
  fixture.sql.run('INSERT INTO profiles (id, family_id) VALUES (?, ?)', peerId, familyId);
  const otherId = fixture.oldProfile.id;
  const handler = fixture.handler;
  const enter = await handler(new Request(base + '/family/entry', {
    method: 'POST', headers: json, body: JSON.stringify({ public_id: SYNTHETIC_NEW_PUBLIC_ID, code: SYNTHETIC_FAMILY_CODE }),
  }));
  assert.equal(enter.status, 200);
  const grant = await enter.json();
  const gate = code => handler(new Request(base + '/family/parent-gate', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json', 'X-Sudoku-Game-Grant': grant.token },
    body: JSON.stringify({ code }),
  }));
  assert.equal((await gate('000000')).status, 401);
  const opened = await gate(SYNTHETIC_PARENT_CODE);
  assert.equal(opened.status, 200);
  const ticket = await opened.json();
  assert.equal(ticket.profile, fixture.newProfile.id);
  const headers = { origin, 'Content-Type': 'application/json', [PARENT_GRANT_HEADER]: ticket.token };
  assert.equal((await handler(new Request(base + `/profiles/${fixture.newProfile.id}/play-credit`, {
    method: 'POST', headers, body: JSON.stringify({ credit_id: 'credit-bound-ok', points: 2 }),
  }))).status, 200);
  assert.equal((await handler(new Request(base + `/profiles/${peerId}/play-credit`, {
    method: 'POST', headers, body: JSON.stringify({ credit_id: 'credit-peer-denied', points: 2 }),
  }))).status, 403);
  assert.equal((await handler(new Request(base + `/profiles/${otherId}/play-credit`, {
    method: 'POST', headers, body: JSON.stringify({ credit_id: 'credit-cross-denied', points: 2 }),
  }))).status, 404);
  assert.equal((await handler(new Request(base + `/profiles/${fixture.newProfile.id}/events`, {
    method: 'GET', headers: { origin, [PARENT_GRANT_HEADER]: ticket.token },
  }))).status, 403);
  assert.equal((await handler(new Request(base + `/profiles/${fixture.newProfile.id}`, {
    method: 'DELETE', headers: { origin, [PARENT_GRANT_HEADER]: ticket.token },
  }))).status, 403);
  fixture.clock.now = noon + PARENT_TICKET_TTL_MS + 1;
  assert.equal((await handler(new Request(base + `/profiles/${fixture.newProfile.id}/play-credit`, {
    method: 'POST', headers, body: JSON.stringify({ credit_id: 'credit-expired', points: 2 }),
  }))).status, 403);
});

test('parent-gate wrong codes lock separately from entry; locked replies skip password work', async () => {
  const fixture = await createEntryEdge({ now: noon, allowedOrigin: origin });
  const handler = fixture.handler;
  const enter = await handler(new Request(base + '/family/entry', {
    method: 'POST', headers: json, body: JSON.stringify({ public_id: SYNTHETIC_NEW_PUBLIC_ID, code: SYNTHETIC_FAMILY_CODE }),
  }));
  assert.equal(enter.status, 200);
  const grant = await enter.json();
  const gate = code => handler(new Request(base + '/family/parent-gate', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json', 'X-Sudoku-Game-Grant': grant.token },
    body: JSON.stringify({ code }),
  }));
  const parentGuard = () => fixture.sql.get(
    'SELECT failures, window_failures, locked_until FROM family_parent_codes WHERE family_id = ?',
    fixture.parentAuth.family_id);
  const entryGuard = () => fixture.sql.get(
    'SELECT failures, locked_until FROM family_code_entries WHERE public_id = ?', SYNTHETIC_NEW_PUBLIC_ID);

  for (let index = 1; index < ENTRY_FREE_FAILURES; index++) {
    const response = await gate('000000');
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, 'parent_incorrect');
  }
  const locking = await gate('000000');
  assert.equal(locking.status, 401);
  const lockingBody = await locking.json();
  assert.equal(lockingBody.error, 'parent_incorrect');
  assert.ok(lockingBody.retry_after_s >= 1);
  assert.equal(parentGuard().failures, ENTRY_FREE_FAILURES);
  assert.ok(parentGuard().locked_until);
  assert.equal(entryGuard().failures, 0);
  assert.equal(entryGuard().locked_until, null);

  const locked = await gate(SYNTHETIC_PARENT_CODE);
  assert.equal(locked.status, 429);
  const lockedBody = await locked.json();
  assert.equal(lockedBody.error, 'parent_locked');
  assert.ok(lockedBody.retry_after_s >= 1);
  assert.equal(parentGuard().failures, ENTRY_FREE_FAILURES, 'locked parent-gate does not re-hash or count');

  fixture.clock.now = noon + 30_000 + 1;
  const reopened = await gate(SYNTHETIC_PARENT_CODE);
  assert.equal(reopened.status, 200);
  assert.equal(parentGuard().failures, 0);
  assert.equal(parentGuard().locked_until, null);
});
