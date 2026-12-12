import {
  DINO_DAILY_COMPLETE_ROUNDS, DINO_QUESTIONS_PER_ROUND, DINO_ROUND_POINTS, DINO_RULE_COPY, allowance, completedQuestionCount,
  currentQuestion, dinoAction, dinoCapacity, dinoQuestionTimed, dinoRoundLength, dinoTimerSpan,
  questionCompleted, requiredAnswers, startDino,
} from './dino.js';
import {
  DINO_CARD_BY_ID, DINO_CARD_POOL, DINO_CARDS, DINO_CARD_TOTAL, cardImage, cardVoice,
  collectedCount, setCompanion,
} from './dino-album.js';
import { localId } from './family.js';
import { monthKey } from './rewards.js';

const EXCLUSIVE_IDS = new Set(DINO_CARD_POOL.exclusive);
const get = id => document.getElementById(id);

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
}

function thumbNode(id, owned) {
  const meta = cardImage(id);
  if (owned && meta?.file) {
    const image = document.createElement('img');
    image.src = `./${meta.file}`;
    image.alt = DINO_CARD_BY_ID[id].name;
    image.loading = 'lazy';
    image.decoding = 'async';
    return image;
  }
  const fallback = document.createElement('div');
  fallback.className = 'fallback';
  fallback.textContent = owned ? '在博物馆查看图片' : '？';
  return fallback;
}

import { dinoAnswer, dinoQuestionKey } from './account-evidence.js';

