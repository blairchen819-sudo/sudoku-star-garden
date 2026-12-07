import { button, gameFrame } from './games-common.js';
import { createNumberDetective, createTrayDetective, TRAY_LEVELS, TRAY_MAX_POINTS, TRAY_PAD_MAX } from './number-detective.js';

const SIDES = ['左盘', '右盘'];
const END_NOTES = {
  manual_exit: '已经拿到的分数都记下了。',
  timeout: '这局开了超过一天，按已经拿到的分数结算。',
  parent_pause: '这款游戏已由家长暂停，已经拿到的分数都记下了。',
  unsafe_resume: '设备时间有变化，这局没有计分。',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function control(className, text) {
  const node = el('button', className, text);
  node.type = 'button';
  return node;
}

const seconds = ms => String(Math.round(ms / 100) / 10);
// A second tap right after the screen changes would land on the next button.
const SETTLE_MS = 350;

// Normal play: ten tray levels in one round. The host books the round when the
// first level starts and records every action through run().
export function mountTrayDetective(root, host) {
  const run = host.run ?? (action => action());
  const reduceMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');

  const shell = el('div', 'detective-shell');
  const masthead = el('header', 'detective-masthead');
  const brand = el('div', 'detective-brand');
  const badge = el('span', 'detective-badge');
  badge.setAttribute('aria-hidden', 'true');
  badge.append(el('i', 'detective-lens'));
  brand.append(badge, el('span', '', '数字小侦探'));
  const score = el('p', 'detective-score');
  const scoreValue = el('strong');
  score.append(el('span', 'detective-star', '★'), scoreValue, el('span', '', '分'));
  const observeBtn = control('detective-quiet detective-observe', '家长观察');
  masthead.append(brand, score, observeBtn);

  const stage = el('section', 'detective-stage');
  stage.setAttribute('aria-label', '比较数量闯关');
  const progress = el('div', 'detective-progress');
  const levelEl = el('span', 'detective-level');
  const steps = el('div', 'detective-steps');
  steps.setAttribute('aria-hidden', 'true');
  for (let index = 0; index < TRAY_LEVELS.length; index++) steps.append(el('span'));
  const quotaEl = el('span', 'detective-quota');
  progress.append(levelEl, steps, quotaEl);

  const copy = el('div', 'detective-copy');
  copy.setAttribute('role', 'status');
  copy.setAttribute('aria-atomic', 'true');
  const prompt = el('div', 'detective-prompt');
  const owl = el('span', 'detective-owl');
  owl.setAttribute('aria-hidden', 'true');
  const eyes = el('span', 'detective-owl-eyes');
  eyes.append(el('i'), el('i'));
  owl.append(eyes, el('span', 'detective-owl-beak'));
  const titleEl = el('h2', 'detective-title');
  titleEl.tabIndex = -1;
  prompt.append(owl, titleEl);
  const detailEl = el('p', 'detective-detail');
  const countdown = el('p', 'detective-countdown');
  // The seconds tick visibly only; the prompt already says the trays will close.
  countdown.setAttribute('aria-hidden', 'true');
  const secondsEl = el('strong');
  countdown.append('还可看 ', secondsEl, ' 秒');
  copy.append(prompt, detailEl, countdown);

  const desk = el('div', 'detective-desk');
  const clock = el('div', 'detective-clock');
  clock.setAttribute('aria-hidden', 'true');
  const clockFill = el('div', 'detective-clock-fill');
  clock.append(clockFill);
  const traysEl = el('div', 'detective-trays');
  const trays = SIDES.map((name, side) => {
    const tray = control('detective-tray');
    tray.dataset.side = String(side);
    const field = el('span', 'detective-field');
    const pieces = el('span', 'detective-pieces');
    pieces.setAttribute('aria-hidden', 'true');
    const lid = el('span', 'detective-lid');
    lid.setAttribute('aria-hidden', 'true');
    const lidText = el('span', 'detective-lid-text');
    lid.append(el('i', 'detective-lens'), lidText);
    field.append(pieces, lid);
    const caption = el('span', 'detective-caption');
    const countEl = el('strong', 'detective-count');
    const resultEl = el('span', 'detective-result');
    caption.append(el('span', '', name), countEl, resultEl);
    tray.append(field, caption);
    tray.addEventListener('click', () => choose(side));
    traysEl.append(tray);
    return { tray, pieces, lidText, countEl, resultEl };
  });
  const endEl = el('div', 'detective-end');
  const totalEl = el('strong');
  endEl.append(totalEl, el('span', '', '本局积分'));
  desk.append(clock, traysEl, endEl);

  const controls = el('div', 'detective-controls');
  const answers = el('div', 'detective-answers');
  const slotsEl = el('div', 'detective-slots');
  const slots = SIDES.map((name, side) => {
    const slot = control('detective-slot');
    const value = el('strong');
    slot.append(name, value);
    slot.addEventListener('click', () => act(() => game.selectSide(side)));
    slotsEl.append(slot);
    return { slot, value };
  });
  const padLabel = el('p', 'detective-pad-label');
  padLabel.id = `detective-pad-${Math.random().toString(36).slice(2, 8)}`;
  const pad = el('div', 'detective-pad');
  pad.setAttribute('role', 'group');
  pad.setAttribute('aria-labelledby', padLabel.id);
  const padKeys = Array.from({ length: TRAY_PAD_MAX }, (_, index) => {
    const key = control('', String(index + 1));
    key.addEventListener('click', () => act(() => game.setGuess(index + 1)));
    pad.append(key);
    return key;
  });
  answers.append(slotsEl, padLabel, pad);
  const actions = el('div', 'detective-actions');
  const primaryBtn = control('detective-primary');
  const secondaryBtn = control('detective-secondary');
  actions.append(primaryBtn, secondaryBtn);
  const noteEl = el('p', 'detective-note');
  const exitBtn = control('detective-quiet detective-exit', '结束本局');
  controls.append(answers, actions, noteEl, exitBtn);
  stage.append(progress, copy, desk, controls);

  const sheet = el('dialog', 'detective-sheet');
  const sheetTitle = el('h3', 'detective-sheet-title');
  sheetTitle.id = `detective-sheet-${Math.random().toString(36).slice(2, 8)}`;
  sheet.setAttribute('aria-labelledby', sheetTitle.id);
  const sheetCopy = el('p', 'detective-sheet-copy');
  const sheetActions = el('div', 'detective-actions');
  const sheetCancel = control('detective-secondary', '返回');
  sheet.append(sheetTitle, sheetCopy, sheetActions);

  shell.append(masthead, stage, sheet);
  root.replaceChildren(shell);

  let disposed = false;
  let starting = false;
  let game = null;
  let ended = null;
  let lastPhase = null;
  let watchTimer = 0;
  let tickTimer = 0;
  let quotaKey = '';
  const statusKey = status => `${status.remaining}|${status.paused}|${status.message}|${Boolean(status.resumable)}`;
  let phaseAt = -Infinity;

  const quota = () => host.quota?.() ?? { remaining: 1, paused: false, message: '' };

  function setButton(node, label, handler) {
    node.hidden = !label;
    node.textContent = label ?? '';
    node.onclick = label ? () => {
      if (performance.now() - phaseAt >= SETTLE_MS) handler();
    } : null;
  }

  function stopWatch() {
    clearTimeout(watchTimer);
    clearInterval(tickTimer);
    watchTimer = tickTimer = 0;
  }

  // Each child action is applied and saved through the host in one step.
  function act(action) {
    if (disposed || !game || game.ended) return Promise.resolve();
    return Promise.resolve(run(() => {
      if (!disposed && game && !game.ended) action();
    })).finally(() => {
      if (!disposed) render();
    });
  }

  function choose(side) {
    act(() => game.choose(side));
  }

  function beginEngine({ plan, roundId, snapshot, terminalReason }) {
    ended = null;
    game = createTrayDetective(plan, {
      roundId,
      now: host.now,
      snapshot,
      onEvent: host.onEvent,
      onFinish(summary) {
        stopWatch();
        ended = { points: summary.points ?? 0, completed: summary.completed, reason: summary.end_reason };
        host.onFinish?.(summary);
        if (!disposed) render();
      },
    });
    if (terminalReason) game.interrupt(terminalReason);
  }

  async function startRound() {
    if (starting || disposed || document.hidden) return;
    starting = true;
    render();
    try {
      const result = await host.startRound();
      if (disposed || !result?.plan) return;
      beginEngine(result);
      await act(() => game.startWatch());
    } finally {
      starting = false;
      if (!disposed) render();
    }
  }

  function startLevel() {
    act(() => game.startWatch());
  }

  function startTimers() {
    stopWatch();
    const watchMs = game.current.watch_ms;
    const deadline = performance.now() + watchMs;
    const tick = () => {
      const left = Math.max(0, deadline - performance.now());
      const text = left >= watchMs - 50 ? seconds(watchMs) : String(Math.ceil(left / 1000));
      if (secondsEl.textContent !== text) secondsEl.textContent = text;
    };
    tick();
    tickTimer = setInterval(tick, 100);
    watchTimer = setTimeout(() => {
      stopWatch();
      act(() => game.cover());
    }, watchMs);
    clockFill.style.transition = 'none';
    clockFill.style.transform = 'scaleX(1)';
    clockFill.getBoundingClientRect();
    clockFill.style.transition = reduceMotion?.matches ? 'none' : `transform ${watchMs}ms linear`;
    clockFill.style.transform = 'scaleX(0)';
  }

  function piece(shape) {
    const node = el('span', `detective-piece ${shape.kind}`);
    node.style.left = `${shape.x}%`;
    node.style.top = `${shape.y}%`;
    node.style.setProperty('--turn', `${shape.turn}deg`);
    return node;
  }

  function screen() {
    const phase = game && !game.ended ? game.phase : ended ? 'done' : 'home';
    const current = game?.current;
    const feedback = game?.feedback;
    const status = quota();
    const last = current?.level === TRAY_LEVELS.length;
    if (phase === 'home' && status.resumable) {
      return { phase, title: '还有一局没下完', detail: '另一个页面里的这一局，可以在这里接着玩。',
        primary: '继续这一局', onPrimary: startRound };
    }
    if (phase === 'home' || phase === 'done') {
      const open = status.remaining > 0 && !status.paused && !status.message;
      const closed = status.exhausted && !status.paused
        ? ['明天再来破案吧', '今天能开的局都玩过了。小羽在这里等你。']
        : ['现在还不能开局', status.message || '请稍后再试。'];
      if (phase === 'done') {
        const total = ended.completed ? '十关全通关！' : '这一局结束了';
        const finished = status.exhausted && !status.paused;
        const blocked = open || ended.reason === 'parent_pause' ? '' : finished ? '今天能开的局都玩过了。' : status.message ?? '';
        const note = ended.completed
          ? (finished ? '今天能开的局都玩过了。小羽明天和你继续破案！' : '线索都找齐了！小羽为你鼓掌。' + blocked)
          : (END_NOTES[ended.reason] ?? END_NOTES.manual_exit) + blocked;
        return { phase, title: total, detail: note, cheer: ended.completed,
          primary: status.resumable ? '继续另一局' : open && '再玩一局', onPrimary: startRound };
      }
      return open
        ? { phase, title: '看一看，哪盘更多？', detail: '和小羽一起记住图形。盖住以后，选出更多的一盘。',
          primary: '开始看线索', onPrimary: startRound }
        : { phase, title: closed[0], detail: closed[1] };
    }
    if (phase === 'ready') {
      const rule = TRAY_LEVELS[game.level - 1];
      return { phase, title: '看一看，哪盘更多？',
        detail: `这一关每盘有 ${rule.min}–${rule.max} 个图形，可以看 ${seconds(rule.watchMs)} 秒。`,
        primary: '开始看线索', onPrimary: startLevel };
    }
    if (phase === 'watch') {
      return { phase, title: '看两盘，记住数量', detail: '时间到了，两盘会一起盖上。', note: '现在只看图形' };
    }
    if (phase === 'compare') {
      return { phase, title: '哪一盘更多？', detail: '凭刚才看到的线索选一盘。', note: '点上面的左盘或右盘' };
    }
    if (phase === 'offer') {
      return { phase, title: '选对了，+1 分！', detail: '还记得两盘各有几个吗？两盘都猜对，再加 1 分。', cheer: true,
        primary: '挑战加分', onPrimary: () => act(() => game.beginNumbers()),
        secondary: '跳过加分', onSecondary: () => act(() => game.skipBonus()) };
    }
    if (phase === 'numbers') {
      return { phase, title: '两盘各有几个？', detail: '先选左盘的数量，再选右盘的数量。',
        primary: '提交两盘答案', onPrimary: () => act(() => game.submitNumbers()),
        secondary: '跳过加分', onSecondary: () => act(() => game.skipBonus()) };
    }
    const next = { primary: feedback.correct ? (last ? '查看本局成绩' : '下一关') : '再试这关', onPrimary: () => act(() => game.next()) };
    if (!feedback.correct) {
      return { phase, ...next, title: '再看一眼',
        detail: `左盘 ${current.counts[0]} 个，右盘 ${current.counts[1]} 个。这关换一题再试。` };
    }
    if (feedback.exact === 2) return { phase, ...next, cheer: true, title: '两盘都对，再加 1 分！', detail: '比较和数目都答对了。' };
    if (feedback.exact === null) return { phase, ...next, cheer: true, title: '这一关拿到 1 分', detail: '翻开看看两盘的数量。' };
    return { phase, ...next, title: '比较答对，保留 1 分',
      detail: feedback.exact === 1 ? '你猜对了一盘的数量。翻开看看另一盘。' : '翻开看看两盘各有几个。' };
  }

  function render() {
    if (disposed) return;
    const view = screen();
    const { phase } = view;
    const current = game && !game.ended ? game.current : null;
    const feedback = game?.feedback;
    const inGame = !['home', 'done'].includes(phase);
    shell.dataset.phase = phase;
    const points = inGame ? game.points : ended?.points ?? 0;
    scoreValue.textContent = String(points);
    score.setAttribute('aria-label', `本局积分 ${points} 分`);
    const level = inGame ? game.level : ended ? TRAY_LEVELS.length : 1;
    levelEl.textContent = `第 ${Math.min(level, TRAY_LEVELS.length)} / ${TRAY_LEVELS.length} 关`;
    const passed = inGame ? game.level - 1 : ended?.completed ? TRAY_LEVELS.length : 0;
    [...steps.children].forEach((step, index) => {
      step.className = index < passed ? 'passed' : inGame && index === passed ? 'current' : '';
    });
    const status = quota();
    quotaKey = statusKey(status);
    quotaEl.textContent = status.paused ? '家长已暂停' : status.remaining && !status.message ? `今日还可开 ${status.remaining} 局`
      : status.exhausted ? '今天的局已开完' : '暂时不能开新局';
    owl.dataset.cheer = String(Boolean(view.cheer));
    titleEl.textContent = view.title;
    detailEl.textContent = view.detail;
    countdown.hidden = phase !== 'watch';
    clock.hidden = phase !== 'watch';
    observeBtn.hidden = inGame || starting || !host.observationAvailable?.();
    exitBtn.hidden = !inGame;

    const open = phase === 'watch' || phase === 'reveal';
    const counted = phase === 'reveal';
    trays.forEach(({ tray, pieces, lidText, countEl, resultEl }, side) => {
      tray.disabled = phase !== 'compare';
      tray.dataset.open = String(open);
      const winner = counted && feedback.winner === side;
      tray.classList.toggle('correct', winner);
      tray.classList.toggle('chosen', Boolean(feedback) && counted && feedback.chosen === side && !feedback.correct);
      tray.setAttribute('aria-label', phase === 'compare' ? `选${SIDES[side]}`
        : counted ? `${SIDES[side]}，${current.counts[side]} 个${winner ? '，较多' : ''}` : SIDES[side]);
      const shapes = open && current ? current.shapes[side] : [];
      if (pieces.childElementCount !== shapes.length || pieces.dataset.item !== `${current?.level}:${current?.counts}`) {
        pieces.replaceChildren(...shapes.map(piece));
        pieces.dataset.item = `${current?.level}:${current?.counts}`;
      }
      lidText.textContent = phase === 'compare' ? `选${SIDES[side]}` : inGame && !open ? '已盖住' : '等你开盖';
      countEl.textContent = counted ? `${current.counts[side]} 个` : '';
      resultEl.textContent = winner ? '较多' : '';
    });
    traysEl.hidden = phase === 'done';
    endEl.hidden = phase !== 'done';
    totalEl.textContent = `${points} / ${TRAY_MAX_POINTS}`;

    answers.hidden = phase !== 'numbers';
    if (phase === 'numbers') {
      const guess = game.guess;
      const side = game.inputSide;
      slots.forEach(({ slot, value }, index) => {
        slot.setAttribute('aria-pressed', String(index === side));
        value.textContent = guess[index] === null ? '待选' : String(guess[index]);
      });
      padLabel.textContent = `给${SIDES[side]}选一个数字`;
      padKeys.forEach((key, index) => key.setAttribute('aria-pressed', String(index + 1 === guess[side])));
    }
    setButton(primaryBtn, view.primary, view.onPrimary);
    primaryBtn.disabled = starting || (phase === 'numbers' && game.guess.includes(null));
    setButton(secondaryBtn, view.secondary, view.onSecondary);
    actions.hidden = !view.primary && !view.secondary;
    noteEl.hidden = !view.note;
    noteEl.textContent = view.note ?? '';

    if (phase === 'watch' && lastPhase !== 'watch') startTimers();
    if (phase !== 'watch') stopWatch();
    const focused = document.activeElement;
    if (lastPhase !== null && lastPhase !== phase && (!focused || focused === document.body ||
      (shell.contains(focused) && (focused.disabled || focused.closest('[hidden]'))))) {
      titleEl.focus({ preventScroll: true });
    }
    if (lastPhase !== null && lastPhase !== phase) phaseAt = performance.now();
    lastPhase = phase;
  }

  function confirm(title, text, buttons) {
    sheetTitle.textContent = title;
    sheetCopy.textContent = text;
    sheetActions.replaceChildren(...buttons.map(([label, handler, className = 'detective-primary']) => {
      const node = control(className, label);
      node.onclick = () => {
        sheet.close();
        handler();
      };
      return node;
    }), sheetCancel);
    sheet.showModal();
    sheetCancel.focus();
  }
  sheetCancel.onclick = () => sheet.close();

  exitBtn.onclick = () => confirm('要结束这一局吗？',
    `已经拿到的 ${game?.points ?? 0} 分会记下。这一局已经开过，不会退回今天的局数。`,
    [['结束并结算', () => act(() => game.interrupt('manual_exit'))]]);
  observeBtn.onclick = () => confirm('家长观察',
    '观察使用原来的数字题，不计积分，并按家长设置占用今天的观察次数。',
    [['入门观察', () => host.startObservation?.('low')], ['进阶观察', () => host.startObservation?.('high'), 'detective-secondary']]);

  function onVisibility() {
    if (!document.hidden || !game || game.ended || game.phase !== 'watch') return;
    stopWatch();
    void Promise.resolve(run(() => game.cover(), { hidden: true })).finally(() => {
      if (!disposed) render();
    });
  }
  document.addEventListener('visibilitychange', onVisibility);

  function dispose() {
    disposed = true;
    stopWatch();
    document.removeEventListener('visibilitychange', onVisibility);
    if (sheet.open) sheet.close();
  }

  if (host.reservation) beginEngine(host.reservation);
  render();

  return {
    interrupt(reason = 'manual_exit') {
      if (game && !game.ended) game.interrupt(reason);
      else dispose();
    },
    snapshot: () => (game && !game.ended ? game.snapshot() : undefined),
    refresh() {
      if (disposed) return;
      const status = quota();
      if (statusKey(status) !== quotaKey) render();
    },
    dispose,
  };
}

export function mountNumberDetective(root, plan, options = {}) {
  const run = options.run ?? (action => action());
  const frame = gameFrame(root, '数字小侦探', () => run(() => interrupt()));
  const game = createNumberDetective(plan, {
    ...options,
    onFinish(summary) {
      frame.body.replaceChildren();
      frame.exit.disabled = true;
      frame.status.textContent = summary.completed ? '本局完成。' : '本局已中断。';
      options.onFinish?.(summary);
    },
  });
  function interrupt(reason = 'manual_exit') { game.interrupt(reason); }
  function answer(question, value) {
    run(() => {
      if (game.question !== question) return;
      const result = game.choose(value);
      if (!game.question || result === null) return;
      frame.status.textContent = result ? '答对了。下一题。' : '这一题答错了。下一题。';
      render();
      frame.body.querySelector('h3').focus();
    });
  }
  function render() {
    const question = game.question;
    const prompt = document.createElement('h3');
    prompt.tabIndex = -1;
    const controls = document.createElement('div');
    controls.className = 'edu-controls';
    frame.body.replaceChildren(prompt, controls);
    if (question.type === 'quantity') {
      prompt.textContent = '一共有几个圆？';
      const dots = document.createElement('div');
      dots.className = 'edu-detective-dots';
      dots.setAttribute('role', 'img');
      dots.setAttribute('aria-label', question.answer ? `${question.answer} 个圆` : '没有圆');
      for (let index = 0; index < question.answer; index++) {
        const dot = document.createElement('span');
        dot.setAttribute('aria-hidden', 'true');
        dots.append(dot);
      }
      prompt.after(dots);
    } else if (question.type === 'comparison') {
      prompt.textContent = question.rule === 'larger' ? '哪个数最大？' : '哪个数最小？';
    } else {
      prompt.textContent = `在数轴上找 ${question.target}。`;
      const max = question.range[1];
      const axis = document.createElement('div');
      axis.className = 'edu-number-line';
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = 0;
      slider.max = max;
      slider.step = question.tick_interval;
      slider.value = game.draft;
      slider.addEventListener('input', () => {
        const value = slider.valueAsNumber;
        run(() => { if (game.question === question) game.setDraft(value); });
      });
      slider.setAttribute('aria-label', '数轴位置');
      axis.append(slider);
      const ticks = document.createElement('div');
      ticks.className = 'edu-number-ticks';
      for (let i = 0; i <= max; i++) {
        const tick = document.createElement('span');
        if (question.labels.includes(i)) tick.textContent = i;
        ticks.append(tick);
      }
      axis.append(ticks);
      prompt.after(axis);
      const submit = button('确认位置', () => answer(question, slider.valueAsNumber));
      slider.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          submit.click();
        }
      });
      controls.append(submit);
    }
    for (const value of question.options ?? []) controls.append(button(String(value), () => answer(question, value)));
    if (plan.mode === 'practice') controls.append(button('提示', () => run(() => {
      const hint = game.hint();
      if (hint) frame.status.textContent = hint;
    })));
  }
  render();
  return { interrupt, snapshot: game.snapshot, dispose() {} };
}
