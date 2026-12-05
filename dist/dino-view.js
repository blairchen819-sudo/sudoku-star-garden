import { allowance, currentQuestion, dinoAction, startDino } from './dino.js';
import { localId } from './family.js';
import { monthKey } from './rewards.js';

const get = id => document.getElementById(id);

export function setupDino({ getDino, now, update, lockSettings }) {
  let visible = false;
  let busy = false;
  let ticking = false;
  let renderedQuestion = '';
  const cards = get('dino-cards');
  const notice = get('dino-notice');
  const result = get('dino-result');
  const chooseSudoku = get('choose-sudoku');
  const chooseDino = get('choose-dino');

  function showNotice(message) {
    notice.hidden = !message;
    notice.textContent = message || '';
  }

  function setGame(showDino) {
    lockSettings();
    const modal = get('modal');
    const library = get('library-dialog');
    if (modal.open) modal.close();
    if (library.open) library.close();
    visible = showDino;
    get('sudoku').hidden = visible;
    get('dino').hidden = !visible;
    for (const id of ['sudoku-total', 'collection', 'library']) get(id).hidden = visible;
    chooseSudoku.setAttribute('aria-pressed', String(!visible));
    chooseDino.setAttribute('aria-pressed', String(visible));
    showNotice('');
    if (visible) syncTimer();
    refresh();
  }

  function choose(showDino) {
    history.replaceState(null, '', showDino ? '#dino' : location.pathname + location.search);
    setGame(showDino);
  }

  chooseSudoku.addEventListener('click', () => choose(false));
  chooseDino.addEventListener('click', () => choose(true));
  window.addEventListener('hashchange', () => setGame(location.hash === '#dino'));

  function refresh() {
    if (!visible) return;
    const dino = getDino();
    const at = now();
    const { questions, starts } = allowance(dino, at);
    const run = dino.run;
    const time = run ? Math.max(0, Math.ceil((run.deadline - at) / 1000)) : 0;
    const available = questions > 0 && starts > 0;
    get('dino-quota').textContent = `今天还可玩 ${questions} 题 · 可开 ${starts} 局`;
    get('dino-lobby').hidden = Boolean(run);
    get('dino-play').hidden = !run;
    for (const id of ['dino-two', 'dino-three']) get(id).disabled = !available || busy || Boolean(run);
    if (!run) {
      get('dino-limits').textContent = available
        ? `每局 ${dino.settings.seconds} 秒，最多 ${dino.settings.questions} 题。`
        : '今天的次数用完啦。明天再来玩，或去玩星星数独。';
      result.hidden = !dino.last;
      if (dino.last) {
        const { score, base, bonus, reason, feedback, at } = dino.last;
        const headline = {
          time: '时间到啦！超时答题得 0 分。', ended: '这局结束啦！', completed: '这局玩完啦！', quota: '今天的题数用完啦！',
        }[reason];
        const summary = score
          ? `本局 ${score} 分（基础 ${base} + 速度 ${bonus}），已记入 ${Number(monthKey(at).slice(-2))} 月积分。`
          : '本局 0 分，下次再试试。';
        const message = [headline, reason !== 'time' ? feedback?.text : '', summary].filter(Boolean).join(' ');
        if (result.textContent !== message) result.textContent = message;
      }
      return;
    }
    const question = currentQuestion(run);
    const number = run.questions.length;
    const questionId = `${run.id}:${number}`;
    get('dino-position').textContent = `第 ${number} / ${run.settings.questions} 题 · 选 ${run.count} 张`;
    get('dino-time').textContent = `剩 ${time} 秒`;
    get('dino-time').dataset.urgent = String(time <= 10);
    get('dino-score').textContent = `本局 ${run.score} 分`;
    const filled = question.selected.length === run.count;
    const pieces = question.selected.map(index => question.cards[index]);
    while (pieces.length < run.count) pieces.push('□');
    get('dino-equation').textContent = `${pieces.join(' + ')} = ${filled ? '?' : '10'}`;
    if (renderedQuestion !== questionId) {
      cards.replaceChildren(...question.cards.map((value, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = value;
        button.setAttribute('aria-label', `${value}，第 ${index + 1} 张牌`);
        button.addEventListener('click', () => play('pick', index));
        return button;
      }));
      renderedQuestion = questionId;
    }
    Array.from(cards.children).forEach((button, index) => {
      button.setAttribute('aria-pressed', String(question.selected.includes(index)));
      button.disabled = !time;
    });
    const feedback = get('dino-feedback');
    const feedbackText = time ? run.feedback?.text ?? '再点一下选过的牌，就能换一张。' : '时间到啦，正在结算。';
    if (feedback.textContent !== feedbackText) feedback.textContent = feedbackText;
    feedback.dataset.kind = run.feedback?.kind ?? '';
    // Keep the submission control operable until settlement so a tap racing
    // expiry is handled by the transaction, where it can explain the zero.
    get('dino-submit').disabled = question.selected.length !== run.count;
    get('dino-next').disabled = !time;
    get('dino-next').textContent = number === run.settings.questions ? '完成这局' : '下一题';
    get('dino-finish').disabled = !time;
  }

  async function act(action) {
    if (busy) return;
    busy = true;
    showNotice('');
    try {
      const message = await update(action);
      if (visible) showNotice(message);
    } finally {
      busy = false;
      refresh();
    }
  }

  function play(type, index) {
    const run = getDino().run;
    if (!run) return;
    const expected = { id: run.id, number: run.questions.length, selected: currentQuestion(run).selected.join(',') };
    return act((game, at) => visible ? dinoAction(game, expected, { type, index }, at) : null);
  }

  function start(count) {
    const id = `dino:${localId()}`;
    const offset = crypto.getRandomValues(new Uint32Array(1))[0] % 9;
    return act((game, at, rollback) => {
      if (!visible) return null;
      if (rollback) return '设备时间往回调了。请家长核对时间，再来开局。';
      return startDino(game.dino, count, at, id, offset);
    });
  }

  async function syncTimer() {
    refresh();
    if (!getDino().run || ticking) return;
    ticking = true;
    try {
      const error = await update(() => null, { checkpoint: false });
      if (error && visible) showNotice(error);
      refresh();
    } finally {
      ticking = false;
    }
  }

  get('dino-two').addEventListener('click', () => start(2));
  get('dino-three').addEventListener('click', () => start(3));
  get('dino-submit').addEventListener('click', () => play('submit'));
  get('dino-next').addEventListener('click', () => play('next'));
  get('dino-finish').addEventListener('click', () => play('finish'));
  window.setInterval(syncTimer, 1000);
  window.addEventListener('focus', syncTimer);
  document.addEventListener('visibilitychange', syncTimer);
  setGame(location.hash === '#dino');
  return { refresh };
}
