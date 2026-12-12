import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { currentQuestion, dinoAction, finishDino, settleExpired, startDino } from '../dist/dino.js';
import { readFamily, remainingStarts, reserveStart, serializeFamily } from '../dist/family.js';
import { allowance, chargesStart } from '../dist/games-common.js';
import { privateApi } from '../private/client.js';
import { roles, seedSynthetic } from '../private/seed.js';
import { privateServer } from '../private/server.js';
import { openStore } from '../private/store.js';

const at = Date.parse('2026-12-06T08:00:00Z');
const nextDay = Date.parse('2026-12-06T16:00:05Z');
const rolls = () => Array.from({ length: 400 }, (_, index) => index * 7 + 3);
const keyOf = values => [...values].sort((a, b) => a - b).join('+');
const reload = game => readFamily(serializeFamily(game), false);
const completions = game => Object.values(game.rewards.months).flatMap(month => month.completions)
  .filter(row => row.source === 'dino');
const cards = game => Object.values(game.dino.album.counts).reduce((sum, value) => sum + value, 0);

function combos(run) {
  const { cards } = currentQuestion(run);
  const found = new Map();
  (function walk(start, picked) {
    if (picked.length === run.count) {
      const values = picked.map(index => cards[index]);
      if (values.reduce((sum, value) => sum + value, 0) === 10 && !found.has(keyOf(values))) found.set(keyOf(values), picked);
      return;
    }
    for (let index = start; index < cards.length; index += 1) walk(index + 1, [...picked, index]);
  })(0, []);
  return [...found.values()];
}

function submit(game, selected, now) {
  const run = game.dino.run;
  currentQuestion(run).selected = [...selected];
  return dinoAction(game, { id: run.id, number: run.questions.length, selected: selected.join(',') },
    { type: 'submit' }, now, rolls());
}

// The same steps game.js takes: the start is blocked without a protective start, and an ended run
// copies its reason onto the protection round.
let serial = 0;
function start(game, now) {
  if (!remainingStarts(game, 'dino-ten', now)) return '今天的开局次数已用完。';
  const id = `dino:retry-${++serial}`;
  const blocked = startDino(game.dino, 2, now, id, rolls());
  if (blocked) return blocked;
  assert.ok(reserveStart(game, 'dino-ten', 'practice', now, id, { difficulty: 2, deadline: game.dino.run.limit }));
  return null;
}
function close(game, id) {
  game.protection.rounds.find(row => row.round_id === id).end_reason = game.dino.last.reason;
}
function complete(game, now) {
  assert.equal(start(game, now), null);
  const { id } = game.dino.run;
  for (let number = 1; number <= 10; number += 1) {
    const [first, second] = combos(game.dino.run);
    assert.equal(submit(game, first, now + number * 1000), null);
    assert.equal(submit(game, second, now + number * 1000 + 500), null);
  }
  assert.equal(game.dino.last.reason, 'completed');
  close(game, id);
}
function timeOut(game, now) {
  assert.equal(start(game, now), null);
  const { id, deadline } = game.dino.run;
  settleExpired(game, deadline);
  assert.equal(game.dino.last.reason, 'time');
  close(game, id);
}

test('only finished or open normal Dino rounds spend a protective start', () => {
  const dino = reason => ({ game: 'dino-ten', mode: 'practice', started_shanghai_date: '2026-12-06', end_reason: reason });
  assert.equal(chargesStart(dino(null)), true);
  assert.equal(chargesStart(dino('completed')), true);
  assert.equal(chargesStart(dino('legacy')), true);
  for (const reason of ['time', 'ended']) assert.equal(chargesStart(dino(reason)), false);
  assert.equal(chargesStart({ ...dino('time'), mode: 'play' }), false);
  assert.equal(chargesStart({ ...dino('ended'), mode: 'observation' }), true);
  assert.equal(chargesStart({ game: 'egg-delivery', mode: 'practice', end_reason: 'manual' }), true);
  const rounds = [dino('completed'), dino('completed'), dino('time'), dino('time'), dino('time'), dino('ended')];
  assert.equal(allowance(rounds, { game: 'dino-ten', mode: 'practice', date: '2026-12-06' }), 1);
  assert.equal(allowance(rounds, { game: 'dino-ten', mode: 'practice', date: '2026-12-07' }), 3);
});

