import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { exportPlaySave, importPlaySave, readFamily, serializeFamily } from '../dist/family.js';
import { privateApi } from '../private/client.js';
import { dayMs, shanghaiDate } from '../private/events.js';
import { openStore } from '../private/store.js';

test('family save and one-time transfer keep play state without copying observation streams', () => {
  const family = readFamily(null, true);
  const state = { game: 'insect-light', mode: 'practice', round_id: 'play',
    item_ids: ['seen-item'], deadline: 100, end_reason: null,
    snapshot: { index: 1, active: { trial: 2, target: 'go', tapped: true, start: 10, latency: 13 } },
    events: [{ response: 'tap', reaction_ms: 13 }] };
  family.protection.rounds.push(state, { ...state, mode: 'observation', round_id: 'observe' });
  const raw = JSON.parse(serializeFamily(family));
  assert.equal(raw.protection.rounds[0].events, undefined);
  assert.deepEqual(raw.protection.rounds[0].snapshot.active, { trial: 2, target: 'go' });
  const contents = new Map();
  const storage = { getItem: key => contents.get(key) ?? null, setItem: (key, value) => contents.set(key, value) };
  importPlaySave(storage, 'target', exportPlaySave(family));
  const imported = readFamily(contents.get('target'), false);
  assert.deepEqual(imported.rewards, family.rewards);
  assert.deepEqual(imported.protection.rounds.map(({ round_id, imported_play, item_ids, deadline }) =>
    [round_id, imported_play, item_ids, deadline]), [['play', true, ['seen-item'], 100]]);
  assert.throws(() => importPlaySave(storage, 'target', exportPlaySave(family)), /已有存档/);
});

test('production consent requires retention and paired revocation leaves other grants intact', () => {
  const blocked = openStore(':memory:', Date.now, { production: true });
  const parentInput = { username: 'parent-test', password: 'fixture-passphrase-123' };
  const { profile } = blocked.createFamily(parentInput.username, parentInput.password);
  const parent = blocked.auth(blocked.login(parentInput).token, 'parent');
  assert.equal(blocked.policy.retentionDays, null);
  assert.throws(() => blocked.consent(parent, profile, { enabled: true }), /collection_disabled/);
  assert.throws(() => blocked.gameSession(parent, profile), /collection_disabled/);
  blocked.db.close();
  const store = openStore(':memory:', Date.now, { production: true, retentionDays: 21 });
  try {
    const { profile } = store.createFamily(parentInput.username, parentInput.password);
    const parent = store.auth(store.login(parentInput).token, 'parent');
    assert.throws(() => store.gameSession(parent, profile), /consent_required/);
    store.consent(parent, profile, { enabled: true });
    const pair = store.bindDevice(parent, profile, { device_secret: 'a'.repeat(64) });
    const other = store.bindDevice(parent, profile, { device_secret: 'b'.repeat(64) });
    const tab = store.gameSession(parent, profile);
    assert.equal(store.pairedDevices(parent, profile).length, 2);
    store.revokeDevice(parent, profile, pair.queue_scope);
    assert.throws(() => store.auth(pair.token, 'game'), /unauthenticated/);
    assert.throws(() => store.bindDevice(parent, profile, { device_secret: pair.token }), /device_revoked/);
    assert.equal(store.auth(other.token, 'game').profile_id, profile);
    assert.equal(store.auth(tab.token, 'game').profile_id, profile);
    store.consent(parent, profile, { enabled: false });
    assert.throws(() => store.auth(other.token, 'game'), /consent_revoked/);
    store.deleteProfile(parent, profile);
    assert.throws(() => store.auth(other.token, 'game'), /unauthenticated/);
  } finally { store.db.close(); }
});

