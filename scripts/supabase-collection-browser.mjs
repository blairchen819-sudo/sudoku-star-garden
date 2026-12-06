import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { eventRow, games, isUtc, shanghaiDate } from '../private/events.js';

const actions = {
  sudoku: 'edit', 'dino-ten': 'answer', 'egg-delivery': 'step', 'insect-light': 'answer', 'number-detective': 'answer',
};
const route = { sudoku: 'sudoku', 'dino-ten': 'dino', 'egg-delivery': 'egg-delivery',
  'insect-light': 'insect-light', 'number-detective': 'number-detective' };
const direction = { up: '↑ 向上', right: '→ 向右', down: '↓ 向下', left: '← 向左' };
const jsonFields = new Set(['details', 'response', 'feedback', 'hint']);
const envelopeFields = [
  'round_id', 'event_id', 'seq', 'phase', 'category', 'item_id', 'bank_version', 'difficulty', 'condition',
  'presentation_order', 'frozen_ref', 'occurred_at_utc', 'time_source', 'event_type', 'response', 'outcome',
  'hint', 'feedback', 'end_reason', 'active_ms', 'schema_version', 'details',
];

export async function collectionBrowserCheck({ browser, engine, account, parent, other, otherParent, apiOrigin,
  siteOrigin, lanOrigin, lanCall, edgeCall, roleLogin, dayOne, dayTwo, setClock }) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1024, height: 900 } });
  const parentContext = await browser.newContext({ ignoreHTTPSErrors: true, acceptDownloads: true });
  const [page, home] = await Promise.all([context.newPage(), parentContext.newPage()]);
  const path = '/profiles/' + account.profile;
  const dates = [dayOne, dayTwo].map(time => shanghaiDate(new Date(time).toISOString()));
  const span = '?from=' + dates[0] + '&to=' + dates[1];
  const button = (p, name) => p.getByRole('button', { name, exact: true });
  const faults = [];
  page.on('pageerror', error => {
    // WebKit can report the deliberately disconnected fetch as a CORS diagnostic.
    if (engine !== 'webkit' || !/\/127\.0\.0\.1:\d+\/functions\/v1\/family\/game\/[\w/-]+ due to access control checks\.$/.test(error.message)) {
      faults.push(error.message);
    }
  });
  home.on('pageerror', error => faults.push(error.message));
  const state = () => page.evaluate(() => JSON.parse(syntheticGame.storage.getItem()));
  const c3 = {};
  const readGrant = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('synthetic-game-grant')));
  const queueEntries = () => Object.keys(localStorage).filter(key => key.startsWith('private-synthetic-v1:'))
    .map(key => JSON.parse(localStorage.getItem(key)).event);
  const back = async () => {
    await page.locator('#choose-lobby').click();
    await page.locator('#lobby').waitFor();
  };
  async function form(p, user, label) {
    await p.locator('[name=username]').fill(user.username);
    await p.locator('[name=password]').fill(user.password);
    await button(p, label).click();
  }
  async function query(params, endpoint = 'events', guardian = parent) {
    const response = await lanCall(path + '/' + endpoint + params, 'GET', undefined, guardian);
    assert.equal(response.status, 200);
    return response.body;
  }
  async function waitForRow(day, game, mode, matches) {
    const params = '?from=' + day + '&to=' + day + '&game=' + game + '&mode=' + mode + '&limit=200';
    for (let i = 0; i < 60; i++) {
      const history = await query(params);
      if (history.events.some(matches)) return history;
      await page.evaluate(() => dispatchEvent(new Event('focus')));
      await new Promise(resolve => setTimeout(resolve, 175));
    }
    const history = await query(params);
    assert.fail(engine + ' ' + day + ' ' + game + '/' + mode + ' missing event, saw ' +
      JSON.stringify(history.events.map(row => [row.event_type, row.presentation_order, row.outcome])) +
      ', browser status ' + await page.locator('#private-status').innerText() +
      ', game status ' + await page.locator('#status, #new-game-notice, #new-game-play [role=status]').allTextContents());
  }
  async function sudoku(day, checked = false) {
    const snapshot = await state();
    const round = snapshot.rounds[snapshot.level];
    const solution = await page.evaluate(async ({ level, round }) => {
      const { puzzleForRound } = await import('/play/progress.js');
      return puzzleForRound(level, round).solution;
    }, { level: snapshot.level, round });
    const cells = page.locator('#board .cell');
    const keypad = digit => button(page.locator('#keypad'), String(digit)).click();
    const first = round.values.indexOf(0);
    const ordinary = predicate => waitForRow(day, 'sudoku', 'play', predicate);
    if (day === dates[1]) {
      if (checked) {
        await cells.nth(first).click();
        await keypad(solution[first]);
        await page.locator('#check').click();
        await page.locator('#status').getByText('目前填的都对，继续填空格吧！', { exact: true }).waitFor();
      }
      for (const [index, value] of round.values.entries()) {
        if (value === solution[index] || (checked && index === first)) continue;
        await cells.nth(index).click();
        await keypad(solution[index]);
      }
      await page.getByText('已完成', { exact: true }).waitFor();
      const board = round.id.replaceAll(':', '-');
      const isCompletion = row => row.end_reason === 'completed' && row.details.board === board;
      const { events } = await ordinary(isCompletion);
      const end = events.find(isCompletion);
      assert.equal(end.event_type, 'end');
      assert.equal(end.details.independent, !checked);
      assert.deepEqual(end.response.values, solution);
      assert.equal(end.hint.status, 'not_applicable');
      assert.ok(Number.isInteger(end.active_ms) && end.active_ms > 0, JSON.stringify(end));
      const feedback = events.filter(row => row.round_id === end.round_id && row.event_type === 'feedback');
      assert.equal(feedback.length, checked ? 1 : 0);
      for (const row of feedback) {
        assert.ok(row.seq < end.seq);
        assert.deepEqual(row.feedback, { status: 'shown', timing: 'after', type: 'correctness' });
        assert.equal(row.outcome, 'correct');
      }
      c3[checked ? 'sudokuCheckedCompletion' : 'sudokuCompletion'] = {
        eventId: end.event_id, cells: solution.length, activeMs: end.active_ms, independent: end.details.independent,
        feedback: feedback.map(row => row.event_id),
      };
      return;
    }
    await cells.nth(first).click();
    await page.locator('#notes').click();
    await page.evaluate(() => { window.armOpeningHold = true; });
    await keypad(2);
    await page.waitForFunction(() => typeof window.releaseOpeningRead === 'function');
    await page.waitForFunction(index => document.querySelectorAll('#board .cell')[index].classList.contains('noted'), first);
    await keypad(2);
    await page.waitForFunction(index => !document.querySelectorAll('#board .cell')[index].classList.contains('noted'), first);
    assert.equal((await query('?from=' + day + '&to=' + day + '&game=sudoku&mode=play')).play_rounds.length, 0);
    await page.evaluate(() => window.releaseOpeningRead());
    await page.locator('#undo').click();
    const ledger = await ordinary(row => row.event_type === 'undo');
    const [start, present, add, remove, undo] = ledger.events;
    assert.deepEqual([start.event_type, present.event_type, add.event_type], ['start', 'present', 'note_add']);
    assert.equal(ledger.play_rounds.length, 1);
    assert.deepEqual(add.details, { cell: first, digit: 2 });
    assert.deepEqual(remove.details, { cell: first, digit: 2, revision_of: add.event_id });
    assert.equal(undo.details.revision_of, remove.event_id);
    await context.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await context.setOffline(false);
    await ordinary(row => row.event_type === 'resume');
    await page.reload();
    await cells.nth(first).waitFor();
    await page.locator('#undo').click();
    const recovered = await ordinary(row => row.event_type === 'undo' && row.outcome === 'missing');
    const unknown = recovered.events.find(row => row.event_type === 'undo' && row.outcome === 'missing');
    assert.equal(unknown.details.revision_of, undefined);
    const pause = recovered.events.find(row => row.event_type === 'pause');
    assert.equal(pause.outcome, 'interrupted');
    assert.equal(pause.end_reason, 'offline');
    assert.equal(pause.active_ms, null);
    const wrong = solution[first] % 4 + 1;
    await cells.nth(first).click();
    await keypad(wrong);
    await page.locator('#check').click();
    await page.locator('#status').getByText('带下划线的格子需要再看看。', { exact: true }).waitFor();
    await keypad(solution[first]);
    await page.locator('#check').click();
    await page.locator('#status').getByText('目前填的都对，继续填空格吧！', { exact: true }).waitFor();
    const { events } = await ordinary(row => row.event_type === 'feedback' && row.outcome === 'correct');
    const [original, revised] = events.filter(row => row.event_type === 'edit');
    assert.equal(revised.details.revision_of, original.event_id);
    const feedback = events.filter(row => row.event_type === 'feedback');
    assert.deepEqual(feedback.map(row => row.outcome), ['incorrect', 'correct']);
    for (const row of feedback) {
      assert.deepEqual(row.feedback, { status: 'shown', timing: 'after', type: 'correctness' });
      assert.deepEqual(row.hint, { status: 'not_applicable' });
    }
    c3.sudokuChanges = { add: add.event_id, remove: remove.event_id, undo: undo.event_id,
      unknownUndo: unknown.event_id, offlinePause: pause.event_id, revised: revised.event_id,
      feedback: feedback.map(row => row.event_id), atomicPlayRounds: ledger.play_rounds.length, queuedAddThenRemove: true };
  }

  async function dino(day, observation) {
    await page.locator('#dino-variant').selectOption(observation ? 'observation' : 'classic');
    const start = page.locator('#dino-two');
    const cards = page.locator('#dino-cards button');
    const submit = page.locator('#dino-submit');
    const next = page.locator('#dino-next');
    const mode = observation ? 'observation' : 'play';
    const firstDay = day === dates[0];
    const questions = firstDay ? observation ? 2 : 10 : 1;
    const startAt = await page.evaluate(() => performance.now());
    await start.click();
    await submit.waitFor();
    let excludedMs;
    for (let index = 0; index < questions; index++) {
      const turnStart = await page.evaluate(() => performance.now());
      if (index) {
        await next.click();
        await page.locator('#dino-position').getByText(new RegExp('第 ' + (index + 1) + ' 题')).waitFor();
      }
      const values = (await cards.allTextContents()).map(Number);
      const first = values.findIndex((value, i) => values.slice(i + 1).includes(10 - value));
      const second = values.findIndex((value, i) => i > first && value === 10 - values[first]);
      assert.ok(first >= 0 && second >= 0);
      await cards.nth(second).click();
      await cards.nth(first).click();
      if (index === 0 && firstDay) {
        const blurred = await page.evaluate(() => {
          dispatchEvent(new Event('blur'));
          return performance.now();
        });
        await page.clock.runFor(3000);
        excludedMs = await page.evaluate(since => {
          dispatchEvent(new Event('focus'));
          return performance.now() - since;
        }, blurred);
      }
      const offline = firstDay && observation && index === 1;
      if (offline) {
        await context.setOffline(true);
        await page.waitForFunction(() => !navigator.onLine);
      }
      let offlineMs;
      if (firstDay && !observation && index === 1) {
        await context.setOffline(true);
        await page.waitForFunction(() => !navigator.onLine);
        const since = await page.evaluate(() => performance.now());
        await page.clock.runFor(3000);
        await context.setOffline(false);
        await page.waitForFunction(() => navigator.onLine && !syntheticGame.offline());
        offlineMs = await page.evaluate(started => performance.now() - started, since);
      }
      const settling = index === 9 && !observation;
      const displayed = settling ? page.locator('#dino-result-text').filter({ hasText: /这局完成啦.*答对啦/ })
        : page.locator('#dino-feedback[data-kind="correct"]');
      try {
        await submit.click();
        await displayed.waitFor({ timeout: 2000 });
      } catch (error) {
        // A background refresh can render the selected cards just before the
        // preceding card action exits its busy state. Retry only that same,
        // still unsubmitted set of cards.
        if (!await displayed.isVisible() && await submit.isVisible() && await submit.isEnabled()) {
          await submit.click();
        }
        try {
          await displayed.waitFor({ timeout: 3000 });
        } catch {
          const { run, last } = (await state()).dino;
          assert.fail(JSON.stringify({ index, observation, selected: run?.questions.at(-1)?.selected,
            reason: last?.reason, feedback: last?.feedback, position: await page.locator('#dino-position').textContent(),
            result: await page.locator('#dino-result-text').textContent(), status: await page.locator('#private-status').textContent(),
            notice: await page.locator('#dino-notice').textContent(), error: error.message }));
        }
      }
      if (offline) await context.setOffline(false);
      if (offlineMs) {
        const wallMs = await page.evaluate(since => performance.now() - since, turnStart);
        const { events } = await waitForRow(day, 'dino-ten', mode, row => row.event_type === 'answer' && row.presentation_order === 2);
        const answer = events.find(row => row.event_type === 'answer' && row.presentation_order === 2);
        assert.ok(answer.active_ms > 0 && answer.active_ms <= wallMs - offlineMs + 100,
          JSON.stringify({ answer, wallMs, offlineMs }));
        c3.playOfflineWait = { eventId: answer.event_id, activeMs: answer.active_ms, wallMs, excludedMs: offlineMs };
      }
      if (index === 0 && firstDay) {
        const wallMs = await page.evaluate(since => performance.now() - since, startAt);
        const { events } = await waitForRow(day, 'dino-ten', mode, row => row.event_type === 'answer');
        const answer = events.find(row => row.event_type === 'answer');
        assert.ok(answer.active_ms > 0 && answer.active_ms <= wallMs - excludedMs + 100,
          JSON.stringify({ answer, wallMs, excludedMs }));
        assert.ok(excludedMs >= 3000);
        c3[mode + 'Blur'] = { eventId: answer.event_id, activeMs: answer.active_ms, wallMs, excludedMs };
      }
    }
    if (!firstDay) return;
    const { events } = await waitForRow(day, 'dino-ten', mode, row => observation
      ? row.event_type === 'answer' && row.presentation_order === questions
      : row.end_reason === 'completed');
    const answers = events.filter(row => row.event_type === 'answer');
    assert.equal(answers.length, questions);
    for (const [index, row] of answers.entries()) {
      assert.equal(row.presentation_order, index + 1);
      assert.deepEqual(row.details.combination, [...row.response.values].sort((a, b) => a - b));
      assert.deepEqual(row.details.signature, [...row.details.cards].sort((a, b) => a - b));
      assert.deepEqual(row.feedback, { status: 'shown', timing: 'after', type: 'correctness' });
      assert.equal(row.details.independent_combinations, 1);
    }
    if (observation) {
      assert.equal(answers[1].active_ms, null);
      c3.observationOffline = answers[1].event_id;
    } else {
      const end = events.find(row => row.end_reason === 'completed');
      assert.equal(answers.at(-1).seq + 1, end.seq);
      c3.dinoCompletion = { answers: answers.map(row => row.event_id), end: end.event_id };
    }
  }
  async function play(game, mode, day, finalize = true) {
    const observation = mode === 'observation';
    await page.locator('#lobby a[href="#' + route[game] + '"]').click();
    if (game === 'sudoku' && observation) {
      await page.locator('#sudoku-observation').click();
      const dialog = page.locator('#sudoku-observation-dialog');
      await dialog.waitFor();
      assert.equal(await button(dialog, '检查').count(), 0);
      const { itemId, puzzle } = await page.evaluate(async () => {
        const key = syntheticGame.observationSaveKey;
        const { id } = JSON.parse(sessionStorage.getItem(key));
        const plan = syntheticGame.roundPlan(id);
        const { puzzleFor } = await import('/play/puzzles.js');
        return { itemId: plan.item_id, puzzle: puzzleFor(plan.difficulty, plan.serial) };
      });
      for (const [index, clue] of puzzle.clues.entries()) {
        if (clue) continue;
        await dialog.locator('.cell').nth(index).click();
        await button(dialog, String(puzzle.solution[index])).click();
      }
      await dialog.getByText('观察完成 · 0 分', { exact: true }).waitFor();
      const isCompletion = row => row.item_id === itemId && row.end_reason === 'completed';
      const { events } = await waitForRow(day, game, mode, isCompletion);
      const end = events.find(isCompletion);
      assert.equal(end.event_type, 'end');
      assert.equal(end.details.independent, true);
      assert.equal(end.details.board, end.item_id);
      assert.deepEqual(end.response.values, puzzle.solution);
      assert.equal(end.hint.status, 'not_applicable');
      assert.deepEqual(end.feedback, { status: 'none' });
      assert.ok(!events.some(row => row.round_id === end.round_id && row.event_type === 'feedback'));
      assert.ok(end.active_ms > 0, JSON.stringify(end));
      c3.sudokuObservationCompletions ??= [];
      c3.sudokuObservationCompletions.push({
        eventId: end.event_id, cells: puzzle.solution.length, activeMs: end.active_ms,
        independent: end.details.independent, feedback: end.feedback,
      });
      await button(dialog, '结束观察').click();
    } else if (game === 'sudoku') {
      if (day === dates[1]) {
        await page.locator('#modes button', { hasText: '9×9' }).click();
        await page.locator('#levels [data-level=medium]').click();
        await page.locator('#board[data-level=medium] .cell:not(.fixed)').first().waitFor();
      }
      const start = page.locator('#sudoku-start');
      if (await start.isVisible()) await start.click();
      await page.locator('#board .cell:not(.fixed)').first().waitFor();
      await sudoku(day);
      if (day === dates[1]) {
        await page.locator('#modes button', { hasText: '6×6' }).click();
        await page.locator('#levels [data-level=easy6]').click();
        await page.locator('#board[data-level=easy6] .cell:not(.fixed)').first().waitFor();
        if (await start.isVisible()) await start.click();
        await sudoku(day, true);
      }
    } else if (game === 'dino-ten') {
      await dino(day, observation);
      // Navigation triggers the normal Dino interruption path.
    } else {
      if (game !== 'insect-light') {
        await page.locator('#new-game-mode').selectOption(observation ? 'observation' : 'practice');
        await page.locator('#new-game-options button').click();
      }
      const body = page.locator('#new-game-play');
      if (game === 'egg-delivery') {
        const left = button(body, '← 向左');
        await left.waitFor();
        const egg = (await state()).protection.rounds.findLast(row => row.game === game);
        for (const step of egg.plan.route.steps) await button(body, direction[step]).click();
      } else if (game === 'insect-light') {
        if (observation) {
          await button(body, '家长观察').click();
          await button(body, '进入观察').click();
        } else {
          await button(body, '今日挑战').click();
          if (await button(body, '开始练习').isVisible()) {
            await button(body, '开始练习').click();
            await body.locator('.insect-target[data-signal="go"][data-live]').waitFor();
            await body.locator('.insect-target').click();
            await button(body, '练习等一等').click();
            await body.locator('.insect-target[data-signal="stop"][data-live]').waitFor();
            await button(body, '回到今日挑战').click();
            await button(body, '今日挑战').click();
          }
        }
        await button(body, '开始').click();
        await body.locator('.insect-target[data-signal="go"][data-live]').waitFor();
        await body.locator('.insect-target').dispatchEvent('click');
        await waitForRow(day, game, mode, row => row.event_type === 'answer' && row.details.clicked && row.details.opportunity);
        await button(body, '暂停').click();
        await button(body, observation ? '结束这次' : '结束今天').click();
        await body.locator('dialog.insect-sheet').getByRole('button', { name: observation ? '结束这次' : '结束并结算', exact: true }).click();
      } else {
        await body.locator('h3').waitFor();
        const detective = (await state()).protection.rounds.findLast(row => row.game === game);
        for (const question of detective.plan.questions.slice(0, observation ? 3 : 1)) {
          if (question.type === 'number-line') {
            await body.getByRole('slider').fill(String(question.target));
            await button(body, '确认位置').click();
          } else {
            await button(body, String(question.answer)).click();
          }
        }
        if (!observation && finalize) await button(body, '结束本局').click();
      }
    }
    const history = await waitForRow(day, game, mode, row => row.event_type === actions[game]);
    if (finalize) await back();
    return history;
  }

  try {
    setClock(dayOne);
    await Promise.all([page.clock.install({ time: dayOne }), home.clock.install({ time: dayOne })]);
    await page.addInitScript(origin => {
      const fetcher = window.fetch;
      window.fetch = async (url, options) => {
        if (window.armOpeningHold && String(url) === origin + '/functions/v1/family/game/rounds' &&
          options?.method === 'POST' && JSON.parse(options.body).game === 'sudoku') {
          const response = await fetcher(url, options);
          window.armOpeningHold = false;
          window.holdOpeningRead = true;
          await new Promise(resolve => {
            window.allowOpeningPreview = resolve;
            dispatchEvent(new Event('focus'));
          });
          return response;
        }
        if (window.holdOpeningRead && String(url) === origin + '/functions/v1/family/game/play-state' &&
          (!options?.method || options.method === 'GET')) {
          window.holdOpeningRead = false;
          await new Promise(resolve => {
            window.releaseOpeningRead = resolve;
            window.allowOpeningPreview();
          });
        }
        const key = 'collection-test-replay';
        const fault = JSON.parse(sessionStorage.getItem(key) ?? 'null');
        const matches = fault && String(url) === origin + '/functions/v1/family/game/events' &&
          JSON.parse(options.body).some(event => event.event_id === fault.id);
        if (matches && fault.block) throw new TypeError('Synthetic event uplink disconnected');
        const response = await fetcher(url, options);
        if (matches && response.ok) {
          const receipt = (await response.clone().json()).receipts.find(row => row.event_id === fault.id);
          fault.receipts.push(receipt.duplicate);
          sessionStorage.setItem(key, JSON.stringify(fault));
          if (fault.receipts.length === 1) throw new DOMException('Synthetic event receipt lost', 'TimeoutError');
        }
        return response;
      };
    }, apiOrigin);
    await home.goto(lanOrigin);
    await form(home, parent, '登录');
    await home.getByRole('combobox', { name: '切换家庭档案' }).selectOption(account.profile);
    await button(home, '同意采集').click();
    await home.locator('#profile').getByText(/已同意/).waitFor();
    assert.equal((await roleLogin(other)).body.collect, false);
    await page.goto(siteOrigin + '/play/');
    await form(page, account, '登录玩法账号');
    await page.locator('#private-shell').waitFor();
    assert.equal((await readGrant()).collect, true);
    assert.equal(await page.evaluate(() => syntheticGame.collecting), true);

    for (const [index, at] of [dayOne, dayTwo].entries()) {
      const day = dates[index];
      setClock(at);
      if (index) {
        await Promise.all([page.clock.setSystemTime(at), home.clock.setSystemTime(at)]);
        await page.reload();
        await page.locator('#private-shell').waitFor();
      }
      for (const game of games) {
        console.log(engine + ' C3 ' + day + ' ' + game);
        if (index === 1 && game === 'number-detective') {
          await play(game, 'observation', day);
          await play(game, 'play', day, false);
        } else {
          await play(game, 'play', day);
          await play(game, 'observation', day);
        }
      }
    }

    // One ordinary round provides a real event produced while disconnected.
    const day = dates[1];
    // Wait for this round's first answer to have a receipt before disconnecting.
    await page.waitForFunction(() => !Object.keys(localStorage).some(key => key.startsWith('private-synthetic-v1:')));
    await context.setOffline(true);
    const detective = (await state()).protection.rounds.findLast(row => row.game === 'number-detective');
    await button(page.locator('#new-game-play'), String(detective.plan.questions[1].answer)).click();
    const queuedHandle = await page.waitForFunction(() => Object.keys(localStorage)
      .filter(key => key.startsWith('private-synthetic-v1:'))
      .map(key => JSON.parse(localStorage.getItem(key)).event)
      .find(event => event.event_type === 'answer' && event.presentation_order === 2));
    const queued = await queuedHandle.jsonValue();
    assert.equal((await query(span + '&game=number-detective&mode=play')).events.some(row => row.event_id === queued.event_id), false);
    await page.evaluate(id => sessionStorage.setItem('collection-test-replay', JSON.stringify({ id, block: true, receipts: [] })), queued.event_id);
    await context.setOffline(false);
    await page.reload();
    await page.locator('#private-shell').waitFor();
    assert.ok((await page.evaluate(queueEntries)).some(row => row.event_id === queued.event_id));
    await page.evaluate(() => {
      const key = 'collection-test-replay';
      sessionStorage.setItem(key, JSON.stringify({ ...JSON.parse(sessionStorage.getItem(key)), block: false }));
      dispatchEvent(new Event('online'));
    });
    await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('collection-test-replay')).receipts.length >= 2);
    const receipts = await page.evaluate(() => JSON.parse(sessionStorage.getItem('collection-test-replay')).receipts);
    assert.deepEqual(receipts.slice(0, 2), [false, true]);
    const gameGrant = await readGrant();
    const otherConsent = '/profiles/' + other.profile + '/consent';
    assert.equal((await lanCall(otherConsent, 'PUT', { enabled: true }, otherParent)).status, 200);
    const otherGrant = (await roleLogin(other)).body;
    assert.equal(otherGrant.collect, true);
    assert.equal((await edgeCall('/game/rounds/' + queued.round_id + '/attach', 'POST', undefined, otherGrant.token, true)).status, 404);
    assert.equal((await edgeCall('/game/events', 'POST', [queued], otherGrant.token, true)).status, 404);
    assert.equal((await lanCall(path + '/events' + span, 'GET', undefined, otherParent)).status, 404);
    assert.equal((await lanCall(path + '/export' + span, 'GET', undefined, otherParent)).status, 404);

    const ordinary = await query(span + '&mode=play&limit=200');
    const observation = await query(span + '&mode=observation&limit=200');
    assert.equal(ordinary.next_offset, null);
    assert.equal(observation.next_offset, null);
    assert.equal(ordinary.events.filter(row => row.event_id === queued.event_id).length, 1);
    assert.equal(ordinary.play_rounds.length, 11);
    assert.equal(observation.play_rounds.length, 0);
    assert.equal(ordinary.assignments.length, 0);
    const allEvents = [...ordinary.events, ...observation.events];
    assert.equal(new Set(allEvents.map(row => row.event_id)).size, allEvents.length);
    c3.timedRows = {};
    for (const game of games) {
      c3.timedRows[game] = Object.fromEntries([['play', ordinary], ['observation', observation]].map(([mode, result]) => {
        const row = result.events.find(event => event.game === game && Number.isInteger(event.active_ms) && event.active_ms > 0);
        assert.ok(row, engine + ' missing measured active_ms for ' + game + '/' + mode);
        return [mode, { eventId: row.event_id, eventType: row.event_type, activeMs: row.active_ms }];
      }));
    }
    for (const [mode, result] of [['play', ordinary], ['observation', observation]]) {
      const counts = new Map();
      for (const row of result.events) {
        assert.equal(row.mode, mode);
        assert.equal(row.category, mode);
        assert.equal(row.schema_version, 1);
        assert.ok(isUtc(row.occurred_at_utc) && isUtc(row.received_at_utc));
        assert.equal(row.shanghai_date, shanghaiDate(row.occurred_at_utc));
        assert.equal(row.gap_before, 0);
        counts.set(row.round_id, (counts.get(row.round_id) ?? 0) + 1);
        const envelope = Object.fromEntries(envelopeFields.filter(key => row[key] !== null).map(key => [key, row[key]]));
        const rebuilt = eventRow(envelope, row, row.received_at_utc);
        for (const [key, value] of Object.entries(rebuilt)) {
          assert.deepEqual(jsonFields.has(key) ? JSON.parse(value) : value, row[key]);
        }
      }
      assert.deepEqual([...result.events].sort((a, b) => a.occurred_at_utc.localeCompare(b.occurred_at_utc)
        || a.round_id.localeCompare(b.round_id) || a.seq - b.seq), result.events);
      for (const [id, count] of counts) {
        assert.deepEqual(result.events.filter(row => row.round_id === id).map(row => row.seq).sort((a, b) => a - b),
          Array.from({ length: count }, (_, index) => index + 1));
      }
      for (const day of dates) {
        for (const game of games) {
          const rows = result.events.filter(row => row.shanghai_date === day && row.game === game);
          const firstOrder = game === 'egg-delivery' && mode === 'observation' && day === dates[1] ? 2 : 1;
          assert.ok(rows.some(row => row.event_type === 'present' && row.presentation_order === firstOrder), game);
          const actionRows = rows.filter(row => row.event_type === actions[game]);
          assert.ok(actionRows.length, game);
          for (const row of actionRows) {
            assert.ok(row.presentation_order >= 1 && rows.some(prior => prior.event_type === 'present' &&
              prior.round_id === row.round_id && prior.item_id === row.item_id && prior.presentation_order === row.presentation_order &&
              prior.seq < row.seq), game + ' action has no corresponding presentation');
            const details = row.details;
            if (game === 'sudoku') assert.ok(Number.isInteger(details.cell) && Number.isInteger(details.digit));
            if (game === 'dino-ten') {
              assert.equal(details.combination.length, details.card_count);
              assert.equal(details.combination.reduce((total, card) => total + card, 0), 10);
            }
            if (game === 'egg-delivery') {
              assert.equal(details.route, row.item_id);
              assert.equal(details.direction, details.expected_direction);
              assert.equal(details.step, actionRows.filter(prior => prior.round_id === row.round_id && prior.seq <= row.seq).length);
            }
            if (game === 'insect-light') assert.equal(details.trial, row.presentation_order);
            if (game === 'number-detective' && row.outcome === 'correct') assert.equal(details.selection, details.target);
          }
          if (mode === 'observation') {
            assert.ok(rows.every(row => row.phase === 'formal' && row.condition && row.frozen_ref && row.item_id));
          }
        }
      }
    }

    const selected = observation.events.find(row => row.game === 'insect-light' && row.details?.reaction_ms != null);
    assert.ok(selected);
    assert.equal(selected.details.trial, selected.presentation_order);
    const filters = { from: selected.shanghai_date, to: selected.shanghai_date, game: selected.game,
      mode: 'observation', bank_version: selected.bank_version, condition: selected.condition, schema_version: '1' };
    const filter = '?' + new URLSearchParams(filters);
    const filtered = await query(filter);
    assert.deepEqual(filtered.events, observation.events.filter(row => Object.entries(filters)
      .filter(([key]) => !['from', 'to'].includes(key)).every(([key, value]) => String(row[key]) === value)
      && row.shanghai_date === selected.shanghai_date));
    assert.deepEqual(await query(filter, 'export'), filtered);
    assert.equal((await query(filter.replace('schema_version=1', 'schema_version=2'))).events.length, 0);
    for (const [key, value] of Object.entries(filters)) {
      const control = home.locator('[name=' + key + ']');
      if (['game', 'mode', 'schema_version'].includes(key)) await control.selectOption(value);
      else await control.fill(value);
    }
    await button(home, '查询流水').click();
    await home.locator('#results').getByText(new RegExp(selected.event_id)).waitFor();
    const [file] = await Promise.all([home.waitForEvent('download'), button(home, '下载当前页 JSON').click()]);
    assert.deepEqual(JSON.parse(await readFile(await file.path(), 'utf8')), filtered);

    // Hold a different, genuinely unsent event during withdrawal.
    await back();
    await page.locator('#lobby a[href="#sudoku"]').click();
    await button(page.locator('#modes'), '热身').click();
    await page.locator('#undo').waitFor();
    await context.setOffline(true);
    await page.locator('#undo').click();
    const unsent = await (await page.waitForFunction(() => Object.keys(localStorage)
      .filter(key => key.startsWith('private-synthetic-v1:'))
      .map(key => JSON.parse(localStorage.getItem(key)).event)
      .find(event => event.event_type === 'undo'))).jsonValue();
    assert.equal((await query(span + '&game=sudoku&mode=play')).events.some(row => row.event_id === unsent.event_id), false);
    await button(home, '撤回同意').click();
    await home.locator('#profile').getByText(/未同意/).waitFor();
    assert.equal((await edgeCall('/game/events', 'POST', [unsent], gameGrant.token, true)).status, 403);
    await button(home, '同意采集').click();
    await home.locator('#profile').getByText(/已同意/).waitFor();
    const renewed = (await roleLogin(account)).body;
    assert.ok(renewed.epoch > gameGrant.epoch && renewed.collect);
    assert.equal((await edgeCall('/game/events', 'POST', [unsent], renewed.token, true)).status, 404);
    await context.setOffline(false);
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await page.locator('#private-status').getByText(/会话已失效/).waitFor();
    assert.equal((await page.evaluate(queueEntries)).length, 0);
    assert.equal((await query(span + '&game=sudoku&mode=play')).events.some(row => row.event_id === unsent.event_id), false);

    home.once('dialog', dialog => void dialog.accept());
    await button(home, '删除合成档案').click();
    await home.getByRole('combobox', { name: '切换家庭档案' }).locator('option[value=' + account.profile + ']').waitFor({ state: 'detached' });
    assert.equal((await roleLogin(account)).status, 403);
    assert.equal((await edgeCall('/game/events', 'POST', [queued], renewed.token, true)).status, 401);
    assert.equal((await lanCall(path + '/events' + span)).status, 404);
    assert.equal((await lanCall(path + '/export' + span)).status, 404);
    assert.equal((await lanCall(otherConsent, 'PUT', { enabled: false }, otherParent)).status, 200);
    assert.deepEqual(faults, []);
    return { engine, dates, totals: { ordinary: ordinary.events.length, observation: observation.events.length,
      ordinarySnapshots: ordinary.play_rounds.length }, replay: { eventId: queued.event_id, count: 1, receipts: receipts.slice(0, 2),
      offline: true, resumedAfterReload: true, withdrawn: 403, freshGrantOldBatch: 404,
      discardedUnsentEvent: unsent.event_id },
    crossHousehold: { attach: 404, event: 404, query: 404, export: 404 }, deletion: { login: 403, event: 401, query: 404, export: 404 },
    c3, ordinary, observation, filtered };
  } finally {
    await Promise.all([context.close(), parentContext.close()]);
  }
}
