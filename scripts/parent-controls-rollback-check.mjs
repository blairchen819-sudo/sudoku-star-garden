#!/usr/bin/env node
// Rollback check on one synthetic SQLite family store: the candidate adds parent
// credits and a reset, the live server code (default c09cd7f) then reads, redeems
// and saves over them, and the candidate opens the same data again.
// Usage: node scripts/parent-controls-rollback-check.mjs [<live commit>]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const live = process.argv[2] ?? '4e60a05d6166f9d0bfd046b9660dd67dc3da1444';
const root = resolve(import.meta.dirname, '..');
const scratch = mkdtempSync(join(tmpdir(), 'parent-rollback-'));
const database = join(scratch, 'family.db');
const oldTree = join(scratch, 'live');
execFileSync('mkdir', [oldTree]);
execFileSync('sh', ['-c', `git -C "${root}" archive ${live} private dist | tar -x -C "${oldTree}"`]);

const load = async base => ({
  ...(await import(pathToFileURL(join(base, 'private/store.js')))),
  ...(await import(pathToFileURL(join(base, 'private/seed.js')))),
  rewards: await import(pathToFileURL(join(base, 'dist/rewards.js'))),
});
const candidate = await load(root);
const old = await load(oldTree);

let now = Date.parse('2026-12-07T02:00:00.000Z');
const clock = () => now;
const balance = (modules, snapshot) => modules.rewards.monthlyProgress(snapshot.rewards, now);
const credits = snapshot => Object.values(snapshot.rewards.months).flatMap(month => month.completions)
  .filter(entry => entry.source === 'parent').map(entry => [entry.roundId, entry.points]);
const open = async (modules, seed) => {
  const store = modules.openStore(database, clock, { accountSync: true });
  if (seed) await modules.seedSynthetic(store, now, { accountSync: true });
  const parent = store.auth(store.login(modules.roles[0]).token, 'parent');
  const [profile] = store.profiles(parent);
  const device = store.auth(store.accountSession(parent, profile.id).token, 'game');
  return { store, parent, profile, device };
};

try {
  const next = await open(candidate, true);
  next.store.consent(next.parent, next.profile.id, { enabled: true });
  const empty = next.store.accountRead(next.device);
  const seeded = structuredClone(empty.snapshot);
  seeded.clockFloor = (seeded.clockFloor ?? 0) + 1;
  next.store.accountWrite(next.device, { operation_id: 'seed', revision: empty.revision, snapshot: seeded });
  next.store.playSettings(next.parent, next.profile.id, { gift_id: null, name: '贴纸', cost: 3 });
  next.store.playCredit(next.parent, next.profile.id, { credit_id: 'credit-unlock', points: 800 });
  const receipt = next.store.playCredit(next.parent, next.profile.id, { credit_id: 'credit-five', points: 5 });
  assert.equal(receipt.available_after, 805);
  now += 1000;
  next.store.resetLimit(next.parent, next.profile.id, 'number-detective', { reset_id: 'reset-a', day: '2026-12-07' });
  next.store.close();
  console.log('PASS candidate: credits 800 + 5 = 805 available, detective reset recorded');

  now += 1000;
  const back = await open(old, false);
  const read = back.store.accountRead(back.device);
  assert.deepEqual(credits(read.snapshot), [['parent-credit:credit-unlock', 800], ['parent-credit:credit-five', 5]]);
  assert.equal(balance(old, read.snapshot).available, 805);
  const saved = structuredClone(read.snapshot);
  const offer = old.rewards.redemptionOffer(balance(old, saved), saved.rewards.gifts[0]);
  assert.equal(old.rewards.redeemGift(saved.rewards, offer, now, 'redeem-after-rollback'), null);
  const written = back.store.accountWrite(back.device, { operation_id: 'after-rollback', revision: read.revision, snapshot: saved });
  assert.equal(written.duplicate, false);
  const reread = back.store.accountRead(back.device);
  assert.equal(balance(old, reread.snapshot).available, 802);
  assert.equal(credits(reread.snapshot).length, 2);
  const limits = back.store.gameLimits(back.device).games['number-detective'];
  back.store.close();
  console.log(`PASS live ${live.slice(0, 7)}: reads both credits (805), redeems 3 and saves (802); detective remaining ${limits.remaining.total}`);

  now += 1000;
  const forward = await open(candidate, false);
  const again = forward.store.parentPlay(forward.parent, forward.profile.id, undefined);
  assert.equal(balance(candidate, again.snapshot).available, 802);
  const retry = forward.store.playCredit(forward.parent, forward.profile.id, { credit_id: 'credit-five', points: 5 });
  assert.equal(retry.duplicate, true);
  assert.equal(balance(candidate, forward.store.parentPlay(forward.parent, forward.profile.id, undefined).snapshot).available, 802);
  forward.store.close();
  console.log('PASS candidate again: 802 available, the earlier credit retried stays once');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
