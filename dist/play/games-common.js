// Public-only constellation album files. Listed here rather than imported from
// star-album.js because the private shell and Edge bundle ship games-common.js without it.
export const PUBLIC_STAR_ASSETS = Object.freeze([
  'star-album.js', 'star-ledger.js', 'star-view.js', 'star-cards.css',
  'media/constellations/catalog.js', 'media/constellations/credits.html',
  'media/constellations/D3-CELESTIAL-LICENSE.txt',
  ...['ori', 'cas', 'cru', 'uma', 'umi', 'cyg', 'lyr', 'aql', 'sco', 'tau', 'gem', 'leo', 'and', 'peg', 'per', 'aur', 'cma', 'cmi', 'boo', 'vir', 'lib', 'sgr', 'cap', 'aqr', 'psc', 'ari', 'cnc', 'oph', 'dra', 'cep', 'her', 'del', 'col', 'gru', 'pav', 'tra']
    .map(code => `media/constellations/constellation-${code}.webp`),
]);

export const DAILY_LIMIT = 3;
export const OBSERVATION_LIMIT = 1;
export const INSECT_PLAY_LIMIT = 1;
// Normal Number Detective rounds never open more than three a day, whatever the stored limit.
export const DETECTIVE_PLAY_LIMIT = 3;
export const INSECT_BANK_VERSION = 'insect-2';
export const INSECT_OBS_SEED = 120701;
export const MODES = Object.freeze(['practice', 'observation']);
export const DIFFICULTIES = Object.freeze(['low', 'high']);

export function validateSelection(mode, difficulty) {
  if (!MODES.includes(mode) || !DIFFICULTIES.includes(difficulty)) {
    throw new RangeError('Unknown game mode or difficulty');
  }
}

export function shanghaiDate(time = Date.now()) {
  return new Date(time + 8 * 3600000).toISOString().slice(0, 10);
}

export function shanghaiDayEnd(time = Date.now()) {
  return Date.parse(`${shanghaiDate(time)}T00:00:00.000+08:00`) + 86_400_000;
}

export function shanghaiDayEndForDate(day) {
  return Date.parse(`${day}T00:00:00.000+08:00`) + 86_400_000;
}

// A normal Dino round spends a protective start only while open or once all ten questions are done,
// so a timeout or early end leaves the start for a retry. Observation and the other games count every start.
export function chargesStart(round) {
  return !(round.game === 'dino-ten' && round.mode !== 'observation' && round.end_reason &&
    round.end_reason !== 'completed' && round.end_reason !== 'legacy');
}

// A parent reset on this Shanghai day stops counting starts made before it.
export function resetSince(resetAt, date) {
  return Number.isFinite(resetAt) && shanghaiDate(resetAt) === date ? resetAt : -Infinity;
}

export function allowance(rounds, { game, mode, date, dailyLimit = DAILY_LIMIT, paused = false, resetAt }) {
  const day = rounds.filter(round => round.game === game && round.started_shanghai_date === date && chargesStart(round));
  const since = resetSince(resetAt, date);
  const today = day.filter(round => (round.started_at ?? -Infinity) >= since);
  const total = Math.max(0, dailyLimit - today.length);
  const observation = Math.max(0, OBSERVATION_LIMIT - today.filter(round => round.mode === 'observation').length);
  const usedPlay = today.filter(round => round.mode !== 'observation').length;
  // Egg may reopen after a parent reset; a second award the same day is refused elsewhere.
  const play = game === 'egg-delivery'
    ? Math.max(0, 1 - usedPlay)
    : game === 'insect-light'
      ? Math.max(0, INSECT_PLAY_LIMIT - usedPlay)
      : game === 'number-detective'
        ? Math.max(0, DETECTIVE_PLAY_LIMIT - usedPlay)
        : total;
  return paused ? 0 : mode === 'observation' ? Math.min(total, observation) : Math.min(total, play);
}

// Stable order for the versioned bank. The host persists reservations before presenting a round.
export function shuffled(items, seed) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const index = seed % (i + 1);
    [copy[i], copy[index]] = [copy[index], copy[i]];
  }
  return copy;
}

