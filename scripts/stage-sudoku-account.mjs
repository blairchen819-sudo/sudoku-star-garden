// The public root bundle is also used outside hosted accounts. Adapt only the
// staged /play/ game.js, accepting the v12 and phase-one board entry points.
export function stageAccountSudoku(source) {
  function replace(before, after) {
    if (source.split(before).length !== 2) throw new Error('Review the account Sudoku patch against the current game.js: ' + before);
    source = source.replace(before, () => after);
  }
  replace('function allowSudoku(round) {', `let sudokuView = 0;
window.addEventListener('hashchange', () => { sudokuView++; });
window.addEventListener('pagehide', () => { sudokuView++; });

function writeFirstAccountMove(action) {
  const previous = game;
  const saved = rawSave;
  game = structuredClone(game);
  if (allowSudoku(activeRound(), true)) action();
  if (rawSave === saved) {
    game = previous;
    render();
  }
}

function allowSudoku(round, deferSave = false) {`);
  replace("  privateGame?.emit(round.id, { event_type: 'present', item_id: round.id.replaceAll(':', '-'), presentation_order: 1 });",
    "  if (!deferSave) privateGame?.emit(round.id, { event_type: 'present', item_id: round.id.replaceAll(':', '-'), presentation_order: 1 });");
  if (source.includes('function startPrivateSudoku(roundId)')) {
    replace('if (!reserved || !save()) {', 'if (!reserved || (!deferSave && !save())) {');
    replace('    if (error) return error;\n    await write(() => {',
      '    if (error || privateGame.atomicSudoku) return error;\n    await write(() => {');
    replace('  const index = selected;\n  const apply = () => write(() => {',
      '  const index = selected;\n  const view = sudokuView;\n  const apply = () => write(() => {\n    if (privateGame?.atomicSudoku && (view !== sudokuView || location.hash !== "#sudoku")) return;');
    replace(`    if (canAct() && (sudokuReservation(roundId) || allowSudoku(activeRound()))) {
      syncSudokuAccess();
      action();
    }`, `    if (canAct()) {
      if (sudokuReservation(roundId)) action();
      else if (privateGame?.atomicSudoku) writeFirstAccountMove(action);
      else if (allowSudoku(activeRound())) action();
      syncSudokuAccess();
    }`);
  } else {
    replace('function syncSudokuStart() {', 'let sudokuPreview;\nfunction syncSudokuStart() {');
    replace('const waiting = ready && !round.award && !sudokuReservation(round.id);',
      'const waiting = ready && !round.award && !sudokuReservation(round.id) && sudokuPreview !== round.id;');
    replace('  reserveStart(game, "sudoku", "practice", now, round.id, { level: game.level });\n  if (!save()) {',
      '  const reserved = reserveStart(game, "sudoku", "practice", now, round.id, { level: game.level });\n  if (!reserved || (!deferSave && !save())) {');
    replace('  const id = activeRound().id;\n  if (privateGame) {',
      '  const id = activeRound().id;\n  const view = sudokuView;\n  if (privateGame) {');
    replace("    if (!refreshFromStorage() || id !== activeRound()?.id || get('sudoku').hidden) return;\n    if (allowSudoku(activeRound())) {",
      `    if (!refreshFromStorage() || id !== activeRound()?.id || get('sudoku').hidden || view !== sudokuView || location.hash !== '#sudoku') return;
    if (privateGame?.atomicSudoku) sudokuPreview = id;
    if (privateGame?.atomicSudoku || allowSudoku(activeRound())) {`);
    replace(`    if (!activeRound().award && !get('sudoku').hidden && sudokuReservation(roundId) &&
      !gameSetting(game, 'sudoku').paused) action();`, `    if (activeRound().award || get('sudoku').hidden || gameSetting(game, 'sudoku').paused) return;
    if (sudokuReservation(roundId)) action();
    else if (privateGame?.atomicSudoku && sudokuPreview === roundId) writeFirstAccountMove(action);`);
  }
  return source;
}
