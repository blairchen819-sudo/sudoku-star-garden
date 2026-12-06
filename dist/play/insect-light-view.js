import { createInsectLight } from './insect-light.js';

const BUG_NAMES = ['ladybug', 'dragonfly', 'bee'];
const BUG_SOURCES = Object.fromEntries(
  BUG_NAMES.map(name => [name, new URL(`./media/insect/${name}.svg`, import.meta.url).href]),
);
const GAP_MS = 450;
const TUTORIAL_STOP_MS = 1800;
const FRAME_STALL_MS = 250;
const GO = 'go';
const STOP = 'stop';

const HAND_SVG = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M9 17V9a1.7 1.7 0 0 1 3.4 0v5.2h.7V5.4a1.7 1.7 0 0 1 3.4 0V14h.8V5.8a1.7 1.7 0 0 1 3.4 0V14h.8V8.5a1.7 1.7 0 0 1 3.4 0v12.7c0 5-3.3 7.8-7.5 7.8h-2.2c-2.7 0-5-1.3-6.4-3.5L4 18a1.8 1.8 0 0 1 2.7-2.2L9 17Z" fill="currentColor"/></svg>';
const TRIANGLE_SVG = '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M7 5.8A2 2 0 0 1 10 4l16 10.3a2 2 0 0 1 0 3.4L10 28a2 2 0 0 1-3-1.7Z" fill="currentColor"/></svg>';