export function insectLevelRules(level = 1, mode = 'practice') {
  if (mode === 'observation') return { trials: 24, go: 18, stop: 6, window_ms: 1800, gap_ms: 450, maxRun: 8 };
  const n = Math.max(1, Number(level) || 1);
  const blocks = 3 + Math.floor(Math.max(0, n - 5) / 2);
  return {
    trials: blocks * 4,
    go: blocks * 3,
    stop: blocks,
    window_ms: [1800, 1600, 1400, 1200][Math.min(n, 4) - 1],
    gap_ms: 450,
    maxRun: n < 5 ? 5 : Math.min(blocks * 3, 5 + Math.ceil((n - 4) / 2)),
  };
}

export function validInsectSignature(signature, maxRun) {
  if (typeof signature !== 'string' || !/^[GR]+$/.test(signature)) return false;
  if (signature.includes('G'.repeat(maxRun + 1))) return false;
  const runs = signature.split('R').filter(Boolean);
  return new Set(runs.map(run => run.length)).size > 1;
}

export function insectSignatureToGoals(signature) {
  return [...signature].map(ch => ch === 'G' ? 'go' : 'stop');
}

export function generateInsectSequences({ green, red, maxRun, seed, limit = 64, idPrefix = 'insect', exclude = null }) {
  const total = green + red;
  const skipped = exclude instanceof Set ? exclude : new Set(exclude ?? []);
  const results = [];
  if (total <= 14) {
    const all = [];
    function dfs(sig, g, r, run) {
      if (sig.length === total) {
        if (validInsectSignature(sig, maxRun)) all.push(sig);
        return;
      }
      if (g < green && run < maxRun) dfs(sig + 'G', g + 1, r, run + 1);
      if (r < red) dfs(sig + 'R', g, r + 1, 0);
    }
    dfs('', 0, 0, 0);
    for (const sig of shuffled(all, seed)) {
      if (skipped.has(sig)) continue;
      skipped.add(sig);
      results.push({ id: `${idPrefix}-${sig}`, signature: sig, goals: insectSignatureToGoals(sig) });
      if (results.length >= limit) break;
    }
    return results;
  }
  const base = [...'G'.repeat(green), ...'R'.repeat(red)];
  let state = seed >>> 0;
  for (let attempt = 0; attempt < Math.max(4000, limit * 40) && results.length < limit; attempt++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const candidate = shuffled(base, state).join('');
    if (skipped.has(candidate) || !validInsectSignature(candidate, maxRun)) continue;
    skipped.add(candidate);
    results.push({ id: `${idPrefix}-${candidate}`, signature: candidate, goals: insectSignatureToGoals(candidate) });
  }
  return results;
}

let cachedObservationBank;
export function insectObservationBank() {
  if (!cachedObservationBank) {
    cachedObservationBank = Object.freeze(generateInsectSequences({
      green: 18, red: 6, maxRun: 8, seed: INSECT_OBS_SEED, limit: 128, idPrefix: 'insect-obs',
    }).map(item => Object.freeze({ id: item.id, signature: item.signature, goals: Object.freeze(item.goals) })));
  }
  return cachedObservationBank;
}

export function nextInsectObservationSequence(seenRows = []) {
  const bank = insectObservationBank();
  const exposedIds = new Set();
  const exposedSigs = new Set();
  for (const row of seenRows) {
    const itemId = typeof row === 'string' ? row : row?.item_id;
    if (!itemId) continue;
    exposedIds.add(itemId);
    const tail = itemId.startsWith('insect-obs-') ? itemId.slice('insect-obs-'.length) : itemId.split('-').at(-1);
    if (tail && /^[GR]+$/.test(tail)) exposedSigs.add(tail);
  }
  const fromBank = bank.find(entry => !exposedIds.has(entry.id) && !exposedSigs.has(entry.signature));
  if (fromBank) return fromBank;
  const startBatch = Math.floor(exposedIds.size / 64) + 1;
  for (let offset = 0; offset < 64; offset++) {
    const seed = (INSECT_OBS_SEED + (startBatch + offset) * 7919) >>> 0;
    const batch = generateInsectSequences({
      green: 18,
      red: 6,
      maxRun: 8,
      seed,
      limit: 64,
      idPrefix: 'insect-obs',
      exclude: new Set(exposedSigs),
    });
    const fresh = batch.find(entry => !exposedIds.has(entry.id));
    if (fresh) return fresh;
  }
  return null;
}

