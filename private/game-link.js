import { createGameQueue, localGrantClosed, privateApi, profilePrefix } from './client.js';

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
    bank_version: plan.bank_version, condition: plan.condition, difficulty: plan.difficulty,
    item_id: event.item_id ?? event.interrupted_item ?? item,
    presentation_order: event.trial ?? event.presentation_order ?? plan.presentation_order ?? 1,
    phase: observation ? 'formal' : 'practice', category: observation ? 'observation' : 'play',
    ...(observation ? { frozen_ref: event.pair_id ?? plan.pair_id ?? item } : {}),
    event_type: eventTypes[event.event_type], occurred_at_utc: event.occurred_at_utc,
    outcome: outcomes[event.outcome], end_reason: reasons[event.end_reason],
    ...(event.hint === 'not_applicable' ? { hint: { status: 'not_applicable' } }
      : event.event_type === 'hint' || event.event_type === 'route_review'
        ? { hint: { status: 'shown', type: 'visual', ...(event.event_type === 'route_review' ? { reviewed: true } : {}) } } : {}),
  };
  const compact = record => Object.fromEntries(Object.entries(record).filter(([, value]) => value != null));
  let details;
  if (event.game === 'egg-delivery') {
    details = { route: common.item_id, route_length: event.route_length, turns: event.turns,
      branches: event.branches, step: event.step, expected_direction: event.expected, direction: event.response,
      sequence_error: event.event_type === 'step' ? event.outcome === 'order_error' : undefined,
      correct_steps: event.correct_steps };
    if (event.response) common.response = { action: 'select', choice: event.response };
  } else if (event.game === 'insect-light') {
    details = { trial: event.trial, target: event.target === 'stop' ? 'no_go' : event.target,
      opportunity: event.effective_opportunity, clicked: event.response == null ? undefined : event.response === 'tap',
      presentation_ms: event.presentation_ms, window_ms: event.response_window_ms, reaction_ms: event.reaction_ms };
    if (event.response) common.response = { action: event.response };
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
export function clearGameGrant(grant, { discardQueue = true } = {}) {
  const scope = grant.queue_scope;
  if (discardQueue) {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('private-synthetic-v1:' + scope + ':')) localStorage.removeItem(key);
    }
  }
  for (const key of Object.keys(sessionStorage)) {
    if (key === 'synthetic-rounds:' + scope || key === 'synthetic-limits:' + scope ||
        key === 'synthetic-paused:' + scope || key.startsWith('synthetic-game:' + scope + ':')) {
      sessionStorage.removeItem(key);
    }
  }
  sessionStorage.removeItem(grantKey);
}

const networkFailed = error => error instanceof TypeError || error.name === 'TimeoutError';

