import { dayMs, shanghaiDate } from './events.js';
import { clearProfileQueues, createGameQueue, directFamily, localGrantClosed, privateApi, profilePrefix } from './client.js';

const eventTypes = {
  item_presented: 'present', preview_started: 'preview', preview_hidden: 'hide',
  route_review: 'review', step: 'step', hint: 'hint', trial_presented: 'present',
  trial_result: 'answer', answer: 'answer', item_interrupted: 'answer', round_end: 'end',
};
const outcomes = {
  correct: 'correct', incorrect: 'incorrect', order_error: 'incorrect',
  omission: 'unanswered', commission: 'incorrect', invalid_timing: 'missing', interrupted: 'interrupted',
};
const reasons = {
  completed: 'completed', timeout: 'timeout', manual_exit: 'manual',
  page_hidden: 'hidden', parent_pause: 'manual', reload: 'recovered', unsafe_resume: 'recovered',
};

export function mapRendererEvent(event, { plan, item }) {
  const observation = plan.mode === 'observation';
  const common = {
    bank_version: event.bank_version ?? plan.bank_version, condition: plan.condition, difficulty: plan.difficulty,
    item_id: event.item_id ?? event.interrupted_item ?? item,
    presentation_order: event.trial ?? event.presentation_order ?? plan.presentation_order ?? 1,
    phase: observation ? 'formal' : 'practice', category: observation ? 'observation' : 'play',
    ...(observation ? { frozen_ref: event.pair_id ?? plan.pair_id ?? item } : {}),
    event_type: eventTypes[event.event_type], occurred_at_utc: event.occurred_at_utc,
    outcome: outcomes[event.outcome], end_reason: reasons[event.end_reason], active_ms: event.active_ms,
    ...(event.hint === 'not_applicable' ? { hint: { status: 'not_applicable' } }
      : event.event_type === 'hint' || event.event_type === 'route_review'
        ? { hint: { status: 'shown', type: 'visual', ...(event.event_type === 'route_review' ? { reviewed: true } : {}) } } : {}),
  };
  const compact = record => Object.fromEntries(Object.entries(record).filter(([, value]) => value != null));
  let details;
  if (event.game === 'egg-delivery') {
    details = { route: common.item_id, route_length: event.route_length, turns: event.turns,
      branches: event.branches, step: event.step, expected_step: event.expected_step,
      actual_step: event.actual_step, expected_direction: event.expected, direction: event.response,
      sequence_error: event.event_type === 'step'
        ? (event.outcome === 'order_error' || event.outcome === 'incorrect') : undefined,
      correct_steps: event.correct_steps, prefix_correct: event.prefix_correct,
      first_error_step: event.first_error_step, valid_routes: event.valid_routes, total_routes: event.total_routes };
    if (event.response) common.response = { action: 'select', choice: event.response };
  } else if (event.game === 'insect-light') {
    details = { trial: event.trial, target: event.target === 'stop' ? 'no_go' : event.target,
      opportunity: event.effective_opportunity, clicked: event.response == null ? undefined : event.response === 'tap',
      presentation_ms: event.presentation_ms, window_ms: event.response_window_ms, reaction_ms: event.reaction_ms };
    if (event.response) common.response = { action: event.response };
  } else if (event.question_type === 'tray_compare' || event.question_type === 'tray_count') {
    details = { kind: event.question_type, level: event.level, counts: event.counts, watch_ms: event.watch_ms,
      selection: event.question_type === 'tray_compare' ? event.response ?? undefined : undefined,
      guesses: event.guess, exact: event.exact };
    if (event.question_type === 'tray_compare' && event.response != null) {
      common.response = { action: 'select', selection: event.response };
    } else if (event.guess) {
      common.response = { action: 'enter', values: event.guess };
    }
  } else {
    const kinds = { quantity: 'quantity_match', comparison: 'comparison', 'number-line': 'number_line' };
    details = { kind: kinds[event.question_type], min: event.range?.[0], max: event.range?.[1],
      ticks: event.labels, distractors: event.options?.filter(value => value !== event.answer),
      target: event.target ?? event.answer, selection: event.response, absolute_error: event.absolute_error };
    if (event.response != null) common.response = { action: 'select', selection: event.response };
  }
  return { ...compact(common), details: compact(details) };
}

export const grantKey = 'synthetic-game-grant';