export function recomputeInsectLevels(levels, itemIds = null) {
  if (!Array.isArray(levels) || levels.length === 0 || levels.length > 4096) {
    return { valid: false, passed: 0, failedLast: false, minDurationMs: 0 };
  }
  let passed = 0;
  let failedLast = false;
  let minDurationMs = 0;
  const seenByLevel = new Map();
  for (let i = 0; i < levels.length; i++) {
    if (failedLast) return { valid: false, passed: 0, failedLast: false, minDurationMs: 0 };
    const entry = levels[i];
    if (!entry || typeof entry !== 'object') return { valid: false, passed: 0, failedLast: false, minDurationMs: 0 };
    const lvl = i + 1;
    if (entry.level !== lvl) return { valid: false, passed: 0, failedLast: false, minDurationMs: 0 };
    const rules = insectLevelRules(lvl, 'practice');
    const sig = entry.signature;
    const { hits, false_alarms: falseAlarms } = entry;
    if (typeof entry.item_id !== 'string' || !entry.item_id ||
        typeof sig !== 'string' || sig.length !== rules.trials || !validInsectSignature(sig, rules.maxRun) ||
        !Number.isInteger(hits) || hits < 0 || hits > rules.go ||
        !Number.isInteger(falseAlarms) || falseAlarms < 0 || falseAlarms > rules.stop) {
      return { valid: false, passed: 0, failedLast: false, minDurationMs: 0 };
    }
    if (itemIds !== null && (!Array.isArray(itemIds) || itemIds[i] !== entry.item_id)) {
      return { valid: false, passed: 0, failedLast: false, minDurationMs: 0 };
    }
    const expectedPrefix = lvl === 1 && /^insect-[GR]+$/.test(entry.item_id) ? 'insect-' : `insect-l${lvl}-`;
    if (entry.item_id !== `${expectedPrefix}${sig}`) {
      return { valid: false, passed: 0, failedLast: false, minDurationMs: 0 };
    }
    const levelSet = seenByLevel.get(lvl) ?? new Set();
    if (levelSet.has(sig)) return { valid: false, passed: 0, failedLast: false, minDurationMs: 0 };
    levelSet.add(sig);
    seenByLevel.set(lvl, levelSet);
    const greens = [...sig].filter(mark => mark === 'G').length;
    const reds = sig.length - greens;
    if (greens !== rules.go || reds !== rules.stop) {
      return { valid: false, passed: 0, failedLast: false, minDurationMs: 0 };
    }
    const cleared = hits >= Math.ceil((greens * 8) / 9) && falseAlarms === 0;
    minDurationMs += rules.trials * rules.window_ms + (rules.trials - 1) * rules.gap_ms;
    if (cleared) passed++;
    else failedLast = true;
  }
  if (itemIds !== null) {
    const validItems = Array.isArray(itemIds) &&
      (itemIds.length === levels.length || (!failedLast && itemIds.length === levels.length + 1));
    if (!validItems) return { valid: false, passed: 0, failedLast: false, minDurationMs: 0 };
  }
  return { valid: true, passed, failedLast, minDurationMs };
}

