import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ENTRY_FREE_FAILURES, ENTRY_MAX_LOCK_MS, ENTRY_WINDOW_FAILURES, ENTRY_WINDOW_MS, FAMILY_CODE_LENGTH,
  entryLockMs, failedEntry, familyCodeHash, validFamilyCode, weakFamilyCode,
} from '../private/family-entry.js';
import { publicGame } from '../private/public-game.js';
import {
  createEntryEdge, setFamilyCode, SYNTHETIC_ENTRY_KEY, SYNTHETIC_FAMILY_CODE,
  SYNTHETIC_DUAL_JWT, SYNTHETIC_PARENT_JWT,
} from '../scripts/family-entry-fixture.mjs';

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
  return { enter, game };
}

test('family code length matches the welcome keypad and rejects guessable codes', () => {
  const welcome = readFileSync(new URL('../dist/welcome.js', import.meta.url), 'utf8');
  assert.equal(Number(/const CODE_LENGTH = (\d+);/.exec(welcome)[1]), FAMILY_CODE_LENGTH);
  assert.match(readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8'), new RegExp(`输入 ${FAMILY_CODE_LENGTH} 位数字`));
  // Sites publishes dist/; the parent unlock control must ship in that package.
  const portal = readFileSync(new URL('../dist/portal.js', import.meta.url), 'utf8');
  assert.match(portal, /清除家庭入口试错锁定/);
  assert.match(portal, /\/family\/entry\/unlock/);
  assert.equal(portal, readFileSync(new URL('../private/portal.js', import.meta.url), 'utf8'));
  for (const code of ['274915', '000123', '908172']) assert.ok(validFamilyCode(code) && !weakFamilyCode(code), code);
  for (const code of ['111111', '123456', '654321', '890123', '098765', '121212', '122121', '123123']) assert.ok(weakFamilyCode(code), code);
  for (const code of ['12345', '1234567', '12345a', 123456, ' 274915']) assert.ok(!validFamilyCode(code), String(code));
  const salt = 'ab'.repeat(16);
  assert.equal(familyCodeHash('274915', salt, SYNTHETIC_ENTRY_KEY), familyCodeHash('274915', salt, SYNTHETIC_ENTRY_KEY));
  assert.notEqual(familyCodeHash('274915', salt, SYNTHETIC_ENTRY_KEY), familyCodeHash('274915', salt, 'b2'.repeat(32)));
});

test('wrong codes back off and the rolling hour caps all guesses', () => {
  assert.deepEqual([0, 1, 4].map(entryLockMs), [0, 0, 0]);
  assert.deepEqual([5, 6, 7, 9, 10, 40].map(entryLockMs), [30_000, 60_000, 120_000, 480_000, ENTRY_MAX_LOCK_MS, ENTRY_MAX_LOCK_MS]);
  let row = { failures: 0, window_start: null, window_failures: 0 };
  for (let index = 1; index < ENTRY_FREE_FAILURES; index++) {
    row = failedEntry(row, noon + index);
    assert.equal(row.locked_until, null);
  }
  row = failedEntry(row, noon + 10);
  assert.equal(row.locked_until, new Date(noon + 10 + 30_000).toISOString());
  assert.equal(row.window_start, new Date(noon + 1).toISOString());

  const capped = failedEntry({ failures: 0, window_start: new Date(noon).toISOString(), window_failures: ENTRY_WINDOW_FAILURES - 1 },
    noon + 600_000);
  assert.equal(capped.locked_until, new Date(noon + ENTRY_WINDOW_MS).toISOString());
  const fresh = failedEntry({ failures: 0, window_start: new Date(noon).toISOString(), window_failures: ENTRY_WINDOW_FAILURES - 1 },
    noon + ENTRY_WINDOW_MS);
  assert.deepEqual([fresh.window_failures, fresh.locked_until], [1, null]);
});

test('the family code opens the original family profile; lockout refuses before password work', async () => {
  const fixture = await createEntryEdge({ now: noon, allowedOrigin: origin });
  const { enter, game } = client(fixture.handler);
  const guard = () => fixture.sql.get('SELECT failures, window_failures, locked_until, salt FROM family_entry');
  const unlock = () => fixture.handler(new Request(base + '/family/entry/unlock', {
    method: 'POST', headers: { origin, Authorization: `Bearer ${SYNTHETIC_PARENT_JWT}` },
  }));

  for (let index = 1; index < ENTRY_FREE_FAILURES; index++) {
    const response = await enter({ code: '000000' });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'entry_incorrect' });
  }
  let response = await enter({ code: '000000' });
  assert.deepEqual([response.status, await response.json()], [401, { error: 'entry_incorrect', retry_after_s: 30 }]);
  response = await enter({ code: SYNTHETIC_FAMILY_CODE });
  assert.deepEqual([response.status, await response.json()], [429, { error: 'entry_locked', retry_after_s: 30 }]);
  assert.equal(guard().failures, ENTRY_FREE_FAILURES, 'a locked request is not checked or counted');

  // Corrupt the salt so any password comparison would throw; the lock must still
  // answer 429, proving the budget gate runs before scrypt.
  const goodSalt = guard().salt;
  fixture.sql.run('UPDATE family_entry SET salt = ?', 'zz'.repeat(16));
  response = await enter({ code: SYNTHETIC_FAMILY_CODE });
  assert.deepEqual([response.status, await response.json()], [429, { error: 'entry_locked', retry_after_s: 30 }]);
  assert.deepEqual(fixture.errors, []);
  fixture.sql.run('UPDATE family_entry SET salt = ?', goodSalt);

  // Anonymous codes cannot clear the lock; the authenticated parent path can.
  assert.equal((await enter({ code: SYNTHETIC_FAMILY_CODE })).status, 429);
  assert.equal(guard().window_failures, ENTRY_FREE_FAILURES, 'lockout keeps the hourly budget until an authorized unlock');
  const unlocked = await unlock();
  assert.deepEqual([unlocked.status, await unlocked.json()], [200, { unlocked: true }]);
  assert.equal(guard().failures, 0);
  assert.equal(guard().window_failures, 0);
  assert.equal(guard().locked_until, null);

  response = await enter({ code: SYNTHETIC_FAMILY_CODE });
  assert.equal(response.status, 200);
  const grant = await response.json();
  assert.deepEqual(Object.keys(grant).sort(), ['account', 'collect', 'epoch', 'expires_at', 'profile', 'queue_scope', 'token']);
  assert.equal(grant.profile, fixture.profile.id);
  assert.equal(grant.account, true);

  const state = await (await game(grant.token, '/game/play-state')).json();
  assert.equal(state.revision, 1, 'entering does not write the family save');
  assert.equal(state.snapshot.score, 1020);
  const ledger = Object.values(state.snapshot.rewards.months);
  assert.deepEqual(ledger.flatMap(month => month.completions.map(entry => entry.points)).sort(), [120, 900]);
  assert.deepEqual(ledger.flatMap(month => month.redemptions.map(entry => entry.name)), ['合成贴纸']);
  assert.deepEqual(state.snapshot.rewards.gifts.map(gift => [gift.name, gift.active]), [['合成贴纸', true], ['合成绘本', false]]);
  assert.equal(state.snapshot.rounds.warmup.values[fixture.household.board.cell], fixture.household.board.value);
  assert.deepEqual(state.snapshot.protection.settings['dino-ten'], { dailyLimit: 2, paused: false });
  assert.equal(state.snapshot.protection.settings['insect-light'].paused, true);

  // A second device enters with the same code and reads the same family save.
  const second = await (await enter({ code: SYNTHETIC_FAMILY_CODE })).json();
  assert.notEqual(second.token, grant.token);
  assert.deepEqual((await (await game(second.token, '/game/play-state')).json()).snapshot, state.snapshot);
  assert.equal((await game(grant.token, '/game/check', 'POST')).status, 200);

  // After a lock expires without a success, consecutive failures start over.
  for (let index = 0; index < ENTRY_FREE_FAILURES; index++) assert.equal((await enter({ code: '000000' })).status, 401);
  assert.ok(guard().locked_until);
  fixture.clock.now = Date.parse(guard().locked_until) + 1;
  response = await enter({ code: '000000' });
  assert.deepEqual([response.status, await response.json()], [401, { error: 'entry_incorrect' }]);
  assert.equal(guard().failures, 1);
  assert.equal(guard().locked_until, null);

  // Play JWT, dual game+parent identity, and bare unlock requests cannot clear the guard.
  for (let index = 0; index < ENTRY_FREE_FAILURES - 1; index++) assert.equal((await enter({ code: '000000' })).status, 401);
  assert.ok(guard().locked_until);
  assert.ok(fixture.sql.get('SELECT 1 FROM parent_accounts WHERE user_id = ?', 'synthetic-dual-user'));
  assert.equal(fixture.sql.get('SELECT 1 FROM public_parent_accounts WHERE user_id = ?', 'synthetic-dual-user'), undefined);
  assert.equal((await fixture.handler(new Request(base + '/family/entry/unlock', {
    method: 'POST', headers: { origin, Authorization: `Bearer ${SYNTHETIC_DUAL_JWT}` },
  }))).status, 403);
  assert.equal((await fixture.handler(new Request(base + '/family/entry/unlock', {
    method: 'POST', headers: { origin, Authorization: 'Bearer synthetic-play-jwt' },
  }))).status, 403);
  assert.equal((await fixture.handler(new Request(base + '/family/entry/unlock', {
    method: 'POST', headers: json,
  }))).status, 401);
  assert.ok(guard().locked_until);
  assert.deepEqual(fixture.errors, []);
});

