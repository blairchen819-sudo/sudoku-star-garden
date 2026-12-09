import { newDino, normalizeDino, questionCompleted, requiredAnswers } from './dino.js';
import { newEggState, normalizeEggState } from './egg-delivery.js';
import { DAILY_LIMIT, allowance, shanghaiDate } from "./games-common.js";
import { readSave } from './progress.js';
import { DINO_EXTENDED_BANKS } from './library/dino-wide.js';

const practiceSignatures = new Set(Object.values(DINO_EXTENDED_BANKS).flat()
  .map(({ cards }) => [...cards].sort((a, b) => a - b).join('+')));

export const FAMILY_SAVE_KEY = 'sudoku-star-garden-v6';

export function readFamily(raw, legacy) {
  const game = readSave(raw);
  if (legacy || raw === null) {
    for (const [month, record] of Object.entries(game.rewards.months)) {
      record.completions.forEach((entry, index) => {
        entry.id = `legacy-earn:${month}:${index}`;
        entry.source = 'sudoku';
      });
      record.redemptions.forEach((entry, index) => {
        entry.id = `legacy-redeem:${month}:${index}`;
      });
    }
    return { ...game, dino: newDino(), egg: newEggState(), parent: { pin: null, failures: 0, retryAt: 0, attempt: null },
      clockFloor: 0, wallFloor: 0, protection: newProtection(game) };
  }
  const dino = normalizeDino(game.dino);
  const egg = normalizeEggState(game.egg);
  if (!dino || !egg || !game.parent ||
    !Number.isSafeInteger(game.clockFloor) || game.clockFloor < 0 ||
    !Number.isSafeInteger(game.wallFloor) || game.wallFloor < 0) throw new Error('Invalid family save');
  if (dino.run?.progress) {
    const { progress, ...run } = dino.run;
    const { completed, firstObservation } = progress;
    const dealt = run.questions?.length;
    const current = run.questions?.at(-1);
    if (!Number.isInteger(dealt) || dealt < 1 || dealt > 10 ||
        !Number.isInteger(completed) || completed < 0 || completed >= dealt || !current) {
      throw new Error('Invalid Dino progress');
    }
    // The engine still uses array length and answer presence to count progress.
    // Rebuild that representation from totals, without old responses.
    const questions = Array.from({ length: dealt - 1 }, (_, index) => ({
      ...(index === 0 ? firstObservation : null),
      answers: index < completed ? Array(requiredAnswers(run)).fill(null) : [],
    }));
    dino.run = { ...run, questions: [...questions, current] };
  }
  if (dino.run?.variant === 'observation') dino.run.observationEvents = [];
  if (dino.last) delete dino.last.observationEvents;
  // Keep in-flight runs from older 9-card decks, but route later deals through the new banks.
  return { ...game, dino, egg, protection: game.protection ?? newProtection(game, dino) };
}

// The family save is operational state. Detailed events use the authorized queue.
export function serializeFamily(family) {
  const protection = { ...family.protection, rounds: family.protection.rounds.map(round => {
    const { events, questions, result, last_suspended_at, ...state } = round;
    if (state.summary) state.summary = {
      points: state.summary.points ?? 0,
      ...(state.summary.bestPassed !== undefined ? { bestPassed: state.summary.bestPassed } : {}),
    };
    if (state.end_reason) delete state.snapshot;
    if (state.snapshot?.active) {
      const { latency, tapped, start, ...active } = state.snapshot.active;
      state.snapshot = { ...state.snapshot, active };
    }
    return state;
  }) };
  const { run, last } = family.dino;
  const dino = { ...family.dino, run: run && { ...run, feedback: null },
    last: last && { ...last, feedback: null },
  };
  if (run?.questions && !run.progress) {
    const { questions, variant } = run;
    const first = questions[0];
    dino.run.progress = {
      completed: questions.slice(0, -1).filter(question => questionCompleted(question, run)).length,
      ...(variant === 'observation' && questions.length > 1 ?
        { firstObservation: { puzzleId: first.puzzleId, cards: first.cards } } : {}),
    };
    dino.run.questions = [...Array(questions.length - 1).fill(null), questions.at(-1)];
  }
  return JSON.stringify({ ...family, dino, protection }, (key, value) => key === 'observationEvents' ? undefined : value);
}

