import { button, gameFrame } from './games-common.js';
import { createInsectLight } from './insect-light.js';

const SIGNAL = { go: '▶ 可以点', stop: '■ 不可以点' };

export function mountInsectLight(root, startRound, options = {}) {
  let game;
  let timer;
  let disposed = false;
  let starting = false;
  let tutorial = 'go';
  const run = options.run ?? (action => action());
  const frame = gameFrame(root, '昆虫红绿灯', () => game
    ? run(() => interrupt()) : interrupt());
  const signal = document.createElement('p');
  signal.className = 'edu-insect-signal';
  signal.setAttribute('aria-live', 'polite');
  const tap = button('点昆虫', () => {
    if (game) run(() => game.tap());
    else if (tutorial === 'go') teaching('stop');
    else if (tutorial === 'stop') frame.status.textContent = '看到方块和“不可以点”，要等一等。';
  });
  const proceed = button('我会等一等', () => teaching('ready'));
  const start = button('开始正式一局', async () => {
    if (starting || disposed || tutorial !== 'ready' || document.hidden) return;
    starting = true;
    start.disabled = true;
    try {
      const reservation = await startRound();
      if (reservation && !disposed) begin(reservation);
    } catch (error) {
      if (!disposed) frame.status.textContent = '暂时不能开始，请再试一次。';
      options.onError?.(error);
    } finally {
      starting = false;
      start.disabled = false;
    }
  });
  function display(target) {
    signal.textContent = SIGNAL[target] ?? '等下一个信号';
    signal.dataset.signal = target ?? '';
    tap.disabled = !target;
  }
  function teaching(stage) {
    tutorial = stage;
    display(stage === 'ready' ? null : stage);
    proceed.hidden = stage !== 'stop';
    start.hidden = stage !== 'ready';
    frame.status.textContent = {
      go: '先练习。看到三角形和“可以点”，就点昆虫。',
      stop: '看到方块和“不可以点”，就等一等。',
      ready: '练习通过。正式一局里，遇到方块时不用按键。',
    }[stage];
  }
  function dispose() {
    disposed = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', visibility);
    tap.disabled = true;
    start.hidden = true;
    proceed.hidden = true;
    frame.exit.disabled = true;
  }
  function onFinish(summary) {
    dispose();
    signal.textContent = '';
    frame.status.textContent = summary.completed ? '本局完成。' : '本局已中断。';
    options.onFinish?.(summary);
  }
  function interrupt(reason = 'manual_exit') {
    if (game) game.interrupt(reason);
    else {
      dispose();
      frame.status.textContent = '练习已结束。';
    }
  }
  function begin({ plan, roundId }) {
    game = createInsectLight(plan, { ...options, roundId, onFinish });
    start.hidden = true;
    proceed.hidden = true;
    display(null);
    frame.status.textContent = '看清提示再行动。';
    if (options.terminalReason) return;
    if (options.snapshot?.active) {
      game.suspend('page_reentry');
      if (game.ended) return;
      timer = setTimeout(show, game.waitRemaining);
    } else if (options.reservation) {
      timer = setTimeout(show, 0);
    } else {
      show();
    }
    function show() {
      if (disposed || document.hidden) return;
      run(() => {
        const target = game.present();
        if (!target) {
          if (!game.ended) timer = setTimeout(show, Math.max(16, game.waitRemaining));
          return;
        }
        display(target);
        timer = setTimeout(close, plan.window_ms);
      });
    }
    function close() {
      if (disposed || document.hidden) return;
      run(() => {
        if (!game.closeTrial()) {
          if (!game.ended) timer = setTimeout(close, 16);
          return;
        }
        if (game.ended) return;
        display(null);
        timer = setTimeout(show, plan.gap_ms);
      });
    }
    resume = show;
  }
  let resume;
  function visibility() {
    if (!game || disposed) return;
    clearTimeout(timer);
    if (document.hidden) {
      display(null);
      run(() => game.suspend('page_hidden'), { hidden: true });
    } else {
      resume?.();
    }
  }
  frame.body.append(signal, tap, proceed, start);
  document.addEventListener('visibilitychange', visibility);
  if (options.reservation) begin(options.reservation);
  else teaching('go');
  return { interrupt, dispose, snapshot: () => game?.snapshot() };
}