export function createSession(game, plan, {
  roundId = globalThis.crypto.randomUUID(),
  onEvent,
  onFinish,
  now = Date.now,
  sequence = 0,
} = {}) {
  let seq = sequence;
  let terminal = false;
  function emit(event_type, fields = {}) {
    const time = now();
    onEvent?.({
      schema_version: 1, game, round_id: roundId, event_id: `${roundId}-${++seq}`, seq,
      mode: plan.mode, phase: 'formal', difficulty: plan.difficulty,
      condition: plan.condition, bank_version: plan.bank_version,
      occurred_at_utc: new Date(time).toISOString(), shanghai_date: shanghaiDate(time),
      event_type, ...fields,
    });
  }
  return {
    emit,
    finish(end_reason, fields = {}) {
      if (terminal) return false;
      terminal = true;
      const completed = end_reason === 'completed';
      const summary = {
        game, round_id: roundId, mode: plan.mode, difficulty: plan.difficulty,
        condition: plan.condition, bank_version: plan.bank_version, end_reason, completed,
        award_eligible: completed && plan.mode === 'practice',
        include_in_game_stats: completed && plan.mode === 'practice',
        ...fields,
      };
      if (plan.mode === 'observation') summary.points = 0;
      emit('round_end', { end_reason, outcome: completed ? 'completed' : 'interrupted', ...fields });
      onFinish?.(summary);
      return true;
    },
  };
}

export function button(label, action) {
  const node = document.createElement('button');
  node.type = 'button';
  node.textContent = label;
  node.addEventListener('click', action);
  return node;
}

export function gameFrame(root, title, onExit) {
  const section = document.createElement('section');
  section.className = 'edu-game';
  const heading = document.createElement('h2');
  heading.textContent = title;
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const body = document.createElement('div');
  const exit = button('结束本局', onExit);
  section.append(heading, status, body, exit);
  root.replaceChildren(section);
  return { status, body, exit };
}


const PUBLIC_CLIENT_PROBE = 'public-star-v15-client';
const PUBLIC_CLIENT_CHECK = 'public-star-v15-check';

function requestReply(target, message, timeout) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    function finish(accepted) {
      clearTimeout(timer);
      channel.port1.close();
      resolve(accepted);
    }
    const timer = setTimeout(() => finish(false), timeout);
    channel.port1.onmessage = event => finish(event.data === true);
    channel.port1.onmessageerror = () => finish(false);
    try {
      target.postMessage(message, [channel.port2]);
    } catch {
      finish(false);
    }
  });
}

// Only the current public game entry responds, even when an old entry imports new dependencies.
export function identifyPublicGameClient() {
  navigator.serviceWorker?.addEventListener('message', event => {
    if (event.data === PUBLIC_CLIENT_PROBE) event.ports[0]?.postMessage(true);
  });
}

export async function publicStarClientsCurrent() {
  const worker = navigator.serviceWorker?.controller;
  if (!worker || worker.state !== 'activated') return false;
  const accepted = await requestReply(worker, PUBLIC_CLIENT_CHECK, 1500);
  return accepted && navigator.serviceWorker.controller === worker;
}

// Keep the existing worker script URL so installed public tabs can update in place.
export function prepareOfflineGames() {
  const status = document.getElementById('public-offline-status');
  const worker = navigator.serviceWorker;
  if (!status) return;
  const script = new URL('./games-common.js', import.meta.url).href;
  status.hidden = false;
  if (!worker) return;
  const checkController = () => {
    if (worker.controller?.scriptURL === script) worker.controller.postMessage('public-offline-status');
  };
  worker.addEventListener('message', ({ data, source }) => {
    if (source === worker.controller && data === 'public-offline-ready') {
      status.textContent = '离线游戏文件已就绪。此浏览器保留游戏文件和存档时，断网可以刷新并继续。首次打开需要联网。';
    }
  });
  worker.addEventListener('controllerchange', checkController);
  checkController();
  void worker.register(script, { type: 'module', updateViaCache: 'none' })
    .catch(() => { /* The initial message explains the online requirement. */ });
}

// The welcome page needs the family code online, so the public offline game is retired.
// Installed public workers update to this script, drop their caches, unregister and
// reload the pages they served, which then load the welcome page from the network.
export const RETIRED_PUBLIC_CACHE_PREFIX = 'star-garden-offline-';
if (typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope) {
  self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
  self.addEventListener('activate', event => event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(RETIRED_PUBLIC_CACHE_PREFIX)) await caches.delete(name);
    }
    const pages = await self.clients.matchAll({ type: 'window' });
    await self.registration.unregister();
    await Promise.allSettled(pages.map(page => page.navigate(page.url)));
  })()));
}