function validInsectSeen(seen) {
  if (!seen || typeof seen !== 'object' || Object.getPrototypeOf(seen) !== Object.prototype) return undefined;
  const clean = {};
  for (const [level, list] of Object.entries(seen)) {
    if (!/^[1-9]\d{0,2}$/.test(level) || !Array.isArray(list)) continue;
    const filtered = [...new Set(list.filter(item => typeof item === 'string' && /^[GR]+$/.test(item)))];
    if (filtered.length) clean[level] = filtered;
  }
  return Object.keys(clean).length ? clean : undefined;
}

const transferFormat = 'star-sudoku-play-save-v1';

export function exportPlaySave(family, { includeOnline = false } = {}) {
  const { version, level, score, wins, hardWins, legacyHistoryIncomplete, lastLevels, rounds, queuedRounds,
    completed, rewards, dino, egg, clockFloor, wallFloor, protection, constellations, constellationsV2 } = family;
  const play = { ...dino, observationDay: null, seenWide: dino.seenWide.filter(value => practiceSignatures.has(value)),
    run: dino.run?.variant === 'observation' ? null : dino.run,
    last: dino.last?.variant === 'observation' ? null : dino.last };
  const playEgg = { ...(egg ?? newEggState()), obsSeen: [] };
  const insectSeen = validInsectSeen(protection.insectSeen);
  // Guest transfer/import still omits constellation albums. Account/online projection keeps the
  // authorized profile ledger so family digests survive refresh and a new browser login.
  return JSON.stringify({ format: transferFormat, save: JSON.parse(serializeFamily({
    version, level, score, wins, hardWins, legacyHistoryIncomplete, lastLevels, rounds, queuedRounds,
    completed, rewards, dino: play, egg: playEgg, parent: { pin: null, failures: 0, retryAt: 0, attempt: null }, clockFloor, wallFloor,
    ...(includeOnline && constellations ? { constellations } : {}),
    ...(includeOnline && constellationsV2 ? { constellationsV2 } : {}),
    protection: {
      settings: protection.settings,
      ...(protection.insectTrained ? { insectTrained: true } : {}),
      ...(insectSeen ? { insectSeen } : {}),
      rounds: protection.rounds
        .filter(row => (row.mode === 'practice' || (includeOnline && row.mode === 'play')) &&
          row.plan?.mode !== 'observation' &&
          (row.game === 'egg-delivery' || !row.plan || row.plan.mode === 'practice')),
    },
  })) });
}

export function importPlaySave(storage, key, raw) {
  if (storage.getItem(key) !== null) throw new Error('此档案已有存档，无法覆盖或合并。');
  const packet = JSON.parse(raw);
  if (packet?.format !== transferFormat) throw new Error('请选择从公开游戏家长设置导出的普通玩法存档。');
  // Reapply the same projection on import. There is no private API write.
  const save = JSON.parse(exportPlaySave(readFamily(JSON.stringify(packet.save), false))).save;
  for (const row of save.protection.rounds) row.imported_play = true;
  storage.setItem(key, serializeFamily(save));
}

// performance.now remains monotonic within a document. Across documents the
// stored high-water mark makes clock rollback conservative, including on reload.
export function createFamilyClock(wall = () => Date.now(), monotonic = () => performance.now()) {
  let anchor = wall();
  let tick = monotonic();
  let latestWall = anchor;
  return (floor, wallFloor) => {
    const sample = wall();
    const nextTick = monotonic();
    const rollback = sample < Math.max(latestWall, wallFloor);
    latestWall = Math.max(sample, latestWall, wallFloor);
    const estimated = anchor + Math.max(0, nextTick - tick);
    if (sample > estimated) {
      anchor = sample;
      tick = nextTick;
    }
    return { now: Math.floor(Math.max(floor, sample, estimated)), wall: latestWall, rollback };
  };
}

const ITERATIONS = 600_000;
const toHex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const fromHex = hex => Uint8Array.from(hex.match(/../g), byte => Number.parseInt(byte, 16));