test('two finished rounds, four timeouts and an early end still leave one retry that settles once', () => {
  let game = readFamily(null, true);
  let now = at;
  complete(game, now);
  complete(game, now += 60_000);
  assert.equal(remainingStarts(game, 'dino-ten', now), 1);
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    timeOut(game, now += 60_000);
    assert.equal(remainingStarts(game, 'dino-ten', now), 1, `after timeout ${attempt}`);
    if (attempt === 2) game = reload(game);
  }
  assert.equal(start(game, now += 60_000), null);
  const early = game.dino.run.id;
  finishDino(game, now + 5000, 'ended', rolls());
  close(game, early);
  game = reload(game);
  assert.equal(remainingStarts(game, 'dino-ten', now), 1);
  assert.equal(game.dino.usage.completes, 2);
  assert.equal(completions(game).length, 2);
  assert.equal(cards(game), 2);

  complete(game, now += 60_000);
  assert.equal(remainingStarts(game, 'dino-ten', now), 0);
  assert.equal(game.dino.usage.completes, 3);
  assert.equal(completions(game).length, 3);
  assert.equal(new Set(completions(game).map(row => row.roundId)).size, 3);
  assert.equal(cards(game), 3);
  const settled = JSON.parse(serializeFamily(game));
  finishDino(game, now + 100_000, 'completed', rolls());
  game = reload(game);
  assert.deepEqual(JSON.parse(serializeFamily(game)), settled);
  assert.match(start(game, now += 60_000), /用完|三局已经完成/);
  assert.equal(game.dino.run, null);
  assert.equal(game.protection.rounds.filter(row => row.game === 'dino-ten').length, 8);

  assert.equal(remainingStarts(game, 'dino-ten', nextDay), 3);
  timeOut(game, nextDay);
  assert.equal(remainingStarts(game, 'dino-ten', nextDay), 3);
});

test('with a parent limit of two, a zero balance blocks the start before the three-round cap', () => {
  let game = readFamily(null, true);
  game.protection.settings['dino-ten'] = { dailyLimit: 2, paused: false };
  let now = at;
  complete(game, now);
  for (let attempt = 1; attempt <= 4; attempt += 1) timeOut(game, now += 60_000);
  assert.equal(remainingStarts(game, 'dino-ten', now), 1);
  complete(game, now += 60_000);
  game = reload(game);
  assert.equal(game.dino.usage.completes, 2);
  assert.equal(remainingStarts(game, 'dino-ten', now), 0);
  assert.equal(start(game, now += 60_000), '今天的开局次数已用完。');
  assert.equal(completions(game).length, 2);
});

test('observation and other games keep spending a start when they end early', () => {
  const game = readFamily(null, true);
  const id = 'dino:observe';
  assert.equal(startDino(game.dino, 2, at, id, rolls(), 'observation'), null);
  reserveStart(game, 'dino-ten', 'observation', at, id, { difficulty: 2 });
  finishDino(game, at + 5000, 'ended', rolls());
  close(game, id);
  assert.equal(remainingStarts(game, 'dino-ten', at), 2);
  reserveStart(game, 'insect-light', 'practice', at, 'insect:early', {});
  game.protection.rounds.at(-1).end_reason = 'manual';
  assert.equal(remainingStarts(game, 'insect-light', at), 0);
  reserveStart(game, 'egg-delivery', 'practice', at, 'egg:early', {});
  game.protection.rounds.at(-1).end_reason = 'manual';
  assert.equal(remainingStarts(game, 'egg-delivery', at), 0);
});

