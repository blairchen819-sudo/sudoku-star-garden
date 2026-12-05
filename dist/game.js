import { LEVELS, puzzleFor } from './puzzles.js';
import { SAVE_KEY, HINT_LIMIT, STICKERS, newGame, newRound, readSave, editCell, undoEdit, awardCompletion } from './progress.js';

const get = (id) => document.getElementById(id);
const board = get('board');
const levels = get('levels');
const keypad = get('keypad');
const modal = get('modal');
const status = get('status');

let game;
let rawSave = null;
try {
  rawSave = localStorage.getItem(SAVE_KEY);
  game = readSave(rawSave);
} catch {
  game = newGame();
  get('save-warning').hidden = false;
}

let selected;
let pencil;
let showCheck;
let cells;
let focusAfterModal;
let confirmAction;

const activeRound = () => game.rounds[game.level];
const activePuzzle = () => puzzleFor(game.level, activeRound().serial);
const levelButtons = Object.entries(LEVELS).map(([key, { label }]) => {
  const button = makeButton(label);
  button.addEventListener('click', () => {
    if (!refreshFromStorage() || game.level === key) return;
    game.level = key;
    save();
    setupRound();
  });
  levels.append(button);
  return { key, button };
});

function makeButton(label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  return button;
}

function save() {
  try {
    const snapshot = JSON.stringify(game);
    localStorage.setItem(SAVE_KEY, snapshot);
    rawSave = snapshot;
    get('save-warning').hidden = true;
  } catch {
    get('save-warning').hidden = false;
  }
}

function refreshFromStorage() {
  try {
    const incoming = localStorage.getItem(SAVE_KEY);
    if (incoming && incoming !== rawSave) {
      const updated = readSave(incoming);
      const sameRound = updated.rounds[updated.level].id === activeRound().id;
      game = updated;
      rawSave = incoming;
      if (modal.open) modal.close();
      showCheck = false;
      if (sameRound) {
        if (activeRound().award) pencil = false;
        render();
        say(activeRound().award ? victoryMessage(activeRound()) : '已同步另一个页面的进度。');
      } else {
        setupRound({ synced: true });
        if (!activeRound().award) say('题目已在另一个页面更新，请先选一个空格。');
      }
      return false;
    }
  } catch {
    get('save-warning').hidden = false;
  }
  return true;
}

window.addEventListener('storage', ({ key }) => {
  if (key === SAVE_KEY) refreshFromStorage();
});

function say(message) {
  if (status.textContent !== message) status.textContent = message;
}

function place(index, size, box) {
  const row = Math.floor(index / size);
  const col = index % size;
  return { row, col, house: Math.floor(row / box) * box + Math.floor(col / box) };
}

function setupRound({ synced = false } = {}) {
  const { size, box } = LEVELS[game.level];
  const round = activeRound();
  const { clues } = activePuzzle();
  selected = synced ? clues.findIndex(Boolean) : round.values.indexOf(0);
  if (selected < 0) selected = Math.max(0, clues.indexOf(0));
  pencil = false;
  showCheck = false;
  document.body.classList.remove('victory');
  board.dataset.size = keypad.dataset.size = String(size);
  board.style.setProperty('--size', size);
  board.style.setProperty('--box', box);
  board.replaceChildren();
  keypad.replaceChildren();
  cells = clues.map((clue, index) => {
    const { row, col } = place(index, size, box);
    const button = makeButton('');
    button.className = 'cell';
    button.dataset.index = index;
    button.classList.toggle('fixed', Boolean(clue));
    button.classList.toggle('box-right', (col + 1) % box === 0);
    button.classList.toggle('box-bottom', (row + 1) % box === 0);
    button.classList.toggle('edge-right', col === size - 1);
    button.classList.toggle('edge-bottom', row === size - 1);
    button.addEventListener('focus', () => {
      if (index !== selected) select(index);
    });
    button.addEventListener('click', () => select(index));
    return button;
  });
  board.append(...cells);
  for (let number = 1; number <= size; number += 1) {
    const button = makeButton(number);
    button.addEventListener('click', () => enterNumber(number));
    keypad.append(button);
  }
  render();
  say(round.award ? victoryMessage(round) : '点一个空格，就可以填数字啦。');
}

function related(a, b) {
  return a.row === b.row || a.col === b.col || a.house === b.house;
}

function conflictsFor(index, places, values) {
  return Boolean(values[index]) && values.some((value, peer) =>
    peer !== index && value === values[index] && related(places[index], places[peer]));
}

