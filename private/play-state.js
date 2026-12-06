import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { exportPlaySave, readFamily } from '../dist/family.js';
import { preloadLibraries } from '../dist/library.js';
import { LEVELS } from '../dist/puzzles.js';
import { puzzleForRound } from '../dist/progress.js';
import { DINO_DAILY_COMPLETE_ROUNDS, DINO_ROUND_POINTS } from '../dist/dino.js';
import { setGift, setGiftActive, monthKey, weekKey, monthlyProgress, redemptionOffer, redeemGift } from '../dist/rewards.js';
import { recomputeInsectLevels, shanghaiDayEnd } from '../dist/games-common.js';

const LEGACY_INSECT_BANK = 'insect-1';
const LEGACY_INSECT_POINTS = 10;
import { games, id, isUtc, requireThat, shape, shanghaiDate } from './events.js';
import { flow } from './sql-flow.js';

if ((await preloadLibraries()).some(result => result.status === 'rejected')) throw new Error('Cannot load play save catalogs');

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const roundKey = value => typeof value === 'string' && id(value.replaceAll(':', '-'));
export const onlineRoundId = value => 'ui-' + value.replaceAll(':', '-');
const parent = { pin: null, failures: 0, retryAt: 0, attempt: null };
const blank = () => readFamily(null, true);
const ledger = (rewards, key) => Object.values(rewards.months).flatMap(month => month[key]);

function project(raw, importing) {
  try {
    const family = readFamily(JSON.stringify(raw), importing && !raw?.dino);
    const snapshot = JSON.parse(exportPlaySave(family, { includeOnline: !importing })).save;
    snapshot.parent = parent;
    const rounds = snapshot.protection.rounds;
    const ids = new Set();
    for (const row of rounds) {
      const day = row.started_shanghai_date;
      if (!games.includes(row.game) || !roundKey(row.round_id) || ids.has(onlineRoundId(row.round_id)) ||
          (day !== null && !isUtc(day + 'T00:00:00.000Z'))) throw new Error();
      ids.add(onlineRoundId(row.round_id));
      if (importing) row.imported_play = true;
    }
    return snapshot;
  } catch {
    requireThat(false, 'invalid_play_save');
  }
}

function appended(previous, next, key, identity) {
  const prior = new Map(ledger(previous, key).map(entry => [identity(entry), entry]));
  const incoming = new Map();
  const added = [];
  for (const entry of ledger(next, key)) {
    const id = identity(entry);
    requireThat(id && !incoming.has(id), 'duplicate_ledger_entry', 409);
    incoming.set(id, entry);
    if (!prior.has(id)) added.push(entry);
  }
  requireThat([...prior].every(([id, entry]) => equal(entry, incoming.get(id))), 'ledger_history_changed', 409);
  return added;
}

const redemptionKey = entry => entry.id || [entry.giftId, entry.at, entry.cost].join(':');

