import { LEVELS } from './puzzles.js';
import { loadLibrary, loadSavedPuzzle, preloadLibraries } from './library.js';
import {
  LEGACY_SAVE_KEY, V2_SAVE_KEY, V3_SAVE_KEY, V4_SAVE_KEY, SAVE_KEY, STICKERS,
  puzzleForRound, ensureRound, advanceRound, resumeSavedRound, libraryUsage, editCell, undoEdit, awardCompletion,
  clearEntries, handEntries,
} from './progress.js';
import { setupRewards } from './reward-view.js';
import { createFamilyClock, FAMILY_SAVE_KEY, gameSetting, localId, readFamily, reserveStart, serializeFamily } from './family.js';
import {
  dinoObservationEvents, dinoObservationPlan, dinoQuestionTimed, dinoRoundDuration, finishDino, settleExpired,
} from './dino.js';
import { setupDino } from './dino-view.js';
import { setupLobby, startMessage } from './lobby-host.js';
import * as offlineGames from './games-common.js';

const privateGame = globalThis.syntheticGame;
if (!privateGame) offlineGames.identifyPublicGameClient?.();
const saveStorage = privateGame?.storage ?? localStorage;
const saveKey = (privateGame?.savePrefix ?? '') + FAMILY_SAVE_KEY;
const starScoreIdentityKey = `${FAMILY_SAVE_KEY}:star-score-identity`;
const familyClock = createFamilyClock();
void preloadLibraries();
// Constellation album ships with playAssets so family login recovers the same entry/draw/save path.
const starsLoading = loadStars();
const ledgerLoading = import('./star-ledger.js').catch(() => null);
let stars = null;
let starView = null;

async function loadStars() {
  try {
    const [album, view] = await Promise.all([import('./star-album.js'), import('./star-view.js')]);
    if (!album.weightedDrawForLedger) return null;
    const sheet = document.createElement('link');
    sheet.rel = 'stylesheet';
    sheet.href = new URL('./star-cards.css', import.meta.url).href;
    document.head.append(sheet);
    return { ...album, ...view };
  } catch {
    return null;
  }
}

const get = (id) => document.getElementById(id);
const board = get('board');
const levels = get('levels');
const modes = get('modes');
const keypad = get('keypad');
const modal = get('modal');
const status = get('status');

let game;
let rawSave = null;
let familySaved = false;
const saveKeys = privateGame ? [saveKey] : [saveKey, SAVE_KEY, V4_SAVE_KEY, V3_SAVE_KEY, V2_SAVE_KEY, LEGACY_SAVE_KEY];
function loadSnapshot() {
  for (const key of saveKeys) {
    const snapshot = saveStorage.getItem(key);
    if (snapshot !== null) return { snapshot, legacy: key !== saveKey };
  }
  return { snapshot: null, legacy: true };
}
try {
  const { snapshot, legacy } = loadSnapshot();
  rawSave = snapshot;
  game = readFamily(snapshot, legacy);
  familySaved = !legacy;
} catch {
  rawSave = null;
  game = readFamily(null, true);
  get('save-warning').hidden = false;
}

let selected;
let pencil;
let showCheck;
let cells;
let focusAfterModal;
let confirmAction;
let ready = false;
let levelRequest = 0;

const activeRound = () => game.rounds[game.level];
const activePuzzle = () => activeRound() && puzzleForRound(game.level, activeRound());
const locks = navigator.locks;
// Shared by the write-lock fallback and the public album's card seed; the private shell needs it only without locks.
let writeDatabase = locks && privateGame ? null : openWriteDatabase();
async function starDatabase() {
  const attempt = writeDatabase;
  if (!(await attempt) && attempt === writeDatabase) writeDatabase = openWriteDatabase();
  return writeDatabase;
}
const database = locks ? null : writeDatabase;
let safeWrites = Boolean(locks);
let serializedWrite = false;
let writeTransaction = null;
database?.then(connection => {
  safeWrites = Boolean(connection);
  refreshRewards();
});