function renderCell(cell, index, location, clue, value, marks, conflict, peer, match) {
  const { row, col } = location;
  const notes = Array.from({ length: LEVELS[game.level].size }, (_, i) => marks & (1 << i) ? String(i + 1) : '');
  const description = clue ? `题目给出的 ${clue}` : value || (marks ? `笔记 ${notes.filter(Boolean).join('、')}` : '空格');
  cell.setAttribute('aria-label', `第 ${row + 1} 行第 ${col + 1} 列，${description}${conflict ? '，需要检查' : ''}`);
  cell.setAttribute('aria-pressed', String(index === selected));
  cell.tabIndex = index === selected ? 0 : -1;
  cell.classList.toggle('peer', peer);
  cell.classList.toggle('match', match);
  cell.classList.toggle('conflict', conflict);
  if (marks) {
    const list = document.createElement('span');
    list.className = 'marks';
    list.setAttribute('aria-hidden', 'true');
    for (const number of notes) {
      const item = document.createElement('span');
      item.textContent = number;
      list.append(item);
    }
    cell.replaceChildren(list);
  } else {
    cell.textContent = value || '';
  }
}

function render() {
  const { size, box } = LEVELS[game.level];
  const { clues, solution } = activePuzzle();
  const { values, marks, hints, undo, award } = activeRound();
  const places = clues.map((_, i) => place(i, size, box));
  for (const [i, cell] of cells.entries()) {
    const wrong = showCheck && Boolean(values[i]) && values[i] !== solution[i];
    renderCell(cell, i, places[i], clues[i], values[i], marks[i], wrong || conflictsFor(i, places, values),
      related(places[i], places[selected]), Boolean(values[i]) && values[i] === values[selected]);
  }
  for (const { key, button } of levelButtons) button.setAttribute('aria-pressed', String(key === game.level));
  const locked = !editable();
  for (const button of keypad.children) button.disabled = locked;
  get('undo').disabled = Boolean(award) || !undo.length;
  get('erase').disabled = locked || (!values[selected] && !marks[selected]);
  get('notes').disabled = Boolean(award);
  get('notes').setAttribute('aria-pressed', String(pencil));
  get('hint').disabled = Boolean(award) || hints >= HINT_LIMIT;
  get('hints-left').textContent = HINT_LIMIT - hints;
  get('check').disabled = Boolean(award);
  get('new').classList.toggle('primary', Boolean(award));
  get('score').textContent = game.score;
  const blanks = clues.filter((value) => !value).length;
  const filled = blanks - values.filter((value) => !value).length;
  get('progress').max = blanks;
  get('progress').value = filled;
  get('progress-text').textContent = award ? '已完成' : `已填 ${filled} / ${blanks}`;
}

function editable() {
  return !activeRound().award && !activePuzzle().clues[selected];
}

function select(index, focus = false) {
  selected = index;
  render();
  if (focus) cells[index].focus();
  if (activeRound().award) return;
  if (cells[index].classList.contains('fixed')) say('这个数字是题目给的，试试旁边的空格。');
  else if (cells[index].classList.contains('conflict')) say('看看这格和同一行、列或小宫里的数字。');
  else say(pencil ? '笔记打开了，可以记下几个可能的数字。' : '选一个数字填进去。');
}

function victoryMessage(round) {
  const stickers = round.unlocked.length ? ` 获得贴纸「${round.unlocked.join('」「')}」！` : '';
  return `过关啦！获得 ${round.award} 分。${stickers}`;
}

function applyMove(changed, message) {
  if (!changed) return;
  const round = activeRound();
  showCheck = false;
  const { size, box } = LEVELS[game.level];
  const places = round.values.map((_, i) => place(i, size, box));
  const won = awardCompletion(game, game.level, activePuzzle().solution);
  if (won) {
    pencil = false;
    document.body.classList.add('victory');
  }
  save();
  render();
  if (won) say(victoryMessage(round));
  else if (conflictsFor(selected, places, round.values)) say('有重复数字，看看同一行、列或小宫。');
  else say(message);
}

function enterNumber(number) {
  if (!refreshFromStorage() || !editable()) return;
  const round = activeRound();
  if (pencil && round.values[selected]) {
    say('先擦除这格的数字，就能写笔记。');
    return;
  }
  const marks = pencil ? round.marks[selected] ^ (1 << (number - 1)) : 0;
  applyMove(editCell(round, selected, pencil ? 0 : number, marks), pencil ? '笔记已更新。' : '数字填好了。');
}

function erase() {
  if (refreshFromStorage() && editable()) applyMove(editCell(activeRound(), selected, 0), '这一格擦干净了。');
}