export function playState({ get, run, clock, limits, profileFor, setLimit, commitSudoku }) {
  function rowFor(profile) {
    return get('SELECT revision, snapshot, import_hash FROM play_state WHERE profile_id = ?', profile);
  }
  const read = flow(function* (profile) {
    const row = yield rowFor(profile);
    const snapshot = row ? JSON.parse(row.snapshot) : blank();
    const quota = yield limits(profile);
    snapshot.protection.settings = Object.fromEntries(Object.entries(quota.games).map(([game, state]) =>
      [game, { dailyLimit: state.daily_limit, paused: state.paused }]));
    return { revision: row?.revision ?? 0, snapshot };
  });

  const write = flow(function* (profile, body, session) {
    shape(body, {
      operation_id: id, revision: value => Number.isSafeInteger(value) && value >= 0,
      snapshot: value => Boolean(value && typeof value === 'object'),
    });
    requireThat(Object.keys(body).length === 3);
    const snapshot = project(body.snapshot, false);
    const signature = hash(body);
    const receipt = yield get('SELECT request_hash, revision FROM play_operations WHERE profile_id = ? AND operation_id = ?',
      profile, body.operation_id);
    if (receipt) {
      requireThat(receipt.request_hash === signature, 'operation_conflict', 409);
      return { revision: receipt.revision, duplicate: true };
    }
    const row = yield rowFor(profile);
    const revision = row?.revision ?? 0;
    const prior = row ? JSON.parse(row.snapshot) : blank();
    snapshot.protection.settings = prior.protection.settings;
    if (body.revision !== revision) {
      requireThat(equal(prior, snapshot), 'save_conflict', 409);
      yield run('INSERT INTO play_operations VALUES (?, ?, ?, ?)', profile, body.operation_id, signature, revision);
      return { revision, duplicate: true };
    }
    requireThat(equal(prior.rewards.gifts, snapshot.rewards.gifts) &&
      equal(prior.dino.settings, snapshot.dino.settings), 'parent_settings_required', 403);

    const priorRounds = new Map(prior.protection.rounds.map(round => [round.round_id, round]));
    const nextRounds = new Map(snapshot.protection.rounds.map(round => [round.round_id, round]));
    for (const round of nextRounds.values()) {
      const prev = priorRounds.get(round.round_id);
      let trusted = yield get('SELECT * FROM play_rounds WHERE profile_id = ? AND round_id = ?', profile, onlineRoundId(round.round_id));
      if (!trusted && !prev && round.game === 'sudoku' && commitSudoku) {
        trusted = yield commitSudoku(session, round, prior, snapshot);
      }
      requireThat(trusted?.game === round.game && Boolean(trusted.imported) === Boolean(round.imported_play),
        'unreserved_play_round', 409);
      requireThat(!prev?.end_reason || prev.end_reason === round.end_reason, 'round_already_ended', 409);
      round.started_shanghai_date = trusted.day;
      if (trusted.started_at_utc) round.started_at = Date.parse(trusted.started_at_utc);
      if (trusted.deadline_utc) round.deadline = Date.parse(trusted.deadline_utc);
      // While paused, the level record saved before the pause bounds the settlement.
      if (round.game === 'insect-light' && round.mode !== 'observation' &&
        !equal(round.plan?.levels ?? [], prev?.plan?.levels ?? [])) {
        requireThat(!(yield limits(profile)).games['insect-light'].paused, 'game_paused', 409);
      }
    }
    requireThat([...priorRounds.keys()].every(id => nextRounds.has(id)), 'round_history_changed', 409);
    if (snapshot.dino.run) requireThat(nextRounds.get(snapshot.dino.run.id)?.game === 'dino-ten', 'unreserved_play_round', 409);

    const earned = appended(prior.rewards, snapshot.rewards, 'completions', entry => entry.roundId);
    const spent = appended(prior.rewards, snapshot.rewards, 'redemptions', redemptionKey);
    const beforeAlbum = prior.dino.album;
    const afterAlbum = snapshot.dino.album;
    const newDraws = Object.entries(afterAlbum.draws).filter(([key]) => !Object.hasOwn(beforeAlbum.draws, key));
    requireThat(Object.entries(beforeAlbum.draws).every(([key, draw]) => equal(afterAlbum.draws[key], draw)),
      'album_history_changed', 409);
    const counted = { ...beforeAlbum.counts };
    for (const [key, draw] of newDraws) {
      const round = nextRounds.get(key);
      const last = snapshot.dino.last;
      requireThat(round?.game === 'dino-ten' && round.end_reason === 'completed' && !priorRounds.get(key)?.end_reason &&
        last?.id === key && last.completed === 10 && last.reason === 'completed' && equal(last.draw, draw) &&
        earned.some(entry => entry.roundId === key), 'invalid_dino_draw', 409);
      const accepted = clock();
      const quota = yield limits(profile);
      requireThat(!quota.games['dino-ten'].paused && (!round.deadline || accepted <= round.deadline), 'settlement_expired', 409);
      const day = shanghaiDate(new Date(accepted).toISOString());
      const completedToday = prior.protection.rounds.filter(row => row.game === 'dino-ten' &&
        row.end_reason === 'completed' && row.started_shanghai_date === day).length;
      requireThat(completedToday < DINO_DAILY_COMPLETE_ROUNDS, 'daily_limit', 409);
      counted[draw.id] = (counted[draw.id] ?? 0) + 1;
      requireThat(draw.count === counted[draw.id] && draw.first === (draw.count === 1), 'invalid_dino_draw', 409);
    }
    requireThat(equal(afterAlbum.counts, counted), 'album_history_changed', 409);
    let sudokuPoints = 0;
    for (const entry of earned) {
      const round = nextRounds.get(entry.roundId);
      const { game } = round ?? {};
      if (game === 'insect-light') {
        requireThat(['completed', 'manual_exit', 'timeout', 'parent_pause'].includes(round?.end_reason), 'round_not_completed', 409);
      } else {
        requireThat(round?.end_reason === 'completed', 'round_not_completed', 409);
      }
      const acceptance = clock();
      const quota = yield limits(profile);
      if (game === 'insect-light' && (round.end_reason === 'timeout' || round.end_reason === 'parent_pause')) {
        if (round.end_reason === 'parent_pause') {
          const before = priorRounds.get(entry.roundId)?.plan;
          const verified = recomputeInsectLevels(before?.levels);
          requireThat(verified.valid && verified.passed >= entry.points, 'game_paused', 409);
        }
      } else {
        requireThat(!quota.games[game].paused, 'game_paused', 409);
      }
      // The previous server set the deadline from the client duration; this
      // one always uses the Shanghai day end. Only rounds it reserved, or
      // rounds a parent imported, keep the previous completion rules.
      const legacyInsect = game === 'insect-light' && round.plan?.bank_version === LEGACY_INSECT_BANK &&
        (Boolean(round.imported_play) || (Number.isFinite(round.started_at) && Number.isFinite(round.deadline) &&
          round.deadline !== shanghaiDayEnd(round.started_at)));
      if (game === 'insect-light' && !legacyInsect) {
        const settledDay = shanghaiDate(new Date(entry.at).toISOString());
        requireThat(settledDay === round.started_shanghai_date && entry.at <= acceptance + 5000 &&
          (!round.started_at || entry.at >= round.started_at) &&
          (round.end_reason !== 'timeout' || !round.deadline || acceptance >= round.deadline),
        'settlement_expired', 409);
      } else {
        requireThat(monthKey(entry.at) === monthKey(acceptance) && entry.at <= acceptance + 5000 &&
          (!round.deadline || acceptance <= round.deadline), 'settlement_expired', 409);
      }
      if (game === 'sudoku') {
        const level = Object.keys(LEVELS).find(key => snapshot.rounds[key]?.id === entry.roundId);
        const board = snapshot.rounds[level];
        requireThat(board && entry.source === 'sudoku', 'invalid_settlement', 409);
        const solution = puzzleForRound(level, board)?.solution;
        requireThat(solution?.every((value, index) => value === board.values[index]) &&
          board.award === entry.points && board.award === LEVELS[level].points - (level === 'warmup' ? board.hints * 3 : 0),
        'invalid_settlement', 409);
        sudokuPoints += entry.points;
      } else if (game === 'dino-ten') {
        const last = snapshot.dino.last;
        // A settlement is one whole normal round ended in this write: ten cleared
        // questions, its own new card draw and a single fixed-amount entry.
        requireThat(entry.source === 'dino' && last?.id === entry.roundId && last.reason === 'completed' &&
          last.issued === 10 && last.completed === 10 && last.variant !== 'observation' &&
          !priorRounds.get(entry.roundId)?.end_reason && newDraws.some(([key]) => key === entry.roundId) &&
          last.score === entry.points && entry.points === DINO_ROUND_POINTS &&
          last.base + last.bonus === entry.points && last.credited === true, 'invalid_settlement', 409);
      } else if (game === 'insect-light') {
        const startedAt = round.started_at;
        const firstToday = entry.source === 'insect-light' && round.mode !== 'observation' &&
          !priorRounds.get(entry.roundId)?.end_reason &&
          !prior.protection.rounds.some(row => row.game === 'insect-light' && row.round_id !== entry.roundId &&
            row.mode !== 'observation' && row.started_shanghai_date === round.started_shanghai_date &&
            (row.summary?.points ?? 0) > 0);
        if (legacyInsect) {
          requireThat(firstToday && round.end_reason === 'completed' && entry.points === LEGACY_INSECT_POINTS &&
            round.summary?.points === LEGACY_INSECT_POINTS, 'invalid_settlement', 409);
        } else {
          const check = recomputeInsectLevels(round.plan?.levels, round.item_ids ?? []);
          const earliest = Number.isFinite(startedAt) ? startedAt + check.minDurationMs : -Infinity;
          // Settlement times are held inside the starting day, so a challenge
          // crossing midnight is dated at that day's last millisecond.
          const earliestEntry = Number.isFinite(startedAt) ? Math.min(earliest, shanghaiDayEnd(startedAt) - 1) : earliest;
          requireThat(firstToday && check.valid && check.passed >= 1 && round.plan?.passed === check.passed &&
            round.summary?.points === check.passed && entry.points === check.passed &&
            acceptance >= earliest && entry.at + 5000 >= earliestEntry,
          'invalid_settlement', 409);
        }
      } else {
        requireThat(entry.source === game && entry.points === 10 && round.summary?.points === 10, 'invalid_settlement', 409);
      }
    }
    requireThat(snapshot.score === prior.score + sudokuPoints, 'invalid_score', 409);
    const rewards = structuredClone(snapshot.rewards);
    const additions = new Set(spent.map(redemptionKey));
    for (const record of Object.values(rewards.months)) record.redemptions = record.redemptions.filter(entry => !additions.has(redemptionKey(entry)));
    for (const entry of spent.sort((a, b) => a.at - b.at)) {
      const now = clock();
      const progress = monthlyProgress(rewards, entry.at);
      const gift = rewards.gifts[entry.giftId - 1];
      requireThat(gift && entry.id && gift.cost === entry.cost && gift.name === entry.name &&
        monthKey(now) === progress.month && weekKey(now) === progress.week && entry.at <= now + 5000 &&
        !redeemGift(rewards, redemptionOffer(progress, gift), entry.at, entry.id), 'redemption_rejected', 409);
    }
    yield run(`INSERT INTO play_state VALUES (?, ?, ?, NULL) ON CONFLICT(profile_id) DO UPDATE
      SET revision = excluded.revision, snapshot = excluded.snapshot`, profile, revision + 1, JSON.stringify(snapshot));
    yield run('INSERT INTO play_operations VALUES (?, ?, ?, ?)', profile, body.operation_id, signature, revision + 1);
    return { revision: revision + 1, duplicate: false };
  });

  const importSave = flow(function* (session, profile, body) {
    yield profileFor(session, profile);
    const raw = body?.format === 'star-sudoku-play-save-v1' ? body.save : body;
    requireThat(raw && Number.isInteger(raw.version), 'invalid_play_save');
    const snapshot = project(raw, true);
    const signature = hash(snapshot);
    const previous = yield rowFor(profile);
    if (previous?.import_hash === signature) return { revision: previous.revision, duplicate: true };
    requireThat(!previous && !(yield get('SELECT 1 FROM play_rounds WHERE profile_id = ? LIMIT 1', profile)),
      'profile_save_exists', 409);
    for (const round of snapshot.protection.rounds) {
      yield run('INSERT INTO play_rounds VALUES (?, ?, ?, ?, NULL, NULL, 1)', profile, onlineRoundId(round.round_id),
        round.game, round.started_shanghai_date);
    }
    for (const game of games) {
      const setting = snapshot.protection.settings[game];
      if (!setting) continue;
      requireThat(Number.isInteger(setting.dailyLimit) && setting.dailyLimit >= 0 && setting.dailyLimit <= 100 &&
        typeof setting.paused === 'boolean', 'invalid_play_save');
      yield setLimit(session, profile, game, {
        daily_limit: setting.dailyLimit, observation_limit: Math.min(1, setting.dailyLimit), paused: setting.paused,
      });
    }
    yield run('INSERT INTO play_state VALUES (?, 1, ?, ?)', profile, JSON.stringify(snapshot), signature);
    return { revision: 1, duplicate: false };
  });

  const settings = flow(function* (session, profile, body) {
    yield profileFor(session, profile);
    shape(body, {
      seconds: value => Number.isInteger(value) && value >= 10 && value <= 600,
      gift_id: value => value === null || (Number.isInteger(value) && value > 0),
      name: value => typeof value === 'string',
      cost: value => Number.isSafeInteger(value) && value > 0,
      active: value => typeof value === 'boolean',
    });
    const row = yield rowFor(profile);
    const snapshot = row ? JSON.parse(row.snapshot) : blank();
    if (body.seconds !== undefined) {
      requireThat(Object.keys(body).length === 1);
      snapshot.dino.settings.seconds = body.seconds;
    } else if (body.active !== undefined) {
      requireThat(Object.keys(body).length === 2 && setGiftActive(snapshot.rewards, body.gift_id, body.active));
    } else {
      requireThat(Object.keys(body).length === 3 &&
        (body.gift_id === null || snapshot.rewards.gifts[body.gift_id - 1] !== undefined));
      requireThat(setGift(snapshot.rewards, body.gift_id, body.name, body.cost));
    }
    yield run(`INSERT INTO play_state VALUES (?, ?, ?, NULL) ON CONFLICT(profile_id) DO UPDATE
      SET revision = excluded.revision, snapshot = excluded.snapshot`, profile, (row?.revision ?? 0) + 1, JSON.stringify(snapshot));
    return yield read(profile);
  });
  return { read, write, importSave, settings };
}