// Read the family save and warm the play modules before leaving the password
// dialog, so the lobby opens ready to play.
export async function warmFamilyPlay(grant, report = () => {}, { signal } = {}) {
  if (!grant?.account || !grant.token) return;
  const checkActive = () => { if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError'); };
  checkActive();
  report(20, '正在读取家庭档案');
  const key = profilePrefix(grant.profile) + 'account:sudoku-star-garden-v6';
  let createAccountSync;
  try {
    ({ createAccountSync } = await import('/account-sync.js'));
  } catch (error) {
    // A root page is outside the /play service-worker scope. When fully offline,
    // trust only the profile/epoch-scoped, previously serialized family cache.
    if (!navigator.onLine) {
      try {
        const record = JSON.parse(localStorage.getItem(key) ?? 'null');
        const archive = JSON.parse(record?.local ?? 'null');
        if (record?.epoch === grant.epoch && archive?.version === 4 && archive.rounds && archive.protection && archive.rewards) {
          report(68, '正在读取本机缓存档案');
          return;
        }
      } catch { /* Corrupt or stale cache must go through normal online recovery. */ }
    }
    throw error;
  }
  const api = privateApi({ token: grant.token, timeout: 12_000 });
  const accountSync = createAccountSync({
    request(path, method, body) {
      if (directFamily() && path === '/game/play-state' && method === 'PUT') body = { ...body, epoch: grant.epoch };
      return api(path, method, body);
    },
    grant, key, beforeAdopt: () => {}, changed: () => {},
  });
  try {
    const ready = await accountSync.sync();
    if (ready === false) throw new Error(accountSync.notice() || '家庭档案没有读完');
  } catch (error) {
    const cached = accountSync.storage.getItem(key);
    if (!networkFailed(error) || !cached) throw error;
    const { readFamily } = await import('/play/family.js');
    readFamily(cached, false);
    report(68, '正在读取本机缓存档案');
  }
  checkActive();
  // The /play service worker cannot satisfy a preload requested by the root
  // password page. A valid local archive can still be opened through /play/.
  if (!navigator.onLine) return;
  report(78, '正在准备游戏');
  await new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = '/play/game.js';
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      link.remove();
      if (error) reject(error);
      else resolve();
    };
    const aborted = () => finish(new DOMException('The operation was aborted', 'AbortError'));
    const timer = setTimeout(() => finish(new Error('game_module_preload_timeout')), 10_000);
    signal?.addEventListener('abort', aborted, { once: true });
    checkActive();
    link.onload = () => finish();
    link.onerror = () => finish(new Error('game_module_preload_failed'));
    document.head.append(link);
  });
  report(100, '正在进入游戏');
}
export const pairedGrantKey = 'synthetic-paired-device';
const pairedPrefix = grant => profilePrefix(grant.profile) + 'paired:' + grant.queue_scope + ':';
export function clearGameGrant(grant, { discardQueue = true } = {}) {
  const scope = grant.queue_scope;
  if (discardQueue) {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('private-synthetic-v1:' + scope + ':')) localStorage.removeItem(key);
    }
  }
  for (const key of Object.keys(sessionStorage)) {
    if (key === 'synthetic-rounds:' + scope || key === 'synthetic-limits:' + scope ||
        key === 'synthetic-offset:' + scope || key === 'synthetic-paused:' + scope ||
        key.startsWith('synthetic-game:' + scope + ':')) {
      sessionStorage.removeItem(key);
    }
  }
  if (grant.paired) {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(pairedPrefix(grant))) localStorage.removeItem(key);
    }
    const saved = JSON.parse(localStorage.getItem(pairedGrantKey) ?? 'null');
    if (saved?.queue_scope === scope) localStorage.removeItem(pairedGrantKey);
  } else sessionStorage.removeItem(grantKey);
}

const interruptedRequest = error => error.status == null &&
  (['TimeoutError', 'AbortError'].includes(error.name) ||
    /^(?:fetch is aborted|the operation was aborted|the (?:fetch|operation) was aborted due to timeout|signal timed out)\.?$/i.test(error.message));
const networkFailed = error => interruptedRequest(error) || (error.status == null && error instanceof TypeError);
const syncStatus = '正在同步家庭档案…';
const retryDelays = [350, 1000];
const retryableSyncRequest = path => ['/game/limits', '/game/play-state', '/game/check', '/game/events', '/game/rounds'].includes(path) ||
  /^\/game\/rounds\/[^/]+\/attach$/.test(path);
const definiteStartRefusals = new Set([
  'daily_limit', 'round_conflict', 'round_revoked',
  'invalid_input', 'invalid_field', 'missing_observation_signature',
  'observation_unavailable', 'observation_seen',
  'unauthenticated', 'wrong_role', 'account_sync_disabled',
  'collection_disabled', 'consent_revoked', 'consent_required', 'session_revoked',
  'game_paused',
]);

async function prepareOfflineShell() {
  const workers = navigator.serviceWorker;
  if (!workers) throw new Error('offline_shell_unavailable');
  const registration = await workers.register('/play/offline-worker.js', { updateViaCache: 'none' });
  // An already-controlling worker still has to be checked. Otherwise the page
  // keeps the previous shell, including the login bar and the old tap handling.
  void registration.update();
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (!worker || worker.state === 'activated') return;
  await new Promise((resolve, reject) => {
    function changed() {
      if (!['activated', 'redundant'].includes(worker.state)) return;
      worker.removeEventListener('statechange', changed);
      if (worker.state === 'activated') resolve();
      else reject(new Error('offline_shell_unavailable'));
    }
    worker.addEventListener('statechange', changed);
    changed();
  });
}