test('malformed or credentialed entry requests are refused without counting a guess', async () => {
  const fixture = await createEntryEdge({ now: noon, allowedOrigin: origin });
  const { enter } = client(fixture.handler);
  for (const [body, headers, status] of [
    [{ code: '27491' }, json, 400], [{ code: '2749150' }, json, 400], [{ code: 274915 }, json, 400],
    [{ code: '27491a' }, json, 400], [{ code: SYNTHETIC_FAMILY_CODE, profile: fixture.profile.id }, json, 400],
    [undefined, json, 400], ['[]', json, 400], [`{"code":"${SYNTHETIC_FAMILY_CODE}"}`, { origin, 'Content-Type': 'text/plain' }, 415],
    ['x'.repeat(300), json, 413],
    [{ code: SYNTHETIC_FAMILY_CODE }, { ...json, Authorization: 'Bearer synthetic-play-jwt' }, 403],
    [{ code: SYNTHETIC_FAMILY_CODE }, { ...json, 'X-Sudoku-Game-Grant': 'a'.repeat(64) }, 403],
    [{ code: SYNTHETIC_FAMILY_CODE }, { ...json, origin: 'https://elsewhere.test' }, 403],
  ]) {
    const response = await enter(body, headers);
    assert.equal(response.status, status, JSON.stringify([body, headers]));
    assert.doesNotMatch(await response.text(), new RegExp(SYNTHETIC_FAMILY_CODE));
  }
  assert.equal(fixture.sql.get('SELECT failures FROM family_entry').failures, 0);
  const unconfigured = publicGame({ allowedOrigin: origin, identity: () => assert.fail(), usingStore: () => assert.fail() });
  const response = await client(unconfigured).enter({ code: SYNTHETIC_FAMILY_CODE });
  assert.deepEqual([response.status, await response.json()], [503, { error: 'family_entry_unavailable' }]);
  assert.deepEqual(fixture.errors, []);
});