get('undo').addEventListener('click', () => {
  if (!refreshFromStorage()) return;
  const index = undoEdit(activeRound());
  if (index === null) return;
  selected = index;
  applyMove(true, '已撤销刚才的操作。');
});
get('erase').addEventListener('click', erase);
get('notes').addEventListener('click', () => {
  pencil = !pencil;
  render();
  say(pencil ? '笔记打开了，可以记下几个可能的数字。' : '笔记关上了，现在可以填数字。');
});
get('hint').addEventListener('click', () => {
  if (!refreshFromStorage()) return;
  const round = activeRound();
  if (round.award || round.hints >= HINT_LIMIT) return;
  const { solution } = activePuzzle();
  if (round.values[selected] === solution[selected]) {
    selected = solution.findIndex((value, i) => round.values[i] !== value);
  }
  if (selected < 0) return;
  round.hints += 1;
  pencil = false;
  applyMove(editCell(round, selected, solution[selected]), '提示帮你填好了一格。');
});
get('check').addEventListener('click', () => {
  if (!refreshFromStorage()) return;
  const round = activeRound();
  showCheck = true;
  render();
  const wrong = activePuzzle().solution.some((value, i) => round.values[i] && round.values[i] !== value);
  say(wrong ? '带下划线的格子需要再看看。' : '目前填的都对，继续填空格吧！');
});

function openModal(title, message, confirmLabel, onConfirm) {
  get('modal-title').textContent = title;
  const content = get('modal-content');
  const paragraph = document.createElement('p');
  paragraph.textContent = message;
  content.replaceChildren(paragraph);
  confirmAction = onConfirm;
  get('close').textContent = confirmAction ? '继续这题' : '关闭';
  get('confirm').hidden = !confirmAction;
  get('confirm').textContent = confirmLabel || '';
  focusAfterModal = document.activeElement;
  modal.showModal();
  get('close').focus();
  return content;
}

get('close').addEventListener('click', () => modal.close());
get('confirm').addEventListener('click', () => {
  const action = confirmAction;
  modal.close();
  action?.();
});
modal.addEventListener('close', () => {
  if (modal.open) return;
  confirmAction = null;
  if (focusAfterModal instanceof HTMLElement) focusAfterModal.focus();
});

function replaceRound() {
  if (!refreshFromStorage()) return;
  game.rounds[game.level] = newRound(game.level, activeRound().serial + 1);
  save();
  setupRound();
}

get('new').addEventListener('click', () => {
  if (!refreshFromStorage()) return;
  const { award, values, marks, hints } = activeRound();
  const { clues } = activePuzzle();
  const hasWork = hints || activeRound().undo.length ||
    values.some((value, i) => !clues[i] && value) || marks.some(Boolean);
  if (hasWork && !award) {
    openModal('要换一题吗？', '这道题还没做完，换题会清掉这题的进度。', '换新题', replaceRound);
  } else replaceRound();
});
get('help').addEventListener('click', () => {
  openModal('怎么玩？', '点一个空格，再点数字。热身填 1 到 4，其他难度填 1 到 9。每一行、每一列、每个粗线围着的小宫里，数字都只能出现一次。笔记可以记下猜测，提示会帮你填一格，每题有两次。');
});
get('collection').addEventListener('click', () => {
  refreshFromStorage();
  const earned = STICKERS.filter(({ field, target }) => game[field] >= target).length;
  const content = openModal('贴纸册', `已收集 ${earned} / ${STICKERS.length} 张 · ${game.score} 积分`);
  const list = document.createElement('ul');
  list.className = 'sticker-list';
  for (const { icon, name, target, field, goal } of STICKERS) {
    const unlocked = game[field] >= target;
    const item = document.createElement('li');
    item.classList.toggle('earned', unlocked);
    const picture = document.createElement('span');
    picture.className = 'sticker-icon';
    picture.setAttribute('aria-hidden', 'true');
    picture.textContent = unlocked ? icon : '◇';
    const label = document.createElement('strong');
    label.textContent = name;
    const detail = document.createElement('small');
    detail.textContent = unlocked ? '已收集' : goal;
    item.append(picture, label, detail);
    list.append(item);
  }
  content.append(list);
});

board.addEventListener('keydown', (event) => {
  if (event.metaKey || event.altKey || event.ctrlKey) return;
  const { size, box } = LEVELS[game.level];
  const { row, col } = place(selected, size, box);
  const next = {
    ArrowUp: row > 0 ? selected - size : selected,
    ArrowDown: row < size - 1 ? selected + size : selected,
    ArrowLeft: col > 0 ? selected - 1 : selected,
    ArrowRight: col < size - 1 ? selected + 1 : selected,
  };
  if (Object.hasOwn(next, event.key)) {
    event.preventDefault();
    select(next[event.key], true);
  } else if (event.key === 'Backspace' || event.key === 'Delete') {
    event.preventDefault();
    erase();
  } else if (/^[1-9]$/.test(event.key) && Number(event.key) <= size) {
    event.preventDefault();
    enterNumber(Number(event.key));
  }
});

setupRound();
