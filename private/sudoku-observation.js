import { LEVELS, puzzleFor } from '/play/puzzles.js';

export function setupSudokuObservation(getLevel, createClock) {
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
  (document.getElementById('sudoku-blocked') ?? document.getElementById('sudoku-start')).after(start, notice, dialog);
  let round;
  let observedStart = false;
  const clock = createClock?.(() => location.hash === '#sudoku' && dialog.open &&
    !game.offline() && !game.quota('sudoku', 'observation').paused);
  let starting = false;
  const saveKey = game.observationSaveKey;
  const persist = () => sessionStorage.setItem(saveKey, JSON.stringify(round));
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
      const completed = reason === 'completed';
      const active_ms = completed ? clock?.read(round.id) : undefined;
      const evidence = createClock && {
        hint: { status: 'not_applicable' },
        ...(completed && { outcome: 'correct', response: { values: round.values },
          details: { board: game.roundPlan(round.id).item_id, ...(observedStart && { independent: true }) },
          ...(active_ms !== undefined && { active_ms }) }),
      };
      game.emit(round.id, { ...evidence, event_type: 'end', end_reason: reason,
        ...(reason === 'completed' ? {} : { outcome: 'interrupted' }) });
      round = undefined;
      observedStart = false;
      clock?.clear();
      sessionStorage.removeItem(saveKey);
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
      round = { id, deadline: game.deadline(id), values: [...puzzleFor(level, plan.serial).clues], selected: -1 };
      if (location.hash !== '#sudoku' || document.hidden) {
        finish('hidden');
        return;
      }
      persist();
      mount(plan);
      observedStart = true;
      clock?.begin(id);
      game.emit(id, { event_type: 'present', details: { board: plan.item_id },
        ...(createClock && { hint: { status: 'not_applicable' } }) });
    } finally {
      starting = false;
      refresh();
    }
  };

  function mount(plan) {
    const { id, values } = round;
    const level = plan.difficulty;
    const { clues, solution } = puzzleFor(level, plan.serial);
    const { size, boxRows, boxCols } = LEVELS[level];
    board.dataset.size = size;
    board.style.setProperty('--size', size);
    const cells = clues.map((value, index) => {
      const cell = document.createElement('button');
      const row = Math.floor(index / size);
      const column = index % size;
      cell.className = value ? 'cell fixed' : 'cell';
      cell.textContent = values[index] || '';
      cell.disabled = Boolean(value);
      cell.setAttribute('aria-pressed', String(round.selected === index));
      cell.setAttribute('aria-label', `第 ${row + 1} 行第 ${column + 1} 列`);
      if ((column + 1) % boxCols === 0 && column < size - 1) cell.classList.add('box-right');
      if ((row + 1) % boxRows === 0 && row < size - 1) cell.classList.add('box-bottom');
      cell.onclick = () => {
        if (!round || game.closed() || Date.now() >= round.deadline) return;
        if (round.selected >= 0) cells[round.selected].setAttribute('aria-pressed', 'false');
        round.selected = index;
        cell.setAttribute('aria-pressed', 'true');
        persist();
      };
      return cell;
    });
    board.replaceChildren(...cells);
    keypad.replaceChildren(...Array.from({ length: size + 1 }, (_, digit) => {
      const button = document.createElement('button');
      button.textContent = digit || '擦除';
      button.onclick = () => {
        if (!round || game.closed() || Date.now() >= round.deadline) return;
        const { selected } = round;
        if (selected < 0 || digit === values[selected]) return;
        values[selected] = digit;
        cells[selected].textContent = digit || '';
        persist();
        if (createClock) clock.read(id);
        game.emit(id, { event_type: digit ? 'edit' : 'erase', details: { board: plan.item_id, cell: selected, digit },
          ...(createClock && { hint: { status: 'not_applicable' } }) });
        if (values.every((value, index) => value === solution[index])) {
          status.textContent = '观察完成 · 0 分';
          finish('completed');
        }
      };
      return button;
    }));
    status.textContent = '每行、每列和每个宫内数字各出现一次。观察不计分。';
    dialog.showModal();
  }

  function recover() {
    if (round || location.hash !== '#sudoku' || document.hidden) return;
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem(saveKey) ?? 'null'); }
    catch {
      sessionStorage.removeItem(saveKey);
      notice.textContent = '上一局存档无法读取，请联网后刷新。';
      return;
    }
    if (!saved) return;
    const plan = game.roundPlan(saved.id);
    if (!game.canResume(saved.id) || plan?.bank_version !== 'sudoku-observation-v1' ||
        !Object.hasOwn(LEVELS, plan.difficulty)) {
      sessionStorage.removeItem(saveKey);
      notice.textContent = '上一局会话无法确认，请联网后刷新。';
      return;
    }
    const { clues } = puzzleFor(plan.difficulty, plan.serial);
    const { size } = LEVELS[plan.difficulty];
    round = saved;
    if (saved.deadline !== game.deadline(saved.id) || !Array.isArray(saved.values) ||
        saved.values.length !== clues.length || !clues.every((clue, i) =>
          Number.isInteger(saved.values[i]) && saved.values[i] >= 0 && saved.values[i] <= size &&
          (!clue || clue === saved.values[i])) ||
        !Number.isInteger(saved.selected) || saved.selected < -1 || saved.selected >= clues.length || clues[saved.selected]) {
      finish('recovered');
      notice.textContent = '上一局无法安全恢复，已中断。';
      return;
    }
    if (Date.now() >= round.deadline || game.quota('sudoku', 'observation').paused) {
      const expired = Date.now() >= round.deadline;
      finish(expired ? 'timeout' : 'manual');
      notice.textContent = expired ? '上一局已超时。' : '这款游戏已由家长暂停。';
      return;
    }
    mount(plan);
    notice.textContent = '已继续上一局。';
  }

  end.onclick = () => finish('manual');
  dialog.addEventListener('close', () => finish('manual'));
  window.addEventListener('hashchange', () => { if (round) finish('manual'); else recover(); });
  document.addEventListener('visibilitychange', recover);
  setInterval(refresh, 500);
  refresh();
  recover();
}