const artReady = typeof Image === 'function'
  ? Promise.all(BUG_NAMES.map(name => {
    const img = new Image();
    img.src = BUG_SOURCES[name];
    return typeof img.decode === 'function' ? img.decode().catch(() => undefined) : Promise.resolve();
  }))
  : Promise.resolve();

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountInsectLight(root, hostArg, optionsArg = {}) {
  const host = typeof hostArg === 'function'
    ? { startRound: hostArg, ...optionsArg }
    : { ...hostArg, ...optionsArg };
  const run = host.run ?? (action => action());
  const now = host.now ?? (() => Date.now());
  const monotonicNow = host.monotonicNow ?? (() => performance.now());

  const shell = el('div', 'insect-shell');
  const masthead = el('header', 'insect-masthead');
  const brand = el('div', 'insect-brand');
  const brandIcon = document.createElement('img');
  brandIcon.src = BUG_SOURCES.ladybug;
  brandIcon.width = 48;
  brandIcon.height = 48;
  brandIcon.alt = '';
  brand.append(brandIcon, el('span', '', '昆虫红绿灯'));
  const observeBtn = el('button', 'insect-quiet insect-observe', '家长观察');
  observeBtn.type = 'button';
  masthead.append(brand, observeBtn);

  const layout = el('div', 'insect-layout');
  const stage = el('section', 'insect-stage');
  stage.setAttribute('aria-label', '昆虫草地');
  const meadow = el('div', 'insect-meadow');
  const targetBtn = el('button', 'insect-target');
  targetBtn.type = 'button';
  targetBtn.setAttribute('aria-disabled', 'true');
  targetBtn.setAttribute('aria-label', '草地触控区，等待昆虫');
  const signalEl = el('span', 'insect-signal');
  signalEl.setAttribute('aria-hidden', 'true');
  signalEl.hidden = true;
  const signIconEl = el('span', 'insect-sign-icon');
  const signWordEl = el('span', 'insect-sign-word');
  signalEl.append(signIconEl, signWordEl);
  const bugEl = el('img', 'insect-bug');
  bugEl.src = BUG_SOURCES.ladybug;
  bugEl.alt = '';
  bugEl.draggable = false;
  bugEl.hidden = true;
  targetBtn.append(signalEl, bugEl);
  const idleEl = el('span', 'insect-idle', '◌');
  idleEl.setAttribute('aria-hidden', 'true');
  meadow.append(targetBtn, idleEl);
  stage.append(meadow);

  const panel = el('aside', 'insect-panel');
  panel.setAttribute('aria-label', '挑战说明');
  const kickerEl = el('p', 'insect-kicker');
  const titleEl = el('h2', 'insect-title');
  titleEl.tabIndex = -1;
  const hintEl = el('p', 'insect-hint');
  const meterEl = el('div', 'insect-meter');
  const actionsEl = el('div', 'insect-actions');
  const primaryBtn = el('button', 'insect-primary');
  primaryBtn.type = 'button';
  primaryBtn.hidden = true;
  const secondaryBtn = el('button', 'insect-secondary insect-quiet');
  secondaryBtn.type = 'button';
  secondaryBtn.hidden = true;
  const pauseBtn = el('button', 'insect-pause insect-quiet', '暂停');
  pauseBtn.type = 'button';
  pauseBtn.hidden = true;
  actionsEl.append(primaryBtn, secondaryBtn, pauseBtn);
  panel.append(kickerEl, titleEl, hintEl, meterEl, actionsEl);

  const srStatus = el('p', 'insect-sr-only');
  srStatus.setAttribute('role', 'status');
  srStatus.setAttribute('aria-atomic', 'true');

  layout.append(stage, panel, srStatus);

  const sheet = el('dialog', 'insect-sheet');
  const sheetTitleId = 'insect-sheet-title-' + Math.random().toString(36).slice(2, 8);
  sheet.setAttribute('aria-labelledby', sheetTitleId);
  const sheetTitle = el('h3', 'insect-sheet-title');
  sheetTitle.id = sheetTitleId;
  const sheetCopy = el('p', 'insect-sheet-copy');
  const sheetActions = el('div', 'insect-actions');
  const sheetConfirm = el('button', 'insect-sheet-confirm');
  sheetConfirm.type = 'button';
  const sheetCancel = el('button', 'insect-sheet-cancel insect-quiet', '返回');
  sheetCancel.type = 'button';
  sheetActions.append(sheetConfirm, sheetCancel);
  sheet.append(sheetTitle, sheetCopy, sheetActions);

  shell.append(masthead, layout, sheet);
  root.replaceChildren(shell);

  let disposed = false;
  let starting = false;
  let frameId = 0;
  let priorFrame = 0;
  let generation = 0;
  let activeTrial = null;
  let game = null;
  let trained = Boolean(host.trained);
  let activeMode = 'daily'; // 'daily' | 'tutorial' | 'observe'
  let localPhase = host.todayDone ? 'done' : 'home';
  let localNote = host.todayDone?.note ?? null;
  let donePassed = host.todayDone?.passed ?? 0;
  let doneObserveStats = null;
  let tutorialStep = 0; // 0 = go, 1 = stop
  let statusNotice = '';
  const pointers = new Map();

  function setButton(btn, label, handler) {
    btn.hidden = !label;
    btn.textContent = label ?? '';
    btn.onclick = handler ?? null;
  }

  function announce(text) {
    srStatus.textContent = text;
  }

  function focusTitle() {
    titleEl.focus({ preventScroll: true });
  }

  function setMetric(label, value) {
    meterEl.replaceChildren();
    if (!label) return;
    if (value === undefined) {
      const span = el('span', '', label);
      meterEl.append(span);
      return;
    }
    const name = el('span', '', label);
    const strong = el('strong', '', value);
    meterEl.append(name, strong);
  }

  function paintStatic(bugName = null) {
    targetBtn.removeAttribute('data-press');
    targetBtn.removeAttribute('data-signal');
    targetBtn.removeAttribute('data-live');
    signalEl.hidden = true;
    bugEl.hidden = !bugName;
    if (bugName) bugEl.src = BUG_SOURCES[bugName];
    idleEl.hidden = Boolean(bugName);
    targetBtn.setAttribute('aria-disabled', 'true');
    targetBtn.setAttribute('aria-label', '草地触控区，等待昆虫');
    targetBtn.tabIndex = -1;
  }

  function paintSignal(type, bugName) {
    targetBtn.dataset.signal = type;
    signIconEl.innerHTML = type === GO ? TRIANGLE_SVG : HAND_SVG;
    signWordEl.textContent = type === GO ? '点' : '等';
    signalEl.hidden = false;
    bugEl.src = BUG_SOURCES[bugName];
    bugEl.hidden = false;
    idleEl.hidden = true;
  }

  function halt() {
    if (frameId) cancelAnimationFrame(frameId);
    frameId = 0;
    generation++;
    activeTrial = null;
    priorFrame = 0;
    pointers.clear();
  }

  function currentSnapshot() {
    return game ? game.snapshot() : null;
  }

  function currentPhase() {
    if (game) return game.phase;
    return localPhase;
  }

  function currentDayShift() {
    const snap = currentSnapshot();
    return (snap?.level ?? 1) + (snap?.attempt ?? 0);
  }

  function render() {
    if (disposed) return;
    const phase = currentPhase();
    const snap = currentSnapshot();
    const plan = game?.plan;
    layout.dataset.phase = phase;
    if (phase !== 'run') {
      const showStaticBug = ['home', 'ready', 'passed', 'done', 'practice-done'].includes(phase);
      paintStatic(showStaticBug ? 'ladybug' : null);
    }

    const canShowObserve = ['home', 'done'].includes(phase) && activeMode !== 'observe' && activeMode !== 'tutorial';
    observeBtn.hidden = !canShowObserve;
    setButton(primaryBtn);
    setButton(secondaryBtn);
    setButton(pauseBtn);
    setMetric();

    let kicker = activeMode === 'observe' ? '家长观察' : activeMode === 'tutorial' ? '先练习' : '今日挑战';
    let title = '';
    let hint = '';

    if (phase === 'home') {
      title = '小虫来了！';
      hint = statusNotice || (trained ? '看灯牌。该点就点，该等就等。' : '先练习点和等，再开始今天的挑战。');
      setButton(primaryBtn, '今日挑战', () => enterMode('daily'));
    } else if (phase === 'ready') {
      if (activeMode === 'tutorial') {
        title = '先学会点，再学会等';
        hint = '等昆虫出现，再看灯牌。';
        setButton(primaryBtn, '开始练习', () => startTutorial());
        setButton(secondaryBtn, '回到入口', () => goHome());
      } else if (activeMode === 'observe') {
        title = '准备观察';
        hint = statusNotice || '24 只昆虫。玩法和挑战一样。';
        setButton(primaryBtn, '开始', () => beginHostedRound('observation'));
        setButton(secondaryBtn, '回到入口', () => goHome());
      } else {
        title = '第 1 关';
        hint = statusNotice || '等昆虫出现，再看灯牌。';
        setButton(primaryBtn, '开始', () => beginHostedRound('practice'));
        setButton(secondaryBtn, '回到入口', () => goHome());
      }
    } else if (phase === 'run') {
      if (activeMode === 'tutorial') {
        title = tutorialStep === 0 ? '看到「点」就点' : '看到「等」就等';
        hint = tutorialStep === 0 ? '试着点一下小虫。' : '手停住，等小虫飞走。';
      } else {
        title = '看灯牌';
        hint = '灯牌出现时再动手。';
        const total = plan?.sequence?.goals?.length ?? 12;
        const pos = Math.min((snap?.index ?? 0) + 1, total);
        setMetric('第几只', `${pos} / ${total}`);
        setButton(pauseBtn, '暂停', () => pauseRun('pause'));
      }
    } else if (phase === 'practice-between') {
      title = '点到了！';
      hint = '接下来，看到手掌就等一等。';
      setButton(primaryBtn, '练习等一等', () => {
        tutorialStep = 1;
        localPhase = 'run';
        render();
        startGap();
      });
    } else if (phase === 'practice-retry') {
      title = '再等一等';
      hint = '这一次，放下手，等小虫自己飞走。';
      setButton(primaryBtn, '再试一次', () => {
        tutorialStep = 1;
        localPhase = 'run';
        render();
        startGap();
      });
    } else if (phase === 'practice-done') {
      title = '点和等，你都会了！';
      hint = '准备好了就去试今天的挑战。';
      setButton(primaryBtn, '回到今日挑战', () => goHome());
    } else if (phase === 'paused') {
      title = '先歇一下';
      hint = '回来接着玩。刚才没玩完的那只会换掉。';
      setButton(primaryBtn, '继续', () => resumeRun());
      setButton(
        secondaryBtn,
        activeMode === 'observe' ? '结束这次' : '结束今天',
        () => confirmEnd(),
      );
    } else if (phase === 'passed') {
      const levelNum = snap?.level ?? 1;
      const passedCount = snap?.passed ?? 0;
      kicker = `第 ${levelNum} 关通过`;
      title = '又过一关！';
      hint = statusNotice || '准备好了，再去看下一群小虫。';
      setMetric('今天已过', `${passedCount} 关`);
      setButton(primaryBtn, `挑战第 ${levelNum + 1} 关`, () => advanceToNextLevel(levelNum + 1));
      setButton(secondaryBtn, '结束今天', () => confirmEnd());
    } else {
      if (activeMode === 'observe') {
        title = '观察结束';
        hint = localNote ?? '这次观察不计分。';
        const stats = doneObserveStats ?? snap?.totals;
        const goTotal = stats?.go_opportunities ?? 0;
        const stopTotal = stats?.stop_opportunities ?? 0;
        const complete24 = goTotal === 18 && stopTotal === 6;
        if (stats && (complete24 || goTotal > 0 || stopTotal > 0)) {
          if (!complete24 && !localNote) {
            hint = '这次观察提前结束（未完成全部 24 次），不计分。';
          }
          setMetric(`绿灯漏点 ${stats.omissions} / ${goTotal}`, `红灯误点 ${stats.commissions} / ${stopTotal}`);
        }
        setButton(primaryBtn, '回到今日挑战', () => goHome());
      } else {
        kicker = '今日结算';
        title = '今天结束啦';
        hint = localNote ?? '明天再来。';
        setMetric('今天获得', `${donePassed} 分`);
      }
    }

    kickerEl.textContent = kicker;
    titleEl.textContent = title;
    hintEl.textContent = hint;
  }

  function enterMode(mode) {
    statusNotice = '';
    if (mode === 'daily') {
      if (host.todayDone) {
        activeMode = 'daily';
        localPhase = 'done';
        donePassed = host.todayDone.passed ?? 0;
        localNote = host.todayDone.note ?? null;
        render();
        focusTitle();
        return;
      }
      if (!trained) {
        activeMode = 'tutorial';
        tutorialStep = 0;
        localPhase = 'ready';
        render();
        focusTitle();
        return;
      }
      activeMode = 'daily';
      localPhase = 'ready';
      render();
      focusTitle();
      return;
    }
    if (mode === 'observe') {
      activeMode = 'observe';
      localPhase = 'ready';
      render();
      focusTitle();
    }
  }

  function goHome() {
    halt();
    activeMode = 'daily';
    if (host.todayDone) {
      localPhase = 'done';
      donePassed = host.todayDone.passed ?? 0;
      localNote = host.todayDone.note ?? null;
    } else {
      localPhase = 'home';
      localNote = null;
    }
    statusNotice = '';
    render();
    focusTitle();
  }

  function startTutorial() {
    statusNotice = '';
    activeMode = 'tutorial';
    tutorialStep = 0;
    localPhase = 'run';
    render();
    startGap();
  }

  async function beginHostedRound(mode) {
    if (starting || disposed || document.hidden) return;
    starting = true;
    primaryBtn.disabled = true;
    statusNotice = '';
    try {
      await artReady;
      if (disposed || document.hidden) return;
      const result = await host.startRound(mode);
      if (disposed) return;
      if (!result || result.error) {
        statusNotice = result?.error || '暂时不能开始，请再试一次。';
        render();
        announce(statusNotice);
        return;
      }
      beginEngine(result);
    } catch (error) {
      if (!disposed) {
        statusNotice = '暂时不能开始，请再试一次。';
        render();
        announce(statusNotice);
      }
      host.onError?.(error);
    } finally {
      starting = false;
      primaryBtn.disabled = false;
    }
  }

  async function advanceToNextLevel(nextLevel) {
    if (starting || disposed || !game || document.hidden) return;
    starting = true;
    primaryBtn.disabled = true;
    statusNotice = '';
    try {
      await artReady;
      if (disposed || document.hidden) return;
      const outcome = await host.advanceLevel?.(nextLevel);
      if (disposed) return;
      if (outcome?.exhausted) {
        localNote = '这一关暂时没有新序列，已保留今天的成绩。';
        await run(() => game.interrupt('completed'));
        return;
      }
      if (outcome?.interrupted) {
        await run(() => game.interrupt(outcome.interrupted));
        return;
      }
      if (outcome?.plan) {
        let advanced = false;
        await run(() => {
          advanced = game.beginNextLevel(outcome.plan);
        });
        if (!disposed && advanced) {
          render();
          startGap();
        }
      }
    } finally {
      starting = false;
      primaryBtn.disabled = false;
    }
  }

  function onEngineFinish(summary) {
    halt();
    if (summary.mode === 'observation') {
      doneObserveStats = {
        go_opportunities: summary.go_opportunities ?? 0,
        omissions: summary.omissions ?? 0,
        stop_opportunities: summary.stop_opportunities ?? 0,
        commissions: summary.commissions ?? 0,
      };
      localPhase = 'done';
    } else {
      donePassed = summary.passed ?? summary.points ?? 0;
      host.todayDone = { passed: donePassed, note: localNote };
      localPhase = 'done';
    }
    game = null;
    host.onFinish?.(summary);
    if (!disposed) {
      paintStatic('ladybug');
      render();
      announce('');
      focusTitle();
    }
  }

  function beginEngine(reservation) {
    const { plan, roundId, snapshot, terminalReason } = reservation;
    activeMode = plan.mode === 'observation' ? 'observe' : 'daily';
    localNote = null;
    doneObserveStats = null;
    game = createInsectLight(plan, {
      roundId,
      now,
      monotonicNow,
      snapshot,
      onEvent: host.onEvent,
      onFinish: onEngineFinish,
    });
    if (terminalReason) {
      game.interrupt(terminalReason);
      return;
    }
    if (snapshot && (snapshot.phase ?? 'run') === 'run') {
      game.suspend('page_reentry');
      if (game?.ended) return;
    }
    render();
    if (game?.phase === 'run') {
      startGap();
    } else if (game) {
      focusTitle();
    }
  }

  function startGap() {
    halt();
    if (disposed || currentPhase() !== 'run') return;
    paintStatic();
    targetBtn.tabIndex = 0;
    announce('');
    const mine = generation;
    const dueAt = monotonicNow() + GAP_MS;
    const wait = timestamp => {
      if (disposed || mine !== generation || currentPhase() !== 'run') return;
      if (timestamp >= dueAt) {
        showTrial(mine);
      } else {
        frameId = requestAnimationFrame(wait);
      }
    };
    frameId = requestAnimationFrame(wait);
  }

  function activateSignal(type, bugName, opened, width) {
    paintSignal(type, bugName);
    activeTrial = { type, tapped: false, openedAt: opened, deadline: opened + width };
    targetBtn.dataset.live = '';
    targetBtn.setAttribute('aria-disabled', 'false');
    const label = type === GO ? '点，三角形' : '等，手掌';
    targetBtn.setAttribute('aria-label', label);
    if (document.activeElement !== targetBtn) targetBtn.focus({ preventScroll: true });
    else announce(label);
    priorFrame = opened;
    frameId = requestAnimationFrame(tick);
  }

  function showTrial(mine) {
    if (disposed || mine !== generation || currentPhase() !== 'run' || document.hidden) return;
    if (activeMode === 'tutorial') {
      const type = tutorialStep === 0 ? GO : STOP;
      const bugName = BUG_NAMES[tutorialStep % BUG_NAMES.length];
      frameId = requestAnimationFrame(timestamp => {
        if (disposed || mine !== generation || document.hidden || currentPhase() !== 'run') return;
        const width = type === STOP ? TUTORIAL_STOP_MS : Infinity;
        activateSignal(type, bugName, timestamp, width);
      });
      return;
    }
    frameId = requestAnimationFrame(timestamp => {
      if (disposed || mine !== generation || document.hidden || currentPhase() !== 'run') return;
      void run(() => {
        if (disposed || mine !== generation || document.hidden || currentPhase() !== 'run') return;
        const snap = currentSnapshot();
        if (!snap) return;
        const variant = (snap.index + snap.attempt + snap.level) % BUG_NAMES.length;
        const bugName = BUG_NAMES[variant];
        const opened = Math.max(timestamp, monotonicNow());
        const presented = game?.present(opened) ?? null;
        if (!presented) return;
        activateSignal(presented, bugName, opened, game.plan.window_ms);
      });
    });
  }

  function tick(timestamp) {
    if (disposed || !activeTrial) return;
    if (timestamp - priorFrame > FRAME_STALL_MS) {
      if (activeMode === 'tutorial') {
        halt();
        paintStatic();
        priorFrame = 0;
        startGap();
      } else {
        void pauseRun('frame_stall');
      }
      return;
    }
    priorFrame = Math.max(priorFrame, timestamp);
    if (timestamp >= activeTrial.deadline) {
      void finishTrial(timestamp);
    } else {
      frameId = requestAnimationFrame(tick);
    }
  }

  function resolveEventTime(event) {
    const perfNow = monotonicNow();
    if (event?.isTrusted !== false && typeof event?.timeStamp === 'number' &&
      activeTrial && event.timeStamp >= activeTrial.openedAt &&
      event.timeStamp <= perfNow && perfNow - event.timeStamp < 200) {
      return event.timeStamp;
    }
    return perfNow;
  }

  function handleTap(event) {
    if (disposed || !activeTrial || activeTrial.tapped || document.hidden) return;
    const stamp = resolveEventTime(event);
    const wall = monotonicNow();
    if (stamp < activeTrial.openedAt || stamp >= activeTrial.deadline || wall >= activeTrial.deadline) return;
    if (wall - priorFrame > FRAME_STALL_MS) return;

    activeTrial.tapped = true;
    targetBtn.dataset.press = '';
    if (activeMode === 'tutorial') {
      if (activeTrial.type === GO) {
        halt();
        paintStatic();
        localPhase = 'practice-between';
        render();
        focusTitle();
      } else {
        halt();
        paintStatic();
        localPhase = 'practice-retry';
        announce('看到手掌和「等」，要等一等。');
        render();
        focusTitle();
      }
      return;
    }

    void run(() => {
      game?.tap(true, stamp);
    });
  }

  async function finishTrial(timestamp) {
    if (!activeTrial) return;
    const { type, tapped } = activeTrial;
    halt();
    const mine = generation;
    paintStatic();
    targetBtn.tabIndex = 0;
    if (activeMode === 'tutorial') {
      if (type === GO) {
        localPhase = 'practice-between';
      } else if (tapped) {
        localPhase = 'practice-retry';
      } else {
        trained = true;
        localPhase = 'practice-done';
        void host.onTrained?.();
      }
      render();
      announce('');
      focusTitle();
      return;
    }
    await run(() => {
      game?.closeTrial(timestamp);
    });
    if (!disposed && mine === generation && game && !game.ended) {
      render();
      if (game.phase === 'run') {
        startGap();
      } else {
        announce('');
        focusTitle();
      }
    }
  }

  async function pauseRun(reason = 'pause') {
    if (!game || game.ended || game.phase !== 'run') return;
    halt();
    const mine = generation;
    announce('');
    await run(() => {
      game?.suspend(reason);
    }, { hidden: reason === 'page_hidden' });
    if (!disposed && mine === generation && game && !game.ended) {
      paintStatic();
      render();
      if (reason !== 'page_hidden') focusTitle();
    }
  }

  async function resumeRun() {
    if (!game || game.ended || game.phase !== 'paused') return;
    const mine = generation;
    await run(() => {
      game?.resume();
    });
    if (!disposed && mine === generation && game && !game.ended && game.phase === 'run') {
      render();
      startGap();
    }
  }

  function confirmAction(title, copy, label, execute) {
    sheetTitle.textContent = title;
    sheetCopy.textContent = copy;
    sheetConfirm.textContent = label;
    sheetConfirm.onclick = () => {
      sheet.close();
      execute();
    };
    sheet.showModal();
    sheetCancel.focus();
  }

  function confirmEnd() {
    const isDaily = activeMode !== 'observe';
    confirmAction(
      isDaily ? '要结束今天吗？' : '要结束这次吗？',
      isDaily ? '已经通过的关卡，每关结算 1 分。明天再来。' : '这次不计入今日积分。',
      isDaily ? '结束并结算' : '结束这次',
      () => {
        if (game) run(() => game?.interrupt('manual_exit'));
        else goHome();
      },
    );
  }

  sheetCancel.onclick = () => sheet.close();
  observeBtn.onclick = () => {
    confirmAction(
      '家长观察',
      '这段用独立观察序列进行，共 24 只昆虫（18 只绿灯、6 只红灯），每只出现 1.8 秒。观察不计入今日积分。',
      '进入观察',
      () => enterMode('observe'),
    );
  };

  targetBtn.addEventListener('pointerdown', event => {
    if (activeTrial) pointers.set(event.pointerId, activeTrial);
  });
  targetBtn.addEventListener('pointercancel', event => {
    pointers.delete(event.pointerId);
  });
  targetBtn.addEventListener('pointerup', event => {
    const started = pointers.get(event.pointerId);
    pointers.delete(event.pointerId);
    if (!started || activeTrial !== started) return;
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    if (hit && !targetBtn.contains(hit)) return;
    if (!hit) {
      const rect = targetBtn.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) return;
    }
    handleTap(event);
  });
  targetBtn.addEventListener('click', event => {
    if (event.detail === 0) handleTap(event);
  });
  targetBtn.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (!event.repeat) handleTap(event);
  });

  function onVisibility() {
    if (document.hidden && game && game.phase === 'run') {
      pauseRun('page_hidden');
    } else if (document.hidden && activeMode === 'tutorial' && localPhase === 'run') {
      halt();
      localPhase = 'ready';
      render();
    }
  }
  function onPageHide() {
    if (game && game.phase === 'run') pauseRun('page_hidden');
  }
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);

  function dispose() {
    disposed = true;
    halt();
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onPageHide);
    if (sheet.open) sheet.close();
  }

  if (host.reservation) {
    beginEngine(host.reservation);
  } else {
    render();
  }

  return {
    interrupt: (reason = 'manual_exit') => {
      if (game && !game.ended) game.interrupt(reason);
      else dispose();
    },
    dispose,
    snapshot: () => game?.snapshot(),
    setTodayDone(done) {
      const same = Boolean(host.todayDone) === Boolean(done) &&
        (host.todayDone?.passed ?? 0) === (done?.passed ?? 0) &&
        (host.todayDone?.note ?? null) === (done?.note ?? null);
      host.todayDone = done;
      if (!same && !game && activeMode === 'daily') {
        localPhase = done ? 'done' : 'home';
        donePassed = done?.passed ?? 0;
        localNote = done?.note ?? null;
        render();
      }
    },
    setNotice(text) {
      statusNotice = text ?? '';
      if (!game && localPhase !== 'run') render();
    },
  };
}
