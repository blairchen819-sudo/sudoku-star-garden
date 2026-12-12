import { STAR_CARD_BY_ID, STAR_CARDS, STAR_CARD_TOTAL } from './star-album.js';
import { STAR_DATA } from './media/constellations/catalog.js';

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

function svgEl(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function chart(card, numbered = false) {
  const svg = svgEl('svg', { viewBox: '0 0 100 100', class: 'star-chart',
    ...(numbered ? { role: 'img', 'aria-label': `${card.name[ZH]}主星连线，编号对应下方代表星` }
      : { 'aria-hidden': 'true' }) });
  const points = new Map();
  for (const path of card.starChart) {
    svg.append(svgEl('polyline', { points: path.map(point => point.join(',')).join(' ') }));
    for (const point of path) points.set(point.join(','), point);
  }
  for (const [cx, cy] of points.values()) svg.append(svgEl('circle', { cx, cy, r: 1.6 }));
  if (numbered) {
    card.featuredStars.forEach(({ point: [x, y] }, index) => {
      const cx = x + (x < 50 ? -6 : 6);
      const cy = y + (y < 50 ? -5 : 5);
      svg.append(svgEl('circle', { cx, cy, r: 4, class: 'star-chart-marker' }));
      const label = svgEl('text', { x: cx, y: cy });
      label.textContent = index + 1;
      svg.append(label);
    });
  }
  return svg;
}

function artwork(card, owned) {
  const sky = el('span', null, 'star-sky');
  const image = el('img', null, 'star-picture');
  image.src = `./${card.image.src}`;
  image.alt = owned ? card.image.alt[ZH] : '';
  image.width = card.image.width;
  image.height = card.image.height;
  image.loading = 'lazy';
  image.decoding = 'async';
  sky.append(image);
  if (card.starChart) sky.append(chart(card));
  return sky;
}

function sourceLink(label, href) {
  const link = el('a', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function backOf(card) {
  const back = el('div', null, 'star-back');
  for (const [title, copy] of [['认星星', card.fact], ['故事传说', card.myth], ['小发现', card.discovery]]) {
    if (copy) back.append(el('h3', title), el('p', copy[ZH]), english('p', copy.en, 'star-copy-en'));
  }
  const badges = el('ul', null, 'star-badges');
  for (const badge of card.badges ?? []) {
    const item = el('li');
    item.dataset.style = badge.style;
    item.append(sourceLink(`${badge.label} · ${badge.example}`, badge.source));
    badges.append(item);
  }
  if (badges.children.length) back.append(badges);
  if (card.starChart) back.append(el('h3', '主星连线'), chart(card, true));
  const list = el('ol', null, 'star-featured');
  for (const star of card.featuredStars ?? []) {
    const source = STAR_DATA[star.hip];
    const item = el('li');
    const years = star.approxLightYears ?? source?.approxLightYears;
    item.append(el('strong', star.displayName),
      english('span', source?.name || source?.catalogCode || `HIP ${star.hip}`, 'star-english'));
    if (years) item.append(el('span', `约 ${years} 光年`),
      english('span', `About ${years} light-years`, 'star-english'));
    list.append(item);
  }
  if (list.children.length) back.append(list);
  const credits = el('details', null, 'star-credits');
  credits.append(el('summary', '逐卡来源'));
  const references = el('ol');
  card.sources.forEach((url, index) => {
    const item = el('li');
    item.append(sourceLink(index === 0 ? 'IAU 星座表' : index === 1 ? 'IAU 星图' : new URL(url).hostname, url));
    references.append(item);
  });
  credits.append(references, el('p', `插画：${card.image.credit ?? card.image.background}`),
    sourceLink('来源与许可', './media/constellations/credits.html'));
  back.append(credits);
  return back;
}

// Keep keyboard navigation inside the active dialog, including Safari's default
// configuration where Tab can skip native links and buttons.
function keepDialogFocus(dialog) {
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const controls = [...dialog.querySelectorAll('button:enabled, a[href], summary')]
      .filter(node => node.getClientRects().length > 0);
    if (!controls.length) return;
    const index = controls.indexOf(document.activeElement);
    const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0)
      : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
    event.preventDefault();
    controls[next].focus();
  });
}