function openWriteDatabase() {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open('sudoku-star-garden-writes', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('writes');
      request.onsuccess = () => {
        const connection = request.result;
        connection.onclose = connection.onversionchange = () => {
          connection.close();
          if (!privateGame) writeDatabase = Promise.resolve(null);
        };
        resolve(connection);
      };
      request.onblocked = () => resolve(null);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function write(action) {
  function run(serialized, transaction = null) {
    serializedWrite = serialized;
    writeTransaction = transaction;
    try { return action(serialized); }
    finally {
      serializedWrite = false;
      writeTransaction = null;
    }
  }

  if (locks) return locks.request(V2_SAVE_KEY, async () => {
    serializedWrite = true;
    try { return await action(true); }
    finally { serializedWrite = false; }
  });
  const connection = await database;
  if (!connection) return run(false);
  // A readwrite transaction keeps the localStorage read and write in one
  // turn across tabs, including on HTTP where Web Locks is unavailable.
  return new Promise((resolve, reject) => {
    try {
      const transaction = connection.transaction('writes', 'readwrite');
      const request = transaction.objectStore('writes').get(V2_SAVE_KEY);
      request.onsuccess = () => {
        try { resolve(run(true, transaction)); }
        catch (error) { reject(error); }
      };
      request.onerror = () => resolve(run(false));
    } catch {
      resolve(run(false));
    }
  });
}

async function prepareLevel(key, saved = []) {
  try {
    void preloadLibraries();
    await Promise.all([loadLibrary(key), ...saved.map(({ id }) => loadSavedPuzzle(key, id))]);
    return true;
  } catch {
    say('题库暂时无法加载，请稍后再试。');
    return false;
  }
}

async function switchLevel(key) {
  refreshFromStorage();
  const request = ++levelRequest;
  const round = game.rounds[key];
  if (!(await prepareLevel(key, round ? [round] : []))) return;
  await write(() => {
    if (request !== levelRequest || !refreshFromStorage()) return;
    if (key === game.level && ready) return;
    ensureRound(game, key);
    game.level = key;
    const { size } = LEVELS[key];
    if (size !== 4) game.lastLevels[size] = key;
    save();
    setupRound();
  });
}

const modeButtons = [[4, '热身'], [6, '6×6'], [9, '9×9']].map(([size, label]) => {
  const button = makeButton(label);
  button.addEventListener('click', () => {
    refreshFromStorage();
    switchLevel(size === 4 ? 'warmup' : game.lastLevels[size]);
  });
  modes.append(button);
  return { size, button };
});
const levelButtons = Object.entries(LEVELS).map(([key, { label }]) => {
  if (key === 'warmup') return null;
  const button = makeButton(label);
  button.dataset.level = key;
  button.addEventListener('click', () => switchLevel(key));
  levels.append(button);
  return { key, button };
}).filter(Boolean);

function makeButton(label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  return button;
}

function save({ publishStars = true } = {}) {
  try {
    if (privateGame?.closed()) throw new Error('Private game grant closed');
    if (!serializedWrite) throw new Error('Cross-tab storage unavailable');
    const current = saveStorage.getItem(saveKey);
    if ((current !== null || familySaved) && current !== rawSave) throw new Error('Current family save could not be read');
    if (!privateGame) {
      try {
        if (current === null) saveStorage.removeItem(starScoreIdentityKey);
        if (current === null || !saveStorage.getItem(starScoreIdentityKey)) {
          saveStorage.setItem(starScoreIdentityKey, localId());
        }
      } catch { /* A missing identity disables new score recovery receipts. */ }
    }
    const snapshot = serializeFamily(game);
    saveStorage.setItem(saveKey, snapshot);
    familySaved = true;
    rawSave = snapshot;
    get('save-warning').hidden = true;
    if (publishStars && !privateGame) {
      const pending = pendingStars();
      if (pending.length) void syncWeightedStars(pending);
      if (stars && legacyPendingStars().length) queueMicrotask(() => void settlePendingStars());
    }
    return true;
  } catch {
    get('save-warning').hidden = false;
    return false;
  }
}

function filledCells(round) {
  return (round?.values ?? []).filter(Boolean).length;
}

function dinoNotBehind(current, incoming) {
  const run = current?.run;
  const next = incoming?.run;
  if (!next) return true;
  if (!run || run.id !== next.id) return false;
  if ((run.questions?.length ?? 0) < (next.questions?.length ?? 0)) return false;
  if (run.questions.length !== next.questions.length) return true;
  if ((run.questions.at(-1)?.answers?.length ?? 0) < (next.questions.at(-1)?.answers?.length ?? 0)) return false;
  const selected = run.questions.at(-1)?.selected ?? [];
  const incomingSelected = next.questions.at(-1)?.selected ?? [];
  if (incomingSelected.length > selected.length) return false;
  return incomingSelected.every((index, position) => selected[position] === index);
}

// This page's own family save echoes back through family-sync. Keep a digit or
// a selected card that the echo has not caught up with yet.
function keepLocalPlay(updated) {
  const here = game.rounds?.[game.level];
  const there = updated.rounds?.[updated.level];
  if (here && there) {
    if (here.id !== there.id || game.level !== updated.level) return false;
    const left = here.values ?? [];
    const right = there.values ?? [];
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (right[index] && right[index] !== left[index]) return false;
    }
    if (filledCells(here) < filledCells(there)) return false;
  }
  return dinoNotBehind(game.dino, updated.dino);
}

function localAhead(updated) {
  if (!keepLocalPlay(updated)) return false;
  const here = game.rounds?.[game.level];
  const there = updated.rounds?.[updated.level];
  if (here && there && filledCells(here) > filledCells(there)) return true;
  const run = game.dino?.run;
  const next = updated.dino?.run;
  if (run && !next) return true;
  if (!run || !next || run.id !== next.id) return false;
  if ((run.questions?.length ?? 0) > (next.questions?.length ?? 0)) return true;
  const question = run.questions.at(-1);
  const incomingQuestion = next.questions.at(-1);
  return (question?.answers?.length ?? 0) > (incomingQuestion?.answers?.length ?? 0) ||
    (question?.selected?.length ?? 0) > (incomingQuestion?.selected?.length ?? 0);
}

function refreshFromStorage({ peer = false, rejected = false } = {}) {
  try {
    const { snapshot: incoming, legacy } = loadSnapshot();
    if (familySaved && legacy) {
      get('save-warning').hidden = false;
      return false;
    }
    if (incoming && incoming !== rawSave) {
      const updated = readFamily(incoming, legacy);
      mergeStarProjection(updated);
      familySaved = !legacy;
      const boardChanged = updated.level !== game.level ||
        JSON.stringify(updated.rounds) !== JSON.stringify(game.rounds) ||
        JSON.stringify(updated.queuedRounds) !== JSON.stringify(game.queuedRounds) ||
        updated.completed.length !== game.completed.length;
      if (!peer && !rejected && localAhead(updated)) {
        if (updated.protection?.settings) {
          game = { ...game, protection: { ...game.protection, settings: updated.protection.settings } };
        }
        rawSave = incoming;
        return true;
      }
      if (!boardChanged) {
        game = updated;
        rawSave = incoming;
        return true;
      }
      const sameRound = ready && updated.level === game.level && updated.rounds[updated.level]?.id === activeRound()?.id;
      const incomingRound = updated.rounds[updated.level];
      const validatedSameRound = sameRound && ensureRound(updated, updated.level) === incomingRound;
      game = updated;
      rawSave = incoming;
      if (modal.open) modal.close();
      showCheck = false;
      if (validatedSameRound) {
        if (activeRound().award) pencil = false;
        render();
        if (peer) say(activeRound().award ? victoryMessage(activeRound()) : '已同步另一个页面的进度。');
      } else {
        showActiveRound({ synced: peer });
      }
      renderLibrary();
      return false;
    }
  } catch {
    get('save-warning').hidden = false;
    return true;
  }
  return true;
}

function refreshFamilyView({ key, oldValue, newValue, peer = false, rejected = false }) {
  if (key === null || key === saveKey || (saveKeys.includes(key) && !saveStorage.getItem(saveKey))) {
    if (!privateGame && key === saveKey && newValue === null) {
      try {
        if (saveStorage.getItem(saveKey) === null) saveStorage.removeItem(starScoreIdentityKey);
      } catch { /* An inaccessible save cannot be repaired. */ }
    }
    const previousRewards = JSON.stringify(game.rewards);
    const albumBefore = starSnapshot();
    refreshFromStorage({ peer, rejected });
    if (JSON.stringify(game.rewards) !== previousRewards) refreshRewards();
    dinoView.refresh();
    lobbyView?.refresh();
    if (JSON.stringify(starSnapshot()) !== JSON.stringify(albumBefore)) {
      starView?.refresh();
      replayPeerStar(albumBefore);
      if (legacyPendingStars().length) void settlePendingStars();
    }
    if (!privateGame) {
      observeLegacyDraws(oldValue, newValue);
      void syncWeightedStars();
    }
    retryOwedStars();
  }
}
window.addEventListener('storage', event => refreshFamilyView({
  key: event.key, oldValue: event.oldValue, newValue: event.newValue, peer: true,
}));
window.addEventListener('family-sync', event => refreshFamilyView({ key: saveKey, rejected: event.detail?.rejected }));

function say(message) {
  if (status.textContent !== message) status.textContent = message;
}

function place(index, { size, boxRows, boxCols }) {
  const row = Math.floor(index / size);
  const col = index % size;
  return { row, col, house: Math.floor(row / boxRows) * (size / boxCols) + Math.floor(col / boxCols) };
}

const exhausted = '这档题已全部完成';

function renderLevelChoice(size) {
  for (const mode of modeButtons) mode.button.setAttribute('aria-pressed', String(mode.size === size));
  for (const { key, button } of levelButtons) {
    button.hidden = LEVELS[key].size !== (size === 4 ? 9 : size);
    button.setAttribute('aria-pressed', String(key === game.level));
  }
  get('score').textContent = game.score;
}

function renderNoRound(message) {
  ready = false;
  selected = -1;
  board.hidden = true;
  delete board.dataset.puzzleId;
  delete board.dataset.level;
  board.replaceChildren();
  keypad.replaceChildren();
  get('progress').parentElement.hidden = true;
  for (const id of ['undo', 'erase', 'clear', 'notes', 'check']) get(id).disabled = true;
  get('new').classList.remove('primary');
  document.body.classList.remove('victory');
  board.classList.remove('complete');
  renderLevelChoice(LEVELS[game.level].size);
  syncSudokuAccess();
  say(message);
}

async function showActiveRound({ synced = false } = {}) {
  const key = game.level;
  const round = activeRound();
  const id = round?.id;
  if (synced || !activePuzzle()) renderNoRound('题库加载中…');
  if (!(await prepareLevel(key, round ? [round] : []))) return;
  await write(() => {
    if (!refreshFromStorage() || game.level !== key || activeRound()?.id !== id) return;
    const previous = activeRound();
    if (ensureRound(game, key) !== previous && rawSave) save();
    setupRound({ synced });
    renderLibrary();
  });
}

function setupRound({ synced = false } = {}) {
  const geometry = LEVELS[game.level];
  const { size, boxRows, boxCols } = geometry;
  const round = activeRound();
  const puzzle = activePuzzle();
  if (!puzzle) {
    renderNoRound(libraryUsage(game, game.level).remaining === 0 ? exhausted : '题库暂时无法加载，请点「换一题」重试。');
    return;
  }
  const { clues } = puzzle;
  ready = true;
  board.hidden = false;
  board.dataset.puzzleId = puzzle.id;
  board.dataset.level = game.level;
  get('progress').parentElement.hidden = false;
  const givens = clues.filter(Boolean).length;
  const givenCount = get('given-count');
  givenCount.hidden = size !== 6;
  givenCount.textContent = game.level === 'easy6' && givens === 19
    ? '给定 19 个数字 · 容易上手' : `给定 ${givens} 个数字`;
  selected = synced ? clues.findIndex(Boolean) : round.values.indexOf(0);
  if (selected < 0) selected = Math.max(0, clues.indexOf(0));
  pencil = false;
  showCheck = false;
  document.body.classList.remove('victory');
  board.dataset.size = keypad.dataset.size = String(size);
  board.style.setProperty('--size', size);
  board.style.setProperty('--box-rows', boxRows);
  board.style.setProperty('--box-cols', boxCols);
  board.replaceChildren();
  keypad.replaceChildren();
  cells = clues.map((clue, index) => {
    const { row, col } = place(index, geometry);
    const button = makeButton('');
    button.className = 'cell';
    button.dataset.index = index;
    button.classList.toggle('fixed', Boolean(clue));
    button.classList.toggle('box-right', (col + 1) % boxCols === 0);
    button.classList.toggle('box-bottom', (row + 1) % boxRows === 0);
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
    button.addEventListener('click', () => queueBoardAction(options => enterNumber(number, options), editable));
    keypad.append(button);
  }
  render();
  syncSudokuAccess();
  say(sudokuBlock() ?? (round.award ? victoryMessage(round) : synced
    ? '题目已在另一个页面更新，请先选一个空格。' : '点一个空格，就可以填数字啦。'));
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
  const description = clue ? `题目给出的 ${clue}` : value ? `我填的 ${value}`
    : marks ? `笔记 ${notes.filter(Boolean).join('、')}` : '空格';
  cell.setAttribute('aria-label', `第 ${row + 1} 行第 ${col + 1} 列，${description}${conflict ? '，需要检查' : ''}`);
  cell.setAttribute('aria-pressed', String(index === selected));
  cell.tabIndex = index === selected ? 0 : -1;
  cell.classList.toggle('filled', !clue && Boolean(value));
  cell.classList.toggle('noted', !clue && !value && Boolean(marks));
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
  const geometry = LEVELS[game.level];
  const { size } = geometry;
  const { clues, solution } = activePuzzle();
  const { values, marks, undo, award } = activeRound();
  const places = clues.map((_, i) => place(i, geometry));
  for (const [i, cell] of cells.entries()) {
    const wrong = showCheck && Boolean(values[i]) && values[i] !== solution[i];
    renderCell(cell, i, places[i], clues[i], values[i], marks[i], wrong || conflictsFor(i, places, values),
      related(places[i], places[selected]), Boolean(values[i]) && values[i] === values[selected]);
  }
  renderLevelChoice(size);
  const locked = !editable();
  for (const button of keypad.children) button.disabled = locked;
  get('undo').disabled = Boolean(award) || !undo.length;
  get('erase').disabled = locked || (!values[selected] && !marks[selected]);
  get('clear').disabled = Boolean(award) || !handEntries(activeRound(), clues).length;
  board.classList.toggle('complete', Boolean(award));
  get('notes').disabled = Boolean(award);
  get('notes').setAttribute('aria-pressed', String(pencil));
  get('check').disabled = Boolean(award);
  get('new').classList.toggle('primary', Boolean(award));
  const blanks = clues.filter((value) => !value).length;
  const filled = blanks - values.filter((value) => !value).length;
  get('progress').max = blanks;
  get('progress').value = filled;
  get('progress-text').textContent = award ? '已完成' : `已填 ${filled} / ${blanks}`;
}

function editable() {
  return ready && !activeRound().award && !activePuzzle().clues[selected];
}

function select(index, focus = false) {
  if (!ready) return;
  selected = index;
  render();
  if (focus) cells[index].focus();
  if (activeRound().award) return;
  if (cells[index].classList.contains('fixed')) say('这个数字是题目给的，试试旁边的空格。');
  else if (cells[index].classList.contains('conflict')) say('看看这格和同一行、列或小宫里的数字。');
  else say(pencil ? '笔记打开了，可以记下几个可能的数字。' : '选一个数字填进去。');
}

// Intents precede scores; a saved score makes the round eligible for settlement.
let starLedger = null;
let scoreRepairOwed = false;
const unarchivedStars = new Set();
const observedLegacyDraws = new Map();
let ledgerModule = null;
let starSync = Promise.resolve();
function pendingStars(album = game.constellationsV2) {
  const pending = album?.pending;
  return Array.isArray(pending) ? pending.filter(id => typeof id === 'string' && game.completed.includes(id)) : [];
}

function legacyPendingStars() {
  return pendingStars(game.constellations ?? {});
}

function hasPendingStars() {
  return scoreRepairOwed || pendingStars().length || unarchivedStars.size || starLedger?.pending.length ||
    Object.keys(starLedger?.intents ?? {}).length || Object.keys(starLedger?.receipts ?? {}).length || legacyPendingStars().length ||
    (!starSeedIsAuthoritative && ready && activeRound()?.award && starLedger?.draws[activeRound().id]);
}

function markPendingStar(id) {
  const album = game.constellationsV2;
  game.constellationsV2 = { ...album, pending: [...new Set([...pendingStars(), id])] };
}

function starSnapshot() {
  return [game.constellations, game.constellationsV2];
}

function mergeStarProjection(family) {
  if (!starLedger) return;
  family.constellationsV2 = ledgerModule.starLedgerProjection(starLedger, family.constellationsV2?.pending);
}

function savedSudokuAward(family, id) {
  return family.completed.includes(id) && (
    Object.values(family.rounds).some(round => round?.id === id && round.award > 0) ||
    Object.values(family.rewards.months).some(month =>
      month.completions.some(award => award.roundId === id && award.source === 'sudoku' && award.points > 0)));
}

function observeLegacyDraws(oldValue, newValue) {
  if (!oldValue || !newValue) return;
  try {
    const previous = JSON.parse(oldValue).constellations?.draws ?? {};
    const updated = readFamily(newValue, false);
    const awardTimes = new Map(Object.values(updated.rewards.months).flatMap(month =>
      month.completions.filter(award => award.source === 'sudoku').map(award => [award.roundId, award.at])));
    for (const [id, draw] of Object.entries(updated.constellations?.draws ?? {})) {
      if (!Object.hasOwn(previous, id) && savedSudokuAward(updated, id) &&
          typeof draw?.id === 'string' && Number.isInteger(draw.count) && draw.count > 0) {
        observedLegacyDraws.set(id, { ...draw, at: awardTimes.get(id) ?? Date.now() });
      }
    }
  } catch { /* A failed or malformed storage notification is not proof of an award. */ }
}

function syncWeightedStars(committedPending = []) {
  for (const id of committedPending) unarchivedStars.add(id);
  starSync = starSync.then(async () => {
    ledgerModule ??= await ledgerLoading;
    if (!ledgerModule) return;
    const connection = await starDatabase();
    if (!connection) return retrySeedLater();

    // Probe outside the save lock so an unanswered window never blocks gameplay.
    // The actual decision uses a fresh read inside the same lock v18 writes use.
    const gate = stars && hasPendingStars() && await offlineGames.publicStarClientsCurrent?.();
    const checkedAt = performance.now();
    const result = await write(serialized => {
      if (!serialized) return null;
      if (gate && !writeTransaction && performance.now() - checkedAt >= 250) {
        // A queued Web Lock can outlive the earlier proof. Refresh it while
        // holding this lock before looking at the authoritative save.
        return offlineGames.publicStarClientsCurrent().then(current => settle(current, performance.now()));
      }
      return settle(gate, checkedAt);
    });

    function settle(confirmed, checked) {
      let stored;
      try {
        const { snapshot, legacy } = loadSnapshot();
        stored = readFamily(snapshot, legacy);
      } catch {
        get('save-warning').hidden = false;
        return null;
      }

      const witnessed = new Map(observedLegacyDraws);
      const localPending = stored.constellationsV2?.pending ?? [];
      const fallback = [...unarchivedStars, ...localPending].filter(id => savedSudokuAward(stored, id));
      const legacy = stars?.normalizeStarAlbum(stored.constellations);
      const awardTimes = new Map(Object.values(stored.rewards.months).flatMap(month =>
        month.completions.map(award => [award.roundId, award.at])));
      const identity = saveStorage.getItem(starScoreIdentityKey);
      return ledgerModule.transactStarLedger(connection, prior => {
        const clean = confirmed && performance.now() - checked < 250;
        const observed = ledgerModule.recordLegacyWitnesses(prior, witnessed);
        const verified = ledgerModule.reconcileStarIntents(observed, id => savedSudokuAward(stored, id) ||
          Object.hasOwn(observed.legacyWitnesses ?? {}, id),
        // The IndexedDB lock fallback uses a second serialized transaction for the score write.
        intent => clean && (!intent.splitWrite || Date.now() - intent.at >= 3000));
        const missing = new Set(ledgerModule.missingStarScores(verified, stored, identity).map(row => row.roundId));
        const decide = clean ? (id, ledger) => {
          if (missing.has(id)) return null;
          const old = legacy.draws[id] ?? ledger.legacyWitnesses[id];
          if (old && stars.STAR_CARD_BY_ID[old.id]) return { ...old, rule: 'legacy' };
          if (starSeedIsAuthoritative) {
            return { ...stars.weightedDrawForLedger(starSeed, id, ledger, legacy), at: awardTimes.get(id) ?? Date.now() };
          }
          return null;
        } : null;
        return ledgerModule.updateStarLedger(verified, fallback, decide);
      }, writeTransaction).then(result => {
        if (result) {
          for (const id of fallback) unarchivedStars.delete(id);
          for (const [id, draw] of witnessed) {
            if (observedLegacyDraws.get(id) === draw) observedLegacyDraws.delete(id);
          }
        }
        return result;
      });
    }
    if (!result) return retrySeedLater();

    starLedger = result.ledger;
    if (hasPendingStars()) retrySeedLater();
    const restored = await write(serialized => {
      if (!serialized) return;
      refreshFromStorage();
      mergeStarProjection(game);
      const repaired = restoreStarScoreSave();
      if (scoreRepairOwed) retrySeedLater();
      const storedProjection = rawSave && JSON.parse(rawSave).constellationsV2;
      const savedProjection = ledgerModule.starLedgerProjection(starLedger, storedProjection?.pending);
      const knownAwards = [...Object.keys(starLedger.draws), ...starLedger.pending];
      // Never turn a display repair into a whole-save write from a pre-award snapshot.
      if (knownAwards.every(id => game.completed.includes(id)) &&
          JSON.stringify(storedProjection ?? null) !== JSON.stringify(savedProjection ?? null) &&
          JSON.stringify(savedProjection ?? null) === JSON.stringify(game.constellationsV2 ?? null)) {
        if (starSeed) game.constellations = stars.withStarSeed(game.constellations, starSeed);
        save({ publishStars: false });
      }
      starView?.refresh();
      const round = ready ? activeRound() : null;
      if (round?.award) {
        say(victoryMessage(round));
        if (result.applied.get(round.id)?.rule === 'v2') showOwedStar(stars.starDrawForRound(game, round.id, starLedger?.legacyWitnesses));
      }
      return repaired;
    });
    if (restored) void syncWeightedStars();
  }).catch(() => {
    get('save-warning').hidden = false;
    retrySeedLater();
  });
  return starSync;
}

// Replay only against the current public save while holding the normal save lock.
function restoreStarScoreSave() {
  scoreRepairOwed = false;
  if (!starLedger || !familySaved || !rawSave || saveStorage.getItem(saveKey) !== rawSave) return false;
  const missing = ledgerModule.missingStarScores(starLedger, game, saveStorage.getItem(starScoreIdentityKey));
  if (!missing.length) return false;
  const updated = readFamily(rawSave, false);
  ledgerModule.restoreStarScores(updated, missing);
  mergeStarProjection(updated);
  const previous = game;
  const previousRaw = rawSave;
  game = updated;
  const saved = save({ publishStars: false });
  game = previous;
  rawSave = previousRaw;
  if (!saved) {
    scoreRepairOwed = true;
    return false;
  }
  refreshFromStorage();
  refreshRewards();
  lobbyView?.refresh();
  return true;
}

function showOwedStar(draw) {
  if (draw?.id && !draw.replayed && !get('sudoku').hidden && !document.querySelector('dialog[open]')) {
    starView?.showDraw(draw, cells[selected]);
  }
}

// Another tab settled the active round's owed card: show the same victory text without a dialog.
function replayPeerStar([legacy, weighted]) {
  const round = ready ? activeRound() : null;
  if (!stars || !round?.award || stars.starDrawForRound({ constellations: legacy, constellationsV2: weighted }, round.id)
    || !stars.starDrawForRound(game, round.id, starLedger?.legacyWitnesses)) return;
  say(victoryMessage(round));
}

// The family's card seed. Web Locks only serialize writes; another tab's localStorage can still return a save
// without the seed, so the authoritative copy lives in IndexedDB, whose readwrite transactions are serialized
// and visible across tabs once committed. Boards are settled only after this seed is known.
const STAR_SEED_KEY = 'star-seed';
let starSeed = null;
let starSeedIsAuthoritative = false;
let seedEnsuring = null;
let seedRetry = null;
let seedRetryDelay = 500;

async function resolveStarSeed(hint) {
  const connection = await starDatabase();
  if (!connection) return { unavailable: true, seed: null };
  return new Promise(resolve => {
    const failed = () => resolve({ unavailable: false, seed: null });
    try {
      const transaction = connection.transaction('writes', 'readwrite');
      const store = transaction.objectStore('writes');
      let seed = null;
      const request = store.get(STAR_SEED_KEY);
      request.onsuccess = () => {
        seed = stars.validStarSeed(request.result);
        if (seed) return;
        seed = stars.validStarSeed(hint) ?? stars.randomStarSeed();
        store.put(seed, STAR_SEED_KEY);
      };
      transaction.oncomplete = () => resolve({ unavailable: false, seed });
      transaction.onerror = failed;
      transaction.onabort = failed;
    } catch {
      failed();
    }
  });
}

// Concurrent calls share one attempt.
function ensureStarSeed() {
  seedEnsuring ??= resolveSeed().finally(() => { seedEnsuring = null; });
  return seedEnsuring;
}

// Owed cards retry the seed after a won board, a synced save, the page showing again, and on a backoff timer
// after a failed attempt, so a board left on its victory screen still gets its card.
function retryOwedStars() {
  if (!stars || !hasPendingStars()) return;
  if (!starSeedIsAuthoritative) void ensureStarSeed();
  void syncWeightedStars();
}

function retrySeedLater() {
  if (seedRetry || !hasPendingStars()) return;
  seedRetry = setTimeout(() => {
    seedRetry = null;
    retryOwedStars();
  }, seedRetryDelay);
  seedRetryDelay = Math.min(seedRetryDelay * 2, 30000);
}

function resumeStars() {
  if (privateGame) return;
  void syncWeightedStars();
  retryOwedStars();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') resumeStars();
});
window.addEventListener('focus', resumeStars);
window.addEventListener('pageshow', event => {
  if (event.persisted) resumeStars();
});
if (!privateGame) navigator.serviceWorker?.addEventListener('controllerchange', resumeStars);

// Only when IndexedDB cannot be opened at all is the save's own seed read and written inside the serialized
// write. A failed seed transaction on an open database leaves the seed unknown, so owed cards stay owed.
async function resolveSeed() {
  if (starSeedIsAuthoritative) return;
  try {
    const { unavailable, seed: authoritative } = await resolveStarSeed(game.constellations?.seed);
    if (!unavailable && !authoritative) {
      get('save-warning').hidden = false;
      retrySeedLater();
      return;
    }
    await write(serialized => {
      if (!serialized) return;
      refreshFromStorage();
      const seed = authoritative ?? stars.validStarSeed(game.constellations?.seed) ?? stars.randomStarSeed();
      if (game.constellations?.seed !== seed) {
        const before = game.constellations;
        game.constellations = stars.withStarSeed(game.constellations, seed);
        if (!save()) {
          game.constellations = before;
          if (!authoritative) return;
        }
      }
      starSeed = seed;
      starSeedIsAuthoritative = Boolean(authoritative);
    });
  } catch {
    get('save-warning').hidden = false;
  }
  if (!starSeed) return retrySeedLater();
  if (starSeedIsAuthoritative) {
    clearTimeout(seedRetry);
    seedRetry = null;
    seedRetryDelay = 500;
  } else retrySeedLater();
  if (legacyPendingStars().length) void settlePendingStars();
  void syncWeightedStars();
}

// Background settlement: callers do not await it, so it never rejects; a failed read keeps the marker for a later try.
function settlePendingStars() {
  if (!stars || !starSeed) return Promise.resolve();
  return write(serialized => {
    if (!serialized) return;
    const albumBefore = starSnapshot();
    refreshFromStorage();
    replayPeerStar(albumBefore);
    const pending = legacyPendingStars();
    if (!pending.length) return;
    let stored;
    try {
      stored = loadSnapshot().snapshot;
    } catch {
      get('save-warning').hidden = false;
      return;
    }
    if (stored !== rawSave) return;
    const before = game.constellations;
    game.constellations = stars.withStarSeed(game.constellations, starSeed);
    const draws = new Map(pending.map(id => [id, stars.settleStarDraw(game, id)]));
    delete game.constellations.pending;
    if (!save()) {
      game.constellations = before;
      return;
    }
    starView.refresh();
    const round = ready ? activeRound() : null;
    if (!round?.award) return;
    say(victoryMessage(round));
    if (!draws.get(round.id)?.replayed) showOwedStar(stars.starDrawForRound(game, round.id, starLedger?.legacyWitnesses));
  }).catch(() => {
    get('save-warning').hidden = false;
  });
}

function victoryMessage(round) {
  const stickers = round.unlocked.length ? ` 获得贴纸「${round.unlocked.join('」「')}」！` : '';
  const star = pendingStarMessage(round.id) ||
    stars?.describeStarDraw(stars.starDrawForRound(game, round.id, starLedger?.legacyWitnesses));
  return `过关啦！获得 ${round.award} 分。${stickers}${star ? ` ${star}` : ''}`;
}

function pendingStarMessage(roundId) {
  if (privateGame) return '';
  const pending = roundId
    ? !Object.hasOwn(starLedger?.draws ?? {}, roundId) &&
      (pendingStars().includes(roundId) || starLedger?.pending.includes(roundId))
    : pendingStars().some(id => !Object.hasOwn(starLedger?.draws ?? {}, id)) || starLedger?.pending.length;
  if (!pending) return '';
  const offline = navigator.serviceWorker?.controller ? '' : '此浏览器的离线功能恢复后会自动再试。';
  return `卡片抽取待结算，关闭旧游戏页面后再回来看看。${offline}`;
}

async function saveWithStarIntent(round, at) {
  const transaction = writeTransaction;
  const before = rawSave;
  const prepared = game;
  const intent = { roundId: round.id, level: game.level, points: round.award, at,
    ...(transaction ? { splitWrite: true } : {}) };

  // A fallback transaction already holds the writes store. Queue the intent
  // before yielding, then verify the snapshot in a second transaction after commit.
  const loadedInLock = transaction && ledgerModule;
  const loaded = loadedInLock || (ledgerModule ??= await ledgerLoading);
  if (!loaded) return transaction ? write(() => commit()) : commit();

  const register = previous =>
    loaded.registerStarIntent(loaded.recordLegacyWitnesses(previous, observedLegacyDraws), intent);
  const connection = transaction ? null : await starDatabase();
  if (transaction) {
    const registered = loadedInLock ? await loaded.transactStarLedger(null, register, transaction)
      : await write(serialized => serialized && loaded.transactStarLedger(null, register, writeTransaction));
    return write(serialized => serialized && commit(writeTransaction, registered));
  }
  const registered = await loaded.transactStarLedger(connection, register);
  return commit(null, registered);

  function commit(heldTransaction = null, registered = null) {
    try {
      const expected = familySaved ? before : null;
      if (rawSave !== before || saveStorage.getItem(saveKey) !== expected) {
        refreshFromStorage();
        return false;
      }
      game = prepared;
      if (!save()) return false;
      if (!registered) return true;
      let identity;
      try { identity = saveStorage.getItem(starScoreIdentityKey); } catch { /* Keep the card eligibility receipt. */ }
      const receipt = { roundId: round.id, level: intent.level, award: round.award, scoreAfter: prepared.score, at,
        hardWins: Number(intent.level === 'hard' || intent.level === 'hard6'), round, identity };
      // The score has committed. A failed receipt leaves the saved local pending
      // available to retry. The IndexedDB-only lock uses this score-write transaction.
      return loaded.transactStarLedger(connection, previous =>
        loaded.recordStarScore(previous, receipt), heldTransaction).then(() => true);
    } catch {
      get('save-warning').hidden = false;
      return false;
    }
  }
}

function applyMove(changed, message, eventType = "edit", changedCells = [selected]) {
  if (!changed) return;
  const round = activeRound();
  showCheck = false;
  const places = round.values.map((_, i) => place(i, LEVELS[game.level]));
  const at = Date.now();
  const won = awardCompletion(game, game.level, activePuzzle().solution, at);
  let accountStarDraw = null;
  if (won) {
    const reservation = sudokuReservation(round.id);
    if (reservation) reservation.end_reason = "completed";
    if (!privateGame) {
      markPendingStar(round.id);
      return saveWithStarIntent(round, at).then(finish);
    }
    // Family/account play: settle into the authorized profile save (not the guest IndexedDB ledger).
    if (stars) {
      game.constellations = stars.withStarSeed(game.constellations,
        stars.validStarSeed(game.constellations?.seed) ?? stars.randomStarSeed());
      accountStarDraw = stars.settleStarDraw(game, round.id);
    } else {
      const pending = new Set(game.constellations?.pending ?? []);
      pending.add(round.id);
      game.constellations = { ...(game.constellations ?? {}), pending: [...pending] };
    }
  }
  finish(save());

  function finish(saved) {
    if (won && activeRound()?.award) {
      pencil = false;
      document.body.classList.add('victory');
      if (saved) retryOwedStars();
    }
    if (saved && privateGame) {
      for (const cell of changedCells) privateGame.emit(round.id, {
        event_type: eventType, item_id: round.id.replaceAll(':', '-'),
        details: { cell, digit: round.values[cell] },
      });
      if (won) privateGame.emit(round.id, { event_type: 'end', end_reason: 'completed' });
    }
    lobbyView?.refresh();
    render();
    if (won) renderLibrary();
    if (won && saved) starView?.refresh();
    if (won && saved && accountStarDraw && !accountStarDraw.replayed) showOwedStar(accountStarDraw);
    if (won && round === activeRound() && round.award) say(victoryMessage(round));
    else if (won && !saved) say('这一步还没保存，请再试一次。');
    else if (conflictsFor(selected, places, round.values)) say('有重复数字，看看同一行、列或小宫。');
    else say(message);
  }
}

function enterNumber(number, options) {
  if (!refreshFromStorage() || !editable()) return false;
  const round = activeRound();
  if (pencil && round.values[selected]) {
    say('先擦除这格的数字，就能写笔记。');
    return false;
  }
  const marks = pencil ? round.marks[selected] ^ (1 << (number - 1)) : 0;
  const changed = editCell(round, selected, pencil ? 0 : number, marks);
  if (options?.persist === false) {
    if (changed) render();
    return changed;
  }
  return applyMove(changed, pencil ? '笔记已更新。' : '数字填好了。',
    pencil ? (marks & (1 << (number - 1)) ? 'note_add' : 'note_remove') : 'edit');
}

function sudokuReservation(id) {
  return game.protection.rounds.find(row => row.game === "sudoku" && row.round_id === id &&
    (!privateGame || row.imported_play || privateGame.canResume(id)));
}

let sudokuStarting = null;
let sudokuInputPending = false;

// A board is reserved by its first edit. Until then, show why it cannot start
// instead of a board that looks playable.
function sudokuBlock() {
  const round = ready && activeRound();
  if (!round || round.award) return null;
  if (gameSetting(game, 'sudoku').paused) return '这款游戏已由家长暂停。';
  if (sudokuReservation(round.id) || sudokuStarting?.id === round.id) return null;
  const message = startMessage(game, 'sudoku', effectiveNow());
  return message && `${message}这道题还没开始，暂时不能填。`;
}

function syncSudokuAccess() {
  const blocked = sudokuBlock();
  const notice = get('sudoku-blocked');
  if (notice.textContent !== (blocked ?? '')) notice.textContent = blocked ?? '';
  notice.hidden = !blocked;
  board.classList.toggle('locked', Boolean(blocked));
  for (const id of ['board', 'keypad', 'undo', 'erase', 'clear', 'notes', 'check']) get(id).inert = Boolean(blocked);
}

function allowSudoku(round) {
  if (gameSetting(game, "sudoku").paused) {
    say("这款游戏已由家长暂停。");
    return false;
  }
  if (sudokuReservation(round.id)) return true;
  const { now, wall, rollback } = familyClock(game.clockFloor, game.wallFloor);
  const error = rollback ? "设备时间往回调了，请家长核对时间。" : !privateGame && startMessage(game, "sudoku", now);
  if (error) {
    say(error);
    return false;
  }
  if (!serializedWrite) {
    say("这台浏览器暂时无法安全保存。");
    return false;
  }
  const previous = game;
  game = { ...game, protection: structuredClone(game.protection), clockFloor: now, wallFloor: wall };
  const reserved = reserveStart(game, "sudoku", "practice", now, round.id, { level: game.level });
  if (!reserved || !save()) {
    game = previous;
    if (!reserved) say("这道题暂时没能开始，请再点一次。");
    return false;
  }
  privateGame?.emit(round.id, { event_type: 'present', item_id: round.id.replaceAll(':', '-'), presentation_order: 1 });
  lobbyView?.refresh();
  return true;
}

// Taps made while the private start is pending wait for it. The start is
// recorded only on the board it was requested for.
function startPrivateSudoku(roundId) {
  if (sudokuStarting?.id === roundId) return sudokuStarting.promise;
  if (sudokuStarting) return Promise.resolve('正在开始上一道题，请稍等。');
  const blocked = sudokuBlock();
  if (blocked) return Promise.resolve(blocked);
  const promise = (async () => {
    const error = await privateGame.reserve(roundId, 'sudoku', { bankVersion: 'sudoku-catalog' });
    if (error) return error;
    await write(() => {
      if (!refreshFromStorage() || activeRound()?.id !== roundId || activeRound().award) return;
      if (!sudokuReservation(roundId)) allowSudoku(activeRound());
    });
    return null;
  })().finally(() => {
    sudokuStarting = null;
    syncSudokuAccess();
  });
  sudokuStarting = { id: roundId, promise };
  return promise;
}

// `canAct` keeps taps that would change nothing from using a daily start.
// A queued tap applies to the cell that was selected when it was made.
let sudokuView = 0;
window.addEventListener('hashchange', () => { sudokuView++; });
window.addEventListener('pagehide', () => { sudokuView++; });

function queueBoardAction(action, canAct) {
  if (!ready) return;
  const roundId = activeRound().id;
  const index = selected;
  const view = sudokuView;
  const apply = () => write(() => {
    if (!refreshFromStorage() || activeRound()?.id !== roundId || activeRound().award || get('sudoku').hidden) return;
    if (!privateGame && restoreStarScoreSave() && activeRound()?.award) {
      void syncWeightedStars();
      return;
    }
    if (gameSetting(game, 'sudoku').paused) return say('这款游戏已由家长暂停。');
    const shown = selected;
    selected = index;
    if (canAct() && (sudokuReservation(roundId) || allowSudoku(activeRound()))) {
      syncSudokuAccess();
      const result = action();
      if (result?.then) return result.then(restoreSelection);
    }
    restoreSelection();

    function restoreSelection() {
      if (selected === index && shown !== index) {
        selected = shown;
        render();
      }
    }
  });
  if (!privateGame || activeRound().award || sudokuReservation(roundId)) return apply();
  if (privateGame?.atomicSudoku && (sudokuStarting || sudokuInputPending)) {
    say('正在确认开局，请稍等。');
    return;
  }
  if (!canAct()) return;
  let snapshot = null;
  let preview = null;
  sudokuInputPending = Boolean(privateGame?.atomicSudoku);
  const starting = startPrivateSudoku(roundId).catch(error =>
    error?.message || '开局没有确认，请联网后重试。');
  const painting = write(() => {
    if (!refreshFromStorage() || activeRound()?.id !== roundId || activeRound().award || get('sudoku').hidden) return false;
    const shown = selected;
    selected = index;
    if (!canAct()) {
      if (selected === index && shown !== index) {
        selected = shown;
        render();
      }
      return false;
    }
    const round = activeRound();
    snapshot = { index, value: round.values[index], marks: round.marks[index] };
    const changed = action({ persist: false }) !== false;
    if (changed) preview = { value: round.values[index], marks: round.marks[index] };
    return changed;
  });
  function restorePreview() {
    const round = activeRound();
    if (!snapshot || !preview || round?.id !== roundId ||
        round.values[index] !== preview.value || round.marks[index] !== preview.marks) return;
    round.values[index] = snapshot.value;
    round.marks[index] = snapshot.marks;
    const last = round.undo.at(-1);
    if (last?.index === index && last.value === snapshot.value && last.marks === snapshot.marks) round.undo.pop();
    render();
    syncSudokuAccess();
  }
  return Promise.all([starting, painting]).then(([error, drawn]) => write(() => {
    const round = activeRound();
    if (error) {
      if (drawn) restorePreview();
      if (ready && round?.id === roundId) say(error);
      return;
    }
    if (!drawn || !refreshFromStorage() || activeRound()?.id !== roundId || activeRound().award || get('sudoku').hidden ||
        view !== sudokuView || location.hash !== '#sudoku') {
      if (drawn) restorePreview();
      return;
    }
    selected = index;
    if (privateGame?.atomicSudoku) {
      const saved = rawSave;
      writeFirstAccountMove(() => applyMove(true, '数字填好了。', 'edit'));
      if (rawSave === saved) restorePreview();
    } else if (sudokuReservation(roundId) || allowSudoku(activeRound())) applyMove(true, '数字填好了。', 'edit');
    else restorePreview();
  })).finally(() => {
    sudokuInputPending = false;
    syncSudokuAccess();
  });
}

function erase() {
  if (refreshFromStorage() && editable()) applyMove(editCell(activeRound(), selected, 0), '这一格擦干净了。', 'erase');
}
const canErase = () => editable() && Boolean(activeRound().values[selected] || activeRound().marks[selected]);
const canClear = () => handEntries(activeRound(), activePuzzle().clues).length > 0;

get('undo').addEventListener('click', () => queueBoardAction(() => {
  if (!refreshFromStorage()) return;
  const index = undoEdit(activeRound());
  if (index === null) return;
  selected = index;
  return applyMove(true, '已撤销刚才的操作。', 'undo');
}, () => activeRound().undo.length > 0));
get('erase').addEventListener('click', () => queueBoardAction(erase, canErase));
get('clear').addEventListener('click', () => queueBoardAction(() => {
  if (!refreshFromStorage()) return;
  const cleared = clearEntries(activeRound(), activePuzzle().clues);
  applyMove(cleared.length > 0, '手填的数字和笔记都清空了，点「撤销」可以找回。', 'erase', cleared);
}, canClear));
get('notes').addEventListener('click', () => {
  pencil = !pencil;
  render();
  say(pencil ? '笔记打开了，可以记下几个可能的数字。' : '笔记关上了，现在可以填数字。');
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

async function replaceRound(level, id, replace = advanceRound) {
  if (privateGame?.account) {
    try {
      if (!await privateGame.sync()) return;
    } catch {
      return say('请联网同步后再换题。');
    }
  }
  const queued = replace === resumeSavedRound ? game.queuedRounds[level] : [];
  if (!(await prepareLevel(level, queued))) return;
  await write(() => {
    if (!refreshFromStorage() || game.level !== level || activeRound()?.id !== id) return;
    if (replace(game, level)) {
      if (!game.queuedRounds[level]?.some(round => round.id === id)) {
        const reservation = sudokuReservation(id);
        if (reservation) reservation.end_reason ??= "replaced";
      }
      save();
      setupRound();
    } else {
      say(libraryUsage(game, level).remaining === 0 ? exhausted : '这档只剩这道题了。');
    }
    renderLibrary();
  });
}

get('new').addEventListener('click', () => {
  if (!refreshFromStorage()) return;
  const level = game.level;
  const id = activeRound()?.id;
  const replace = () => replaceRound(level, id);
  const hasSavedRound = Boolean(game.queuedRounds[level]?.length);
  const six = LEVELS[level].size === 6;
  if (hasSavedRound && (six || (ready && !activeRound().award))) {
    const hasUnfinishedBoard = ready && !activeRound().award;
    const content = openModal('继续哪道题？', hasUnfinishedBoard
      ? '换一题会清掉当前进度。继续存档题会保留当前进度。' : '这一档还有其他存档题，你也可以换一题。',
      six ? '换新题' : '放弃这题并换题', replace);
    const resume = makeButton(hasUnfinishedBoard ? '保留这题并继续另一题' : '继续存档题');
    resume.id = 'resume-saved';
    resume.addEventListener('click', () => {
      modal.close();
      replaceRound(level, id, resumeSavedRound);
    });
    content.append(resume);
    return;
  }
  if (!ready) {
    replace();
    return;
  }
  const { award, values, marks, hints } = activeRound();
  const { clues } = activePuzzle();
  const hasWork = hints || activeRound().undo.length ||
    values.some((value, i) => !clues[i] && value) || marks.some(Boolean);
  if (hasWork && !award) {
    openModal('要换一题吗？', '这道题还没做完，换题会清掉这题的进度。', '换新题', replace);
  } else replace();
});

const libraryDialog = get('library-dialog');

function renderLibrary() {
  if (!libraryDialog.open) return;
  get('library-history').hidden = !game.legacyHistoryIncomplete;
  const tiers = ['warmup', 'easy6', 'medium6', 'hard6', 'easy', 'medium', 'hard'];
  const rows = tiers.map(level => {
    const { size, label, givenRange } = LEVELS[level];
    const { total, solved, remaining } = libraryUsage(game, level);
    const row = document.createElement('tr');
    row.dataset.level = level;
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.textContent = `${size}×${size} ${label}`;
    if (givenRange) heading.append(`（给定 ${givenRange}）`);
    row.append(heading);
    for (const number of [total, solved, remaining]) {
      const count = document.createElement('td');
      count.textContent = String(number);
      row.append(count);
    }
    return row;
  });
  get('library-usage').replaceChildren(...rows);
}

get('library').addEventListener('click', () => {
  refreshFromStorage();
  libraryDialog.showModal();
  renderLibrary();
  get('library-close').focus();
});
get('library-close').addEventListener('click', () => libraryDialog.close());
libraryDialog.addEventListener('close', () => get('library').focus());
get('help').addEventListener('click', () => {
  const { size, boxRows, boxCols, points } = LEVELS[game.level];
  const scoring = size === 4 ? `新开一局热身题，完成得 ${points} 分。` : `完成这档题得 ${points} 分。`;
  openModal('怎么玩？', `点一个空格，再填 1 到 ${size}。每一行、每一列、每个 ${boxRows}×${boxCols} 的小宫里，数字都只能出现一次。笔记可以记下猜测。${scoring}`);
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
  if (!ready || event.metaKey || event.altKey || event.ctrlKey) return;
  const geometry = LEVELS[game.level];
  const { size } = geometry;
  const { row, col } = place(selected, geometry);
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
    queueBoardAction(erase, canErase);
  } else if (/^[1-9]$/.test(event.key) && Number(event.key) <= size) {
    event.preventDefault();
    queueBoardAction(options => enterNumber(Number(event.key), options), editable);
  }
});

async function updateFamily(change, { checkpoint = true } = {}) {
  return write(serialized => {
    if (!serialized) return '这台浏览器暂时无法安全保存，请稍后再试。';
    refreshFromStorage();
    try {
      // Never act on a cached snapshot after a storage or validation failure.
      if (loadSnapshot().snapshot !== rawSave) return '存档暂时无法读取，请刷新后重试。';
      const previous = game;
      const next = { ...game, dino: structuredClone(game.dino), egg: structuredClone(game.egg), parent: structuredClone(game.parent),
        rewards: structuredClone(game.rewards), protection: structuredClone(game.protection) };
      const { now, wall, rollback } = familyClock(next.clockFloor, next.wallFloor);
      if (checkpoint || next.dino.run) {
        next.clockFloor = now;
        next.wallFloor = wall;
      }
      const priorDino = next.dino.run;
      const priorRoundIds = new Set(previous.protection.rounds.map(row => row.round_id));
      settleExpired(next, now, rollback);
      const result = change(next, now, rollback);
      if (next.dino.run && gameSetting(next, "dino-ten").paused) finishDino(next, now, "ended");
      if (priorDino && !next.dino.run) {
        const round = next.protection.rounds.find(row => row.game === "dino-ten" && row.round_id === priorDino.id);
        if (round) {
          round.end_reason = next.dino.last?.reason ?? "ended";
        }
      }
      if (next.clockFloor === previous.clockFloor && next.wallFloor === previous.wallFloor &&
        JSON.stringify(next.dino) === JSON.stringify(previous.dino) &&
        JSON.stringify(next.egg) === JSON.stringify(previous.egg) &&
        JSON.stringify(next.parent) === JSON.stringify(previous.parent) &&
        JSON.stringify(next.protection) === JSON.stringify(previous.protection) &&
        JSON.stringify(next.rewards) === JSON.stringify(previous.rewards) &&
        saveStorage.getItem(saveKey) === serializeFamily(previous)) return result;
      game = next;
      if (!save()) {
        for (const row of next.protection.rounds) {
          if (!priorRoundIds.has(row.round_id)) privateGame?.restoreReservation?.(row.round_id);
        }
        game = previous;
        return '这台浏览器暂时无法保存，请稍后再试。';
      }
      if (privateGame) tracePrivateDino(previous.dino, next.dino);
      if (privateGame && priorDino && !next.dino.run && next.dino.last?.reason !== 'completed') {
        void privateGame.refreshQuota?.().then(() => lobbyView?.refresh());
      }
      if (next.dino.run?.observationEvents) next.dino.run.observationEvents = [];
      if (next.dino.last?.observationEvents) delete next.dino.last.observationEvents;
      if (JSON.stringify(next.rewards) !== JSON.stringify(previous.rewards)) refreshRewards();
      return result;
    } catch {
      return '这台浏览器暂时无法保存，请稍后再试。';
    }
  });
}

const effectiveNow = () => familyClock(game.clockFloor, game.wallFloor).now;
const rewardView = setupRewards({
  getFamily: () => game,
  synchronize: refreshFromStorage,
  canRedeem: () => safeWrites,
  update: updateFamily,
  account: privateGame?.account,
  redeem: privateGame?.account ? change => privateGame.redeem(updateFamily, change) : undefined,
  localId,
});
const refreshRewards = rewardView.refresh;
let lobbyView;

function tracePrivateDino(before, after) {
  const prior = before.run;
  const run = after.run;
  const active = run ?? prior;
  if (!active) return;
  const emit = event => privateGame.emit(active.id, event);
  if (dinoObservationPlan(active)) {
    for (const event of dinoObservationEvents(before, after)) emit(event);
    return;
  }
  const oldQuestion = prior?.questions.at(-1);
  const question = run?.questions.at(-1);
  // A second correct combination deals the next question in the same write.
  const answered = run?.questions[prior?.questions.length - 1];
  const feedback = run?.feedback ?? after.last?.feedback;
  if (oldQuestion?.selected.length === active.count && feedback &&
    ((!run && after.last?.reason === 'completed') ||
      (answered?.puzzleId === oldQuestion.puzzleId && !answered.selected.length))) {
    const combination = oldQuestion.selected.map(index => oldQuestion.cards[index]);
    emit({ event_type: 'answer', item_id: oldQuestion.puzzleId, presentation_order: prior.questions.length,
      outcome: feedback.kind === 'correct' ? 'correct' : 'incorrect',
      details: { cards: oldQuestion.cards, card_count: active.count, combination, duplicate: feedback.kind === 'repeat' } });
  }
  if (question && (!prior || run.questions.length > prior.questions.length)) {
    emit({ event_type: 'present', item_id: question.puzzleId, presentation_order: run.questions.length,
      details: { cards: question.cards, card_count: run.count } });
  }
  if (prior && !run) {
    const reason = after.last?.reason;
    emit({ event_type: 'end', end_reason: reason === 'completed' ? 'completed' : reason === 'time' ? 'timeout' : 'manual',
      ...(reason === 'completed' ? {} : { outcome: 'interrupted' }) });
  }
}

const importedDino = id => game.protection.rounds.some(row =>
  row.game === 'dino-ten' && row.round_id === id && row.imported_play);

async function updatePrivateDino(change, options) {
  const before = game.dino;
  const original = before.run;
  if (original && !importedDino(original.id) && !privateGame.canResume(original.id)) return '游戏会话未确认，请联网后刷新。';
  if ((original && !dinoObservationPlan(original)) || options?.checkpoint === false) return updateDino(change, options);
  const { now, rollback } = familyClock(game.clockFloor, game.wallFloor);
  function stage(seen = []) {
    const staged = { ...game, rewards: structuredClone(game.rewards), dino: structuredClone(before) };
    staged.dino.seenWide = [...new Set([...staged.dino.seenWide, ...seen])];
    // Private starts use the family rule on the server.
    staged.dino.observationDay = null;
    if (staged.dino.usage) staged.dino.usage.completes = 0;
    return { staged, result: change(staged, now, rollback) };
  }
  let { staged, result } = stage();
  if (original && (!staged.dino.run || staged.dino.run.questions.length === original.questions.length)) {
    return updateDino(change, options);
  }
  const observing = original || get('dino-variant').value === 'observation';
  if (observing) {
    try {
      ({ staged, result } = stage(await privateGame.dinoSeen()));
    } catch {
      return '请联网后继续分配未见观察题。';
    }
  }
  const run = staged.dino.run;
  if (!original && !run) return updateDino(change, options);
  const plan = dinoObservationPlan(run);
  const question = run?.questions.at(-1);
  const signature = plan && [...question.cards].sort((a, b) => a - b).join('+');
  if (!original) {
    await privateGame.refreshQuota?.();
    const blocked = startMessage(game, 'dino-ten', now, plan?.mode);
    if (blocked) return blocked;
    const error = await privateGame.reserve(run.id, 'dino-ten', {
      bankVersion: 'dino-v10', duration: dinoRoundDuration(run), plan, item: plan?.item, signature,
    });
    if (error) return error;
    const reserved = privateGame.deadline(run.id);
    if (reserved && dinoQuestionTimed(run)) {
      run.limit = Math.min(run.limit, reserved);
      run.deadline = Math.min(run.deadline, run.limit);
    } else run.deadline = reserved ?? run.deadline;
  } else if (signature && run.questions.length > original.questions.length) {
    try { await privateGame.claimDino(run.id, signature); }
    catch { return '暂时无法确认这道题仍未见，请联网后重试。'; }
  }
  return updateDino(family => {
    if (JSON.stringify(family.dino) !== JSON.stringify(before)) return '游戏已更新，请再试。';
    family.dino = staged.dino;
    return result;
  }, options);
}

function updateDino(change, options) {
  return updateFamily((family, at, rollback) => {
    if (family.dino.run) {
      if (gameSetting(family, "dino-ten").paused && !get("dino-album").open) return "这款游戏已由家长暂停。";
      const active = family.dino.run;
      const result = change(family, at, rollback);
      const run = family.dino.run ?? (family.dino.last?.id === active.id ? active : null);
      const round = family.protection.rounds.find(row => row.game === "dino-ten" && row.round_id === run?.id);
      if (round) round.questions = run.questions;
      return result;
    }
    if (options?.checkpoint === false) return null;
    const before = structuredClone(family.dino);
    const result = change(family, at, rollback);
    const run = family.dino.run;
    if (!run) return result;
    const blocked = !privateGame && startMessage(family, "dino-ten", at);
    if (blocked) {
      family.dino = before;
      return blocked;
    }
    const observationPlan = dinoObservationPlan(run);
    reserveStart(family, "dino-ten", observationPlan?.mode ?? "practice", at, run.id, {
      difficulty: run.count, deadline: run.limit ?? run.deadline, questions: run.questions,
      ...(observationPlan ? { observation_plan: observationPlan } : {}),
    });
    return result;
  }, options).finally(() => lobbyView?.refresh());
}

const dinoView = setupDino({
  getDino: () => privateGame ? {
    ...game.dino,
    ...(game.dino.usage ? { usage: { ...game.dino.usage, completes: 0 } } : {}),
    ...(game.dino.run && !importedDino(game.dino.run.id) && !privateGame.canResume(game.dino.run.id) ? { run: null } : {}),
  } : game.dino,
  now: effectiveNow,
  update: privateGame ? updatePrivateDino : updateDino,
  lockSettings: rewardView.dismiss,
});
lobbyView = setupLobby({
  getFamily: () => game,
  update: privateGame ? (change, options) => privateGame.updateLobby(updateFamily, change, options) : updateFamily,
  now: effectiveNow,
  dismiss: () => {
    rewardView.dismiss();
    for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  },
  exitDino: () => {
    const id = game.dino.run?.id;
    if (id) return updateFamily((family, at) => {
      if (family.dino.run?.id === id) finishDino(family, at, "ended");
    });
  },
  suspendSudoku: () => {
    const id = activeRound()?.id;
    if (id && sudokuReservation(id)) return updateFamily((family, at) => {
      const round = family.protection.rounds.find(row => row.game === 'sudoku' && row.round_id === id);
      if (round && !round.end_reason) round.last_suspended_at = at;
      return null;
    });
  },
  privateGame,
  syncLegacy: dinoView.refresh,
  syncSudoku: syncSudokuAccess,
  openStarAlbum: () => {
    if (starView) starView.openAlbum();
    else get('star-album-open')?.click();
  },
  openDinoAlbum: () => dinoView.openAlbum(),
});
// The board never waits for the album. Load the public ledger independently.
if (!privateGame) void syncWeightedStars();
void starsLoading.then(loaded => {
  if (!loaded) return;
  starView = loaded.setupStars({
    getAlbum: () => loaded.combinedStarAlbum(game, starLedger?.legacyWitnesses),
    getPendingMessage: pendingStarMessage,
    onOpenChange: open => {
      if (open) rewardView.dismiss();
    },
  });
  starView.setOpener(get('lobby-star-album') || get('star-album-open'));
  starView.refresh();
  stars = loaded;
  if (privateGame) {
    const owed = [...new Set([
      ...(game.constellations?.pending ?? []),
      ...Object.keys(game.rounds ?? {}).map(level => game.rounds[level])
        .filter(round => round?.award && !game.constellations?.draws?.[round.id]).map(round => round.id),
    ])];
    if (owed.length) {
      write(() => {
        if (!refreshFromStorage()) return;
        game.constellations = loaded.withStarSeed(game.constellations,
          loaded.validStarSeed(game.constellations?.seed) ?? loaded.randomStarSeed());
        for (const id of owed) loaded.settleStarDraw(game, id);
        delete game.constellations.pending;
        save({ publishStars: false });
        starView.refresh();
      });
    }
    get('star-album-open').dataset.ready = '';
    const lobbyStar = get('lobby-star-album');
    if (lobbyStar) lobbyStar.disabled = false;
    if (ready && activeRound()?.award) say(victoryMessage(activeRound()));
  } else {
    void syncWeightedStars().then(() => {
      get('star-album-open').dataset.ready = '';
      const lobbyStar = get('lobby-star-album');
      if (lobbyStar) lobbyStar.disabled = false;
      if (ready && activeRound()?.award) say(victoryMessage(activeRound()));
    });
    void ensureStarSeed();
  }
});
await updateFamily(() => null, { checkpoint: false });
dinoView.refresh();
await showActiveRound();

lobbyView.refresh();

if (privateGame) {
  if (!privateGame.account || privateGame.collecting) privateGame.setupSudokuObservation(() => game.level);
  get('dino-quota').hidden = true;
  get('dino-limits').hidden = true;
  const variant = get('dino-variant');
  const balance = document.createElement('p');
  variant.parentElement.after(balance);
  function syncPrivateDinoQuota() {
    const quota = privateGame.quota('dino-ten', variant.value);
    const observation = variant.value === 'observation';
    balance.textContent = quota.paused ? '家长已暂停' : `当前模式今日剩余 ${quota.available} 次开局。` +
      (observation ? '观察 60 秒、4 道未见题，0 分，无提示。' : '');
  }
  variant.addEventListener('change', syncPrivateDinoQuota);
  window.setInterval(syncPrivateDinoQuota, 500);
  syncPrivateDinoQuota();
}
