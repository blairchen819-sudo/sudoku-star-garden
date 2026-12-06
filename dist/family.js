import { newDino, normalizeDino } from './dino.js';
import { readSave } from './progress.js';
import { newStarAlbum, normalizeStarAlbum } from './star-album.js';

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
    return {
      ...game,
      dino: newDino(),
      // Old archives only gain an empty constellation album; no retroactive draws.
      constellations: newStarAlbum(),
      parent: { pin: null, failures: 0, retryAt: 0, attempt: null },
      clockFloor: 0,
      wallFloor: 0,
    };
  }
  const dino = normalizeDino(game.dino);
  if (!dino || !game.parent ||
    !Number.isSafeInteger(game.clockFloor) || game.clockFloor < 0 ||
    !Number.isSafeInteger(game.wallFloor) || game.wallFloor < 0) throw new Error('Invalid family save');
  // Keep in-flight runs from older 9-card decks, but route later deals through the new banks.
  // Missing constellations (pre-star-card family saves) upgrade to an empty album only.
  return { ...game, dino, constellations: normalizeStarAlbum(game.constellations) };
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
