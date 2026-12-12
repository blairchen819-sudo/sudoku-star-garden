const indent = (text, by) => text.split('\n').map(line => line ? by + line : line).join('\n');

export function accountTransform(file, source, edit) {
  edit((before, after) => {
    // A patch also applies when the whole block moved one nesting level deeper.
    const exact = source.split(before).length;
    const [from, to] = exact === 2 ? [before, after]
      : exact === 1 && source.split(indent(before, '  ')).length === 2 ? [indent(before, '  '), indent(after, '  ')] : [];
    if (!from) throw new Error('Review the account patch against ' + file + ': ' + before);
    source = source.replace(from, () => to);
  });
  return source;
}

// The public root bundle is also used outside hosted accounts. Adapt only the
// staged /play/ game.js, accepting the v12 and phase-one board entry points.
export function stageAccountSudoku(source) {
  const v14 = source.includes('function startPrivateSudoku(roundId)');
  // Per-question Dino rounds need two distinct combinations before the next question.
  const twoCombinations = source.includes('const answered = run?.questions[prior?.questions.length - 1];');
  return accountTransform('game.js', source, replace => patchGame(replace, v14, twoCombinations, source));
}

function patchGame(replace, v14, twoCombinations, source) {
  // Star-card board actions may return a pending draw and restore the selected cell after it.
  const restoresSelection = source.includes('if (result?.then) return result.then(restoreSelection);');
  const undoMove = source.includes("  return applyMove(true, '已撤销刚才的操作。', 'undo');") ? 'return applyMove' : 'applyMove';
  const viewPrelude = source.includes('let sudokuView = 0;') ? '' : `let sudokuView = 0;
window.addEventListener('hashchange', () => { sudokuView++; });
window.addEventListener('pagehide', () => { sudokuView++; });
`;
  replace('function allowSudoku(round) {', `${viewPrelude}let openingSudoku = false;
function writeFirstAccountMove(action) {
  const previous = game;
  const saved = rawSave;
  let result;
  game = structuredClone(game);
  if (allowSudoku(activeRound(), true)) {
    openingSudoku = true;
    try { result = action(); }
    finally { openingSudoku = false; }
  }
  if (rawSave === saved) {
    game = previous;
    render();
  }
  return result;
}

function allowSudoku(round, deferSave = false) {`);
  replace("  privateGame?.emit(round.id, { event_type: 'present', item_id: round.id.replaceAll(':', '-'), presentation_order: 1 });",
    "  if (!deferSave) privateGame?.emit(round.id, { event_type: 'present', item_id: round.id.replaceAll(':', '-'), presentation_order: 1 });");
  if (v14) {
    replace('if (!reserved || !save()) {', 'if (!reserved || (!deferSave && !save())) {');
    replace('    if (error) return error;\n    await write(() => {',
      '    if (error || privateGame.atomicSudoku) return error;\n    await write(() => {');
    if (!source.includes('const view = sudokuView;')) replace('  const index = selected;\n  const apply = () => write(() => {',
      '  const index = selected;\n  const view = sudokuView;\n  const apply = () => write(() => {');
    replace('  const apply = () => write(() => {',
      '  const apply = () => write(() => {\n    if (privateGame?.atomicSudoku && (view !== sudokuView || location.hash !== "#sudoku")) return;');
    if (restoresSelection) {
      replace(`    if (canAct() && (sudokuReservation(roundId) || allowSudoku(activeRound()))) {
      syncSudokuAccess();
      const result = action();
      if (result?.then) return result.then(restoreSelection);
    }`, `    if (canAct()) {
      const result = sudokuReservation(roundId) ? action()
        : privateGame?.atomicSudoku ? writeFirstAccountMove(action)
        : allowSudoku(activeRound()) ? action() : undefined;
      syncSudokuAccess();
      if (result?.then) return result.then(restoreSelection);
    }`);
    } else {
      replace(`    if (canAct() && (sudokuReservation(roundId) || allowSudoku(activeRound()))) {
      syncSudokuAccess();
      action();
    }`, `    if (canAct()) {
      if (sudokuReservation(roundId)) action();
      else if (privateGame?.atomicSudoku) writeFirstAccountMove(action);
      else if (allowSudoku(activeRound())) action();
      syncSudokuAccess();
    }`);
    }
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
  replace('const privateGame = globalThis.syntheticGame;', `import { activeClock, dinoQuestionKey, sudokuEvidence, sudokuObservationCompletion } from './account-evidence.js';

const privateGame = globalThis.syntheticGame;
const collecting = privateGame?.account && privateGame.collecting;
const evidenceEligible = (gameId, route) => location.hash === route && navigator.onLine && !privateGame.offline() &&
  !get('private-shell').hidden && !document.querySelector('dialog[open]') &&
  !privateGame.quota(gameId).paused && !gameSetting(game, gameId).paused;
const sudokuTrace = collecting ? sudokuEvidence(privateGame, id =>
  activeRound()?.id === id && evidenceEligible('sudoku', '#sudoku')) : null;
const dinoClock = collecting ? activeClock(() => evidenceEligible('dino-ten', '#dino')) : null;`);
  replace('      game = updated;\n      rawSave = incoming;\n      if (modal.open)', '      sudokuTrace?.reset();\n      game = updated;\n      rawSave = incoming;\n      if (modal.open)');
  replace('    saveStorage.setItem(saveKey, snapshot);', '    saveStorage.setItem(saveKey, snapshot, { sudokuOpening: openingSudoku });');
  replace('function render() {\n  const geometry', 'function render() {\n  sudokuTrace?.sync();\n  const geometry');
  replace('function applyMove(changed, message, eventType = "edit"' + (v14 ? ', changedCells = [selected]' : '') + ') {',
    'function applyMove(changed, message, eventType = "edit", changedCells = [selected], evidence = {}) {');
  replace(v14 ? `    for (const cell of changedCells) privateGame.emit(round.id, {
      event_type: eventType, item_id: round.id.replaceAll(':', '-'),
      details: { cell, digit: round.values[cell] },
    });
    if (won) privateGame.emit(round.id, { event_type: 'end', end_reason: 'completed' });` : `    privateGame.emit(round.id, {
      event_type: eventType, item_id: round.id.replaceAll(':', '-'),
      details: { cell: selected, digit: round.values[selected] },
    });
    if (won) privateGame.emit(round.id, { event_type: 'end', end_reason: 'completed' });`, `    if (sudokuTrace) {
      sudokuTrace.move(round, eventType, changedCells, { ...evidence, first: openingSudoku });
      if (won) sudokuTrace.end(round, 'completed');
    } else {
      // Keep the account bridge's opening-save and terminal state transitions.
      for (const cell of changedCells) privateGame.emit(round.id, {
        event_type: eventType, item_id: round.id.replaceAll(':', '-'),
        details: { cell, digit: round.values[cell] },
      });
      if (won) privateGame.emit(round.id, { event_type: 'end', end_reason: 'completed' });
    }`);
  replace("    pencil ? (marks & (1 << (number - 1)) ? 'note_add' : 'note_remove') : 'edit');",
    "    pencil ? (marks & (1 << (number - 1)) ? 'note_add' : 'note_remove') : 'edit', [selected], { digit: pencil ? number : undefined });");
  replace(`  const index = undoEdit(activeRound());
  if (index === null) return;
  selected = index;
  ${undoMove}(true, '已撤销刚才的操作。', 'undo');`, `  const round = activeRound();
  const undoBefore = [...round.undo];
  const previousUndo = undoBefore.length;
  const index = undoEdit(round);
  if (index === null) return;
  const changedCells = undoBefore.slice(round.undo.length).reverse().map(entry => entry.index);
  selected = index;
  ${undoMove}(true, '已撤销刚才的操作。', 'undo', changedCells, { previousUndo });`);
  replace("  say(wrong ? '带下划线的格子需要再看看。' : '目前填的都对，继续填空格吧！');",
    "  say(wrong ? '带下划线的格子需要再看看。' : '目前填的都对，继续填空格吧！');\n  sudokuTrace?.check(round, wrong);");
  replace(`    if (replace(game, level)) {
      if (!game.queuedRounds[level]?.some(round => round.id === id)) {
        const reservation = sudokuReservation(id);
        if (reservation) reservation.end_reason ??= "replaced";
      }
      save();`, `    const previous = activeRound();
    if (replace(game, level)) {
      const discarded = !game.queuedRounds[level]?.some(round => round.id === id);
      if (discarded) {
        const reservation = sudokuReservation(id);
        if (reservation) reservation.end_reason ??= "replaced";
      }
      if (save() && discarded && previous && !previous.award) sudokuTrace?.end(previous, 'manual');`);
  replace('  if (!privateGame.account || privateGame.collecting) privateGame.setupSudokuObservation(() => game.level);',
    `  if (!privateGame.account || privateGame.collecting) privateGame.setupSudokuObservation(() => game.level,
    collecting ? { activeClock, sudokuObservationCompletion } : null);`);
  replace('    const id = activeRound()?.id;\n    if (id && sudokuReservation(id))', `    const id = activeRound()?.id;
    sudokuTrace?.boundary(activeRound(), 'manual');
    if (id && sudokuReservation(id))`);
  replace('await showActiveRound();\n\nlobbyView.refresh();', `await showActiveRound();

if (sudokuTrace) {
  const resume = () => {
    if (evidenceEligible('sudoku', '#sudoku')) sudokuTrace.boundary(activeRound());
  };
  window.addEventListener('hashchange', resume);
  window.addEventListener('offline', () => sudokuTrace.boundary(activeRound(), 'offline'));
  window.addEventListener('online', resume);
  window.addEventListener('account-availability', () => {
    if (privateGame.offline()) sudokuTrace.boundary(activeRound(), 'offline');
    else if (privateGame.quota('sudoku').paused) sudokuTrace.boundary(activeRound(), 'manual');
    else resume();
  });
  window.addEventListener('pagehide', () => sudokuTrace.boundary(activeRound(), 'hidden'));
  window.addEventListener('pageshow', resume);
}
lobbyView.refresh();`);
  replace('async function updateFamily(change, { checkpoint = true } = {}) {',
    'async function updateFamily(change, { checkpoint = true, dinoSubmission } = {}) {');
  replace('if (privateGame) tracePrivateDino(previous.dino, next.dino);',
    'if (privateGame) tracePrivateDino(previous.dino, next.dino, dinoSubmission?.());');
  replace('function tracePrivateDino(before, after) {', 'let dinoPresented;\nfunction tracePrivateDino(before, after, submission) {');
  replace(`    for (const event of dinoObservationEvents(before, after)) emit(event);`,
    `    for (const event of dinoObservationEvents(before, after)) {
      if (event.event_type === 'present') dinoPresented = dinoQuestionKey(active.id, event.presentation_order);
      if (event.event_type === 'answer') {
        const { active_ms, ...answer } = event;
        const reported = submission?.id === active.id && submission.answer.presentation_order === event.presentation_order;
        // The observation closing screen displays a summary, without per-answer correctness.
        emit({ ...answer, details: { ...answer.details, combination: [...answer.details.combination].sort((a, b) => a - b) },
          ...(!run && { feedback: { status: 'none' } }),
          ...(reported && submission.ms !== undefined && { active_ms: submission.ms }),
        });
      } else emit(event);
    }`);
  replace(`  const oldQuestion = prior?.questions.at(-1);
  const question = run?.questions.at(-1);
${twoCombinations ? `  // A second correct combination deals the next question in the same write.
  const answered = run?.questions[prior?.questions.length - 1];
` : ''}  const feedback = run?.feedback ?? after.last?.feedback;
  if (oldQuestion?.selected.length === active.count && feedback &&
    ((!run && after.last?.reason === 'completed') ||
${twoCombinations ? `      (answered?.puzzleId === oldQuestion.puzzleId && !answered.selected.length))) {`
    : `      (run?.questions.length === prior.questions.length && question?.puzzleId === oldQuestion.puzzleId && !question.selected.length))) {`}
    const combination = oldQuestion.selected.map(index => oldQuestion.cards[index]);
    emit({ event_type: 'answer', item_id: oldQuestion.puzzleId, presentation_order: prior.questions.length,
      outcome: feedback.kind === 'correct' ? 'correct' : 'incorrect',
      details: { cards: oldQuestion.cards, card_count: active.count, combination, duplicate: feedback.kind === 'repeat' } });
  }
  if (question && (!prior || run.questions.length > prior.questions.length)) {
    emit({ event_type: 'present', item_id: question.puzzleId, presentation_order: run.questions.length,
      details: { cards: question.cards, card_count: run.count } });
  }`, `  const question = run?.questions.at(-1);
  if (submission?.id === prior?.id && submission) {
    emit({ ...submission.answer, ...(submission.ms !== undefined && { active_ms: submission.ms }) });
  }
  if (question && (!prior || run.questions.length > prior.questions.length)) {
    dinoPresented = dinoQuestionKey(run.id, run.questions.length);
    emit({ event_type: 'present', item_id: question.puzzleId, presentation_order: run.questions.length,
      details: { cards: question.cards, card_count: run.count, signature: [...question.cards].sort((a, b) => a - b) } });
  }`);
  replace(`  update: privateGame ? updatePrivateDino : updateDino,
  lockSettings:`, `  update: privateGame ? updatePrivateDino : updateDino,
  presented: key => { if (key === dinoPresented) dinoClock?.begin(key); },
  activeTime: key => dinoClock?.read(key),
  syncClock: () => dinoClock?.sync(),
  lockSettings:`);
}