test('production entrypoint persists approved retention and prunes on restart with collection disabled', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'star-sudoku-production-test-'));
  const initializer = join(directory, 'parent.json');
  const database = join(directory, 'family-production.sqlite');
  const snapshot = join(directory, 'old-snapshot.sqlite');
  const input = { username: 'fixture-parent', password: 'temporary-fixture-password' };
  const today = shanghaiDate(new Date().toISOString());
  const eventsPath = '/events?from=' + today + '&to=' + today;
  await writeFile(initializer, JSON.stringify(input), { mode: 0o600 });
  async function start(settings, work) {
    const child = spawn(process.execPath, ['scripts/private-dev.mjs'], {
      env: {
        ...process.env, PRIVATE_STORE_MODE: 'production', PRIVATE_STORE_DIR: directory, PRIVATE_STORE_HOST: '127.0.0.1',
        PRIVATE_STORE_PORT: '0', PRIVATE_STORE_TLS_CERT: '', PRIVATE_STORE_TLS_KEY: '',
        PRIVATE_STORE_INIT_PARENT_FILE: '', ...settings,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = once(child, 'exit');
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    try {
      const base = await Promise.race([
        once(child.stdout, 'data').then(([chunk]) => /http:\/\/127\.0\.0\.1:\d+/.exec(String(chunk))?.[0]),
        exited.then(() => { throw new Error(stderr); }),
      ]);
      assert.ok(base);
      await work(base);
    } finally {
      child.kill();
      await exited;
    }
  }
  try {
    await start({ PRIVATE_STORE_INIT_PARENT_FILE: initializer, PRIVATE_STORE_APPROVED_RETENTION_DAYS: undefined },
      async base => {
        const api = privateApi({ base });
        assert.deepEqual(await api('/policy'), { production: true, retentionDays: null, collectionEnabled: false });
        await assert.rejects(api('/login', 'POST', { username: 'synthetic-alpha', password: 'Local-Synthetic-Alpha-41!' }),
          { status: 401 });
        const parent = privateApi({ base, token: (await api('/login', 'POST', input)).token });
        const [profile] = await parent('/profiles');
        assert.equal(profile.consent, 0);
        await assert.rejects(parent('/profiles/' + profile.id + '/consent', 'PUT', { enabled: true }),
          { status: 403, message: 'collection_disabled' });
      });
    await start({ PRIVATE_STORE_APPROVED_RETENTION_DAYS: '21' }, async base => {
      const api = privateApi({ base });
      assert.deepEqual(await api('/policy'), { production: true, retentionDays: 21, collectionEnabled: true });
      const parent = privateApi({ base, token: (await api('/login', 'POST', input)).token });
      const [profile] = await parent('/profiles');
      const path = '/profiles/' + profile.id;
      assert.equal((await parent(path + '/consent', 'PUT', { enabled: true })).enabled, true);
      const grant = await parent(path + '/game-session', 'POST');
      const game = privateApi({ base, token: grant.token });
      for (const [round_id, kind] of [['shorten', 'sudoku'], ['offline-prune', 'dino-ten'], ['recent', 'egg-delivery']]) {
        await game('/game/rounds', 'POST', { round_id, game: kind, mode: 'play' });
        await game('/game/events', 'POST', [{ round_id, event_id: round_id + '-start', seq: 1,
          phase: 'practice', category: 'play', bank_version: 'fixture-v1', schema_version: 1, event_type: 'start' }]);
      }
    });
    assert.deepEqual((await readdir(directory)).sort(), ['family-production.sqlite', 'parent.json']);
    function age(round, days) {
      const db = new DatabaseSync(database);
      try {
        db.prepare('UPDATE rounds SET started_at_utc = ? WHERE round_id = ?')
          .run(new Date(Date.now() - days * dayMs).toISOString(), round);
      } finally { db.close(); }
    }
    const parentFor = async base => privateApi({ base,
      token: (await privateApi({ base })('/login', 'POST', input)).token });
    const ids = async (parent, path) => (await parent(path + eventsPath)).events.map(row => row.round_id).sort();
    age('shorten', 10);
    await start({ PRIVATE_STORE_APPROVED_RETENTION_DAYS: '8' }, async base => {
      const parent = await parentFor(base);
      const [profile] = await parent('/profiles');
      assert.deepEqual(await ids(parent, '/profiles/' + profile.id), ['offline-prune', 'recent']);
    });
    // Even if an old copy is present, startup opens only the canonical file.
    await copyFile(database, snapshot);
    age('offline-prune', 10);
    await start({ PRIVATE_STORE_APPROVED_RETENTION_DAYS: undefined }, async base => {
      const api = privateApi({ base });
      assert.deepEqual(await api('/policy'), { production: true, retentionDays: 8, collectionEnabled: false });
      const parent = await parentFor(base);
      const [profile] = await parent('/profiles');
      const path = '/profiles/' + profile.id;
      assert.deepEqual(await ids(parent, path), ['recent']);
      await assert.rejects(parent(path + '/game-session', 'POST'), { status: 403, message: 'collection_disabled' });
      await assert.rejects(parent(path + '/paired-device', 'POST', { device_secret: 'a'.repeat(64) }),
        { status: 403, message: 'collection_disabled' });
      await parent(path, 'DELETE');
      await assert.rejects(parent(path + eventsPath), { status: 404 });
    });
    await start({ PRIVATE_STORE_APPROVED_RETENTION_DAYS: '21' }, async base => {
      assert.deepEqual(await privateApi({ base })('/policy'),
        { production: true, retentionDays: 21, collectionEnabled: true });
      assert.deepEqual(await (await parentFor(base))('/profiles'), []);
    });
    await start({ PRIVATE_STORE_APPROVED_RETENTION_DAYS: undefined }, async base => {
      assert.deepEqual(await privateApi({ base })('/policy'),
        { production: true, retentionDays: 21, collectionEnabled: false });
    });
    assert.deepEqual((await readdir(directory)).sort(), ['family-production.sqlite', 'old-snapshot.sqlite', 'parent.json']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