async function server(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dino-retry-quota-'));
  let now = Date.parse('2026-12-06T08:00:00.000Z');
  const store = await openStore(join(directory, 'test.sqlite'), () => now);
  await seedSynthetic(store, now);
  const http = privateServer(store).listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(async () => {
    await new Promise(resolve => http.close(resolve));
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const client = token => privateApi({ base: 'http://127.0.0.1:' + http.address().port, token });
  const parent = client((await client()('/login', 'POST', roles[0])).token);
  const [profile] = await parent('/profiles');
  await parent('/profiles/' + profile.id + '/consent', 'PUT', { enabled: true });
  const game = client((await parent('/profiles/' + profile.id + '/game-session', 'POST')).token);
  return { game, advance: ms => { now += ms; }, clock: () => new Date(now).toISOString() };
}

test('the private server releases a normal Dino start on a timeout or manual end event only', async t => {
  const { game, advance, clock } = await server(t);
  const remaining = async name => (await game('/game/limits')).games[name].remaining.total;
  const begin = (round_id, name = 'dino-ten') =>
    game('/game/rounds', 'POST', { round_id, game: name, mode: 'play', duration_ms: 200_000 });
  const end = (round_id, end_reason, seq = 1) => game('/game/events', 'POST', [{
    round_id, event_id: round_id + '-end', seq, phase: 'practice', category: 'play', bank_version: 'dino-v10',
    schema_version: 1, event_type: 'end', end_reason, occurred_at_utc: clock(),
  }]);

  for (const id of ['done-1', 'done-2']) {
    await begin(id);
    await end(id, 'completed');
  }
  assert.equal(await remaining('dino-ten'), 1);
  for (const [index, reason] of ['timeout', 'timeout', 'manual', 'timeout'].entries()) {
    const id = 'retry-' + index;
    assert.equal((await begin(id)).remaining.total, 0);
    advance(1000);
    await end(id, reason);
    await end(id, reason);
    assert.equal(await remaining('dino-ten'), 1, `after ${reason} ${index}`);
  }
  await begin('done-3');
  await end('done-3', 'completed');
  assert.equal(await remaining('dino-ten'), 0);
  await assert.rejects(begin('blocked'), { status: 409, message: 'daily_limit' });

  await begin('insect-early', 'insect-light');
  await end('insect-early', 'manual');
  assert.equal(await remaining('insect-light'), 2);
  await begin('egg-early', 'egg-delivery');
  await end('egg-early', 'manual');
  assert.equal((await game('/game/limits')).games['egg-delivery'].remaining.play, 0);

  advance(Date.parse('2026-12-06T16:00:05Z') - Date.parse(clock()));
  assert.equal(await remaining('dino-ten'), 3);
});

test('an account round is released only by its saved end, never by an end event, and then cannot settle', () => {
  const clock = Date.parse('2026-12-06T08:00:00Z');
  const store = openStore(':memory:', () => clock, { accountSync: true });
  try {
    const { profile } = store.createFamily('synthetic-parent', 'fixture');
    const parent = store.auth(store.login({ username: 'synthetic-parent', password: 'fixture' }).token, 'parent');
    store.consent(parent, profile, { enabled: true });
    const grant = store.accountSession(parent, profile);
    assert.equal(grant.collect, true);
    const session = store.auth(grant.token, 'game');
    const remaining = () => store.gameLimits(session).games['dino-ten'].remaining.total;
    store.start(session, { game: 'dino-ten', mode: 'play', round_id: 'ui-account-1', duration_ms: 200_000 });
    store.submit(session, [{ round_id: 'ui-account-1', event_id: 'ui-account-1-end', seq: 1, phase: 'practice',
      category: 'play', bank_version: 'dino-v10', schema_version: 1, event_type: 'end', end_reason: 'timeout',
      occurred_at_utc: new Date(clock).toISOString() }]);
    assert.equal(remaining(), 2);

    const write = mutate => {
      const { revision, snapshot } = store.accountRead(session);
      const family = readFamily(JSON.stringify(snapshot), false);
      mutate(family);
      return store.accountWrite(session, { operation_id: 'op-' + revision, revision, snapshot: JSON.parse(serializeFamily(family)) });
    };
    write(family => {
      reserveStart(family, 'dino-ten', 'practice', clock, 'account:1', {});
      family.protection.rounds.at(-1).end_reason = 'time';
    });
    assert.equal(remaining(), 3);
    assert.throws(() => write(family => { family.protection.rounds.at(-1).end_reason = 'completed'; }),
      { message: 'round_already_ended' });
    assert.equal(remaining(), 3);
  } finally {
    store.close();
  }
});

test('lowering the daily limit counts released normal Dino starts as free', () => {
  let clock = Date.parse('2026-12-05T15:00:00Z');
  const store = openStore(':memory:', () => clock);
  try {
    const { profile } = store.createFamily('synthetic-parent', 'fixture');
    const parent = store.auth(store.login({ username: 'synthetic-parent', password: 'fixture' }).token, 'parent');
    store.consent(parent, profile, { enabled: true });
    store.setLimit(parent, profile, 'dino-ten', { daily_limit: 3, observation_limit: 1, paused: false });
    const device = store.bindDevice(parent, profile, { device_secret: 'a'.repeat(64) });
    const game = grant => store.auth(grant.token, 'game');
    store.awaySlots(game(device));
    const session = game(store.gameSession(parent, profile));
    const round = (round_id, end_reason) => {
      store.start(session, { game: 'dino-ten', mode: 'play', round_id, duration_ms: 200_000 });
      store.submit(session, [{ round_id, event_id: round_id + '-end', seq: 1, phase: 'practice', category: 'play',
        bank_version: 'dino-v10', schema_version: 1, event_type: 'end', end_reason, occurred_at_utc: new Date(clock).toISOString() }]);
    };
    round('ui-done', 'completed');
    clock += 1000;
    round('ui-timeout', 'timeout');
    // One held away slot for today, one completed and one timed-out round: the timeout is not spent.
    assert.throws(() => store.setLimit(parent, profile, 'dino-ten', { daily_limit: 1, observation_limit: 0, paused: false }),
      { message: 'away_quota_reserved' });
    store.setLimit(parent, profile, 'dino-ten', { daily_limit: 2, observation_limit: 1, paused: false });
  } finally {
    store.close();
  }
});
