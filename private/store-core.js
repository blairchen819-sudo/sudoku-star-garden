import { EGG_OBSERVATION_DIFFICULTY, planEggObservation } from '../dist/egg-delivery.js';
import {
  DAILY_LIMIT, DETECTIVE_PLAY_LIMIT, INSECT_BANK_VERSION, INSECT_PLAY_LIMIT, OBSERVATION_LIMIT,
  insectLevelRules, insectSignatureToGoals, nextInsectObservationSequence, shanghaiDayEnd,
} from '../dist/games-common.js';
import { LEVELS, puzzleFor } from '../dist/puzzles.js';
import { flow } from './sql-flow.js';
import { puzzleForRound } from '../dist/progress.js';
import { playState } from './play-state.js';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { categories, dayMs, eventRow, games, id, int, isUtc, modes, requireThat, shape, shanghaiDate } from './events.js';

const dinoSignature = value => typeof value === 'string' && /^[1-9](\+[1-9]){6,7}$/.test(value) &&
  value.split('+').sort().join('+') === value;
const canonicalMode = mode => mode === 'practice' ? 'play' : mode;
const digest = token => createHash('sha256').update(token).digest('hex');
const sudokuOpeningId = (profile, roundId, index) => digest(['sudoku-first-move', profile, roundId, index].join(':'));
const passwordHash = (password, salt) => scryptSync(password, salt, 64);
const dummySalt = randomBytes(16).toString('hex');
const dummyHash = passwordHash('', dummySalt);
const iso = ms => new Date(ms).toISOString();
const date = value => typeof value === 'string' && isUtc(value + 'T00:00:00.000Z');
const assignmentInsert = `INSERT INTO observation_assignments
  (profile_id, game, difficulty, round_id, item_id, started_shanghai_date, condition, plan) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
const jsonColumns = ['response', 'hint', 'feedback', 'details'];

export function createStore(sqlSession, clock, { production = false, retentionDays = production ? null : 14, initializeParent,
  accountSync = false, manageRetentionPolicy = true, allowCollection = true, publicParent = false, atomicSudoku = false } = {}) {
  if (retentionDays !== null && (!Number.isInteger(retentionDays) || retentionDays < 8 || retentionDays > 365)) {
    throw new Error("Retention must be an explicitly approved integer from 8 to 365 days");
  }
  const collectionEnabled = allowCollection && retentionDays !== null;
  const { get, all, run, transaction } = sqlSession;
  const now = () => iso(clock());
  const postgres = sqlSession.driver === 'postgres';
  const assignmentOrder = postgres ? 'assignment_order' : 'rowid';
  const jsonField = (column, field) => postgres ? `(${column}::jsonb ->> '${field}')` : `json_extract(${column}, '$.${field}')`;
  const jsonFlag = (column, field) => postgres ?
    `CASE ${column}::jsonb -> '${field}' WHEN 'true'::jsonb THEN 1 WHEN 'false'::jsonb THEN 0 END` :
    jsonField(column, field);

  const approvedDays = flow(function* approvedDays() {
    return (yield get('SELECT approved_days FROM retention_policy WHERE singleton = 1'))?.approved_days ?? null;
  });
  const roundExpired = (round, at) => retentionDays !== null &&
    round.started_at_utc < iso(at - retentionDays * dayMs);
  const pruneRounds = flow(function* pruneRounds(days) {
    if (days !== null) yield run('DELETE FROM rounds WHERE started_at_utc < ?', iso(clock() - days * dayMs));
  });

  const prune = flow(function* prune() {
    yield transaction(flow(function* () {
      yield run('DELETE FROM sessions WHERE expires_at <= ?', now());
      yield run('DELETE FROM revoked_devices WHERE expires_at <= ?', now());
      yield run('DELETE FROM away_slots WHERE day < ?', shanghaiDate(iso(clock() - 8 * dayMs)));
      yield pruneRounds(production ? (yield approvedDays()) : retentionDays);
    }));
  });

  const createFamily = flow(function* createFamily(username, password) {
    const salt = randomBytes(16).toString('hex');
    const family = randomUUID();
    const profile = randomUUID();
    yield run('INSERT INTO families VALUES (?, ?, ?, ?)', family, username, salt, passwordHash(password, salt).toString('hex'));
    yield run('INSERT INTO profiles (id, family_id) VALUES (?, ?)', profile, family);
    return { family, profile };
  });

  const issue = flow(function* issue(family, profile = null) {
    const token = randomBytes(32).toString('hex');
    const expires_at = iso(clock() + (profile ? dayMs : 8 * 3600000));
    (yield run('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)', digest(token), family, profile?.id ?? null,
      profile?.epoch ?? null, expires_at));
    return { token, expires_at, ...(profile ? { queue_scope: digest(token), profile: profile.id, epoch: profile.epoch } : {}) };
  });

  const login = flow(function* login(body) {
    shape(body, { username: id, password: v => typeof v === 'string' && v.length <= 128 });
    requireThat(body.username && body.password);
    const row = yield get('SELECT * FROM families WHERE username = ?', body.username);
    const actual = passwordHash(body.password, row?.salt ?? dummySalt);
    const expected = row ? Buffer.from(row.password_hash, 'hex') : dummyHash;
    requireThat(timingSafeEqual(actual, expected) && row, 'invalid_credentials', 401);
    return yield issue(row.id);
  });

  const auth = flow(function* auth(token, role) {
    requireThat(typeof token === 'string' && /^[a-f0-9]{64}$/.test(token), 'unauthenticated', 401);
    const session = yield get('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?', digest(token), now());
    requireThat(session, 'unauthenticated', 401);
    requireThat(Boolean(session.profile_id) === (role === 'game'), 'wrong_role', 403);
    if (session.profile_id) {
      session.account = Boolean(yield get('SELECT 1 FROM account_sessions WHERE token_hash = ?', session.token_hash));
      if (session.account) {
        requireThat(accountSync, 'account_sync_disabled', 403);
        const profile = yield get('SELECT consent, epoch FROM profiles WHERE id = ? AND family_id = ?',
          session.profile_id, session.family_id);
        requireThat(profile?.epoch === session.epoch, 'session_revoked', 403);
        session.collect = collectionEnabled && Boolean(profile.consent);
      } else {
        yield checkGameConsent(session);
      }
    }
    return session;
  });

  const checkGameConsent = flow(function* checkGameConsent(session) {
    requireThat(collectionEnabled, 'collection_disabled', 403);
    const profile = yield get('SELECT consent, epoch FROM profiles WHERE id = ?', session.profile_id);
    requireThat(profile?.consent && profile.epoch === session.epoch, 'consent_revoked', 403);
  });

  const profileFor = flow(function* profileFor(session, profileId) {
    const profile = yield get('SELECT * FROM profiles WHERE family_id = ? AND id = ?', session.family_id, profileId);
    requireThat(profile, 'profile_not_found', 404);
    // Digit parent tickets are issued for one play profile; they may only manage that profile.
    if (session.digit) requireThat(profileId === session.profile_id, 'wrong_role', 403);
    return profile;
  });

  const consent = flow(function* consent(session, profileId, body) {
    shape(body, { enabled: value => typeof value === 'boolean' });
    requireThat(typeof body.enabled === 'boolean');
    requireThat(!body.enabled || collectionEnabled, 'collection_disabled', 403);
    return yield transaction(flow(function* () {
      const profile = yield profileFor(session, profileId);
      if (Boolean(profile.consent) !== body.enabled) {
        yield run('UPDATE profiles SET consent = ?, epoch = epoch + 1 WHERE id = ?', Number(body.enabled), profileId);
      }
      return { enabled: body.enabled, epoch: profile.epoch + Number(Boolean(profile.consent) !== body.enabled),
        queue_scopes: body.enabled ? [] : (yield queueScopes(profileId)) };
    }));
  });

  const gameSession = flow(function* gameSession(session, profileId) {
    return yield transaction(flow(function* () {
      const profile = yield profileFor(session, profileId);
      requireThat(collectionEnabled, 'collection_disabled', 403);
      requireThat(profile.consent, 'consent_required', 403);
      return yield issue(session.family_id, profile);
    }));
  });

  const accountSession = (session, profileId) => transaction(flow(function* () {
    requireThat(accountSync, 'account_sync_disabled', 403);
    const profile = yield profileFor(session, profileId);
    const grant = yield issue(session.family_id, profile);
    yield run('INSERT INTO account_sessions VALUES (?)', grant.queue_scope);
    return { ...grant, account: true, collect: collectionEnabled && Boolean(profile.consent) };
  }));

  // Normal Dino rounds counted by quota() that ended without finishing ten questions. Account rounds
  // settle only through the account save, so only its immutable end reason releases them; end events
  // release device rounds, which never settle on the server.
  const releasedDino = flow(function* releasedDino(profile, day, since = '') {
    const counted = new Set((yield all(`SELECT round_id FROM rounds WHERE profile_id = ? AND game = 'dino-ten'
        AND start_shanghai_date = ? AND mode NOT IN ('teaching', 'observation') AND started_at_utc >= ?
      UNION SELECT p.round_id FROM play_rounds p WHERE p.profile_id = ? AND p.game = 'dino-ten' AND p.day = ?
        AND COALESCE(p.started_at_utc, '') >= ?
        AND NOT EXISTS (SELECT 1 FROM rounds r WHERE r.profile_id = p.profile_id AND r.round_id = p.round_id)`,
    profile, day, since, profile, day, since)).map(row => row.round_id));
    if (!counted.size) return 0;
    const reasons = new Map();
    const note = (roundId, reason) => {
      if (counted.has(roundId) && reason && reasons.get(roundId) !== 'completed') reasons.set(roundId, reason);
    };
    for (const row of yield all(`SELECT e.round_id, e.end_reason FROM events e JOIN rounds r
        ON r.profile_id = e.profile_id AND r.round_id = e.round_id
      WHERE r.profile_id = ? AND r.game = 'dino-ten' AND r.start_shanghai_date = ? AND e.event_type = 'end'
        AND NOT EXISTS (SELECT 1 FROM play_rounds p WHERE p.profile_id = r.profile_id AND p.round_id = r.round_id)`,
    profile, day)) note(row.round_id, row.end_reason);
    const saved = yield get('SELECT snapshot FROM play_state WHERE profile_id = ?', profile);
    for (const row of saved ? JSON.parse(saved.snapshot).protection.rounds : []) {
      if (row.game === 'dino-ten' && row.mode !== 'observation') note('ui-' + row.round_id.replaceAll(':', '-'), row.end_reason);
    }
    return [...reasons.values()].filter(reason => reason !== 'completed' && reason !== 'legacy').length;
  });

  // The latest parent reset of this game on this Shanghai day. Starts before it no
  // longer count against the day's limits; '' counts every start of the day.
  const resetSince = flow(function* resetSince(profile, game, day) {
    return (yield get('SELECT MAX(reset_at_utc) AS at FROM quota_resets WHERE profile_id = ? AND game = ? AND day = ?',
      profile, game, day))?.at ?? '';
  });

  const usedStarts = flow(function* usedStarts(profile, game, day, since) {
    const counts = (yield get(`SELECT COUNT(*) AS total,
      COUNT(*) FILTER (WHERE mode = 'observation') AS observation,
      COUNT(*) FILTER (WHERE mode <> 'observation') AS play
      FROM rounds WHERE profile_id = ? AND game = ? AND start_shanghai_date = ? AND mode <> 'teaching'
        AND started_at_utc >= ?`, profile, game, day, since));
    // Slots already handed to an away device stay valid after a reset, so they always count.
    const reserved = (yield get(`SELECT COUNT(*) AS count FROM away_slots WHERE profile_id = ? AND game = ? AND day = ?
      AND ticket IS NULL AND epoch = (SELECT epoch FROM profiles WHERE id = ?)`, profile, game, day, profile)).count;
    const extra = (yield get(`SELECT COUNT(*) AS count FROM play_rounds p
      WHERE p.profile_id = ? AND p.game = ? AND p.day = ? AND COALESCE(p.started_at_utc, '') >= ? AND NOT EXISTS
        (SELECT 1 FROM rounds r WHERE r.profile_id = p.profile_id AND r.round_id = p.round_id)`, profile, game, day, since)).count;
    return { counts, reserved, extra };
  });

  const quota = flow(function* quota(profile, game, day) {
    const settings = (yield get('SELECT daily_limit, observation_limit, paused FROM game_limits WHERE profile_id = ? AND game = ?',
      profile, game)) ?? { daily_limit: DAILY_LIMIT, observation_limit: OBSERVATION_LIMIT, paused: 0 };
    const since = yield resetSince(profile, game, day);
    const { counts, reserved, extra } = yield usedStarts(profile, game, day, since);
    const released = game === 'dino-ten' ? (yield releasedDino(profile, day, since)) : 0;
    const total = Math.max(0, settings.daily_limit - counts.total - reserved - extra + released);
    const playUsed = Math.max(0, (counts.total - counts.observation) + reserved + extra - released);
    // After a parent reset, egg may reopen like other games; awards stay once a day in play-state.
    const play = game === 'egg-delivery'
      ? Math.max(0, Math.min(total, 1 - (counts.play + reserved + extra)))
      : game === 'insect-light'
        ? Math.max(0, Math.min(total, INSECT_PLAY_LIMIT - playUsed))
        : game === 'number-detective'
          ? Math.max(0, Math.min(total, DETECTIVE_PLAY_LIMIT - playUsed))
          : total;
    return { ...settings, paused: Boolean(settings.paused), reset_at: since || null, remaining: {
      total,
      observation: Math.min(total, Math.max(0, settings.observation_limit - counts.observation)),
      ...(['egg-delivery', 'insect-light', 'number-detective'].includes(game) ? { play } : {}),
    } };
  });

  const limits = flow(function* limits(profile, day = shanghaiDate(now())) {
    const entries = [];
    for (const game of games) entries.push([game, (yield quota(profile, game, day))]);
    return { shanghai_date: day, server_now_utc: now(), games: Object.fromEntries(entries) };
  });

  const setLimit = flow(function* setLimit(session, profile, game, body) {
    const limit = value => Number.isInteger(value) && value >= 0 && value <= 100;
    shape(body, { daily_limit: limit, observation_limit: limit, paused: value => typeof value === 'boolean' });
    requireThat(games.includes(game) && Object.keys(body).length === 3 && body.observation_limit <= body.daily_limit);
    return yield transaction(flow(function* () {
      yield profileFor(session, profile);
      const reservedDays = (yield all(`SELECT day, COUNT(*) AS held FROM away_slots
        WHERE profile_id = ? AND game = ? AND day >= ? AND ticket IS NULL
          AND epoch = (SELECT epoch FROM profiles WHERE id = ?) GROUP BY day`, profile, game, shanghaiDate(now()), profile));
      for (const { day } of reservedDays) {
        // Same accounting as quota(): released normal Dino starts and starts before a reset are not spent.
        const since = yield resetSince(profile, game, day);
        const { counts, reserved, extra } = yield usedStarts(profile, game, day, since);
        const released = game === 'dino-ten' ? (yield releasedDino(profile, day, since)) : 0;
        requireThat(body.daily_limit >= reserved + counts.total + extra - released, 'away_quota_reserved', 409);
      }
      (yield run(`INSERT INTO game_limits VALUES (?, ?, ?, ?, ?) ON CONFLICT(profile_id, game) DO UPDATE
        SET daily_limit = excluded.daily_limit, observation_limit = excluded.observation_limit, paused = excluded.paused`,
      profile, game, body.daily_limit, body.observation_limit, Number(body.paused)));
      return yield limits(profile);
    }));
  });

  // Restores today's starts of one game to its saved limit. The parent names the
  // Shanghai day it saw, so a request delivered after midnight does not reset the
  // new day, and a repeated request ID returns the first result without resetting again.
  const resetLimit = flow(function* resetLimit(session, profile, game, body) {
    shape(body, { reset_id: id, day: date });
    requireThat(games.includes(game) && Object.keys(body).length === 2 && body.reset_id && body.day);
    return yield transaction(flow(function* () {
      yield profileFor(session, profile);
      const signature = digest(JSON.stringify([game, body.day]));
      const prior = yield get('SELECT * FROM quota_resets WHERE profile_id = ? AND reset_id = ?', profile, body.reset_id);
      if (prior) {
        requireThat(prior.request_hash === signature, 'operation_conflict', 409);
        return { ...(yield limits(profile)), reset: { game, day: prior.day, reset_at: prior.reset_at_utc, duplicate: true } };
      }
      const at = now();
      requireThat(body.day === shanghaiDate(at), 'reset_day_changed', 409);
      yield run('INSERT INTO quota_resets VALUES (?, ?, ?, ?, ?, ?)', profile, body.reset_id, signature, game, body.day, at);
      return { ...(yield limits(profile)), reset: { game, day: body.day, reset_at: at, duplicate: false } };
    }));
  });

  // The browser supplies a random bearer secret so repeating the same authenticated
  // binding after a lost receipt returns the same grant without storing plaintext.
  const bindDevice = flow(function* bindDevice(session, profileId, body) {
    const secret = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
    shape(body, { device_secret: secret });
    requireThat(secret(body.device_secret));
    return yield transaction(flow(function* () {
      const profile = yield profileFor(session, profileId);
      requireThat(collectionEnabled, 'collection_disabled', 403);
      requireThat(profile.consent, 'consent_required', 403);
      const token = body.device_secret;
      const queue_scope = digest(token);
      requireThat(!(yield get('SELECT 1 FROM revoked_devices WHERE token_hash = ?', queue_scope)), 'device_revoked', 409);
      const previous = yield get('SELECT * FROM sessions WHERE token_hash = ?', queue_scope);
      requireThat(!previous || (previous.profile_id === profileId && previous.epoch === profile.epoch &&
        previous.expires_at > now() && (yield isPaired(previous))), 'binding_conflict', 409);
      const expires_at = previous?.expires_at ?? iso(clock() + 90 * dayMs);
      if (!previous) {
        yield run('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)', queue_scope, session.family_id, profileId, profile.epoch, expires_at);
        yield run('INSERT INTO paired_devices VALUES (?)', queue_scope);
      }
      return { token, queue_scope, profile: profileId, epoch: profile.epoch, expires_at, paired: true };
    }));
  });

  const pairedDevices = flow(function* pairedDevices(session, profileId) {
    yield profileFor(session, profileId);
    return (yield all(`SELECT s.token_hash AS scope, s.expires_at FROM sessions s JOIN paired_devices USING (token_hash)
      JOIN profiles p ON s.profile_id = p.id AND s.epoch = p.epoch
      WHERE s.profile_id = ? AND s.expires_at > ? ORDER BY s.expires_at`, profileId, now()));
  });

  const revokeDevice = flow(function* revokeDevice(session, profileId, scope) {
    return yield transaction(flow(function* () {
      yield profileFor(session, profileId);
      const row = (yield get(`SELECT s.expires_at FROM sessions s JOIN paired_devices USING (token_hash)
        WHERE s.profile_id = ? AND s.token_hash = ?`, profileId, scope));
      if (row) {
        yield run('INSERT INTO revoked_devices VALUES (?, ?, ?)', scope, profileId, row.expires_at);
        yield run('DELETE FROM sessions WHERE token_hash = ?', scope);
      }
      return { revoked: true };
    }));
  });

  const isPaired = flow(function* isPaired(session) {
    return Boolean((yield get('SELECT 1 FROM paired_devices WHERE token_hash = ?', session.token_hash)));
  });

  const awaySlots = flow(function* awaySlots(session) {
    return yield transaction(flow(function* () {
      yield checkGameConsent(session);
      requireThat((yield isPaired(session)), 'device_not_paired', 403);
      const issued = now();
      const day = shanghaiDate(issued);
      for (let offset = 0; offset < 7; offset++) {
        const future = iso(Date.parse(issued) + offset * dayMs);
        if (future >= session.expires_at) break;
        const slotDay = shanghaiDate(future);
        for (const game of games) {
          const state = yield quota(session.profile_id, game, slotDay);
          if (!state.paused && (state.remaining.play ?? state.remaining.total) > 0) {
            (yield run('INSERT INTO away_slots VALUES (?, ?, ?, ?, ?, ?, ?, NULL) ON CONFLICT DO NOTHING',
              randomUUID(), session.token_hash, session.profile_id, session.epoch, game, slotDay, issued));
          }
        }
      }
      return (yield all(`SELECT slot_id, game, day, issued_at FROM away_slots
        WHERE token_hash = ? AND day >= ? AND ticket IS NULL ORDER BY day, game`, session.token_hash, day));
    }));
  });

  const redeemAway = flow(function* redeemAway(session, body) {
    shape(body, { slot_id: id, round_id: id, started_at: isUtc, duration_ms: v => int(v) && v > 0 && v <= 86400000 });
    requireThat(body.slot_id && body.round_id?.startsWith('ui-') && body.started_at);
    return yield transaction(flow(function* () {
      yield checkGameConsent(session);
      const slot = (yield get('SELECT * FROM away_slots WHERE token_hash = ? AND slot_id = ? AND epoch = ?',
        session.token_hash, body.slot_id, session.epoch));
      requireThat(slot, 'away_slot_unknown', 409);
      const redeemedAt = clock();
      const startedAt = Date.parse(body.started_at);
      requireThat(shanghaiDate(body.started_at) === slot.day && body.started_at >= slot.issued_at &&
        slot.day <= shanghaiDate(iso(redeemedAt)) && startedAt <= redeemedAt + 60_000, 'away_start_outside_window', 409);
      requireThat(startedAt >= redeemedAt - 7 * dayMs, 'away_window_expired', 409);
      const ticket = JSON.stringify([body.round_id, body.started_at, body.duration_ms ?? null]);
      if (slot.ticket) {
        requireThat(slot.ticket === ticket, 'away_slot_spent', 409);
        return { round_id: body.round_id };
      }
      const profile = session.profile_id;
      requireThat(!(yield get('SELECT 1 FROM rounds WHERE profile_id = ? AND round_id = ?', profile, body.round_id)),
        'round_conflict', 409);
      if (slot.game === 'egg-delivery') {
        const since = yield resetSince(profile, 'egg-delivery', slot.day);
        requireThat(!(yield get(`SELECT 1 FROM rounds WHERE profile_id = ? AND game = 'egg-delivery'
          AND start_shanghai_date = ? AND mode NOT IN ('teaching', 'observation') AND started_at_utc >= ?`,
          profile, slot.day, since)), 'daily_limit', 409);
      }
      (yield run('INSERT INTO rounds VALUES (?, ?, ?, ?, ?, ?, ?, ?)', profile, body.round_id, slot.game, 'play',
        body.started_at, slot.day, slot.game === 'insect-light'
          ? iso(shanghaiDayEnd(startedAt))
          : body.duration_ms ? iso(Date.parse(body.started_at) + body.duration_ms) : null, session.epoch));
      yield allowRound(session, body.round_id);
      yield run('UPDATE away_slots SET ticket = ? WHERE slot_id = ?', ticket, slot.slot_id);
      return { round_id: body.round_id };
    }));
  });

  const exposures = flow(function* exposures(profile, game, difficulty) {
    return (yield all(`SELECT item_id, started_shanghai_date, condition, plan FROM observation_assignments
      WHERE profile_id = ? AND game = ? AND difficulty = ? ORDER BY started_shanghai_date, ${assignmentOrder}`, profile, game, difficulty));
  });

  const observationPlan = flow(function* observationPlan(round, difficulty) {
    const { profile_id: profile, game, start_shanghai_date: day } = round;
    if (!['egg-delivery', 'sudoku', 'insect-light'].includes(game)) return null;
    if (game === 'egg-delivery') {
      requireThat(difficulty === EGG_OBSERVATION_DIFFICULTY);
      const seen = (yield exposures(profile, game, difficulty)).map(row => {
        try { return { item_id: row.item_id, ...JSON.parse(row.plan) }; }
        catch { return { item_id: row.item_id }; }
      });
      return planEggObservation({ seen, date: day });
    }
    if (game === 'insect-light') {
      requireThat(['fixed', 'normal', 'low'].includes(difficulty));
      const seen = yield all(`SELECT item_id, started_shanghai_date, condition FROM observation_assignments
        WHERE profile_id = ? AND game = ? ORDER BY started_shanghai_date, ${assignmentOrder}`, profile, game);
      const picked = nextInsectObservationSequence(seen);
      if (!picked) return null;
      const rules = insectLevelRules(1, 'observation');
      return {
        mode: 'observation',
        difficulty,
        bank_version: INSECT_BANK_VERSION,
        condition: 'go-nogo-observation',
        level: 1,
        passed: 0,
        window_ms: rules.window_ms,
        gap_ms: rules.gap_ms,
        sequence: { ...picked, goals: insectSignatureToGoals(picked.signature) },
        item_id: picked.id,
        presentation_order: 1,
      };
    }
    const seen = yield exposures(profile, game, difficulty);
    requireThat(Object.hasOwn(LEVELS, difficulty));
    const exposed = new Set(seen.map(row => row.item_id));
    for (let serial = 0; serial < 128; serial++) {
      const puzzle = puzzleFor(difficulty, serial);
      if (exposed.has(puzzle.id)) continue;
      return { item_id: puzzle.id, serial, mode: 'observation', difficulty, condition: 'frozen-board',
        bank_version: 'sudoku-observation-v1', presentation_order: 1 };
    }
    return null;
  });

  const roundState = flow(function* roundState(round, resumed, plan) {
    const day = shanghaiDate(now());
    const { epoch, ...fields } = round;
    const stream = (yield get(`SELECT COALESCE(MAX(seq), 0) AS last_seq,
      CAST(COUNT(*) FILTER (WHERE event_type = 'end') > 0 AS INTEGER) AS ended FROM events WHERE profile_id = ? AND round_id = ?`,
      round.profile_id, round.round_id));
    return { ...fields, ...stream, mode: canonicalMode(round.mode), resumed, ...(yield quota(round.profile_id, round.game, day)),
      shanghai_date: day, server_now_utc: now(), ...(plan ? { plan } : {}) };
  });

  const allowRound = flow(function* allowRound(session, roundId) {
    yield run('INSERT INTO session_rounds VALUES (?, ?, ?) ON CONFLICT DO NOTHING', session.token_hash, session.profile_id, roundId);
  });

  const claimSignature = flow(function* claimSignature(profile, roundId, signature) {
    const result = yield run('INSERT INTO dino_observation_seen VALUES (?, ?, ?) ON CONFLICT DO NOTHING', profile, signature, roundId);
    requireThat(result.changes || (yield get('SELECT round_id FROM dino_observation_seen WHERE profile_id = ? AND signature = ?',
      profile, signature))?.round_id === roundId, 'observation_seen', 409);
  });

  const claimDino = flow(function* claimDino(session, roundId, body) {
    shape(body, { signature: dinoSignature });
    requireThat(body.signature);
    return yield transaction(flow(function* () {
      yield checkGameConsent(session);
      const row = (yield get(`SELECT r.* FROM rounds r JOIN session_rounds s USING (profile_id, round_id)
        WHERE s.token_hash = ? AND r.round_id = ? AND r.epoch = ? AND game = 'dino-ten' AND mode = 'observation'`,
      session.token_hash, roundId, session.epoch));
      requireThat(row, 'round_not_found', 404);
      requireThat(!(yield quota(session.profile_id, row.game, shanghaiDate(now()))).paused, 'game_paused', 409);
      requireThat(!row.deadline_utc || row.deadline_utc >= now(), 'round_expired', 409);
      yield claimSignature(session.profile_id, roundId, body.signature);
      return { assigned: true };
    }));
  });

  const dinoSeen = flow(function* dinoSeen(session) {
    yield checkGameConsent(session);
    return (yield all('SELECT signature FROM dino_observation_seen WHERE profile_id = ? ORDER BY signature',
      session.profile_id)).map(row => row.signature);
  });

  const attach = flow(function* attach(session, roundId) {
    return yield transaction(flow(function* () {
      if (!session.account) yield checkGameConsent(session);
      const round = (yield get('SELECT * FROM rounds WHERE profile_id = ? AND round_id = ? AND epoch = ?',
        session.profile_id, roundId, session.epoch));
      if (session.account && (!round || roundExpired(round, clock()))) {
        const saved = yield get('SELECT * FROM play_rounds WHERE profile_id = ? AND round_id = ?', session.profile_id, roundId);
        requireThat(saved, 'round_not_found', 404);
        return { round_id: roundId, game: saved.game, mode: 'play', start_shanghai_date: saved.day,
          started_at_utc: saved.started_at_utc, deadline_utc: saved.deadline_utc,
          server_now_utc: now(), resumed: true, collect: false };
      }
      requireThat(round, 'round_not_found', 404);
      const assignment = (yield get('SELECT plan FROM observation_assignments WHERE profile_id = ? AND round_id = ?',
        session.profile_id, roundId));
      yield allowRound(session, roundId);
      return { ...(yield roundState(round, true, assignment && JSON.parse(assignment.plan))),
        ...(session.account ? { collect: session.collect } : {}) };
    }));
  });

  const start = flow(function* start(session, body, acceptedAt, { preview = false } = {}) {
    shape(body, { round_id: id, game: v => games.includes(v), mode: v => modes.includes(v),
      duration_ms: v => int(v) && v > 0, difficulty: id, signature: dinoSignature });
    requireThat(body.round_id && body.game && body.mode && body.mode !== 'teaching');
    const mode = canonicalMode(body.mode);
    const effectiveDifficulty = body.game === 'egg-delivery' && mode === 'observation'
      ? (body.difficulty ?? EGG_OBSERVATION_DIFFICULTY)
      : body.difficulty;
    requireThat(!body.signature || (body.game === 'dino-ten' && mode === 'observation'));
    return yield transaction(flow(function* () {
      const startedAt = acceptedAt ?? now();
      if (!session.account || mode === 'observation') yield checkGameConsent(session);
      const profile = session.profile_id;
      const currentQuota = yield quota(profile, body.game, shanghaiDate(startedAt));
      requireThat(!currentQuota.paused, 'game_paused', 409);
      const existing = yield get('SELECT * FROM rounds WHERE profile_id = ? AND round_id = ?', profile, body.round_id);
      if (existing) {
        requireThat(existing.epoch === session.epoch, 'round_revoked', 403);
        const duration = existing.deadline_utc ? Date.parse(existing.deadline_utc) - Date.parse(existing.started_at_utc) : null;
        const dayDeadline = existing.game === 'insect-light' && mode === 'play';
        requireThat(existing.game === body.game && canonicalMode(existing.mode) === mode &&
          (dayDeadline || duration === (body.duration_ms ?? null)), 'round_conflict', 409);
        if (!preview) yield allowRound(session, body.round_id);
        const saved = yield get('SELECT difficulty, plan FROM observation_assignments WHERE profile_id = ? AND round_id = ?', profile, body.round_id);
        requireThat(!saved || effectiveDifficulty === saved.difficulty, 'round_conflict', 409);
        return { ...(yield roundState(existing, true, saved && JSON.parse(saved.plan))),
          ...(session.account ? { collect: session.collect } : {}) };
      }
      if (session.account) requireThat(!(yield get('SELECT 1 FROM play_rounds WHERE profile_id = ? AND round_id = ?',
        profile, body.round_id)), 'round_conflict', 409);
      const round = {
        profile_id: profile, round_id: body.round_id, game: body.game, mode,
        started_at_utc: startedAt, start_shanghai_date: shanghaiDate(startedAt),
        deadline_utc: body.game === 'insect-light' && mode === 'play'
          ? iso(shanghaiDayEnd(Date.parse(startedAt)))
          : body.duration_ms ? iso(Date.parse(startedAt) + body.duration_ms) : null,
        epoch: session.epoch,
      };
      const { remaining } = currentQuota;
      requireThat(remaining.total > 0 &&
        (mode !== 'observation' || remaining.observation > 0) &&
        (mode !== 'play' || (remaining.play ?? remaining.total) > 0), 'daily_limit', 409);
      if (preview) return { ...round, ...currentQuota, shanghai_date: round.start_shanghai_date,
        resumed: false, provisional: true, collect: session.collect,
        ...(session.collect && { first_event_id: sudokuOpeningId(profile, round.round_id, 2) }) };
      const assigned = mode === 'observation' && ['egg-delivery', 'sudoku', 'insect-light'].includes(body.game);
      const plan = assigned ? (yield observationPlan(round, effectiveDifficulty)) : null;
      requireThat(!assigned || plan, 'observation_unavailable', 409);
      yield run('INSERT INTO rounds VALUES (?, ?, ?, ?, ?, ?, ?, ?)', ...Object.values(round));
      if (session.account && mode === 'play') {
        yield run('INSERT INTO play_rounds VALUES (?, ?, ?, ?, ?, ?, 0)', profile, round.round_id, round.game,
          round.start_shanghai_date, round.started_at_utc, round.deadline_utc);
      }
      if (body.game === 'dino-ten' && mode === 'observation') {
        requireThat(body.signature, 'missing_observation_signature');
        yield claimSignature(profile, round.round_id, body.signature);
      }
      if (plan) {
        yield run(assignmentInsert, profile, body.game, effectiveDifficulty, round.round_id,
          plan.item_id ?? plan.route.id, round.start_shanghai_date, plan.condition, JSON.stringify(plan));
      }
      yield allowRound(session, body.round_id);
      return { ...(yield roundState(round, false, plan)), ...(session.account ? { collect: session.collect } : {}) };
    }));
  });

  const insertEvent = flow(function* insertEvent(row) {
    (yield run(`INSERT INTO events (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`,
      ...Object.values(row)));
  });

  const submit = flow(function* submit(session, body) {
    requireThat(Array.isArray(body) && body.length > 0 && body.length <= 50);
    const received = now();
    return yield transaction(flow(function* () {
      yield checkGameConsent(session);
      const receipts = [];
      for (const event of body) receipts.push((yield submitEvent(session, event, received)));
      return receipts;
    }));
  });

  const submitEvent = flow(function* submitEvent(session, event, received) {
    requireThat(id(event?.round_id));
    const round = (yield get(`SELECT r.* FROM rounds r JOIN session_rounds s USING (profile_id, round_id)
      WHERE s.token_hash = ? AND r.round_id = ? AND r.epoch = ?`, session.token_hash, event.round_id, session.epoch));
    requireThat(round && !roundExpired(round, Date.parse(received)), 'round_not_found', 404);
    const accepted = session.account && (yield get('SELECT seq FROM events WHERE profile_id = ? AND event_id = ?',
      session.profile_id, event.event_id ?? ''));
    // Each device retains its own event IDs and ordering. The account stream
    // assigns the shared sequence once, under the same lock as the insert.
    const seq = session.account ? (accepted?.seq ?? (yield get(`SELECT COALESCE(MAX(seq), 0) + 1 AS seq
      FROM events WHERE profile_id = ? AND round_id = ?`, session.profile_id, event.round_id)).seq) : event.seq;
    if (session.account) requireThat(int(event.seq) && event.seq > 0);
    const row = eventRow({ ...event, seq }, round, received);
    if (round.game === 'dino-ten' && round.mode === 'observation' && row.event_type === 'present') {
      const signature = JSON.parse(row.details)?.signature?.join('+');
      requireThat(dinoSignature(signature) && (yield get(`SELECT 1 FROM dino_observation_seen
        WHERE profile_id = ? AND round_id = ? AND signature = ?`, round.profile_id, round.round_id, signature)),
      'observation_context_conflict', 409);
    }
    const assignment = (yield get('SELECT item_id, plan FROM observation_assignments WHERE profile_id = ? AND round_id = ?',
      round.profile_id, round.round_id));
    if (assignment) {
      const plan = JSON.parse(assignment.plan);
      if (round.game === 'insect-light') {
        requireThat(row.item_id === assignment.item_id && row.difficulty === plan.difficulty &&
          row.bank_version === plan.bank_version && row.condition === plan.condition &&
          row.frozen_ref === (plan.pair_id ?? assignment.item_id) &&
          (row.event_type === 'end' || (Number.isInteger(row.presentation_order) && row.presentation_order >= 1)),
        'observation_context_conflict', 409);
      } else {
        const trialRoute = Array.isArray(plan.routes) && row.presentation_order >= 1 && row.presentation_order <= plan.routes.length
          ? plan.routes[row.presentation_order - 1] : null;
        const expectedItem = row.item_id === assignment.item_id && row.presentation_order === plan.presentation_order
          ? assignment.item_id : trialRoute?.id;
        requireThat(expectedItem && row.item_id === expectedItem && row.difficulty === plan.difficulty &&
          row.bank_version === plan.bank_version && row.condition === plan.condition &&
          row.frozen_ref === (plan.pair_id ?? assignment.item_id), 'observation_context_conflict', 409);
      }
    }
    const previous = yield get('SELECT * FROM events WHERE profile_id = ? AND event_id = ?', row.profile_id, row.event_id);
    if (assignment && round.game === 'insect-light' && ['present', 'answer'].includes(row.event_type) && !previous) {
      const frozen = JSON.parse(assignment.plan);
      const goals = frozen.sequence?.goals ?? [];
      const earlier = (yield all(`SELECT event_type, details FROM events WHERE profile_id = ? AND round_id = ?
        AND event_type IN ('present', 'answer')`, round.profile_id, round.round_id))
        .map(prior => ({ type: prior.event_type, details: JSON.parse(prior.details ?? '{}') }));
      const effective = earlier.filter(prior => prior.type === 'answer' && prior.details?.opportunity === true).length;
      const expected = goals[effective] === 'stop' ? 'no_go' : goals[effective] === 'go' ? 'go' : null;
      const trial = event.details?.trial;
      const answeredTrials = new Set(earlier.filter(prior => prior.type === 'answer').map(prior => prior.details?.trial));
      const presentedTrials = earlier.filter(prior => prior.type === 'present').map(prior => prior.details?.trial);
      requireThat(expected && event.details?.target === expected && Number.isInteger(trial) &&
        event.details?.window_ms === frozen.window_ms && event.details?.presentation_ms === frozen.window_ms &&
        (row.event_type === 'present'
          ? !presentedTrials.includes(trial) && presentedTrials.every(prior => answeredTrials.has(prior))
          : earlier.some(prior => prior.type === 'present' && prior.details?.trial === trial &&
            prior.details?.target === expected) && !answeredTrials.has(trial)),
      'observation_context_conflict', 409);
    }
    if (previous) {
      row.received_at_utc = previous.received_at_utc;
      if (row.time_source === 'missing') row.shanghai_date = previous.shanghai_date;
      requireThat(Object.keys(row).every(key => row[key] === previous[key]), 'event_conflict', 409);
    } else {
      const occupied = (yield get('SELECT 1 FROM events WHERE profile_id = ? AND round_id = ? AND seq = ?',
        row.profile_id, row.round_id, row.seq));
      requireThat(!occupied, 'sequence_conflict', 409);
      // A timeout can be recorded after the deadline. Preserve the actual
      // interruption timestamp while keeping ordinary responses time-gated.
      const interruption = row.event_type === 'answer' && row.outcome === 'interrupted' && (
        (round.game === 'number-detective' && row.response === null) ||
        (round.game === 'egg-delivery' && row.response === null) ||
        (round.game === 'insect-light' && event.details?.opportunity === false)
      );
      if (round.deadline_utc && !interruption && !['end', 'pause', 'resume'].includes(row.event_type)) {
        const actionTime = row.time_source === 'client' ? row.occurred_at_utc : received;
        requireThat(actionTime <= round.deadline_utc, 'round_expired', 409);
      }
      yield insertEvent(row);
    }
    return { event_id: row.event_id, round_id: row.round_id, seq: event.seq, duplicate: Boolean(previous) };
  });

  const query = flow(function* query(session, profileId, params) {
    yield profileFor(session, profileId);
    const values = Object.fromEntries(params);
    requireThat(params.size === Object.keys(values).length);
    const filters = { game: v => games.includes(v), mode: v => modes.includes(v), phase: v => ['preview', 'formal', 'lesson', 'practice', 'settlement'].includes(v), difficulty: id,
      category: v => categories.includes(v), bank_version: id, condition: id, schema_version: v => ['1', '2'].includes(v) };
    shape(values, { ...filters, from: date, to: date, limit: v => /^\d{1,3}$/.test(v), offset: v => /^\d{1,8}$/.test(v) });
    const { from, to, limit = '100', offset = '0' } = values;
    const span = Date.parse(to) - Date.parse(from);
    requireThat(span >= 0 && span < 31 * dayMs && +limit >= 1 && +limit <= 200, 'invalid_range_or_page');
    const conditions = ['e.profile_id = ?', 'e.shanghai_date BETWEEN ? AND ?'];
    const binds = [profileId, from, to];
    for (const key of Object.keys(filters)) {
      if (values[key] === undefined) continue;
      if (key === 'mode' && canonicalMode(values.mode) === 'play') {
        conditions.push("e.mode IN ('play', 'practice')");
        continue;
      }
      conditions.push('e.' + key + ' = ?');
      binds.push(key === 'schema_version' ? Number(values[key]) : values[key]);
    }
    const where = conditions.join(' AND ');
    const rows = (yield all(`SELECT e.*, r.start_shanghai_date,
      e.seq - COALESCE((SELECT MAX(p.seq) FROM events p
        WHERE p.profile_id = e.profile_id AND p.round_id = e.round_id AND p.seq < e.seq), 0) - 1 AS gap_before
      FROM events e JOIN rounds r USING (profile_id, round_id)
      WHERE ${where}
      ORDER BY COALESCE(e.occurred_at_utc, e.received_at_utc), e.round_id, e.seq
      LIMIT ? OFFSET ?`, ...binds, +limit + 1, +offset));
    const groups = (yield all(`SELECT game, mode, category, bank_version, condition, difficulty, schema_version, COUNT(*) AS events,
        COUNT(*) FILTER (WHERE occurred_at_utc IS NULL) AS missing_time,
        COUNT(*) FILTER (WHERE outcome = 'missing') AS missing_outcome,
        COUNT(*) FILTER (WHERE outcome = 'interrupted') AS interrupted,
        COUNT(*) FILTER (WHERE outcome = 'not_presented') AS not_presented,
        COUNT(*) FILTER (WHERE outcome = 'unanswered') AS unanswered,
        COUNT(*) FILTER (WHERE opportunity = 1 AND target = 'go') AS go_opportunities,
        COUNT(*) FILTER (WHERE opportunity = 1 AND target = 'go' AND clicked = 0) AS misses,
        COUNT(*) FILTER (WHERE opportunity = 1 AND target = 'no_go') AS no_go_opportunities,
        COUNT(*) FILTER (WHERE opportunity = 1 AND target = 'no_go' AND clicked = 1) AS false_alarms
      FROM (SELECT e.game, CASE WHEN e.mode = 'practice' THEN 'play' ELSE e.mode END AS mode,
        e.category, e.bank_version, e.condition, e.difficulty, e.schema_version, e.occurred_at_utc, e.outcome,
        ${jsonFlag('details', 'opportunity')} AS opportunity,
        ${jsonField('details', 'target')} AS target, ${jsonFlag('details', 'clicked')} AS clicked
        FROM events e WHERE ${where}) AS grouped_events
      GROUP BY game, mode, category, bank_version, condition, difficulty, schema_version
      ORDER BY game, mode, category, bank_version, condition, difficulty, schema_version`, ...binds));
    const events = rows.slice(0, +limit).map(row => {
      row.mode = canonicalMode(row.mode);
      for (const key of jsonColumns) row[key] = JSON.parse(row[key]);
      return row;
    });
    const assignmentFilters = ['a.profile_id = ?', 'a.started_shanghai_date BETWEEN ? AND ?'];
    const assignmentBinds = [profileId, from, to];
    for (const key of ['game', 'difficulty', 'condition', 'bank_version']) {
      if (values[key] === undefined) continue;
      assignmentFilters.push(key === 'bank_version' ? `${jsonField('a.plan', 'bank_version')} = ?` : 'a.' + key + ' = ?');
      assignmentBinds.push(values[key]);
    }
    const assignments = (values.mode && values.mode !== 'observation') ||
      (values.category && values.category !== 'observation') || (values.phase && values.phase !== 'formal') ? [] :
      (yield all(`SELECT a.game, a.difficulty, a.round_id, a.item_id, a.started_shanghai_date, a.condition,
        ${jsonField('a.plan', 'bank_version')} AS bank_version,
        ${jsonField('a.plan', 'pair_id')} AS pair_id,
        CAST(${jsonField('a.plan', 'presentation_order')} AS INTEGER) AS presentation_order,
        CASE WHEN r.round_id IS NULL THEN 'history_expired'
          WHEN COUNT(*) FILTER (WHERE e.event_type = 'end' AND e.end_reason = 'completed') > 0 THEN 'completed'
          WHEN COUNT(*) FILTER (WHERE e.event_type = 'end') > 0 THEN 'interrupted'
          WHEN COUNT(*) FILTER (WHERE e.event_type = 'present') = 0 THEN 'missing_presentation'
          ELSE 'missing_terminal' END AS evidence_state
        FROM observation_assignments a LEFT JOIN rounds r USING (profile_id, round_id)
        LEFT JOIN events e USING (profile_id, round_id) WHERE ${assignmentFilters.join(' AND ')}
        GROUP BY a.profile_id, a.round_id, r.round_id, a.${assignmentOrder}
        ORDER BY a.started_shanghai_date, a.game, a.difficulty, a.${assignmentOrder}`,
      ...assignmentBinds));
    // Ordinary account rounds exist even with detailed collection disabled.
    // Version/condition apply to the detailed dictionary, never to unknown values.
    const rounds = publicParent && (!values.mode || canonicalMode(values.mode) === 'play') &&
      Object.keys(filters).every(key => ['game', 'mode'].includes(key) || values[key] === undefined)
      ? yield all(`SELECT round_id, game, day AS start_shanghai_date, started_at_utc, imported
        FROM play_rounds WHERE profile_id = ? AND day BETWEEN ? AND ?
        ${values.game ? 'AND game = ?' : ''}
        ORDER BY day, started_at_utc NULLS LAST, round_id LIMIT ? OFFSET ?`,
      profileId, from, to, ...(values.game ? [values.game] : []), +limit + 1, +offset) : [];
    return { events, groups, assignments, ...(publicParent && { play_rounds: rounds.slice(0, +limit) }),
      next_offset: Math.max(rows.length, rounds.length) > +limit ? +offset + +limit : null };
  });

  const queueScopes = flow(function* queueScopes(profile) {
    return (yield all('SELECT token_hash FROM sessions WHERE profile_id = ?', profile)).map(row => row.token_hash);
  });

  const parentLimits = flow(function* parentLimits(session, profile) {
    yield profileFor(session, profile);
    return yield limits(profile);
  });
  const deleteProfile = (session, profileId) => transaction(flow(function* () {
    yield profileFor(session, profileId);
    const queue_scopes = yield queueScopes(profileId);
    yield run('DELETE FROM profiles WHERE id = ?', profileId);
    return { deleted: true, queue_scopes };
  }));

  // The public reservation is read-only. The first persisted board change,
  // quota claim, operation receipt and optional dictionary records share a transaction.
  const commitSudoku = flow(function* (session, round, prior, snapshot) {
    const { level, round_id: localId } = round;
    requireThat(Object.hasOwn(LEVELS, level) && !round.imported_play, 'unreserved_play_round', 409);
    const findBoard = save => [save.rounds[level], ...(save.queuedRounds[level] ?? [])]
      .find(board => board?.id === localId);
    const board = findBoard(snapshot);
    const puzzle = board && puzzleForRound(level, board);
    requireThat(puzzle, 'unreserved_play_round', 409);
    const before = findBoard(prior);
    const changed = index => !puzzle.clues[index] && (board.values[index] !== (before?.values[index] ?? 0) ||
      board.marks[index] !== (before?.marks[index] ?? 0));
    const firstEdit = board.undo.findIndex(entry => changed(entry.index));
    const cell = board.undo[firstEdit]?.index ?? board.values.findIndex((_, index) => changed(index));
    requireThat(cell >= 0, 'sudoku_move_required', 409);
    const roundId = 'ui-' + localId.replaceAll(':', '-');
    const result = yield start(session, { game: 'sudoku', round_id: roundId, mode: 'play' });
    if (session.collect && !result.resumed) {
      const laterEdit = firstEdit < 0 ? undefined : board.undo.slice(firstEdit + 1).find(entry => entry.index === cell);
      const value = laterEdit?.value ?? board.values[cell];
      const marks = laterEdit?.marks ?? board.marks[cell];
      const priorMarks = board.undo[firstEdit]?.marks ?? before?.marks[cell] ?? 0;
      const toggled = marks ^ priorMarks;
      const candidate = !value && toggled && !(toggled & (toggled - 1)) ? 32 - Math.clz32(toggled) : null;
      const type = value ? 'edit' : candidate ? (marks & toggled ? 'note_add' : 'note_remove') : 'erase';
      const common = { round_id: roundId, phase: 'practice', category: 'play', bank_version: 'sudoku-catalog',
        schema_version: 1, occurred_at_utc: result.started_at_utc, hint: { status: 'not_applicable' } };
      yield submit(session, [{ event_type: 'start' },
        { event_type: 'present', item_id: localId.replaceAll(':', '-'), presentation_order: 1 },
        { event_type: type, item_id: localId.replaceAll(':', '-'), presentation_order: 1, details: { cell, digit: candidate ?? value } },
      ].map((event, index) => ({ ...common, ...event, seq: index + 1,
        event_id: sudokuOpeningId(session.profile_id, roundId, index) })));
    }
    return yield get('SELECT * FROM play_rounds WHERE profile_id = ? AND round_id = ?', session.profile_id, roundId);
  });

  const play = playState({ get, run, clock, limits, profileFor, setLimit, commitSudoku: atomicSudoku ? commitSudoku : null });
  const accountOnly = session => requireThat(accountSync && session.account, 'account_session_required', 403);
  const accountRead = flow(function* (session) {
    accountOnly(session);
    return { ...(yield play.read(session.profile_id)), server_now_utc: now(), collect: session.collect };
  });
  const accountWrite = (session, body) => transaction(() => {
    accountOnly(session);
    return play.write(session.profile_id, body, session);
  });
  const parentPlay = operation => (session, profile, body) => transaction(flow(function* () {
    requireThat(accountSync, 'account_sync_disabled', 403);
    yield profileFor(session, profile);
    return yield operation(session, profile, body);
  }));

  return sqlSession.access(flow(function* initialize() {
    if (production && initializeParent) {
      const existing = yield get('SELECT 1 FROM families LIMIT 1');
      const first = initializeParent(Boolean(existing));
      if (first) yield createFamily(first.username, first.password);
    }
    if (production && collectionEnabled && manageRetentionPolicy) {
      yield transaction(flow(function* () {
        yield pruneRounds(Math.min((yield approvedDays()) ?? retentionDays, retentionDays));
        yield run(`INSERT INTO retention_policy VALUES (1, ?)
          ON CONFLICT(singleton) DO UPDATE SET approved_days = excluded.approved_days`, retentionDays);
      }));
    }
    if (production && manageRetentionPolicy) retentionDays = yield approvedDays();
    const scope = operation => (...args) => sqlSession.access(() => operation(...args));
    return {
      db: sqlSession.db, sql: sqlSession, access: sqlSession.access, close: sqlSession.close, transaction,
      policy: { production, retentionDays, collectionEnabled, ...(accountSync ? { accountSync } : {}), ...(publicParent && { publicParent }) },
      setLimit: scope(setLimit), resetLimit: scope(resetLimit), bindDevice: scope(bindDevice), pairedDevices: scope(pairedDevices),
      revokeDevice: scope(revokeDevice), awaySlots: scope(awaySlots), redeemAway: scope(redeemAway),
      gameLimits: scope(session => limits(session.profile_id)), parentLimits: scope(parentLimits),
      prune, createFamily: scope(createFamily), insertEvent: scope(insertEvent), login: scope(login), auth: scope(auth),
      consent: scope(consent), gameSession: scope(gameSession),
      start: scope((session, body) => start(session, body, undefined, {
        preview: atomicSudoku && body?.game === 'sudoku' && canonicalMode(body?.mode) === 'play',
      })), attach: scope(attach),
      claimDino: scope(claimDino), dinoSeen: scope(dinoSeen), submit: scope(submit), query: scope(query),
      profiles: scope(session => all('SELECT id, consent FROM profiles WHERE family_id = ? ORDER BY id', session.family_id)),
      deleteProfile: scope(deleteProfile),
      accountSession, accountRead, accountWrite,
      parentPlay: parentPlay((_, profile) => play.read(profile)),
      importPlay: parentPlay(play.importSave),
      playSettings: parentPlay(play.settings),
      playCredit: parentPlay(play.credit),
    };
  }));
}