async function launch(status) {
  if (!globalThis.isSecureContext) {
    status.textContent = '局域网私库游戏需要设备信任的 HTTPS，才可在此设备保存并续传流水。';
    return;
  }
  const grant = JSON.parse(sessionStorage.getItem(grantKey) ?? localStorage.getItem(pairedGrantKey) ?? 'null');
  if (!grant) {
    // Unified formal entry is the site root. Keep /parent email play as a secondary path only.
    const next = '/play/' + (/^#[a-z][a-z-]{0,31}$/.test(location.hash) ? location.hash : '');
    status.textContent = '请先在家庭登录页输入家庭密码。';
    location.replace('/?next=' + encodeURIComponent(next));
    return;
  }
  const joinPath = grant.entry_public_id ? '/join/?e=' + encodeURIComponent(grant.entry_public_id)
    : grant.entry_root ? '/' : '/';
  const returnToJoin = () => {
    status.textContent = '请先在家庭登录页输入家庭密码。';
    const next = '/play/' + (/^#[a-z][a-z-]{0,31}$/.test(location.hash) ? location.hash : '');
    location.replace(joinPath === '/' ? '/?next=' + encodeURIComponent(next) : joinPath + location.hash);
  };
  const shell = document.getElementById('private-shell');
  const savePrefix = grant.profile
    ? profilePrefix(grant.profile) + (grant.account ? 'account:' : '')
    : 'synthetic-game:' + grant.queue_scope + ':';
  const offsetStorage = (grant.account || grant.paired) ? localStorage : sessionStorage;
  const offsetKey = grant.account
    ? savePrefix + 'clock-offset'
    : (grant.paired ? pairedPrefix(grant) : '') + 'synthetic-offset:' + grant.queue_scope;
  const api = privateApi({ token: grant.token, timeout: 12_000 });
  // Verified server-to-device clock offset persisted across reloads.
  let serverOffset = (() => {
    try {
      const saved = JSON.parse(offsetStorage.getItem(offsetKey) ?? 'null');
      if (saved && (!grant.account || saved.epoch === grant.epoch) && Number.isFinite(saved.offset)) return saved.offset;
    } catch { /* Re-measured on the next server response. */ }
    return null;
  })();
  async function send(path, method, body) {
    const sentAt = Date.now();
    const result = await api(path, method, body);
    const serverAt = Date.parse(result?.server_now_utc ?? '');
    if (Number.isFinite(serverAt)) {
      serverOffset = Math.round(serverAt - (sentAt + Date.now()) / 2);
      try {
        offsetStorage.setItem(offsetKey, JSON.stringify({
          ...(grant.account ? { epoch: grant.epoch } : {}),
          offset: serverOffset,
        }));
      } catch { /* In-memory offset still serves this page. */ }
    }
    return result;
  }
  let revoked = false;
  let assetUnavailable = false;
  let retrying = 0;
  let statusBeforeRetry;
  const closed = () => revoked || localGrantClosed(localStorage, grant) || Date.parse(grant.expires_at) <= Date.now() ||
    (grant.paired && JSON.parse(localStorage.getItem(pairedGrantKey) ?? 'null')?.queue_scope !== grant.queue_scope);

  async function request(path, method, body) {
    if (directFamily() && path === '/game/play-state' && method === 'PUT') body = { ...body, epoch: grant.epoch };
    if (!grant.account || !retryableSyncRequest(path)) return send(path, method, body);
    // Save writes and event batches keep their original IDs and payloads when a receipt is lost.
    let retry = 0;
    try {
      for (;;) {
        try { return await send(path, method, body); }
        catch (error) {
          // A timed-out save is still running on the server. Retrying it piles onto the same lock.
          if (error.message !== 'store_busy' || retry === retryDelays.length || !navigator.onLine || closed()) throw error;
          if (retry === 0 && retrying++ === 0) {
            statusBeforeRetry = status.textContent;
            if (!assetUnavailable) status.textContent = syncStatus;
          }
          const delay = retryDelays[retry++];
          await new Promise(resolve => setTimeout(resolve, delay));
          if (!navigator.onLine || closed()) throw error;
        }
      }
    } finally {
      if (retry && --retrying === 0 && status.textContent === syncStatus) status.textContent = statusBeforeRetry;
    }
  }
  const stableSaveKey = savePrefix + 'sudoku-star-garden-v6';
  let accountSync;
  const grantStorage = grant.paired ? localStorage : sessionStorage;
  const prefix = grant.paired ? pairedPrefix(grant) : '';
  const pauseKey = prefix + 'synthetic-paused:' + grant.queue_scope;
  const slotKey = prefix + 'slots';
  const ticketKey = roundId => prefix + 'ticket:' + roundId;
  const spentKey = slot => prefix + 'spent:' + slot.slot_id;
  const availableSlot = game => {
    if (!grant.paired || !navigator.locks) return;
    const now = new Date().toISOString();
    return JSON.parse(localStorage.getItem(slotKey) ?? '[]').find(slot =>
      slot.game === game && slot.day === shanghaiDate(now) && now >= slot.issued_at &&
      !localStorage.getItem(spentKey(slot)));
  };
  let paused = JSON.parse(grantStorage.getItem(pauseKey) ?? '{}');
  let limits;
  let offline = false;
  function setOffline(value, pauseChanged = false) {
    const changed = offline !== value;
    offline = value;
    if (grant.account && (changed || pauseChanged)) window.dispatchEvent(new Event('account-availability'));
  }
  const recordLimits = value => {
    limits = value;
    const next = Object.fromEntries(Object.entries(value.games).map(([game, row]) => [game, row.paused]));
    const pauseChanged = Object.keys(next).some(game => Boolean(next[game]) !== Boolean(paused[game]));
    paused = next;
    grantStorage.setItem(pauseKey, JSON.stringify(paused));
    setOffline(false, pauseChanged);
  };
  const stateKey = prefix + "synthetic-rounds:" + grant.queue_scope;
  const readTicket = id => JSON.parse(localStorage.getItem(ticketKey(id)) ?? "null");
  const expiredRounds = new Set();
  const expiryNotice = () => expiredRounds.size ? " · " + expiredRounds.size + " 局离家待送已过期，已丢弃" : "";
  const queue = createGameQueue({ request, storage: localStorage, scope: grant.queue_scope, expiresAt: grant.expires_at,
    profile: grant.profile, epoch: grant.epoch, recoverProfile: grant.account && grant.collect,
    roundKeepUntil(id) {
      if (!grant.paired) return;
      const ticket = readTicket(id);
      if (ticket) return Date.parse(ticket.started_at) + 7 * dayMs;
      const states = JSON.parse(grantStorage.getItem(stateKey) ?? "[]");
      return states.find(([, state]) => state.round.round_id === id)?.[1].keepUntil;
    },
    onExpiredRound(id) {
      const saved = new Map(JSON.parse(grantStorage.getItem(stateKey) ?? '[]'));
      for (const [localId, state] of saved) {
        if (state.round.round_id !== id) continue;
        state.ended = true;
        rounds.set(localId, state);
        grantStorage.setItem(stateKey, JSON.stringify([...saved]));
        break;
      }
      localStorage.removeItem(ticketKey(id));
      expiredRounds.add(id);
    },
    async beforeBatch(events, discardRound) {
      if (grant.account) {
        for (const id of new Set(events.map(event => event.round_id))) {
          try {
            const attached = await request('/game/rounds/' + id + '/attach', 'POST', {});
            if (attached.collect === false) discardRound(id);
          } catch (error) {
            if (error.status !== 404) throw error;
            discardRound(id);
          }
        }
        return;
      }
      if (!grant.paired) return;
      for (const id of new Set(events.map(event => event.round_id))) {
        const key = ticketKey(id);
        const ticket = readTicket(id);
        if (!ticket) continue;
        let receipt;
        try {
          receipt = await request('/game/away-rounds', 'POST', ticket);
        } catch (error) {
          if (error.status !== 409 || error.message !== "away_window_expired") throw error;
          discardRound(id);
          continue;
        }
        if (receipt.round_id !== id) throw new Error('inconsistent_round_receipt');
        localStorage.removeItem(key);
      }
    },
  });
  if (localGrantClosed(localStorage, grant) || Date.parse(grant.expires_at) <= Date.now()) {
    queue.discard();
    clearGameGrant(grant);
    if (grant.entry) {
      returnToJoin();
      return;
    }
    document.getElementById('session-bar')?.removeAttribute('hidden');
    status.textContent = '无法确认游戏会话。请联网后刷新，或向家长重新申请。';
    return;
  }
  // Keep the lobby unavailable until its archive and initial quota are ready.
  shell.hidden = true;
  shell.inert = true;
  let shellReady = true;
  if (!offline) void prepareOfflineShell().catch(() => { shellReady = false; });
  document.getElementById('paired-entry').hidden = !grant.paired;
  const rounds = new Map(JSON.parse(grantStorage.getItem(stateKey) ?? '[]'));
  const sudokuPreviews = new Map();
  function saveState(id) {
    const saved = new Map(JSON.parse(grantStorage.getItem(stateKey) ?? '[]'));
    saved.set(id, rounds.get(id));
    grantStorage.setItem(stateKey, JSON.stringify([...saved]));
  }
  function getRound(id) {
    if (grant.paired) {
      const saved = new Map(JSON.parse(grantStorage.getItem(stateKey) ?? '[]')).get(id);
      const cached = rounds.get(id);
      if (saved && (!cached || saved.seq > cached.seq || (saved.ended && !cached.ended))) rounds.set(id, saved);
    }
    return rounds.get(id);
  }
  const pendingStarts = new Set();
  const refusedStarts = new Map();
  function revoke() {
    revoked = true;
    accountSync?.clear();
    queue.discard();
    clearGameGrant(grant);
    shell.hidden = shell.inert = true;
    if (grant.entry) {
      returnToJoin();
      return;
    }
    status.textContent = directFamily() ? '会话已失效。请切换玩法账号后重新登录。'
      : grant.account ? '会话已失效，旧待送改动已丢弃。请返回家长私库。' : '会话已失效，请返回家长私库。';
  }
  let readingLimits;
  let quotaVersion = 0;

  function updateQuota(game, state) {
    const { daily_limit, observation_limit, paused, remaining, shanghai_date, reset_at = null } = state;
    recordLimits({ shanghai_date, games: { ...limits?.games,
      [game]: { daily_limit, observation_limit, paused, remaining, reset_at } } });
    quotaVersion++;
  }
  function refreshLimits() {
    const version = quotaVersion;
    readingLimits ??= request('/game/limits').then(value => {
      if (version !== quotaVersion) return;
      recordLimits(value);
    })
      .catch(error => {
        if (error.message === 'session_revoked' && grant.account) {
          clearProfileQueues(localStorage, grant.profile, { epoch: grant.epoch + 1 });
        }
        if ([401, 403].includes(error.status)) revoke();
        else if (networkFailed(error)) setOffline(true);
        throw error;
      })
      .finally(() => { readingLimits = undefined; });
    return readingLimits;
  }
  void refreshLimits().catch(() => {});

  let refreshingSlots;
  let slotsRefreshed = 0;
  function refreshSlots() {
    if (!grant.paired || (slotsRefreshed && Date.now() - slotsRefreshed < 60_000)) return;
    refreshingSlots ??= request('/game/away-slots', 'POST').then(slots => {
      if (closed()) return;
      localStorage.setItem(slotKey, JSON.stringify(slots));
      slotsRefreshed = Date.now();
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(prefix + 'ticket:')) {
          const ticket = JSON.parse(localStorage.getItem(key) ?? 'null');
          if (ticket && Date.parse(ticket.started_at) + 7 * dayMs < Date.now()) localStorage.removeItem(key);
        }
        if (key.startsWith(prefix + 'spent:') && localStorage.getItem(key) < shanghaiDate(new Date().toISOString())) {
          localStorage.removeItem(key);
        }
      }
    }).finally(() => { refreshingSlots = undefined; });
    return refreshingSlots;
  }

  function offlineStatus() {
    if (accountSync) return '设备离线 · 可继续已缓存的普通局 · 档案和积分待联网确认';
    return (grant.paired ? '私库离线 · 已配对设备可按今日额度开普通局' : '私库离线 · 请联网后开新局') +
      (queue.pending() ? ' · ' + queue.pending() + ' 条事件待送' : '');
  }

  function syncFailure(error) {
    return '私库同步失败 · ' + (interruptedRequest(error) ? '连接超时，请检查网络后重试。' : error.message);
  }

  async function flush() {
    if (closed()) { revoke(); return; }
    try {
      const skipQueue = grant.account && (!grant.collect || (directFamily() && !queue.pending()));
      // A Sudoku first edit must reach the account transaction before later
      // local events can attach or the allowance can reflect the new round.
      const syncBeforeEvents = directFamily() && grant.account;
      if (syncBeforeEvents) {
        if (!await accountSync?.sync()) return;
        archiveReady = true;
      }
      const result = skipQueue ? { revoked: false } : await queue.flush();
      if (result.revoked) {
        revoke();
        return;
      } else {
        await refreshSlots();
        await refreshLimits();
        if (!syncBeforeEvents) await accountSync?.sync();
        revealIfReady();
      }
      if (!assetUnavailable) {
        status.textContent = accountSync ? (accountSync.notice() || (accountSync.pending() ? '档案待同步' :
          '家庭档案已同步' + (grant.collect ? ' · 行为采集已同意' : ' · 行为采集关闭'))) :
          (queue.pending() ? '私库事件待送' : '私库已连接 · 流水已同步' +
          (shellReady ? '' : ' · 离线资源未就绪，请保持联网')) + expiryNotice();
      }
    } catch (error) {
      if ([401, 403].includes(error.status)) { revoke(); return; }
      if (!navigator.onLine) setOffline(true);
      if (!closed() && networkFailed(error) && !interruptedRequest(error) && !offline) {
        try { await refreshLimits(); } catch { /* Keep the last authenticated quota during an outage. */ }
      }
      if (!closed() && !assetUnavailable) status.textContent =
        (networkFailed(error) && (!navigator.onLine || (offline && !interruptedRequest(error)))
          ? offlineStatus() : syncFailure(error)) + expiryNotice();
    }
  }

  function emit(localId, event) {
    const state = getRound(localId);
    if (closed() || !state || state.ended || state.keepUntil < Date.now()) return;
    if (state.provisional && !state.firstMove) {
      state.firstMove = true;
      state.seq = state.collect ? 3 : 0;
      saveState(localId);
      void flush();
      return state.firstEventId; // The account write persists the first action and its opening events.
    }
    if (grant.account && (!grant.collect || state.collect === false)) {
      if (event.event_type === 'end') {
        state.ended = true;
        saveState(localId);
      }
      return;
    }
    const { round } = state;
    const seq = state.seq + 1;
    const envelope = {
      ...(state.observation ?? { phase: 'practice', category: 'play' }), bank_version: state.bankVersion,
      ...(round.game === 'sudoku' && event.item_id && { presentation_order: 1 }),
      occurred_at_utc: new Date().toISOString(), ...event,
      round_id: round.round_id,
      event_id: grant.account ? crypto.randomUUID() : round.round_id + '-' + seq,
      seq, schema_version: 1,
    };
    try {
      queue.enqueue(envelope, round, { keepUntil: state.keepUntil });
      state.seq = seq;
      state.ended = event.event_type === 'end';
      saveState(localId);
      if (grant.paired) status.textContent = (offline ? '私库离线' : '私库') + ' · ' + queue.pending() + ' 条事件待送';
      void flush();
      return envelope.event_id;
    } catch (error) {
      status.textContent = '私库事件未保存 · ' + error.message;
    }
  }

  const priorSave = sessionStorage.getItem('synthetic-game:' + grant.queue_scope + ':sudoku-star-garden-v6');
  if (grant.profile && !grant.account && priorSave && !localStorage.getItem(stableSaveKey)) {
    localStorage.setItem(stableSaveKey, priorSave);
  }

  function remember(localId, result, { plan, item, bankVersion, keepUntil, unconsumed = false } = {}) {
    const { round_id, game, mode } = result;
    if (rounds.has(localId)) {
      const existing = rounds.get(localId);
      if (existing.ended && !result.ended && grant.account && (!grant.collect || existing.collect === false)) {
        existing.ended = false;
        saveState(localId);
      }
      if (unconsumed && !existing.ended && !result.ended && !result.provisional && !existing.unconsumed) {
        existing.unconsumed = true;
        saveState(localId);
      }
      return;
    }
    plan = result.plan ?? plan;
    item = plan?.item_id ?? plan?.route?.id ?? item;
    const observation = mode === 'observation' && plan ? {
      phase: 'formal', category: 'observation', difficulty: plan.difficulty, condition: plan.condition,
      item_id: item, frozen_ref: plan.pair_id ?? item, presentation_order: plan.presentation_order ?? 1,
    } : null;
    rounds.set(localId, { round: { round_id, game, mode }, seq: result.last_seq ?? 0,
      ended: result.ended, collect: result.collect, ...(result.provisional && { provisional: true }),
      day: result.start_shanghai_date ?? null,
      startedAt: result.started_at_utc ? Date.parse(result.started_at_utc) : null,
      deadline: result.deadline_utc ? Date.parse(result.deadline_utc) : null,
      ...(result.first_event_id && { firstEventId: result.first_event_id }),
      ...(unconsumed && !result.ended && !result.provisional ? { unconsumed: true } : {}),
      bankVersion: plan?.bank_version ?? bankVersion, observation, keepUntil,
      ...(plan ? { plan, item } : {}) });
    if (!result.provisional) saveState(localId);
  }

  const pendingResume = new Set();
  function activeRows(saved) {
    return (saved?.protection?.rounds ?? []).filter(row => !row.end_reason && !row.migrated && !row.imported_play &&
      (row.plan || row.trays || row.round_id === saved.dino?.run?.id ||
        Object.values(saved.rounds ?? {}).some(round => round?.id === row.round_id) ||
        (grant.account && Object.values(saved.queuedRounds ?? {}).flat().some(round => round.id === row.round_id))));
  }
  function expectResume(saved) {
    for (const row of activeRows(saved)) pendingResume.add(row.round_id);
  }

  async function attachSaved(saved) {
    const active = activeRows(saved);
    if (!offline) await Promise.all(active.filter(row => !rounds.has(row.round_id) ||
      (grant.account && rounds.get(row.round_id)?.ended && (!grant.collect || rounds.get(row.round_id)?.collect === false))).map(async row => {
      try {
        const roundId = 'ui-' + row.round_id.replaceAll(':', '-');
        const result = await request('/game/rounds/' + roundId + '/attach', 'POST', {});
        const savedPlan = row.plan ?? row.trays ?? row.observation_plan;
        remember(row.round_id, result, { plan: savedPlan, item: row.item_ids?.[0] ?? savedPlan?.condition ?? row.observation_plan?.item,
          bankVersion: row.game === 'sudoku' ? 'sudoku-catalog' : row.game === 'egg-delivery' ? 'egg-memory-v1' : 'dino-v10' });
      } catch (error) {
        if (grant.account) throw error;
      }
    }));
  }
  let accountSyncReady = Promise.resolve(true);
  if (grant.account) {
    if (!navigator.locks) throw new Error('当前浏览器无法安全同步档案。');
    const { createAccountSync } = await import('/account-sync.js');
    accountSync = createAccountSync({
      request, grant, key: stableSaveKey,
      beforeAdopt: async (snapshot) => {
        expectResume(snapshot);
        try {
          await attachSaved(snapshot);
        } catch (error) {
          if ([401, 403].includes(error.status)) { revoke(); return; }
          if (networkFailed(error)) setOffline(true);
          else if (!closed()) status.textContent = syncFailure(error) + expiryNotice();
        } finally {
          if (!offline) pendingResume.clear();
          if (!closed()) window.dispatchEvent(new Event('family-sync'));
        }
      },
      changed: ({ rejected = false } = {}) => {
        if (accountSync.notice()) status.textContent = accountSync.notice();
        window.dispatchEvent(new CustomEvent('family-sync', { detail: { rejected } }));
      } });
    const cached = accountSync.storage.getItem(stableSaveKey);
    if (cached) {
      try { expectResume(JSON.parse(cached)); } catch { /* A damaged cache is replaced by the sync below. */ }
    }
    if (!offline) {
      if (!cached) status.textContent = syncStatus;
      accountSyncReady = accountSync.sync().then(ready => {
        if (ready === false && !accountSync.storage.getItem(stableSaveKey)) {
          document.getElementById('session-bar')?.removeAttribute('hidden');
          status.textContent = accountSync.notice() || '请联网加载此家庭档案。';
          return false;
        }
        return true;
      }).catch(error => {
        if ([401, 403].includes(error.status)) { revoke(); return; }
        if (networkFailed(error)) {
          if (!cached) {
            document.getElementById('session-bar')?.removeAttribute('hidden');
            status.textContent = '请联网加载此家庭档案。';
            shell.hidden = shell.inert = true;
            return false;
          }
          setOffline(true);
          return true;
        }
        if (!cached && !accountSync.storage.getItem(stableSaveKey)) {
          document.getElementById('session-bar')?.removeAttribute('hidden');
          status.textContent = syncFailure(error);
          shell.hidden = shell.inert = true;
          return false;
        }
        if (!closed()) status.textContent = syncFailure(error) + expiryNotice();
        return true;
      });
    } else if (!cached) {
      document.getElementById('session-bar')?.removeAttribute('hidden');
      status.textContent = '请联网加载此家庭档案。';
      shell.hidden = shell.inert = true;
      return;
    }
  }
  let saved;
  if (!grant.account) {
    try { saved = JSON.parse(localStorage.getItem(stableSaveKey)); } catch { /* Save validation runs in game.js. */ }
    await attachSaved(saved);
  }

  const { chargesStart } = await import('/play/games-common.js');
  function importedStarts(game) {
    if (!saved?.protection?.rounds.some(row => row.imported_play)) return 0;
    const day = shanghaiDate(new Date().toISOString());
    return saved.protection.rounds.filter(row => row.imported_play && row.game === game &&
      row.started_shanghai_date === day && chargesStart(row)).length;
  }

  const parentGrantKey = savePrefix + 'parent-grant';
  function parentGrant() {
    try {
      const ticket = JSON.parse(sessionStorage.getItem(parentGrantKey) ?? 'null');
      return ticket?.token && ticket.family_id && Date.parse(ticket.expires_at) > Date.now() + 30_000 ? ticket : null;
    } catch {
      return null;
    }
  }
  async function parentRequest(path, method, body) {
    const ticket = parentGrant();
    if (!ticket) throw Object.assign(new Error('parent_session_required'), { status: 401 });
    return privateApi({ timeout: 8000, headers: { 'x-sudoku-parent-grant': ticket.token } })(
      '/profiles/' + encodeURIComponent(grant.profile) + path, method, body);
  }

  globalThis.syntheticGame = {
    savePrefix,
    epoch: grant.epoch,
    storage: accountSync?.storage,
    account: grant.account,
    profile: grant.profile,
    collecting: grant.collect,
    sync: accountSync?.sync,
    parentGrant,
    clearParentGrant() { sessionStorage.removeItem(parentGrantKey); },
    async openParentGate(code) {
      if (closed()) throw Object.assign(new Error('session_revoked'), { status: 403 });
      const result = await privateApi({ token: grant.token, timeout: 12_000 })('/family/parent-gate', 'POST', { code });
      sessionStorage.setItem(parentGrantKey, JSON.stringify(result));
      return result;
    },
    parentRequest,
    async redeem(update, change) {
      try {
        if (!await accountSync.sync()) return accountSync.notice();
      } catch {
        return '请联网后兑换礼物。';
      }
      const result = await update(change);
      if (result) return result;
      try {
        return await accountSync.sync() ? null : accountSync.notice();
      } catch {
        return '兑换待联网确认。';
      }
    },
    closed,
    offline: () => offline,
    observationSaveKey: 'synthetic-game:' + grant.queue_scope + ':sudoku-observation',
    canResume: id => {
      if (closed()) return false;
      if (pendingResume.has(id)) return true;
      const state = getRound(id);
      return state && !state.ended && (state.keepUntil == null || state.keepUntil >= Date.now());
    },
    deadline: id => getRound(id)?.deadline,
    quota(game, mode) {
      const row = limits?.games[game];
      const held = mode !== 'observation' && Boolean(availableSlot(game)) ? 1 : 0;
      const localDay = shanghaiDate(new Date().toISOString());
      const serverDay = limits?.shanghai_date;
      const sameDay = serverDay === localDay || (!offline && serverDay > localDay);
      const online = serverDay && sameDay
        ? (mode === 'observation' ? row?.remaining.observation : (row?.remaining.play ?? row?.remaining.total)) : 0;
      const available = Math.max(0, (offline ? held : held + (online ?? 0)) - importedStarts(game));
      return { ...row, paused: closed() || Boolean(paused[game]), available };
    },
    // Deliver ended rounds before reading limits, so a released start is visible to the next start check.
    async refreshQuota() {
      if (closed() || offline) return;
      try {
        if (queue.pending() && (await queue.flush()).revoked) {
          revoke();
          return;
        }
        await accountSync?.sync();
        await readingLimits?.catch(() => {});
        await refreshLimits();
      } catch { /* Keep the last confirmed quota; the server still checks the start. */ }
    },
    atomicSudoku: directFamily() && grant.account,
    hasReservation: id => {
      const state = getRound(id);
      return Boolean(state?.unconsumed && !state.ended) || pendingStarts.has(id) || sudokuPreviews.has(id);
    },
    consumeReservation(id) {
      const preview = sudokuPreviews.get(id);
      if (preview) remember(id, preview, { bankVersion: 'sudoku-catalog' });
      pendingStarts.delete(id);
      const state = getRound(id);
      if (state?.unconsumed) {
        delete state.unconsumed;
        saveState(id);
      }
    },
    restoreReservation(id) {
      const state = getRound(id);
      if (!state || state.ended || state.provisional) return;
      state.unconsumed = true;
      saveState(id);
      pendingStarts.add(id);
    },
    async updateLobby(update, change, options) {
      if (closed()) {
        if (grant.entry) { returnToJoin(); return '请先在新家庭入口输入家庭密码。'; }
        return '会话已失效，请返回家长私库。';
      }
      if (options?.checkpoint !== false) return update(change, options);
      if (!closed() && !offline) {
        try { await refreshLimits(); } catch { /* Check the previously authorized device slots. */ }
      }
      return update((family, at, rollback) => {
        // Egg and insect observation selection is authoritative on the server. Let the
        // local planner supply a draft without reusing the browser's seen set.
        const obsRows = family.protection.rounds.filter(row =>
          (row.game === 'egg-delivery' || row.game === 'insect-light') &&
          row.mode === 'observation' && row.item_ids);
        const items = obsRows.map(row => row.item_ids);
        obsRows.forEach(row => { row.item_ids = []; });
        try { return change(family, at, rollback); }
        finally { obsRows.forEach((row, index) => { row.item_ids = items[index]; }); }
      }, options);
    },
    async reserve(localId, game, { plan, item, bankVersion, duration, mode, difficulty, signature } = {}) {
      if (closed()) {
        if (grant.entry) { returnToJoin(); return '请先在新家庭入口输入家庭密码。'; }
        return '会话已失效，请返回家长私库。';
      }
      if (importedStarts(game) && !this.quota(game, mode ?? plan?.mode).available) return '今天的开局次数已用完。';
      const ticket = {
        round_id: 'ui-' + localId.replaceAll(':', '-'), game,
        mode: mode ?? (plan?.mode === 'observation' ? 'observation' : 'play'),
        ...(difficulty || plan?.difficulty ? { difficulty: String(difficulty ?? plan.difficulty) } : {}),
        ...(duration ? { duration_ms: duration } : {}),
        ...(signature ? { signature } : {}),
      };
      const reserveHeld = async () => {
        if (!grant.paired || ticket.mode !== 'play' || !navigator.locks) return false;
        return navigator.locks.request(prefix + 'reserve', () => {
          if (closed() || paused[game] || queue.pending() >= 500) return false;
          const prior = getRound(localId);
          if (prior && !prior.ended && readTicket(ticket.round_id)) {
            prior.unconsumed = true;
            saveState(localId);
            pendingStarts.add(localId);
            return true;
          }
          const slot = availableSlot(game);
          if (!slot) return false;
          const started_at = new Date().toISOString();
          if (shanghaiDate(started_at) !== slot.day) return false;
          localStorage.setItem(spentKey(slot), slot.day);
          localStorage.setItem(ticketKey(ticket.round_id), JSON.stringify({
            slot_id: slot.slot_id, round_id: ticket.round_id, started_at, ...(duration ? { duration_ms: duration } : {}),
          }));
          remember(localId, { ...ticket, start_shanghai_date: slot.day, started_at_utc: started_at,
            deadline_utc: duration ? new Date(Date.parse(started_at) + duration).toISOString() : null },
            { plan, item, bankVersion, keepUntil: Date.parse(started_at) + 7 * dayMs, unconsumed: true });
          const start = plan ? mapRendererEvent({ game }, rounds.get(localId)) : {};
          emit(localId, { ...start, event_type: 'start', occurred_at_utc: started_at });
          if (!rounds.get(localId).seq) throw new Error('away_start_not_saved');
          pendingStarts.add(localId);
          return true;
        });
      };
      try {
        if (accountSync?.pending()) await accountSync.sync();
        if (await reserveHeld()) return null;
        if (offline) return '私库离线 · 今日离家额度不足，或此模式需要联网。';
        refusedStarts.delete(localId);
        const result = await request('/game/rounds', 'POST', ticket).catch(error => {
          if (error.status >= 400 && error.status < 500 && definiteStartRefusals.has(error.message)) {
            refusedStarts.set(localId, error.message);
          }
          throw error;
        });
        if (result.provisional && directFamily() && game === 'sudoku') {
          sudokuPreviews.clear();
          sudokuPreviews.set(localId, result);
          return null;
        }
        updateQuota(game, result);
        if (!result.ended) pendingStarts.add(localId);
        if (result.plan && plan) Object.assign(plan, result.plan);
        remember(localId, result, { plan, item, bankVersion, unconsumed: !result.ended });
        if (!result.resumed) {
          if (plan && ['egg-delivery', 'insect-light', 'number-detective'].includes(game)) {
            const start = mapRendererEvent({ game }, rounds.get(localId));
            emit(localId, { ...start, event_type: 'start' });
          } else {
            emit(localId, { event_type: 'start' });
          }
        }
        return null;
      } catch (error) {
        try { await refreshLimits(); } catch { /* Keep last confirmed quota while offline. */ }
        return ({ daily_limit: '私库今天的开局次数已用完。', game_paused: '这款游戏已由家长暂停。',
          observation_unavailable: '这一难度暂无可分配的未见观察题。',
          observation_seen: '这道观察题已在另一设备分配，请重试。' })[error.message]
          ?? '私库暂时无法开局，请联网后再试。';
      }
    },
    async dinoSeen() { return (await request('/game/dino-seen')).seen; },
    async claimDino(id, signature) {
      const state = getRound(id);
      if (!state || closed()) throw new Error('round_not_found');
      return request('/game/rounds/' + state.round.round_id + '/dino-seen', 'POST', { signature });
    },
    // The server's answer when it refused this start; null when no answer arrived.
    startRefusal: id => refusedStarts.get(id) ?? null,
    roundPlan: id => rounds.get(id)?.plan,
    roundDay: id => getRound(id)?.day ?? null,
    roundStartedAt: id => getRound(id)?.startedAt ?? null,
    serverDay: () => (!offline && limits?.shanghai_date) || null,
    clockOffset: () => serverOffset,
    async ensureClockOffset() {
      if (!Number.isFinite(serverOffset) && !offline && !closed()) {
        try { await refreshLimits(); } catch { /* Stay unanchored until reachable. */ }
      }
      return serverOffset;
    },
    setupSudokuObservation: (await import('/sudoku-observation.js')).setupSudokuObservation,
    emit,
    renderer(localId, event) {
      const state = getRound(localId);
      if (state) emit(localId, mapRendererEvent(event, state));
    },
    interrupt(localId, reason) {
      pendingStarts.delete(localId);
      const state = getRound(localId);
      if (state?.plan) this.renderer(localId, {
        game: state.round.game, event_type: 'round_end', end_reason: reason, outcome: 'interrupted',
      });
    },
  };
  // game.js captures syntheticGame at module evaluation time. Load it only
  // after the account bridge and cached archive have been installed.
  const gameModule = import('/play/game.js');
  let gameModuleReady = false;
  let archiveReady = !grant.account;
  function revealIfReady() {
    if (closed() || !gameModuleReady || !archiveReady || (grant.account && !offline && !limits)) return false;
    shell.hidden = shell.inert = false;
    return true;
  }
  window.addEventListener('online', flush);
  if (grant.account) window.addEventListener('offline', flush);
  window.addEventListener('focus', flush);
  window.addEventListener('storage', event => {
    if ([pairedGrantKey, profilePrefix(grant.profile) + 'revocation'].includes(event.key) && closed()) {
      revoke();
    }
  });
  // Lobby parent settings reuse the old dialog; family accounts unlock with the
  // independent parent digit gate instead of email. Hide only when no account shell.
  if (!grant.account) document.getElementById('limits-open').hidden = true;
  if (grant.account && !grant.collect) {
    document.querySelector('#new-game-mode option[value="observation"]')?.remove();
    document.querySelector('#dino-variant option[value="observation"]')?.remove();
    const eggObserve = document.getElementById('egg-observe');
    if (eggObserve) {
      eggObserve.hidden = true;
      eggObserve.disabled = true;
    }
  }
  setInterval(() => {
    if (!directFamily() || !document.hidden) void flush();
  }, directFamily() ? 30_000 : 5000);
  if (offline && accountSync) status.textContent = offlineStatus() + expiryNotice();
  else void flush();
  try {
    await gameModule;
    gameModuleReady = true;
    if (!await accountSyncReady) return;
    archiveReady = true;
    if (grant.account && !offline) {
      try { await refreshLimits(); } catch { /* A network failure switches to the cached, offline path. */ }
      if (!offline && !limits) {
        document.getElementById('session-bar')?.removeAttribute('hidden');
        status.textContent = '正在确认今天的游戏次数，请保持联网后重试。';
      }
    }
    revealIfReady();
  } catch (error) {
    if (!offline && !networkFailed(error)) throw error;
    assetUnavailable = true;
    if (!closed()) {
      document.getElementById('session-bar')?.removeAttribute('hidden');
      status.textContent = '游戏资源暂不可用，请联网后刷新。';
    }
  }
}

const status = globalThis.document?.getElementById('private-status');
if (status) launch(status).catch(error => {
  document.getElementById('session-bar')?.removeAttribute('hidden');
  status.textContent = '无法进入私库游戏 · ' + (interruptedRequest(error) ? '连接超时，请联网后刷新。' : error.message);
});
