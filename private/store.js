import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { categories, dayMs, eventRow, games, id, int, isUtc, modes, requireThat, shape, shanghaiDate } from './events.js';

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const digest = token => createHash('sha256').update(token).digest('hex');
const passwordHash = (password, salt) => scryptSync(password, salt, 64);
const dummySalt = randomBytes(16).toString('hex');
const dummyHash = passwordHash('', dummySalt);
const iso = ms => new Date(ms).toISOString();
const date = value => typeof value === 'string' && isUtc(value + 'T00:00:00.000Z');
const jsonColumns = ['response', 'hint', 'feedback', 'details'];

export function openStore(filename, clock = Date.now) {
  const db = new DatabaseSync(filename);
  db.exec(schema);
  const get = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const now = () => iso(clock());

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function prune() {
    transaction(() => {
      run('DELETE FROM sessions WHERE expires_at <= ?', now());
      run('DELETE FROM rounds WHERE started_at_utc < ?', iso(clock() - 14 * dayMs));
    });
  }

  function createFamily(username, password) {
    const salt = randomBytes(16).toString('hex');
    const family = randomUUID();
    const profile = randomUUID();
    run('INSERT INTO families VALUES (?, ?, ?, ?)', family, username, salt, passwordHash(password, salt).toString('hex'));
    run('INSERT INTO profiles (id, family_id) VALUES (?, ?)', profile, family);
    return { family, profile };
  }

  function issue(family, profile = null) {
    const token = randomBytes(32).toString('hex');
    const expires_at = iso(clock() + (profile ? dayMs : 8 * 3600000));
    run('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)', digest(token), family, profile?.id ?? null,
      profile?.epoch ?? null, expires_at);
    return { token, expires_at, ...(profile ? { queue_scope: digest(token) } : {}) };
  }

  function login(body) {
    shape(body, { username: id, password: v => typeof v === 'string' && v.length <= 128 });
    requireThat(body.username && body.password);
    const row = get('SELECT * FROM families WHERE username = ?', body.username);
    const actual = passwordHash(body.password, row?.salt ?? dummySalt);
    const expected = row ? Buffer.from(row.password_hash, 'hex') : dummyHash;
    requireThat(timingSafeEqual(actual, expected) && row, 'invalid_credentials', 401);
    return issue(row.id);
  }

  function auth(token, role) {
    requireThat(typeof token === 'string' && /^[a-f0-9]{64}$/.test(token), 'unauthenticated', 401);
    const session = get('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?', digest(token), now());
    requireThat(session, 'unauthenticated', 401);
    requireThat(Boolean(session.profile_id) === (role === 'game'), 'wrong_role', 403);
    if (session.profile_id) checkGameConsent(session);
    return session;
  }

  function checkGameConsent(session) {
    const profile = get('SELECT consent, epoch FROM profiles WHERE id = ?', session.profile_id);
    requireThat(profile?.consent && profile.epoch === session.epoch, 'consent_revoked', 403);
  }

  function profileFor(session, profileId) {
    const profile = get('SELECT * FROM profiles WHERE family_id = ? AND id = ?', session.family_id, profileId);
    requireThat(profile, 'profile_not_found', 404);
    return profile;
  }

  function consent(session, profileId, body) {
    shape(body, { enabled: value => typeof value === 'boolean' });
    requireThat(typeof body.enabled === 'boolean');
    return transaction(() => {
      const profile = profileFor(session, profileId);
      if (Boolean(profile.consent) !== body.enabled) {
        run('UPDATE profiles SET consent = ?, epoch = epoch + 1 WHERE id = ?', Number(body.enabled), profileId);
      }
      return { enabled: body.enabled };
    });
  }

  function gameSession(session, profileId) {
    return transaction(() => {
      const profile = profileFor(session, profileId);
      requireThat(profile.consent, 'consent_required', 403);
      return issue(session.family_id, profile);
    });
  }

  function roundState(round, resumed) {
    const counts = get(`SELECT SUM(mode IN ('play','observation')) AS total,
      SUM(mode = 'observation') AS observation FROM rounds
      WHERE profile_id = ? AND game = ? AND start_shanghai_date = ?`,
    round.profile_id, round.game, round.start_shanghai_date);
    const { epoch, ...fields } = round;
    return { ...fields, resumed, remaining: { total: 3 - counts.total, observation: 1 - counts.observation } };
  }

  function allowRound(session, roundId) {
    run('INSERT OR IGNORE INTO session_rounds VALUES (?, ?, ?)', session.token_hash, session.profile_id, roundId);
  }

  function start(session, body, startedAt = now()) {
    shape(body, { round_id: id, game: v => games.includes(v), mode: v => modes.includes(v),
      duration_ms: v => int(v) && v > 0 });
    requireThat(body.round_id && body.game && body.mode);
    return transaction(() => {
      checkGameConsent(session);
      const profile = session.profile_id;
      const existing = get('SELECT * FROM rounds WHERE profile_id = ? AND round_id = ?', profile, body.round_id);
      if (existing) {
        requireThat(existing.epoch === session.epoch, 'round_revoked', 403);
        const duration = existing.deadline_utc ? Date.parse(existing.deadline_utc) - Date.parse(existing.started_at_utc) : null;
        requireThat(existing.game === body.game && existing.mode === body.mode &&
          duration === (body.duration_ms ?? null), 'round_conflict', 409);
        allowRound(session, body.round_id);
        return roundState(existing, true);
      }
      const round = {
        profile_id: profile, round_id: body.round_id, game: body.game, mode: body.mode,
        started_at_utc: startedAt, start_shanghai_date: shanghaiDate(startedAt),
        deadline_utc: body.duration_ms ? iso(Date.parse(startedAt) + body.duration_ms) : null,
        epoch: session.epoch,
      };
      const { remaining } = roundState(round, false);
      if (['play', 'observation'].includes(body.mode)) {
        requireThat(remaining.total > 0 && (body.mode !== 'observation' || remaining.observation > 0), 'daily_limit', 409);
      }
      run('INSERT INTO rounds VALUES (?, ?, ?, ?, ?, ?, ?, ?)', ...Object.values(round));
      allowRound(session, body.round_id);
      return roundState(round, false);
    });
  }

  function insertEvent(row) {
    run(`INSERT INTO events (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`,
      ...Object.values(row));
  }

  function submit(session, body) {
    requireThat(Array.isArray(body) && body.length > 0 && body.length <= 50);
    const received = now();
    return transaction(() => {
      checkGameConsent(session);
      return body.map(event => submitEvent(session, event, received));
    });
  }

  function submitEvent(session, event, received) {
    requireThat(id(event?.round_id));
    const round = get(`SELECT r.* FROM rounds r JOIN session_rounds s USING (profile_id, round_id)
      WHERE s.token_hash = ? AND r.round_id = ? AND r.epoch = ?`, session.token_hash, event.round_id, session.epoch);
    requireThat(round, 'round_not_found', 404);
    const row = eventRow(event, round, received);
    const previous = get('SELECT * FROM events WHERE profile_id = ? AND event_id = ?', row.profile_id, row.event_id);
    if (previous) {
      row.received_at_utc = previous.received_at_utc;
      if (row.time_source === 'missing') row.shanghai_date = previous.shanghai_date;
      requireThat(Object.keys(row).every(key => row[key] === previous[key]), 'event_conflict', 409);
    } else {
      const occupied = get('SELECT 1 FROM events WHERE profile_id = ? AND round_id = ? AND seq = ?',
        row.profile_id, row.round_id, row.seq);
      requireThat(!occupied, 'sequence_conflict', 409);
      if (round.deadline_utc && !['end', 'pause', 'resume'].includes(row.event_type)) {
        const actionTime = row.time_source === 'client' ? row.occurred_at_utc : received;
        requireThat(actionTime <= round.deadline_utc, 'round_expired', 409);
      }
      insertEvent(row);
    }
    return { event_id: row.event_id, round_id: row.round_id, seq: row.seq, duplicate: Boolean(previous) };
  }

  function query(session, profileId, params) {
    profileFor(session, profileId);
    const values = Object.fromEntries(params);
    requireThat(params.size === Object.keys(values).length);
    const filters = { game: v => games.includes(v), mode: v => modes.includes(v),
      category: v => categories.includes(v), bank_version: id, condition: id, schema_version: v => ['1', '2'].includes(v) };
    shape(values, { ...filters, from: date, to: date, limit: v => /^\d{1,3}$/.test(v), offset: v => /^\d{1,8}$/.test(v) });
    const { from, to, limit = '100', offset = '0' } = values;
    const span = Date.parse(to) - Date.parse(from);
    requireThat(span >= 0 && span < 31 * dayMs && +limit >= 1 && +limit <= 200, 'invalid_range_or_page');
    const conditions = ['e.profile_id = ?', 'e.shanghai_date BETWEEN ? AND ?'];
    const binds = [profileId, from, to];
    for (const key of Object.keys(filters)) {
      if (values[key] === undefined) continue;
      conditions.push('e.' + key + ' = ?');
      binds.push(key === 'schema_version' ? Number(values[key]) : values[key]);
    }
    const where = conditions.join(' AND ');
    const rows = all(`SELECT e.*, r.start_shanghai_date,
      e.seq - COALESCE((SELECT MAX(p.seq) FROM events p
        WHERE p.profile_id = e.profile_id AND p.round_id = e.round_id AND p.seq < e.seq), 0) - 1 AS gap_before
      FROM events e JOIN rounds r USING (profile_id, round_id)
      WHERE ${where}
      ORDER BY COALESCE(e.occurred_at_utc, e.received_at_utc), e.round_id, e.seq
      LIMIT ? OFFSET ?`, ...binds, +limit + 1, +offset);
    const groups = all(`SELECT game, mode, category, bank_version, condition, schema_version, COUNT(*) AS events,
        COUNT(*) FILTER (WHERE occurred_at_utc IS NULL) AS missing_time,
        COUNT(*) FILTER (WHERE outcome = 'missing') AS missing_outcome,
        COUNT(*) FILTER (WHERE outcome = 'interrupted') AS interrupted,
        COUNT(*) FILTER (WHERE outcome = 'not_presented') AS not_presented,
        COUNT(*) FILTER (WHERE outcome = 'unanswered') AS unanswered,
        COUNT(*) FILTER (WHERE opportunity = 1 AND target = 'go') AS go_opportunities,
        COUNT(*) FILTER (WHERE opportunity = 1 AND target = 'go' AND clicked = 0) AS misses,
        COUNT(*) FILTER (WHERE opportunity = 1 AND target = 'no_go') AS no_go_opportunities,
        COUNT(*) FILTER (WHERE opportunity = 1 AND target = 'no_go' AND clicked = 1) AS false_alarms
      FROM (SELECT e.*, json_extract(details, '$.opportunity') AS opportunity,
        json_extract(details, '$.target') AS target, json_extract(details, '$.clicked') AS clicked
        FROM events e WHERE ${where})
      GROUP BY game, mode, category, bank_version, condition, schema_version
      ORDER BY game, mode, category, bank_version, condition, schema_version`, ...binds);
    const events = rows.slice(0, +limit).map(row => {
      for (const key of jsonColumns) row[key] = JSON.parse(row[key]);
      return row;
    });
    return { events, groups, next_offset: rows.length > +limit ? +offset + +limit : null };
  }

  return {
    db, prune, transaction, createFamily, insertEvent, login, auth, consent, gameSession, start, submit, query,
    profiles: session => all('SELECT id, consent FROM profiles WHERE family_id = ? ORDER BY id', session.family_id),
    deleteProfile(session, profileId) {
      transaction(() => {
        profileFor(session, profileId);
        run('DELETE FROM profiles WHERE id = ?', profileId);
      });
    },
  };
}