export function stageAccountPlay(file, source) {
  if (file === 'game.js') return stageAccountSudoku(source);
  if (file === 'dino.js') return accountTransform(file, source, replace => {
    replace("    active_ms: Math.max(0, now - question.dealtAt),\n  });",
      "  });\n  action.onAnswer?.(run, question, values, duplicate, total === 10 && !duplicate);");
  });
  if (file === 'dino-view.js') return accountTransform(file, source, replace => {
    replace('export function setupDino({ getDino, now, update, lockSettings }) {',
      "import { dinoAnswer, dinoQuestionKey } from './account-evidence.js';\n\n" +
      'export function setupDino({ getDino, now, update, lockSettings, presented, activeTime, syncClock }) {');
    replace('  function refresh() {\n    if (!visible)', '  function refresh() {\n    syncClock?.();\n    if (!visible)');
    replace('    const questionId = `${run.id}:${number}`;', '    const questionId = dinoQuestionKey(run.id, number);');
    replace('      renderedQuestion = questionId;\n    }', '      renderedQuestion = questionId;\n      presented?.(questionId);\n    }');
    replace('  async function act(action) {', '  async function act(action, options) {');
    replace('      const message = await update(action);', '      const message = await update(action, options);');
    replace("    return act((game, at) => visible ? dinoAction(game, expected, { type, index }, at) : null);", `    if (type !== 'submit') return act((game, at) => visible ? dinoAction(game, expected, { type, index }, at) : null);
    let submission;
    const ms = activeTime?.(dinoQuestionKey(run.id, expected.number));
    const onAnswer = (active, question, values, duplicate, correct) => {
      submission = { id: active.id, ms, answer: dinoAnswer(active, question, values, duplicate, correct) };
    };
    return act((game, at) => {
      submission = undefined;
      return visible ? dinoAction(game, expected, { type, index, onAnswer }, at) : null;
    }, { dinoSubmission: () => submission });`);
  });
  if (file === 'lobby-host.js') return accountTransform(file, source, replace => {
    replace('const get = ', "import { activeClock, timeRendererEvent } from './account-evidence.js';\n\nconst get = ");
    replace('    current?.controller?.dispose();', '    current?.controller?.dispose();\n    current?.clock?.dispose();');
    replace('    if (current !== active) return;\n    current = undefined;', '    if (current !== active) return;\n    active.clock?.dispose();\n    current = undefined;');
    replace('if (!active.writing.imported_play && privateGame?.canResume(roundId)) active.pending.push(event);',
      'if (!active.writing.imported_play && privateGame?.canResume(roundId)) {\n' +
      '          active.pending.push(active.clock ? timeRendererEvent(active.clock, event) : event);\n        }');
    replace('    const active = current = { game };', `    const active = current = { game };
    if (privateGame?.account && privateGame.collecting) active.clock = activeClock(() =>
      location.hash === '#' + game && !privateGame.offline() && !privateGame.quota(game).paused &&
      !gameSetting(getFamily(), game).paused);`);
    if (source.includes('onObservationEvent: event => event')) {
      // Device grants exist only with consent; account grants carry it in collecting.
      replace('  const eggMemory = setupEggMemory({', `  const eggClock = privateGame && (!privateGame.account || privateGame.collecting) ? activeClock(() =>
    location.hash === '#egg-delivery' && !privateGame.offline() && !privateGame.quota('egg-delivery').paused &&
    !gameSetting(getFamily(), 'egg-delivery').paused && !eggMemory?.isObservationPaused?.()) : null;
  const eggMemory = setupEggMemory({`);
      replace('onObservationEvent: event => event,',
        'onObservationEvent: event => (eggClock ? timeRendererEvent(eggClock, event) : event),');
    }
  });
  return source;
}