export function setupStars({ getAlbum, getPendingMessage, onOpenChange }) {
  const dialog = get('star-album');
  const detail = get('star-card-dialog');
  const body = get('star-card-body');
  const close = get('star-card-close');
  // A v18 shell might still be open when the new worker starts serving these modules.
  const controls = el('div', null, 'star-detail-controls');
  const flip = el('button', '翻到背面', 'star-action');
  flip.type = 'button';
  flip.setAttribute('aria-controls', 'star-card-body');
  const face = el('span', null, 'star-face');
  face.setAttribute('role', 'status');
  close.before(controls);
  controls.append(face, flip, close);
  keepDialogFocus(dialog);
  keepDialogFocus(detail);
  let opener = null;
  let detailOpener = null;
  let current = null;
  const tiles = new Map();
  const pending = el('p');
  pending.hidden = true;
  pending.setAttribute('role', 'status');
  get('star-album-progress').after(pending);

  // Retain each tile and its focus as other tabs update the album.
  function renderGrid() {
    const counts = getAlbum()?.counts ?? {};
    const message = getPendingMessage?.() ?? '';
    pending.hidden = !message;
    if (pending.textContent !== message) pending.textContent = message;
    get('star-album-progress').textContent =
      `已收集 ${STAR_CARDS.filter(card => counts[card.id] > 0).length} / ${STAR_CARD_TOTAL}`;
    if (!tiles.size) {
      get('star-album-grid').replaceChildren(...STAR_CARDS.map(card => {
        const button = el('button', null, 'star-tile');
        button.type = 'button';
        button.dataset.cardId = card.id;
        button.setAttribute('aria-haspopup', 'dialog');
        const state = el('span', null, 'star-state');
        const caption = el('span', null, 'star-caption');
        caption.append(el('strong', card.name[ZH]), english('span', card.name.en, 'star-english'), state);
        const sky = artwork(card, false);
        button.append(sky, caption);
        button.addEventListener('click', () => {
          const owned = Boolean(getAlbum()?.counts?.[card.id]);
          showCard(card, owned ? 'owned' : 'locked', button, null, owned);
        });
        tiles.set(card.id, { button, state });
        return button;
      }));
    }
    for (const card of STAR_CARDS) {
      const { button, state } = tiles.get(card.id);
      const owned = counts[card.id] || 0;
      button.dataset.state = owned ? 'owned' : 'locked';
      state.textContent = owned ? `已收集 · ${owned} 张 · 翻面` : '未解锁';
    }
    if (detail.open && current && current.state !== 'locked') {
      current.status = cardStatus(current.state, counts[current.card.id] ?? 0);
      body.querySelector('.star-state').textContent = current.status;
    }
  }

  function cardStatus(state, count) {
    if (state === 'locked') return '未解锁';
    if (state === 'owned') return `已收集 · ${count} 张`;
    return count === 1 ? '新发现！ · 共 1 张' : `又抽到了 · 共 ${count} 张`;
  }

  function renderFace(back) {
    const { card, state, status } = current;
    detail.dataset.face = back ? 'back' : 'front';
    face.textContent = back ? '背面' : '正面';
    flip.textContent = back ? '翻到正面' : '翻到背面';
    flip.hidden = state === 'locked';
    const title = el('h2', card.name[ZH]);
    title.id = 'star-card-title';
    body.replaceChildren(title, english('span', card.name.en, 'star-english'), el('p', status, 'star-state'));
    if (back) body.append(backOf(card));
    else body.append(artwork(card, state !== 'locked'));
    if (state === 'locked') body.append(el('p', '完成常规数独，有机会发现这张卡。'));
    detail.scrollTop = 0;
  }

  function showCard(card, state, trigger, drawMeta = null, back = false) {
    detailOpener = trigger;
    detail.dataset.state = state;
    const count = getAlbum()?.counts?.[card.id] || drawMeta?.count || 0;
    current = { card, state, status: cardStatus(state, count) };
    renderFace(back);
    if (!detail.open) detail.showModal();
    close.focus();
  }

  function openAlbum() {
    onOpenChange?.(true);
    renderGrid();
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    get('star-album-close').focus();
  }

  flip.addEventListener('click', () => renderFace(detail.dataset.face === 'front'));
  get('star-album-open')?.addEventListener('click', openAlbum);
  get('star-album-close')?.addEventListener('click', () => dialog.close());
  close.addEventListener('click', () => detail.close());
  dialog.addEventListener('close', () => {
    onOpenChange?.(false);
    opener?.focus();
  });
  detail.addEventListener('close', () => detailOpener?.focus());

  return {
    openAlbum,
    showDraw(draw, trigger) {
      if (!draw || !STAR_CARD_BY_ID[draw.id]) return;
      showCard(STAR_CARD_BY_ID[draw.id], 'drawn', trigger || get('star-album-open'), draw);
    },
    refresh: renderGrid,
    setOpener(node) { opener = node; },
  };
}

export function describeStarDraw(draw) {
  if (!draw || !STAR_CARD_BY_ID[draw.id]) return '';
  const card = STAR_CARD_BY_ID[draw.id];
  if (draw.first) return `发现了星座卡「${card.name[ZH]}」！已收入图鉴，共 ${draw.count} 张。`;
  return `又抽到「${card.name[ZH]}」· 现在一共 ${draw.count} 张。`;
}