test('changing or closing the family code ends the grants it issued; email play is closed while entry is on', async () => {
  const fixture = await createEntryEdge({ now: noon, allowedOrigin: origin });
  const { enter, game } = client(fixture.handler);
  const login = () => fixture.handler(new Request(base + '/game/login', {
    method: 'POST', headers: { origin, Authorization: 'Bearer synthetic-play-jwt' },
  }));

  // An email ticket issued before cutover cannot open family play once entry is enabled.
  fixture.sql.run('UPDATE family_entry SET enabled = 0');
  const prior = await (await login()).json();
  assert.equal((await game(prior.token, '/game/check', 'POST')).status, 200);
  fixture.sql.run('UPDATE family_entry SET enabled = 1');
  assert.equal((await game(prior.token, '/game/check', 'POST')).status, 403);
  assert.deepEqual([ (await login()).status, await (await login()).json() ],
    [403, { error: 'family_entry_required' }]);

  const old = await (await enter({ code: SYNTHETIC_FAMILY_CODE })).json();
  setFamilyCode(fixture.sql, fixture.profile.id, '908172');
  assert.equal((await game(old.token, '/game/check', 'POST')).status, 403);
  assert.equal((await enter({ code: SYNTHETIC_FAMILY_CODE })).status, 401);
  const renewed = await (await enter({ code: '908172' })).json();
  assert.equal((await game(renewed.token, '/game/check', 'POST')).status, 200);

  // Disabling entry is the rollback: password grants close, email play login works again.
  fixture.sql.run('UPDATE family_entry SET enabled = 0, generation = generation + 1');
  assert.equal((await game(renewed.token, '/game/check', 'POST')).status, 403);
  const closed = await enter({ code: '908172' });
  assert.deepEqual([closed.status, await closed.json()], [503, { error: 'family_entry_unavailable' }]);
  const restored = await (await login()).json();
  assert.equal((await game(restored.token, '/game/check', 'POST')).status, 200);
});

test('the configuration script prints only a salted keyed hash of the code', () => {
  const script = new URL('../scripts/family-entry-code.mjs', import.meta.url).pathname;
  const run = (input, ...args) => spawnSync(process.execPath, [script, ...args], {
    input, encoding: 'utf8', env: { ...process.env, SUDOKU_FAMILY_ENTRY_KEY: SYNTHETIC_ENTRY_KEY },
  });
  const ok = run('908172\n908172\n', '--profile', 'synthetic-profile', '--stdin');
  assert.equal(ok.status, 0, ok.stderr);
  assert.doesNotMatch(ok.stdout + ok.stderr, /908172/);
  const [, salt, hash] = /'synthetic-profile', '([a-f0-9]{32})', '([a-f0-9]{128})'/.exec(ok.stdout);
  assert.equal(hash, familyCodeHash('908172', salt, SYNTHETIC_ENTRY_KEY));
  assert.match(ok.stdout, /generation = family_direct\.family_entry\.generation \+ 1/);
  assert.equal(run('123456\n123456\n', '--profile', 'synthetic-profile', '--stdin').status, 1);
  assert.equal(run('908172\n908173\n', '--profile', 'synthetic-profile', '--stdin').status, 1);
  assert.equal(run('', '--profile', "x'; DROP TABLE x; --", '--stdin').status, 1);
  assert.match(run('', '--new-key').stdout, /^[a-f0-9]{64}\n$/);
  assert.match(run('', '--unlock').stdout, /SET failures = 0, window_start = NULL, window_failures = 0, locked_until = NULL WHERE singleton = 1;/);
  assert.match(run('', '--disable').stdout, /SET enabled = false, generation = generation \+ 1 WHERE singleton = 1;/);
});