async function prepareOfflineShell() {
  const workers = navigator.serviceWorker;
  if (!workers) throw new Error('offline_shell_unavailable');
  if (workers.controller?.scriptURL === new URL('/play/offline-worker.js', location.href).href) return;
  const registration = await workers.register('/play/offline-worker.js', { updateViaCache: 'none' });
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
  const grant = JSON.parse(sessionStorage.getItem(grantKey) ?? 'null');
  if (!grant) {
    status.textContent = '请从家长私库发游戏会话。';
    return;
  }
  const shell = document.getElementById('private-shell');
  const request = privateApi({ token: grant.token, timeout: 5000 });
  const pauseKey = 'synthetic-paused:' + grant.queue_scope;
  sessionStorage.removeItem('synthetic-limits:' + grant.queue_scope);
  let paused = JSON.parse(sessionStorage.getItem(pauseKey) ?? '{}');
  let limits;
  let offline = false;
  const recordLimits = value => {
    limits = value;
    paused = Object.fromEntries(Object.entries(value.games).map(([game, row]) => [game, row.paused]));
    sessionStorage.setItem(pauseKey, JSON.stringify(paused));
    offline = false;
  };
  try {
    if (localGrantClosed(localStorage, grant) || Date.parse(grant.expires_at) <= Date.now()) {
      throw Object.assign(new Error('consent_revoked'), { status: 403 });
    }
    recordLimits(await request('/game/limits'));
  } catch (error) {
    if ([401, 403].includes(error.status)) {
      createGameQueue({ request, storage: localStorage, scope: grant.queue_scope, expiresAt: grant.expires_at }).discard();
      clearGameGrant(grant);
    }
    if (!networkFailed(error) || !sessionStorage.getItem(pauseKey)) {
      status.textContent = '无法确认游戏会话。请联网后刷新，或向家长重新申请。';
      return;
    }
    offline = true;
    status.textContent = '私库离线 · 已发出的题可继续，请联网后开新局。';
  }
  let shellReady = true;
  if (!offline) {
    try { await prepareOfflineShell(); }
    catch { shellReady = false; }
  }

  const queue = createGameQueue({ request, storage: localStorage, scope: grant.queue_scope, expiresAt: grant.expires_at,
    profile: grant.profile, epoch: grant.epoch });
  const stateKey = 'synthetic-rounds:' + grant.queue_scope;
  const rounds = new Map(JSON.parse(sessionStorage.getItem(stateKey) ?? '[]'));
  const saveState = () => sessionStorage.setItem(stateKey, JSON.stringify([...rounds]));
  let revoked = false;
  let assetUnavailable = false;
  const pendingStarts = new Set();
  const closed = () => revoked || localGrantClosed(localStorage, grant) || Date.parse(grant.expires_at) <= Date.now();
  function revoke() {
    revoked = true;
    queue.discard();
    clearGameGrant(grant);
    shell.hidden = shell.inert = true;
    status.textContent = '会话已失效，请返回家长私库。';
  }
  let readingLimits;
  let quotaVersion = 0;

  function updateQuota(game, state) {
    const { daily_limit, observation_limit, paused, remaining, shanghai_date } = state;
    recordLimits({ shanghai_date, games: { ...limits?.games, [game]: { daily_limit, observation_limit, paused, remaining } } });
    quotaVersion++;
  }
  function refreshLimits() {
    const version = quotaVersion;
    readingLimits ??= request('/game/limits').then(value => {
      if (version !== quotaVersion) return;
      recordLimits(value);
    })
      .catch(error => {
        if ([401, 403].includes(error.status)) revoke();
        else if (networkFailed(error)) offline = true;
        throw error;
      })
      .finally(() => { readingLimits = undefined; });
    return readingLimits;
  }

  async function flush() {
    if (closed()) { revoke(); return; }
    try {
      const result = await queue.flush();
      if (result.revoked) {
        revoke();
        return;
      } else {
        await refreshLimits();
      }
      if (!assetUnavailable) {
        status.textContent = queue.pending() ? '私库事件待送' : '私库已连接 · 流水已同步' +
          (shellReady ? '' : ' · 离线资源未就绪，请保持联网');
      }
    } catch (error) {
      if (!closed()) {
        try { await refreshLimits(); } catch { /* Keep the last authenticated quota during an outage. */ }
      }
      if (!closed() && !assetUnavailable) status.textContent = offline
        ? '私库离线 · 请联网后开新局' + (queue.pending() ? ' · 事件待送' : '')
        : '私库同步失败 · ' + error.message;
    }
  }

  function emit(localId, event, rendererSequence) {
    const state = rounds.get(localId);
    if (closed() || !state || state.ended) return;
    const { round } = state;
    const seq = rendererSequence ?? state.seq + 1;
    if (seq <= state.seq) return;
    const envelope = {
      ...(state.observation ?? { phase: 'practice', category: 'play' }), bank_version: state.bankVersion,
      occurred_at_utc: new Date().toISOString(), ...event,
      round_id: round.round_id, event_id: round.round_id + '-' + seq, seq, schema_version: 1,
    };
    try {
      queue.enqueue(envelope, round);
      state.seq = seq;
      state.ended = event.event_type === 'end';
      saveState();
      void flush();
    } catch (error) {
      status.textContent = '私库事件未保存 · ' + error.message;
    }
  }

  const savePrefix = grant.profile ? profilePrefix(grant.profile) : 'synthetic-game:' + grant.queue_scope + ':';
  const stableSaveKey = savePrefix + 'sudoku-star-garden-v6';
  const priorSave = sessionStorage.getItem('synthetic-game:' + grant.queue_scope + ':sudoku-star-garden-v6');
  if (grant.profile && priorSave && !localStorage.getItem(stableSaveKey)) {
    localStorage.setItem(stableSaveKey, priorSave);
  }

  function remember(localId, result, { plan, item, bankVersion } = {}) {
    const { round_id, game, mode } = result;
    if (rounds.has(localId)) return;
    plan = result.plan ?? plan;
    item = plan?.item_id ?? plan?.route?.id ?? item;
    const observation = mode === 'observation' && plan ? {
      phase: 'formal', category: 'observation', difficulty: plan.difficulty, condition: plan.condition,
      item_id: item, frozen_ref: plan.pair_id ?? item, presentation_order: plan.presentation_order ?? 1,
    } : null;
    rounds.set(localId, { round: { round_id, game, mode }, seq: result.last_seq ?? 0,
      ended: result.ended, deadline: result.deadline_utc ? Date.parse(result.deadline_utc) : null,
      bankVersion: plan?.bank_version ?? bankVersion, observation,
      ...(plan ? { plan, item } : {}) });
    saveState();
  }

  let saved;
  try { saved = JSON.parse(localStorage.getItem(stableSaveKey)); } catch { /* Save validation runs in game.js. */ }
  const active = (saved?.protection?.rounds ?? []).filter(row => !row.end_reason && !row.migrated &&
    (row.plan || row.round_id === saved.dino?.run?.id ||
      Object.values(saved.rounds ?? {}).some(round => round?.id === row.round_id)));
  if (!offline) await Promise.all(active.filter(row => !rounds.has(row.round_id)).map(async row => {
    try {
      const roundId = 'ui-' + row.round_id.replaceAll(':', '-');
      const result = await request('/game/rounds/' + roundId + '/attach', 'POST');
      remember(row.round_id, result, { plan: row.plan ?? row.observation_plan, item: row.item_ids?.[0] ?? row.observation_plan?.item,
        bankVersion: row.game === 'sudoku' ? 'sudoku-catalog' : 'dino-v10' });
    } catch { /* The browser can still read progress when a prior stream is unavailable. */ }
  }));

  globalThis.syntheticGame = {
    savePrefix,
    closed,
    offline: () => offline,
    observationSaveKey: 'synthetic-game:' + grant.queue_scope + ':sudoku-observation',
    canResume: id => !closed() && rounds.has(id) && !rounds.get(id).ended,
    deadline: id => rounds.get(id)?.deadline,
    quota(game, mode) {
      const row = limits?.games[game];
      const available = offline ? 0 : (mode === 'observation' ? row?.remaining.observation : row?.remaining.total) ?? 0;
      return { ...row, paused: closed() || Boolean(paused[game]), available };
    },
    hasReservation: id => pendingStarts.has(id),
    consumeReservation: id => pendingStarts.delete(id),
    async updateLobby(update, change, options) {
      if (closed()) return '会话已失效，请返回家长私库。';
      if (options?.checkpoint !== false) return update(change, options);
      if (!closed()) {
        try { await refreshLimits(); } catch { /* Reservation remains server-authorized. */ }
      }
      return update((family, at, rollback) => {
        // Egg observation selection is authoritative on the server. Let the
        // local planner supply a draft without reusing the browser's seen set.
        const eggRows = family.protection.rounds.filter(row => row.game === 'egg-delivery' &&
          row.mode === 'observation' && row.item_ids);
        const items = eggRows.map(row => row.item_ids);
        eggRows.forEach(row => { row.item_ids = []; });
        try { return change(family, at, rollback); }
        finally { eggRows.forEach((row, index) => { row.item_ids = items[index]; }); }
      }, options);
    },
    async reserve(localId, game, { plan, item, bankVersion, duration, mode, difficulty, signature } = {}) {
      if (closed()) return '会话已失效，请返回家长私库。';
      if (offline) return '私库离线，请联网后再开局。';
      const ticket = {
        round_id: 'ui-' + localId.replaceAll(':', '-'), game,
        mode: mode ?? (plan?.mode === 'observation' ? 'observation' : 'play'),
        ...(difficulty || plan?.difficulty ? { difficulty: String(difficulty ?? plan.difficulty) } : {}),
        ...(duration ? { duration_ms: duration } : {}),
        ...(signature ? { signature } : {}),
      };
      try {
        const result = await request('/game/rounds', 'POST', ticket);
        updateQuota(game, result);
        if (!result.resumed) pendingStarts.add(localId);
        if (result.plan && plan) Object.assign(plan, result.plan);
        remember(localId, result, { plan, item, bankVersion });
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
      const state = rounds.get(id);
      if (!state || closed()) throw new Error('round_not_found');
      return request('/game/rounds/' + state.round.round_id + '/dino-seen', 'POST', { signature });
    },
    roundPlan: id => rounds.get(id)?.plan,
    setupSudokuObservation: (await import('/sudoku-observation.js')).setupSudokuObservation,
    emit,
    renderer(localId, event) {
      const state = rounds.get(localId);
      if (state) emit(localId, mapRendererEvent(event, state), Number.isInteger(event.seq) ? event.seq + 1 : undefined);
    },
    interrupt(localId, reason) {
      pendingStarts.delete(localId);
      const state = rounds.get(localId);
      if (state?.plan) this.renderer(localId, {
        game: state.round.game, event_type: 'round_end', end_reason: reason, outcome: 'interrupted',
      });
    },
  };
  window.addEventListener('online', flush);
  window.addEventListener('focus', flush);
  window.addEventListener('storage', event => {
    if (event.key === profilePrefix(grant.profile) + 'revocation' && closed()) {
      revoke();
    }
  });
  document.getElementById('limits-open').hidden = true;
  setInterval(flush, 5000);
  void flush();
  try {
    await import('/play/game.js');
    if (!closed()) shell.hidden = shell.inert = false;
  } catch (error) {
    if (!offline && !networkFailed(error)) throw error;
    assetUnavailable = true;
    if (!closed()) status.textContent = '游戏资源暂不可用，请联网后刷新。';
  }
}

const status = globalThis.document?.getElementById('private-status');
if (status) launch(status).catch(error => { status.textContent = '无法进入私库游戏 · ' + error.message; });