export function setupDino({ getDino, now, update, lockSettings, presented, activeTime, syncClock }) {
  let visible = false;
  let busy = false;
  let ticking = false;
  let renderedQuestion = '';
  let detailId = null;
  let voice = null;
  let voiceId = null;
  let voiceButton = null;
  const cards = get('dino-cards');
  const notice = get('dino-notice');
  const result = get('dino-result');
  const album = get('dino-album');
  const chooseSudoku = get('choose-sudoku');
  const chooseDino = get('choose-dino');
  const modeLabel = document.createElement('label');
  modeLabel.textContent = '玩法 ';
  const variant = document.createElement('select');
  variant.id = 'dino-variant';
  for (const [value, label] of [['classic', '经典'], ['extended', '扩展练习'], ['observation', '观察']]) {
    variant.add(new Option(label, value));
  }
  modeLabel.append(variant);
  get('dino-lobby').prepend(modeLabel);
  const modeButtons = [[2, get('dino-two')], [3, get('dino-three')]];

  function stopVoice() {
    if (voice) {
      voice.pause();
      voice.removeAttribute('src');
      voice.load();
      voice = null;
    }
    voiceId = null;
    if (voiceButton) {
      voiceButton.textContent = '播放英文配音';
      voiceButton.setAttribute('aria-pressed', 'false');
      voiceButton = null;
    }
  }

  function toggleVoice(id, button) {
    if (voiceId === id && voice && !voice.paused) {
      stopVoice();
      return;
    }
    stopVoice();
    const src = cardVoice(id);
    if (!src) return;
    const audio = new Audio(`./${src}`);
    voice = audio;
    voiceId = id;
    voiceButton = button;
    button.textContent = '停止英文配音';
    button.setAttribute('aria-pressed', 'true');
    const clear = () => {
      if (voice === audio) stopVoice();
    };
    audio.addEventListener('ended', clear);
    audio.addEventListener('error', clear);
    const playPromise = audio.play();
    if (playPromise?.catch) playPromise.catch(clear);
  }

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
    if (album.open && !showDino) {
      stopVoice();
      album.close();
    }
    if (!showDino) stopVoice();
    visible = showDino;
    get('sudoku').hidden = visible;
    get('dino').hidden = !visible;
    for (const id of ['sudoku-total', 'collection', 'star-album-open', 'library']) get(id).hidden = visible;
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

  function renderDraw(draw) {
    const box = get('dino-draw');
    const open = get('dino-open-from-result');
    box.style.display = draw ? '' : 'none';
    if (!draw) {
      box.hidden = true;
      open.hidden = true;
      box.replaceChildren();
      return;
    }
    const card = DINO_CARD_BY_ID[draw.id];
    const media = document.createElement('div');
    media.append(thumbNode(draw.id, true));
    const copy = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = draw.first ? `发现了${card.name}！` : `又抽到${card.name}`;
    const line = document.createElement('small');
    line.textContent = draw.first
      ? `首次收入图鉴 · 现在有 1 张`
      : `重复卡 · 现在一共 ${draw.count} 张`;
    const fact = document.createElement('small');
    fact.textContent = card.fact;
    copy.append(title, line, fact);
    box.replaceChildren(media, copy);
    box.hidden = false;
    open.hidden = false;
  }

  function showAlbumList() {
    stopVoice();
    detailId = null;
    get('dino-album-title').textContent = '恐龙图鉴';
    get('dino-album-back').hidden = true;
    get('dino-album-detail').hidden = true;
    get('dino-album-detail').replaceChildren();
    get('dino-album-grid').hidden = false;
    get('dino-album-progress').hidden = false;
    renderAlbumGrid();
    album.scrollTop = 0;
  }

  function renderAlbumGrid() {
    const dino = getDino();
    const counts = dino.album?.counts || {};
    get('dino-album-progress').textContent = `已收集 ${collectedCount(dino.album)} / ${DINO_CARD_TOTAL}`;
    const grid = get('dino-album-grid');
    grid.replaceChildren(...DINO_CARDS.map(card => {
      const owned = Boolean(counts[card.id]);
      const exclusive = EXCLUSIVE_IDS.has(card.id);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'dino-album-card';
      button.dataset.owned = String(owned);
      button.dataset.exclusive = String(exclusive);
      button.addEventListener('click', () => showDetail(card.id));
      const media = document.createElement('div');
      media.className = 'dino-album-thumb';
      media.append(thumbNode(card.id, owned));
      const name = document.createElement('strong');
      name.textContent = owned ? card.name : '未发现';
      const meta = document.createElement('small');
      if (owned) meta.textContent = `${card.era} · ${card.diet} · ×${counts[card.id]}`;
      else if (exclusive) meta.textContent = '三张牌专属';
      else meta.textContent = '两张牌或三张牌都可能抽到';
      button.append(media, name, meta);
      if (!owned && exclusive) {
        const badge = document.createElement('span');
        badge.className = 'dino-album-badge';
        badge.textContent = '三张牌专属';
        button.append(badge);
      }
      return button;
    }));
  }

  function showDetail(id) {
    stopVoice();
    detailId = id;
    const dino = getDino();
    const card = DINO_CARD_BY_ID[id];
    const owned = Boolean(dino.album?.counts?.[id]);
    const exclusive = EXCLUSIVE_IDS.has(id);
    const license = cardImage(id);
    const panel = get('dino-album-detail');
    get('dino-album-grid').hidden = true;
    get('dino-album-progress').hidden = true;
    get('dino-album-back').hidden = false;
    get('dino-album-title').textContent = owned ? card.name : '还未发现';
    panel.hidden = false;
    const hero = document.createElement('div');
    hero.className = 'dino-album-hero';
    hero.append(thumbNode(id, owned));
    const body = document.createElement('div');
    const title = document.createElement('h3');
    title.id = 'dino-album-detail-heading';
    title.tabIndex = -1;
    title.textContent = owned ? card.name : '还未发现';
    const genus = document.createElement('small');
    genus.textContent = owned && card.genus ? card.genus : '';
    const traits = document.createElement('p');
    if (owned) traits.textContent = `${card.era} · ${card.diet} · ${card.region}`;
    else if (exclusive) traits.textContent = '这是三张牌专属卡。用进阶玩法结算后才有机会抽到。';
    else traits.textContent = '继续玩凑十，结算时会抽卡。';
    const fact = document.createElement('p');
    fact.textContent = owned ? card.fact : '';
    const credit = document.createElement('small');
    credit.className = 'dino-album-credit';
    if (owned && license) {
      credit.append(`插画：${license.author} · ${license.license}`);
      if (license.imageSource) {
        credit.append(' · ');
        const source = document.createElement('a');
        source.href = license.imageSource;
        source.target = '_blank';
        source.rel = 'noopener noreferrer';
        source.textContent = '原始开放授权图';
        credit.append(source);
      }
      const scale = document.createElement('small');
      scale.textContent = '卡面为本地缩略展示，点原始图可查看完整来源文件。';
      credit.append(scale);
    } else if (owned) {
      credit.textContent = '本地暂无同馆开放授权图，请到博物馆页面查看。';
    }
    const actions = document.createElement('div');
    actions.className = 'dino-album-actions';
    const museum = document.createElement('a');
    museum.href = card.museumUrl;
    museum.target = '_blank';
    museum.rel = 'noopener noreferrer';
    museum.textContent = owned && !license?.file ? '在博物馆查看图片' : '馆方详情';
    actions.append(museum);
    if (owned) {
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'dino-voice-play';
      play.textContent = '播放英文配音';
      play.setAttribute('aria-pressed', 'false');
      play.setAttribute('aria-label', `播放${card.name}英文配音`);
      play.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        toggleVoice(id, play);
      });
      actions.append(play);
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.textContent = dino.album.companion === id ? '当前陪玩' : '选作陪玩';
      pick.disabled = dino.album.companion === id;
      pick.addEventListener('click', () => {
        update((game) => {
          game.dino.album = setCompanion(game.dino.album, id);
          return null;
        }).then(() => {
          showDetail(id);
          refresh();
        });
      });
      actions.append(pick);
    }
    if (owned && license?.licenseUrl) {
      const rights = document.createElement('a');
      rights.href = license.licenseUrl;
      rights.target = '_blank';
      rights.rel = 'noopener noreferrer';
      rights.textContent = '授权说明';
      actions.append(rights);
    }
    body.append(title, genus, traits, fact, credit, actions);
    panel.replaceChildren(hero, body);
    album.scrollTop = 0;
    requestAnimationFrame(() => {
      title.focus({ preventScroll: true });
      panel.scrollIntoView({ block: 'start', inline: 'nearest' });
    });
  }

  function openAlbum(focusId) {
    if (!album.open) album.showModal();
    album.scrollTop = 0;
    if (focusId) showDetail(focusId);
    else showAlbumList();
  }

  get('dino-album-open').addEventListener('click', () => openAlbum());
  get('dino-album-back').addEventListener('click', () => showAlbumList());
  get('dino-album-close').addEventListener('click', () => {
    stopVoice();
    album.close();
  });
  album.addEventListener('close', stopVoice);
  get('dino-open-from-result').addEventListener('click', () => {
    const drawId = getDino().last?.draw?.id;
    openAlbum(drawId);
  });

  function refreshTrail(run, at) {
    const buddy = get('dino-trail-buddy');
    const reduced = prefersReducedMotion();
    buddy.dataset.reduced = String(reduced);
    if (!run) {
      buddy.style.left = '0%';
      return;
    }
    const total = Math.max(1, dinoTimerSpan(run));
    const remain = Math.max(0, run.deadline - at);
    const progress = 1 - remain / total;
    buddy.style.left = `${Math.min(100, Math.max(0, progress * 100))}%`;
    const companion = run && getDino().album?.companion;
    if (companion && DINO_CARD_BY_ID[companion]) {
      const license = cardImage(companion);
      if (license?.file) {
        buddy.replaceChildren();
        const image = document.createElement('img');
        image.src = `./${license.file}`;
        image.alt = '';
        image.width = 28;
        image.height = 28;
        image.style.width = '28px';
        image.style.height = '28px';
        image.style.objectFit = 'contain';
        buddy.append(image);
      } else buddy.textContent = '🦕';
    } else buddy.textContent = '🦕';
  }

  function refresh() {
    syncClock?.();
    if (!visible) return;
    const dino = getDino();
    const at = now();
    const { completes } = allowance(dino, at);
    const run = dino.run;
    const target = dinoRoundLength(run);
    const time = run ? Math.max(0, Math.ceil((run.deadline - at) / 1000)) : 0;
    const available = completes > 0;
    const doneInRun = run ? completedQuestionCount(run) : 0;
    get('dino-quota').textContent = run
      ? `本局完成 ${doneInRun} / ${target} 题 · 今日还剩 ${completes} 完整练习局`
      : `今日还剩 ${completes} / ${DINO_DAILY_COMPLETE_ROUNDS} 完整局`;
    get('dino-lobby').hidden = Boolean(run);
    get('dino-play').hidden = !run;
    for (const [count, button] of modeButtons) {
      const wide = variant.value !== 'classic';
      const width = wide ? count + 5 : 6;
      button.querySelector('span').textContent =
        `${width} 张候选牌，选 ${count} 张凑十 · ${dinoCapacity(count, variant.value)} 道不同题`;
      button.disabled = !available || busy || Boolean(run);
    }
    const companion = get('dino-companion');
    if (!run && dino.album?.companion && DINO_CARD_BY_ID[dino.album.companion]) {
      companion.hidden = false;
      companion.textContent = `陪玩：${DINO_CARD_BY_ID[dino.album.companion].name}`;
    } else {
      companion.hidden = true;
      companion.textContent = '';
    }
    if (!run) {
      const rules = {
        classic: '题库用完后会重新洗牌循环。换牌序仍算同一道题。',
        extended: '每次只出未见题，未见题不足一局时停止。',
        observation: '每天最多开始 1 局观察，占用 1 次开局额度。每局 60 秒、4 道独立保留题，不计分、不抽卡、不提供提示。',
      };
      const practice = `${DINO_RULE_COPY.timer}，完成 ${DINO_QUESTIONS_PER_ROUND} 题才算一局，得 ${DINO_ROUND_POINTS} 分并抽卡，不按快慢加分。已收集 ${collectedCount(dino.album)} / ${DINO_CARD_TOTAL}。`;
      get('dino-limits').textContent = !available
        ? '今天的三局已经完成啦。明天再来玩，或去玩星星数独。'
        : [variant.value === 'observation' ? '' : practice, rules[variant.value]].filter(Boolean).join(' ');
      result.hidden = !dino.last;
      if (dino.last) {
        const { score, reason, feedback, at: settledAt, draw, completed, credited, issued } = dino.last;
        if (dino.last.variant === 'observation') {
          get('dino-result-text').textContent =
            `观察已结束，完成 ${completed} / ${dinoRoundLength(dino.last)} 题。本局 0 分，无抽卡。`;
          renderDraw(null);
          return;
        }
        const headline = {
          time: dinoQuestionTimed(dino.last)
            ? `第 ${issued} 题 ${dino.last.questionMs / 1000} 秒到了，还没找齐两组不同的组合，这局未完成。可以重新开一局。`
            : '时间到啦，这局未完成。',
          ended: '这局未完成。',
          completed: '这局完成啦！',
          quota: '今天的完整局数用完啦！',
        }[reason];
        const progress = reason === 'completed'
          ? `完成了 ${DINO_QUESTIONS_PER_ROUND} 题。`
          : `只完成了 ${completed ?? 0} / ${DINO_QUESTIONS_PER_ROUND} 题，不抽卡、不计入今日三局，也不记入月积分。`;
        const summary = reason === 'completed'
          ? (credited
            ? `本局 ${score} 分，已记入 ${Number(monthKey(settledAt).slice(-2))} 月积分。`
            : '本局 0 分，下次再试试。')
          : `本局 0 分，做满 ${DINO_QUESTIONS_PER_ROUND} 题才得 ${DINO_ROUND_POINTS} 分。`;
        const message = [headline, progress, reason === 'completed' ? feedback?.text : '', summary]
          .filter(Boolean).join(' ');
        get('dino-result-text').textContent = message;
        renderDraw(draw);
      } else {
        get('dino-result-text').textContent = '';
        renderDraw(null);
      }
      return;
    }
    const question = currentQuestion(run);
    const number = run.questions.length;
    const questionId = dinoQuestionKey(run.id, number);
    const timed = dinoQuestionTimed(run);
    const found = timed ? ` · 本题已找到 ${Math.min(question.answers.length, requiredAnswers(run))} / ${requiredAnswers(run)} 组` : '';
    get('dino-position').textContent =
      `${run.variant === 'observation' ? '观察 · ' : ''}第 ${number} 题 · 已完成 ${doneInRun} / ${target} · 选 ${run.count} 张${found}`;
    get('dino-time').textContent = `${time}`;
    get('dino-time').dataset.urgent = String(time <= (timed ? 5 : 10));
    get('dino-score').textContent = run.variant === 'observation'
      ? '观察不计分' : `做满 ${target} 题得 ${DINO_ROUND_POINTS} 分`;
    refreshTrail(run, at);
    const filled = question.selected.length === run.count;
    const pieces = question.selected.map(index => question.cards[index]);
    while (pieces.length < run.count) pieces.push('□');
    get('dino-equation').textContent = `${pieces.join(' + ')} = ${filled ? '?' : '10'}`;
    if (renderedQuestion !== questionId) {
      cards.style.gridTemplateColumns = question.cards.length > 6 ? 'repeat(4, minmax(0, 1fr))' : '';
      cards.replaceChildren(...question.cards.map((value, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = value;
        button.setAttribute('aria-label', `${value}，第 ${index + 1} 张牌`);
        button.addEventListener('click', () => {
          if (button.disabled) return;
          const pressed = button.getAttribute('aria-pressed') === 'true';
          button.setAttribute('aria-pressed', String(!pressed));
          play('pick', index);
        });
        return button;
      }));
      renderedQuestion = questionId;
      presented?.(questionId);
    }
    Array.from(cards.children).forEach((button, index) => {
      button.setAttribute('aria-pressed', String(question.selected.includes(index)));
      button.disabled = !time;
    });
    const feedback = get('dino-feedback');
    const hint = timed
      ? '每题找出两组不同的凑十组合，就会自动进下一题。再点一下选过的牌，就能换一张。'
      : '再点一下选过的牌，就能换一张。';
    const feedbackText = time ? run.feedback?.text ?? hint : '时间到啦，正在结算。';
    if (feedback.textContent !== feedbackText) feedback.textContent = feedbackText;
    feedback.dataset.kind = run.feedback?.kind ?? '';
    get('dino-submit').disabled = question.selected.length !== run.count;
    // Normal play advances on the second combination; the button only stays for older rounds.
    get('dino-next').hidden = timed && !questionCompleted(question, run);
    get('dino-next').disabled = !time || !questionCompleted(question, run);
    get('dino-next').textContent = doneInRun >= target ? '完成这局' : '下一题';
    get('dino-finish').disabled = !time;
  }

  async function act(action, options) {
    if (busy) return;
    busy = true;
    showNotice('');
    try {
      const message = await update(action, options);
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
    if (type !== 'submit') return act((game, at) => visible ? dinoAction(game, expected, { type, index }, at) : null);
    let submission;
    const ms = activeTime?.(dinoQuestionKey(run.id, expected.number));
    const onAnswer = (active, question, values, duplicate, correct) => {
      submission = { id: active.id, ms, answer: dinoAnswer(active, question, values, duplicate, correct) };
    };
    return act((game, at) => {
      submission = undefined;
      return visible ? dinoAction(game, expected, { type, index, onAnswer }, at) : null;
    }, { dinoSubmission: () => submission });
  }

  function start(count) {
    const id = `dino:${localId()}`;
    const selectedVariant = variant.value;
    return act((game, at, rollback) => {
      if (!visible) return null;
      if (rollback) return '设备时间往回调了。请家长核对时间，再来开局。';
      return startDino(game.dino, count, at, id, undefined, selectedVariant);
    });
  }

  async function syncTimer() {
    refresh();
    const run = getDino().run;
    if (!run || ticking || now() < run.deadline) return;
    ticking = true;
    try {
      const error = await update(() => null, { checkpoint: false });
      if (error && visible) showNotice(error);
      refresh();
    } finally {
      ticking = false;
    }
  }

  variant.addEventListener('change', () => {
    showNotice('');
    refresh();
  });
  for (const [count, button] of modeButtons) button.addEventListener('click', () => start(count));
  get('dino-submit').addEventListener('click', () => play('submit'));
  get('dino-next').addEventListener('click', () => play('next'));
  get('dino-finish').addEventListener('click', () => play('finish'));
  window.setInterval(syncTimer, 1000);
  window.addEventListener('focus', syncTimer);
  document.addEventListener('visibilitychange', syncTimer);
  setGame(location.hash === '#dino');
  return { refresh, openAlbum };
}
