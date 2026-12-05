import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup } from 'node:sqlite';
import { test } from 'node:test';
import { dayMs } from '../private/events.js';
import { openStore } from '../private/store.js';

const credentials = { username: 'retention-fixture', password: 'fixture-only' };
const markerTables = ['observation_assignments', 'dino_observation_seen', 'game_limits'];

function fixture(t) {
  const started = Date.parse('2026-12-05T14:00:00Z');
  let now = started;
  const store = openStore(':memory:', () => now);
  t.after(() => store.db.close());
  const { profile } = store.createFamily(credentials.username, credentials.password);
  const parent = store.auth(store.login(credentials).token, 'parent');
  store.consent(parent, profile, { enabled: true });
  const grant = store.gameSession(parent, profile);
  const game = store.auth(grant.token, 'game');
  store.setLimit(parent, profile, 'dino-ten', { daily_limit: 2, observation_limit: 1, paused: false });
  store.start(game, { game: 'dino-ten', mode: 'observation', round_id: 'dino-1', signature: '1+2+3+4+5+6+7' });
  store.start(game, { game: 'egg-delivery', mode: 'observation', round_id: 'egg-1', difficulty: 'low' });
  store.start(game, { game: 'sudoku', mode: 'play', round_id: 'sudoku-1' });
  store.submit(game, [{
    round_id: 'sudoku-1', event_id: 'fixture-event', seq: 1, phase: 'practice', category: 'play',
    bank_version: 'fixture-v1', schema_version: 1, event_type: 'start',
  }]);
  return { store, parent, profile, grant, started, setTime: value => { now = value; } };
}

function count(store, table, profile) {
  return store.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE profile_id = ?`).get(profile).n;
}

test('synthetic 14-day boundary prunes raw events and round links but retains profile markers until deletion', t => {
  const { store, profile, started, setTime } = fixture(t);
  setTime(started + 14 * dayMs);
  store.prune();
  assert.equal(count(store, 'events', profile), 1);
  setTime(started + 14 * dayMs + 1);
  store.prune();
  for (const table of ['events', 'rounds', 'session_rounds', 'sessions']) {
    assert.equal(count(store, table, profile), 0, table);
  }
  for (const table of markerTables) assert.equal(count(store, table, profile), 1, table);
  const parent = store.auth(store.login(credentials).token, 'parent');
  const dates = new URLSearchParams('from=2026-12-05&to=2026-12-05');
  assert.equal(store.query(parent, profile, dates).assignments[0].evidence_state, 'history_expired');
  store.deleteProfile(parent, profile);
  for (const table of markerTables) assert.equal(count(store, table, profile), 0, table);
  assert.deepEqual(store.profiles(parent), []);
});

test('an isolated pre-deletion SQLite snapshot can revive both data and an unexpired grant', async t => {
  const { store, parent, profile, grant, started } = fixture(t);
  const directory = mkdtempSync(join(tmpdir(), 'sudoku-retention-'));
  const filename = join(directory, 'before-delete.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  await backup(store.db, filename);
  store.deleteProfile(parent, profile);
  assert.throws(() => store.auth(grant.token, 'game'), /unauthenticated/);
  assert.equal(count(store, 'events', profile), 0);
  const restored = openStore(filename, () => started);
  try {
    assert.equal(restored.auth(grant.token, 'game').profile_id, profile);
    assert.equal(count(restored, 'events', profile), 1);
  } finally {
    restored.db.close();
  }
});
