import { DINO_CARD_POOL } from './dino-album.js';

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

if (typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope) {
  const scope = self.registration.scope;
  const cachePrefix = 'star-garden-offline-';
  const cacheGeneration = 20;
  const cacheName = `${cachePrefix}v${cacheGeneration}-parent-controls:${scope}`;
  const paths = [
    '', 'style.css', 'game.js', 'lobby-host.js', 'games-common.js',
    'family.js', 'progress.js', 'puzzles.js', 'library.js', 'rewards.js', 'reward-view.js',
    'dino.js', 'dino-view.js', 'dino-album.js',
    'egg-delivery.js', 'egg-delivery-view.js', 'insect-light.js', 'insect-light-view.js',
    'number-detective.js', 'number-detective-view.js',
    ...[
      'manifest', 'membership', 'membership6-new', 'warmup', 'easy', 'medium', 'hard',
      'easy6', 'medium6', 'hard6', 'easy6-new', 'medium6-new', 'hard6-new',
      'dino-two', 'dino-three', 'dino-wide', 'dino-two-ext', 'dino-three-ext',
      'dino-two-observe', 'dino-three-observe', 'egg-routes', 'insect-sequences', 'detective-questions',
    ].map(name => `library/${name}.js`),
    ...['dino', 'fern', 'nest', 'pond', 'rocks'].map(name => `media/egg/${name}.svg`),
    ...[...DINO_CARD_POOL.shared, ...DINO_CARD_POOL.exclusive].flatMap(id => [
      `media/dino/${id}.webp`, `media/dino/voice/${id}.mp3`,
    ]),
    'media/insect/ladybug.svg', 'media/insect/dragonfly.svg', 'media/insect/bee.svg',
    ...PUBLIC_STAR_ASSETS,
  ];
  const assets = new Set(paths.map(path => new URL(path, scope).href));
  const index = new URL('index.html', scope).href;
  const credits = new URL('media/constellations/credits.html', scope).href;
  const canonicalCredits = new URL('media/constellations/credits', scope).href;
  const mime = {
    html: /^text\/html$/, css: /^text\/css$/, js: /^(text|application)\/javascript$/,
    txt: /^text\/plain$/, webp: /^image\/webp$/, mp3: /^audio\/mpeg$/, svg: /^image\/svg\+xml$/,
  };

  async function fetchAsset(url) {
    const isCredits = url === credits;
    const response = await fetch(url, { credentials: 'omit', redirect: isCredits ? 'follow' : 'error', cache: 'reload' });
    const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
    const extension = url === scope ? 'html' : url.split('.').at(-1);
    if (response.status !== 200 || !mime[extension].test(type) ||
        (isCredits && response.url !== credits && response.url !== canonicalCredits) ||
        (url === scope && !(await response.clone().text()).includes('id="public-offline-status"'))) {
      throw new Error('Invalid public game asset: ' + url);
    }
    // The credits navigation can use the original cache key after Sites canonicalizes its URL.
    if (isCredits) return new Response(response.body, {
      status: 200, headers: { 'Content-Type': response.headers.get('Content-Type') },
    });
    return response;
  }

  self.addEventListener('install', event => event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    try {
      const writes = await Promise.allSettled([...assets].map(async url => cache.put(url, await fetchAsset(url))));
      for (const result of writes) if (result.status === 'rejected') throw result.reason;
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
    await self.skipWaiting();
  })()));

  async function clearPreviousCaches() {
    for (const name of await caches.keys()) {
      if (!name.startsWith(cachePrefix) || name.slice(name.indexOf(':') + 1) !== scope) continue;
      const generation = /^v([0-9]+)(?:-|:)/.exec(name.slice(cachePrefix.length));
      if (generation && Number(generation[1]) < cacheGeneration) await caches.delete(name);
    }
  }

  self.addEventListener('activate', event => event.waitUntil((async () => {
    await self.clients.claim();
    await clearPreviousCaches();
  })()));

  async function publicWindows() {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    return windows.filter(client => {
      const url = new URL(client.url);
      url.hash = '';
      url.search = '';
      return url.href === scope || url.href === index;
    });
  }

  async function verifyPublicWindows(sender) {
    const windows = await publicWindows();
    if (!windows.some(client => client.id === sender)) return false;
    const responses = await Promise.all(windows.map(client => requestReply(client, PUBLIC_CLIENT_PROBE, 650)));
    if (!responses.every(Boolean)) return false;
    const rechecked = await publicWindows();
    return rechecked.length === windows.length && rechecked.every(client => windows.some(before => before.id === client.id));
  }

  self.addEventListener('message', event => {
    if (event.data === PUBLIC_CLIENT_CHECK && event.ports[0]) {
      event.waitUntil(verifyPublicWindows(event.source?.id)
        .catch(() => false).then(accepted => event.ports[0].postMessage(accepted)));
      return;
    }
    if (event.data !== 'public-offline-status') return;
    event.waitUntil((async () => {
      // A request handled by the outgoing worker can reopen its cache while
      // control changes. Sweep the same scope again on the ready handshake.
      await clearPreviousCaches();
      const cache = await caches.open(cacheName);
      if ((await cache.keys()).length === assets.size) event.source?.postMessage('public-offline-ready');
    })());
  });

  self.addEventListener('fetch', event => {
    const { request } = event;
    if (request.method !== 'GET' || request.headers.has('Authorization')) return;
    const url = new URL(request.url);
    url.hash = '';
    const shell = request.mode === 'navigate' && (url.href === scope || url.href === index);
    if (!shell && !assets.has(url.href)) return;
    event.respondWith((async () => {
      const asset = shell ? scope : url.href;
      const response = await (await caches.open(cacheName)).match(asset) ?? await fetchAsset(asset);
      const range = request.headers.get('Range');
      return range && asset.endsWith('.mp3') ? audioRange(response, range) : response;
    })());
  });
}

async function audioRange(response, range) {
  const body = await response.arrayBuffer();
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = match?.[1] ? Number(match[1]) : Math.max(0, body.byteLength - Number(match?.[2]));
  const end = match?.[1] && match[2] ? Math.min(Number(match[2]), body.byteLength - 1) : body.byteLength - 1;
  if (!match || !(start <= end && end < body.byteLength)) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${body.byteLength}` } });
  }
  return new Response(body.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': 'audio/mpeg',
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${body.byteLength}`,
      'Accept-Ranges': 'bytes',
    },
  });
}
