import { button, gameFrame } from './games-common.js';
import { createInsectLight } from './insect-light.js';

const SIGNAL = { go: '▶ 可以点', stop: '■ 不可以点' };

export function mountInsectLight(root, startRound, options = {}) {
  let game;
  let timer;
  let disposed = false;
  let starting = false;
  let exitReason;
  let tutorial = 'go';
  const frame = gameFrame(root, '昆虫红绿灯', () => interrupt());
  const signal = document.createElement('p');
  signal.className = 'edu-insect-signal';
  signal.setAttribute('aria-live', 'polite');
  const tap = button('点昆虫', () => {
    if (game) game.tap();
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
      if (!reservation) {
        if (!disposed) frame.status.textContent = '今天的次数已用完，或这个条件的题目已用完。';
        return;
      }
      const { plan, roundId } = reservation;
      game = createInsectLight(plan, { ...options, roundId, onFinish });
      if (disposed || document.hidden) {
        game.interrupt(exitReason ?? 'page_hidden');
        return;
      }
      start.hidden = true;
      frame.status.textContent = '看清提示再行动。';
      show();
      tap.focus();
      function show() {
        if (document.hidden) return interrupt('page_hidden');
        const target = game.present();
        if (!target) {
          if (!game.ended) timer = setTimeout(show, 16);
          return;
        }
        display(target);
        tap.disabled = false;
        timer = setTimeout(close, plan.window_ms);
      }
      function close() {
        if (document.hidden) return interrupt('page_hidden');
        if (!game.closeTrial()) {
          if (!game.ended) timer = setTimeout(close, 16);
          return;
        }
        if (game.ended) return;
        display(null);
        timer = setTimeout(show, plan.gap_ms);
      }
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
  }
  function teaching(stage) {
    tutorial = stage;
    display(stage === 'ready' ? null : stage);
    proceed.hidden = stage !== 'stop';
    start.hidden = stage !== 'ready';
    tap.disabled = stage === 'ready';
    frame.status.textContent = {
      go: '先练习。看到三角形和“可以点”，就点昆虫。',
      stop: '看到方块和“不可以点”，就等一等。',
      ready: '练习通过。正式一局里，遇到方块时不用按键。',
    }[stage];
  }
  function cleanup() {
    disposed = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', visibility);
    tap.disabled = true;
    start.hidden = true;
    proceed.hidden = true;
    frame.exit.disabled = true;
  }
  function onFinish(summary) {
    cleanup();
    signal.textContent = '';
    frame.status.textContent = summary.completed ? '本局完成。' : '本局已中断。';
    options.onFinish?.(summary);
  }
  function interrupt(reason = 'manual_exit') {
    exitReason = reason;
    if (game) game.interrupt(reason);
    else {
      cleanup();
      frame.status.textContent = '练习已结束。';
    }
  }
  function visibility() {
    if (document.hidden && (game || starting)) interrupt('page_hidden');
  }
  frame.body.append(signal, tap, proceed, start);
  teaching('go');
  document.addEventListener('visibilitychange', visibility);
  return { interrupt };
}
