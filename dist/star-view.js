import {
  STAR_CARD_BY_ID, STAR_CARDS, STAR_CARD_TOTAL, collectedStarCount,
} from './star-album.js';

const ZH = 'zh-CN';
const get = id => document.getElementById(id);

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function english(tag, text, className) {
  const node = el(tag, text, className);
  node.lang = 'en';
  return node;
}

function picture(card, owned) {
  const image = el('img', null, 'star-picture');
  image.src = `./${card.image.src}`;
  image.alt = owned ? card.image.alt[ZH] : '未解锁星座';
  image.width = card.image.width;
  image.height = card.image.height;
  image.loading = 'lazy';
  image.decoding = 'async';
  if (!owned) image.dataset.locked = 'true';
  return image;
}

export function setupStars({ getAlbum, onOpenChange }) {
  const dialog = get('star-album');
  const detail = get('star-card-dialog');
  const body = get('star-card-body');
  let opener = null;
  let detailOpener = null;
  const tiles = new Map();

  // Tiles are built once and updated in place so cross-tab refreshes keep focus and the detail opener.
  function renderGrid() {
    const album = getAlbum();
    const counts = album?.counts || {};
    get('star-album-progress').textContent =
      `已收集 ${collectedStarCount(album)} / ${STAR_CARD_TOTAL}`;
    if (!tiles.size) {
      get('star-album-grid').replaceChildren(...STAR_CARDS.map(card => {
        const button = el('button', null, 'star-tile');
        button.type = 'button';
        button.dataset.cardId = card.id;
        const state = el('span', null, 'star-state');
        const caption = el('span', null, 'star-caption');
        caption.append(el('strong', card.name[ZH]), english('span', card.name.en, 'star-english'), state);
        const image = picture(card, false);
        button.append(image, caption);
        button.addEventListener('click', () =>
          showCard(card, getAlbum()?.counts?.[card.id] ? 'owned' : 'locked', button));
        tiles.set(card.id, { button, image, state });
        return button;
      }));
    }
    for (const card of STAR_CARDS) {
      const { button, image, state } = tiles.get(card.id);
      const owned = counts[card.id] || 0;
      button.dataset.state = owned ? 'owned' : 'locked';
      image.alt = owned ? card.image.alt[ZH] : '未解锁星座';
      if (owned) delete image.dataset.locked;
      else image.dataset.locked = 'true';
      state.textContent = owned ? `已收集 · ${owned} 张` : '未解锁';
    }
  }

  function showCard(card, state, trigger, drawMeta = null) {
    detailOpener = trigger;
    detail.dataset.state = state;
    const ownedCount = getAlbum()?.counts?.[card.id] || drawMeta?.count || 0;
    const statusText = {
      locked: '未解锁',
      owned: `已收集 · ${ownedCount} 张`,
      drawn: drawMeta?.first ? '新发现！' : `又抽到了 · 共 ${ownedCount} 张`,
    }[state];
    const title = el('h2', card.name[ZH]);
    title.id = 'star-card-title';
    body.replaceChildren(
      picture(card, state !== 'locked'),
      el('p', statusText, 'star-state'),
      title,
      english('span', card.name.en, 'star-english'),
    );
    if (state === 'locked') {
      body.append(el('p', '解完一题数独后，会抽到一张星座卡。'));
    } else {
      body.append(
        el('h3', '认星星'),
        el('p', card.fact[ZH]),
        english('p', card.fact.en, 'star-copy-en'),
      );
      if (card.myth) {
        body.append(
          el('h3', '神话故事'),
          el('p', card.myth[ZH]),
          english('p', card.myth.en, 'star-copy-en'),
        );
      }
      const credits = el('details', null, 'star-credits');
      credits.append(el('summary', '星图来源'));
      for (const [label, href] of [
        ['IAU 星图', card.sources[1]],
        ['连线数据', card.image.geometrySource],
        ['授权说明', `./${card.image.licenseFile}`],
      ]) {
        const link = el('a', label);
        link.href = href;
        if (href.startsWith('http')) {
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
        }
        credits.append(link);
      }
      credits.append(el('p', '星云与背景星点为插画。主星连线是辨认示意。点图片可放大查看。'));
      body.append(credits);
      const hero = body.querySelector('.star-picture');
      if (hero) {
        hero.style.cursor = 'zoom-in';
        hero.addEventListener('click', () => {
          hero.classList.toggle('star-picture-zoom');
          hero.style.cursor = hero.classList.contains('star-picture-zoom') ? 'zoom-out' : 'zoom-in';
        });
      }
    }
    if (!detail.open) detail.showModal();
    get('star-card-close').focus();
  }

  function openAlbum(focusId) {
    onOpenChange?.(true);
    if (!dialog.open) dialog.showModal();
    renderGrid();
    dialog.scrollTop = 0;
    if (focusId && STAR_CARD_BY_ID[focusId]) {
      const owned = Boolean(getAlbum()?.counts?.[focusId]);
      showCard(STAR_CARD_BY_ID[focusId], owned ? 'owned' : 'locked', get('star-album-open'));
    }
  }

  function showDraw(draw, trigger) {
    if (!draw || !STAR_CARD_BY_ID[draw.id]) return;
    showCard(STAR_CARD_BY_ID[draw.id], 'drawn', trigger || get('star-album-open'), draw);
  }

  get('star-album-open')?.addEventListener('click', () => openAlbum());
  get('star-album-close')?.addEventListener('click', () => dialog.close());
  get('star-card-close')?.addEventListener('click', () => detail.close());
  dialog?.addEventListener('close', () => {
    onOpenChange?.(false);
    if (opener) opener.focus();
  });
  detail?.addEventListener('close', () => {
    detailOpener?.focus();
  });

  return {
    openAlbum,
    showDraw,
    refresh: renderGrid,
    setOpener(node) { opener = node; },
  };
}

export function describeStarDraw(draw) {
  if (!draw || !STAR_CARD_BY_ID[draw.id]) return '';
  const card = STAR_CARD_BY_ID[draw.id];
  if (draw.first) return `发现了星座卡「${card.name[ZH]}」！已收入图鉴。`;
  return `又抽到「${card.name[ZH]}」· 现在一共 ${draw.count} 张。`;
}
