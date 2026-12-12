import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { dayMs } from '../private/events.js';
import { apiOrigin, localDatabase, localStatus, siteOrigin } from './supabase-direct-local.mjs';

// Use the prior direct synthetic stack, without changing its policy or users.
const status = localStatus();
const profile = randomUUID();
const family = randomUUID();
const token = randomBytes(32).toString('hex');
const hash = createHash('sha256').update(token).digest('hex');
const approved = await localDatabase(status, true, async db =>
  (await db.query('SELECT approved_days FROM family_direct.retention_policy')).rows[0]?.approved_days);
assert.ok(Number.isInteger(approved), 'Provision the direct synthetic stack first');
const now = Date.parse('2026-12-05T14:00:00.000Z');

try {
  await localDatabase(status, false, async db => {
    await db.query('BEGIN');
    await db.query("INSERT INTO family_direct.families VALUES ($1,$1,'','')", [family]);
    await db.query('INSERT INTO family_direct.profiles VALUES ($1,$2,1,0)', [profile, family]);
    await db.query('INSERT INTO family_direct.sessions VALUES ($1,$2,$3,0,$4)',
      [hash, family, profile, new Date(now + dayMs).toISOString()]);
    await db.query('INSERT INTO family_direct.account_sessions VALUES ($1)', [hash]);
    for (const [id, start] of [['old', now - approved * dayMs - 1], ['valid', now - dayMs]]) {
      const timestamp = new Date(start).toISOString();
      await db.query(`INSERT INTO family_direct.rounds VALUES
        ($1,$2,'dino-ten','observation',$3,$4,NULL,0)`, [profile, id, timestamp, timestamp.slice(0, 10)]);
      await db.query('INSERT INTO family_direct.session_rounds VALUES ($1,$2,$3)', [hash, profile, id]);
    }
    await db.query('COMMIT');
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ ignoreHTTPSErrors: true });
    await page.goto(siteOrigin + '/family/');
    const readback = await page.evaluate(async ({ url, key, token, time }) => {
      const call = async (path, body, synthetic = true) => {
        const response = await fetch(url + '/functions/v1/family' + path, {
          method: path === '/policy' ? 'GET' : 'POST',
          headers: { apikey: key, ...(synthetic && { 'x-sudoku-test-clock': time }),
            ...(path !== '/policy' && { 'x-sudoku-game-grant': token }),
            ...(body && { 'content-type': 'application/json' }) },
          ...(body && { body: JSON.stringify(body) }),
        });
        return { status: response.status, body: await response.json() };
      };
      const event = id => ({ round_id: id, event_id: id + '-pending', seq: 1, phase: 'formal',
        category: 'observation', bank_version: 'fixture-v1', schema_version: 1, event_type: 'start',
        item_id: 'fixture-item', condition: 'fixture-condition', frozen_ref: 'fixture-ref', presentation_order: 1 });
      return {
        serviceDefault: await call('/policy', undefined, false),
        syntheticPolicy: await call('/policy'),
        oldAttach: await call('/game/rounds/old/attach'),
        oldReplay: await call('/game/events', [event('old')]),
        validReplay: await call('/game/events', [event('valid')]),
      };
    }, { url: apiOrigin, key: status.ANON_KEY, token, time: new Date(now).toISOString() });
    assert.equal(readback.serviceDefault.status, 200);
    assert.equal(readback.serviceDefault.body.collectionEnabled, false);
    assert.equal(readback.serviceDefault.body.retentionDays, approved);
    assert.equal(readback.syntheticPolicy.body.collectionEnabled, true);
    assert.deepEqual(readback.oldAttach, { status: 404, body: { error: 'round_not_found' } });
    assert.deepEqual(readback.oldReplay, readback.oldAttach);
    assert.equal(readback.validReplay.status, 200);
    assert.equal(readback.validReplay.body.receipts[0].event_id, 'valid-pending');
    const rows = await localDatabase(status, true, async db => ({
      rounds: (await db.query('SELECT round_id FROM family_direct.rounds WHERE profile_id = $1 ORDER BY round_id', [profile])).rows,
      events: (await db.query('SELECT event_id FROM family_direct.events WHERE profile_id = $1', [profile])).rows,
    }));
    assert.deepEqual(rows.rounds, [{ round_id: 'old' }, { round_id: 'valid' }]);
    assert.deepEqual(rows.events, [{ event_id: 'valid-pending' }]);
    console.log(JSON.stringify({ ...readback, rows }, null, 2));
  } finally {
    await browser.close();
  }
} finally {
  await localDatabase(status, false, async db => {
    await db.query('BEGIN');
    await db.query('DELETE FROM family_direct.profiles WHERE id = $1', [profile]);
    await db.query('DELETE FROM family_direct.families WHERE id = $1', [family]);
    await db.query('COMMIT');
  });
}
