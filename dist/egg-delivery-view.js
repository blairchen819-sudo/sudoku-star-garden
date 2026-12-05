import { button, gameFrame } from './games-common.js';
import { createEggDelivery, EGG_PREVIEW_MS } from './egg-delivery.js';
import { BOARD_SIZE } from './library/egg-routes.js';

const ARROWS = { up: '↑', right: '→', down: '↓', left: '←' };
const LABELS = { up: '向上', right: '向右', down: '向下', left: '向左' };

export function mountEggDelivery(root, plan, options = {}) {
  let timer;
  const frame = gameFrame(root, '恐龙送蛋', () => interrupt('manual_exit'));
  const game = createEggDelivery(plan, {
    ...options,
    onFinish(summary) {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
      frame.status.textContent = summary.completed ? '恐龙蛋送到了！' : '这局已结束。';
      frame.exit.disabled = true;
      controls.querySelectorAll('button').forEach(node => { node.disabled = true; });
      options.onFinish?.(summary);
    },
  });
  const board = document.createElement('div');
  board.className = 'edu-egg-board';
  board.setAttribute('role', 'img');
  const card = document.createElement('p');
  card.className = 'edu-egg-card';
  const controls = document.createElement('div');
  controls.className = 'edu-controls';
  const cells = [];
  for (let i = 0; i < BOARD_SIZE ** 2; i++) {
    const cell = document.createElement('span');
    cell.setAttribute('aria-hidden', 'true');
    cells.push(cell);
    board.append(cell);
  }
  function draw() {
    const seen = plan.condition !== 'preview-hidden' || game.phase === 'preview';
    const [x, y] = game.position;
    const [endX, endY] = plan.route.cells.at(-1);
    board.setAttribute('aria-label', `恐龙在第 ${y + 1} 行第 ${x + 1} 列，蛋巢在第 ${endY + 1} 行第 ${endX + 1} 列`);
    for (const cell of cells) {
      cell.textContent = '';
      cell.className = '';
    }
    if (seen) {
      plan.route.cells.slice(0, -1).forEach(([column, row], index) => {
        const cell = cells[row * BOARD_SIZE + column];
        cell.textContent = ARROWS[plan.route.steps[index]];
        cell.className = 'edu-route-cell';
      });
    }
    cells[endY * BOARD_SIZE + endX].textContent = '🪺';
    cells[y * BOARD_SIZE + x].textContent = game.phase === 'ended' && x === endX && y === endY ? '🥚' : '🦕';
    card.textContent = seen
      ? `路线卡：${plan.route.steps.map(step => LABELS[step]).join(' · ')}`
      : '路线卡已收起。';
  }
  function interrupt(reason) { game.interrupt(reason); }
  function visibility() {
    if (document.hidden) interrupt('page_hidden');
  }
  const moves = Object.keys(ARROWS).map(direction => button(`${ARROWS[direction]} ${LABELS[direction]}`, () => {
    const result = game.move(direction);
    if (result === null) return;
    draw();
    if (game.phase !== 'ended') frame.status.textContent = result ? '走对一步。' : '这一步的方向不对，再试试。';
  }));
  controls.append(...moves);
  if (plan.mode === 'practice') controls.append(
    button('重看路线', () => {
      if (game.review()) frame.status.textContent = card.textContent;
    }),
    button('下一步提示', () => {
      const hint = game.hint();
      if (hint) frame.status.textContent = `下一步${LABELS[hint]}。`;
    }),
  );
  frame.body.append(card, board, controls);
  draw();
  if (game.phase === 'preview') {
    frame.status.textContent = '先看路线卡，收起后再走。';
    moves.forEach(node => { node.disabled = true; });
    const hide = () => {
      if (!game.hidePreview()) {
        if (game.phase === 'preview') timer = setTimeout(hide, 16);
        return;
      }
      drawsWalking();
    };
    timer = setTimeout(hide, EGG_PREVIEW_MS);
  } else {
    drawsWalking();
  }
  function drawsWalking() {
    frame.status.textContent = plan.condition === 'preview-hidden'
      ? '按刚才记住的路线，把蛋送到巢里。'
      : '按路线卡的顺序，把蛋送到巢里。';
    moves.forEach(node => { node.disabled = false; });
    draw();
  }
  document.addEventListener('visibilitychange', visibility);
  visibility();
  return { interrupt };
}