export function localId() {
  return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

export function validPin(value) {
  return /^[0-9]{6,12}$/.test(value);
}

export async function pinDigest(value, salt) {
  const bytes = new TextEncoder().encode(value);
  try {
    const key = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({
      name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(salt), iterations: ITERATIONS,
    }, key, 256);
    return toHex(new Uint8Array(bits));
  } finally {
    bytes.fill(0);
  }
}

export function beginPinAttempt(parent, attempt, now) {
  if (!parent.pin) return '请家长先建立 PIN。';
  if (now < parent.retryAt) return '试得太快啦，请等一会儿再试。';
  parent.failures += 1;
  parent.retryAt = now + (parent.failures >= 5 ? 60_000 : 1500);
  parent.attempt = attempt;
  return null;
}

export function verifyPinAttempt(parent, attempt, digest) {
  if (parent.attempt !== attempt || !parent.pin) return '本次验证已失效，请重新输入 PIN。';
  parent.attempt = null;
  // Compare fixed-length derived values without an early exit.
  let difference = 0;
  for (let index = 0; index < 64; index += 1) {
    difference |= parent.pin.digest.charCodeAt(index) ^ digest.charCodeAt(index);
  }
  if (difference) return 'PIN 不正确，设置仍然锁着。';
  parent.failures = 0;
  parent.retryAt = 0;
  return null;
}

export const GAME_NAMES = Object.freeze({
  sudoku: '星星数独',
  'dino-ten': '恐龙凑十',
  'egg-delivery': '恐龙送蛋',
  'insect-light': '昆虫红绿灯',
  'number-detective': '数字小侦探',
});

function newProtection(game, dino) {
  const usage = dino?.usage;
  const rounds = [];
  const started = Math.max(usage?.starts || 0, usage?.completes || 0);
  if (usage?.day) {
    for (let index = 0; index < Math.min(started, DAILY_LIMIT); index++) {
      const round_id = index === 0 && dino.run ? dino.run.id : `legacy-dino:${usage.day}:${index}`;
      rounds.push({ game: 'dino-ten', mode: 'practice', started_shanghai_date: usage.day, round_id,
        end_reason: round_id === dino.run?.id ? null : 'legacy' });
    }
  }
  const sudoku = [...Object.values(game.rounds), ...Object.values(game.queuedRounds).flat()];
  for (const round of sudoku) {
    if (!round || round.award || !(round.undo.length || round.hints || round.marks.some(Boolean))) continue;
    rounds.push({ game: 'sudoku', mode: 'practice', round_id: round.id,
      started_shanghai_date: null, end_reason: null, migrated: true });
  }
  return { settings: {}, rounds };
}

export function gameSetting(family, game) {
  const quota = globalThis.syntheticGame?.quota(game);
  if (quota) {
    const resetAt = quota.reset_at ? Date.parse(quota.reset_at) : NaN;
    return { dailyLimit: quota.daily_limit, paused: quota.paused, ...(Number.isFinite(resetAt) ? { resetAt } : {}) };
  }
  const reset = family.protection.resets?.[game];
  return { ...(family.protection.settings[game] ?? { dailyLimit: DAILY_LIMIT, paused: false }),
    ...(Number.isSafeInteger(reset?.at) ? { resetAt: reset.at } : {}) };
}

// Browser-local parent reset of one game's starts today. Kept apart from the
// saved limits, so saving limits keeps it and older pages simply ignore it.
export function resetLocalStarts(family, game, at, id) {
  if (!Object.hasOwn(GAME_NAMES, game)) return '请选择游戏。';
  const resets = family.protection.resets ??= {};
  if (resets[game]?.id === id) return null;
  resets[game] = { id, day: shanghaiDate(at), at };
  if (game === 'dino-ten') {
    const day = shanghaiDate(at);
    if (family.dino.usage?.day === day) family.dino.usage = { ...family.dino.usage, starts: 0, completes: 0 };
    if (family.dino.observationDay === day) family.dino.observationDay = null;
  }
  if (game === 'egg-delivery') {
    const day = shanghaiDate(at);
    if (family.egg?.daily?.settled && family.egg.daily.day === day) family.egg.daily = null;
  }
  return null;
}

export function remainingStarts(family, game, at, mode = 'practice') {
  const quota = globalThis.syntheticGame?.quota(game, mode);
  if (quota) return quota.paused ? 0 : quota.available;
  return allowance(family.protection.rounds, {
    game, mode, date: shanghaiDate(at), ...gameSetting(family, game),
  });
}

export function reserveStart(family, game, mode, at, roundId, details = {}) {
  const existing = family.protection.rounds.find(round => round.game === game && round.round_id === roundId);
  if (existing) return existing;
  const authority = globalThis.syntheticGame;
  if (authority ? !authority.hasReservation(roundId) : !remainingStarts(family, game, at, mode)) return null;
  authority?.consumeReservation(roundId);
  const round = { ...details, game, mode, round_id: roundId, started_shanghai_date: shanghaiDate(at),
    started_at: at, end_reason: null };
  if (authority && mode === 'practice') round.mode = 'play';
  family.protection.rounds.push(round);
  return round;
}
