import { LEVELS, puzzleFor } from '/play/puzzles.js';

export function setupSudokuObservation(getLevel) {
  const game = globalThis.syntheticGame;
  const start = document.createElement('button');
  start.id = 'sudoku-observation';
  start.textContent = '开始数独观察（0 分）';
  const dialog = document.createElement('dialog');
  dialog.id = 'sudoku-observation-dialog';
  const board = document.createElement('div');
  board.className = 'board';
  board.setAttribute('aria-label', '数独观察棋盘');
  const keypad = document.createElement('div');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const notice = document.createElement('p');
  notice.setAttribute('role', 'status');
  const end = document.createElement('button');
  end.textContent = '结束观察';
  dialog.append(board, keypad, status, end);
  document.getElementById('sudoku-start').after(start, notice, dialog);
  let round;
  let starting = false;
  const refresh = () => {
    const quota = game.quota('sudoku', 'observation');
    start.disabled = starting || quota.paused || !quota.available;
    if (!starting) start.textContent = `数独观察（0 分 · 今日剩余 ${quota.paused ? 0 : quota.available} 次）`;
    if (round && (quota.paused || Date.now() >= round.deadline)) {
      finish(quota.paused ? 'manual' : 'timeout');
    }
  };

  function finish(reason) {
    if (round) {
      game.emit(round.id, { event_type: 'end', end_reason: reason,
        ...(reason === 'completed' ? {} : { outcome: 'interrupted' }) });
      round = undefined;
    }
    if (dialog.open && reason !== 'completed') dialog.close();
  }

  start.onclick = async () => {
    if (starting || round) return;
    starting = true;
    refresh();
    try {
      const id = crypto.randomUUID();
      const level = getLevel();
      const duration = 10 * 60 * 1000;
      const error = await game.reserve(id, 'sudoku', { mode: 'observation', difficulty: level, duration });
      notice.textContent = error ?? '';
      if (error) return;
      game.consumeReservation(id);
      const plan = game.roundPlan(id);
      const { clues, solution } = puzzleFor(level, plan.serial);
      const values = [...clues];
      const { size, boxRows, boxCols } = LEVELS[level];
      board.dataset.size = size;
      board.style.setProperty('--size', size);
      round = { id, deadline: Date.now() + duration };
      let selected = -1;
      const cells = clues.map((value, index) => {
        const cell = document.createElement('button');
        const row = Math.floor(index / size);
        const column = index % size;
        cell.className = value ? 'cell fixed' : 'cell';
        cell.textContent = value || '';
        cell.disabled = Boolean(value);
        cell.setAttribute('aria-label', `第 ${row + 1} 行第 ${column + 1} 列`);
        if ((column + 1) % boxCols === 0 && column < size - 1) cell.classList.add('box-right');
        if ((row + 1) % boxRows === 0 && row < size - 1) cell.classList.add('box-bottom');
        cell.onclick = () => {
          if (selected >= 0) cells[selected].setAttribute('aria-pressed', 'false');
          selected = index;
          cell.setAttribute('aria-pressed', 'true');
        };
        return cell;
      });
      board.replaceChildren(...cells);
      keypad.replaceChildren(...Array.from({ length: size + 1 }, (_, digit) => {
        const button = document.createElement('button');
        button.textContent = digit || '擦除';
        button.onclick = () => {
          if (!round || selected < 0 || digit === values[selected]) return;
          values[selected] = digit;
          cells[selected].textContent = digit || '';
          game.emit(id, { event_type: digit ? 'edit' : 'erase', details: { board: plan.item_id, cell: selected, digit } });
          if (values.every((value, index) => value === solution[index])) {
            status.textContent = '观察完成 · 0 分';
            finish('completed');
          }
        };
        return button;
      }));
      status.textContent = '每行、每列和每个宫内数字各出现一次。观察不计分。';
      if (location.hash !== '#sudoku' || document.hidden) {
        finish('hidden');
        return;
      }
      dialog.showModal();
      game.emit(id, { event_type: 'present', details: { board: plan.item_id } });
    } finally {
      starting = false;
      refresh();
    }
  };
  end.onclick = () => finish('manual');
  dialog.addEventListener('close', () => finish('manual'));
  window.addEventListener('hashchange', () => { if (round) finish('manual'); });
  window.addEventListener('pagehide', () => finish('hidden'));
  setInterval(refresh, 500);
  refresh();
}
