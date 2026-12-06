// Embedded Edna constellation catalog (schema 1, star-sudoku-constellations).
// CSP connect-src is none; do not fetch cards.json at runtime.

export const STAR_COLLECTION_ID = "star-sudoku-constellations";
export const STAR_SCHEMA_VERSION = 1;

export const STAR_CARDS = Object.freeze([
  {
    "id": "constellation-ori",
    "iauCode": "Ori",
    "name": {
      "zh-CN": "猎户座",
      "en": "Orion"
    },
    "fact": {
      "zh-CN": "找一找排成一条线的三颗星，它们像猎人的腰带。",
      "en": "Three stars in a row make Orion’s belt."
    },
    "myth": {
      "zh-CN": "古希腊故事里，奥里翁是一位猎人。",
      "en": "In a Greek story, Orion is a hunter.",
      "source": "https://science.nasa.gov/universe/stories/quick-reads/discovering-the-universe-through-the-constellation-orion/"
    },
    "image": {
      "src": "media/constellations/constellation-ori.webp",
      "width": 960,
      "height": 640,
      "alt": {
        "zh-CN": "猎户座主星连线图",
        "en": "Orion constellation line drawing"
      },
      "background": "Edna Mode 原创程序绘制",
      "geometrySource": "https://github.com/ofrohn/d3-celestial/blob/7e720a3de062059d4c5400a379146a601d9010e0/data/constellations.lines.json",
      "geometryLicense": "BSD-3-Clause",
      "licenseFile": "source/D3-CELESTIAL-LICENSE.txt"
    },
    "sources": [
      "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx",
      "https://www.iau.org/static/public/constellations/pdf/ORI.pdf"
    ]
  },
  {
    "id": "constellation-cas",
    "iauCode": "Cas",
    "name": {
      "zh-CN": "仙后座",
      "en": "Cassiopeia"
    },
    "fact": {
      "zh-CN": "五颗亮星连起来像字母 W，转过来看又像 M。",
      "en": "Five bright stars make a W or an M."
    },
    "myth": {
      "zh-CN": "古希腊故事里，卡西奥佩娅是一位王后。",
      "en": "In a Greek story, Cassiopeia is a queen.",
      "source": "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx"
    },
    "image": {
      "src": "media/constellations/constellation-cas.webp",
      "width": 960,
      "height": 640,
      "alt": {
        "zh-CN": "仙后座主星连线图",
        "en": "Cassiopeia constellation line drawing"
      },
      "background": "Edna Mode 原创程序绘制",
      "geometrySource": "https://github.com/ofrohn/d3-celestial/blob/7e720a3de062059d4c5400a379146a601d9010e0/data/constellations.lines.json",
      "geometryLicense": "BSD-3-Clause",
      "licenseFile": "source/D3-CELESTIAL-LICENSE.txt"
    },
    "sources": [
      "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx",
      "https://www.iau.org/static/public/constellations/pdf/CAS.pdf"
    ]
  },
  {
    "id": "constellation-cru",
    "iauCode": "Cru",
    "name": {
      "zh-CN": "南十字座",
      "en": "Crux"
    },
    "fact": {
      "zh-CN": "四颗亮星连起来像十字。它是天空中面积最小的星座。",
      "en": "Four bright stars make a cross. Crux is the smallest constellation."
    },
    "myth": null,
    "image": {
      "src": "media/constellations/constellation-cru.webp",
      "width": 960,
      "height": 640,
      "alt": {
        "zh-CN": "南十字座主星连线图",
        "en": "Crux constellation line drawing"
      },
      "background": "Edna Mode 原创程序绘制",
      "geometrySource": "https://github.com/ofrohn/d3-celestial/blob/7e720a3de062059d4c5400a379146a601d9010e0/data/constellations.lines.json",
      "geometryLicense": "BSD-3-Clause",
      "licenseFile": "source/D3-CELESTIAL-LICENSE.txt"
    },
    "sources": [
      "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx",
      "https://www.iau.org/static/public/constellations/pdf/CRU.pdf"
    ]
  },
  {
    "id": "constellation-uma",
    "iauCode": "UMa",
    "name": {
      "zh-CN": "大熊座",
      "en": "Ursa Major"
    },
    "fact": {
      "zh-CN": "北斗七星像一把勺子，是大熊座的一部分。",
      "en": "The Big Dipper looks like a scoop. It is part of Ursa Major."
    },
    "myth": null,
    "image": {
      "src": "media/constellations/constellation-uma.webp",
      "width": 960,
      "height": 640,
      "alt": {
        "zh-CN": "大熊座主星连线图",
        "en": "Ursa Major constellation line drawing"
      },
      "background": "Edna Mode 原创程序绘制",
      "geometrySource": "https://github.com/ofrohn/d3-celestial/blob/7e720a3de062059d4c5400a379146a601d9010e0/data/constellations.lines.json",
      "geometryLicense": "BSD-3-Clause",
      "licenseFile": "source/D3-CELESTIAL-LICENSE.txt"
    },
    "sources": [
      "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx",
      "https://www.iau.org/static/public/constellations/pdf/UMA.pdf"
    ]
  },
  {
    "id": "constellation-umi",
    "iauCode": "UMi",
    "name": {
      "zh-CN": "小熊座",
      "en": "Ursa Minor"
    },
    "fact": {
      "zh-CN": "北极星在小熊尾巴的末端，靠近天空的正北点。",
      "en": "Polaris marks the end of the Little Bear’s tail."
    },
    "myth": null,
    "image": {
      "src": "media/constellations/constellation-umi.webp",
      "width": 960,
      "height": 640,
      "alt": {
        "zh-CN": "小熊座主星连线图",
        "en": "Ursa Minor constellation line drawing"
      },
      "background": "Edna Mode 原创程序绘制",
      "geometrySource": "https://github.com/ofrohn/d3-celestial/blob/7e720a3de062059d4c5400a379146a601d9010e0/data/constellations.lines.json",
      "geometryLicense": "BSD-3-Clause",
      "licenseFile": "source/D3-CELESTIAL-LICENSE.txt"
    },
    "sources": [
      "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx",
      "https://www.iau.org/static/public/constellations/pdf/UMI.pdf"
    ]
  },
  {
    "id": "constellation-cyg",
    "iauCode": "Cyg",
    "name": {
      "zh-CN": "天鹅座",
      "en": "Cygnus"
    },
    "fact": {
      "zh-CN": "几颗亮星排成北十字。天津四在天鹅的尾巴上。",
      "en": "Bright stars make the Northern Cross. Deneb marks the swan’s tail."
    },
    "myth": null,
    "image": {
      "src": "media/constellations/constellation-cyg.webp",
      "width": 960,
      "height": 640,
      "alt": {
        "zh-CN": "天鹅座主星连线图",
        "en": "Cygnus constellation line drawing"
      },
      "background": "Edna Mode 原创程序绘制",
      "geometrySource": "https://github.com/ofrohn/d3-celestial/blob/7e720a3de062059d4c5400a379146a601d9010e0/data/constellations.lines.json",
      "geometryLicense": "BSD-3-Clause",
      "licenseFile": "source/D3-CELESTIAL-LICENSE.txt"
    },
    "sources": [
      "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx",
      "https://www.iau.org/static/public/constellations/pdf/CYG.pdf"
    ]
  },
  {
    "id": "constellation-lyr",
    "iauCode": "Lyr",
    "name": {
      "zh-CN": "天琴座",
      "en": "Lyra"
    },
    "fact": {
      "zh-CN": "织女星是天琴座最亮的星，旁边几颗星像一个斜斜的方框。",
      "en": "Vega is the brightest star in Lyra. Look for a tilted box nearby."
    },
    "myth": null,
    "image": {
      "src": "media/constellations/constellation-lyr.webp",
      "width": 960,
      "height": 640,
      "alt": {
        "zh-CN": "天琴座主星连线图",
        "en": "Lyra constellation line drawing"
      },
      "background": "Edna Mode 原创程序绘制",
      "geometrySource": "https://github.com/ofrohn/d3-celestial/blob/7e720a3de062059d4c5400a379146a601d9010e0/data/constellations.lines.json",
      "geometryLicense": "BSD-3-Clause",
      "licenseFile": "source/D3-CELESTIAL-LICENSE.txt"
    },
    "sources": [
      "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx",
      "https://www.iau.org/static/public/constellations/pdf/LYR.pdf"
    ]
  },
  {
    "id": "constellation-aql",
    "iauCode": "Aql",
    "name": {
      "zh-CN": "天鹰座",
      "en": "Aquila"
    },
    "fact": {
      "zh-CN": "牛郎星是天鹰座最亮的星，旁边还有两颗较暗的星。",
      "en": "Altair is the brightest star in Aquila. Look for two fainter stars nearby."
    },
    "myth": null,
    "image": {
      "src": "media/constellations/constellation-aql.webp",
      "width": 960,
      "height": 640,
      "alt": {
        "zh-CN": "天鹰座主星连线图",
        "en": "Aquila constellation line drawing"
      },
      "background": "Edna Mode 原创程序绘制",
      "geometrySource": "https://github.com/ofrohn/d3-celestial/blob/7e720a3de062059d4c5400a379146a601d9010e0/data/constellations.lines.json",
      "geometryLicense": "BSD-3-Clause",
      "licenseFile": "source/D3-CELESTIAL-LICENSE.txt"
    },
    "sources": [
      "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx",
      "https://www.iau.org/static/public/constellations/pdf/AQL.pdf"
    ]
  },
  {
    "id": "constellation-sco",
    "iauCode": "Sco",
    "name": {
      "zh-CN": "天蝎座",
      "en": "Scorpius"
    },
    "fact": {
      "zh-CN": "几颗星排成弯弯的尾巴，心宿二是一颗偏红的亮星。",
      "en": "A curve of stars makes the tail. Antares shines reddish."
    },
    "myth": null,
    "image": {
      "src": "media/constellations/constellation-sco.webp",
      "width": 960,
      "height": 640,
      "alt": {
        "zh-CN": "天蝎座主星连线图",
        "en": "Scorpius constellation line drawing"
      },
      "background": "Edna Mode 原创程序绘制",
      "geometrySource": "https://github.com/ofrohn/d3-celestial/blob/7e720a3de062059d4c5400a379146a601d9010e0/data/constellations.lines.json",
      "geometryLicense": "BSD-3-Clause",
      "licenseFile": "source/D3-CELESTIAL-LICENSE.txt"
    },
    "sources": [
      "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx",
      "https://www.iau.org/static/public/constellations/pdf/SCO.pdf"
    ]
  },
  {
    "id": "constellation-tau",
    "iauCode": "Tau",
    "name": {
      "zh-CN": "金牛座",
      "en": "Taurus"
    },
    "fact": {
      "zh-CN": "毕宿五是一颗偏橙的亮星，在金牛的眼睛位置。",
      "en": "Aldebaran is the orange eye of the bull."
    },
    "myth": null,
    "image": {
      "src": "media/constellations/constellation-tau.webp",
      "width": 960,
      "height": 640,
      "alt": {
        "zh-CN": "金牛座主星连线图",
        "en": "Taurus constellation line drawing"
      },
      "background": "Edna Mode 原创程序绘制",
      "geometrySource": "https://github.com/ofrohn/d3-celestial/blob/7e720a3de062059d4c5400a379146a601d9010e0/data/constellations.lines.json",
      "geometryLicense": "BSD-3-Clause",
      "licenseFile": "source/D3-CELESTIAL-LICENSE.txt"
    },
    "sources": [
      "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx",
      "https://www.iau.org/static/public/constellations/pdf/TAU.pdf"
    ]
  },
  {
    "id": "constellation-gem",
    "iauCode": "Gem",
    "name": {
      "zh-CN": "双子座",
      "en": "Gemini"
    },
    "fact": {
      "zh-CN": "北河二和北河三是两颗亮星，像双胞胎的两颗头。",
      "en": "Castor and Pollux are two bright stars at the twins’ heads."
    },
    "myth": null,
    "image": {
      "src": "media/constellations/constellation-gem.webp",
      "width": 960,
      "height": 640,
      "alt": {
        "zh-CN": "双子座主星连线图",
        "en": "Gemini constellation line drawing"
      },
      "background": "Edna Mode 原创程序绘制",
      "geometrySource": "https://github.com/ofrohn/d3-celestial/blob/7e720a3de062059d4c5400a379146a601d9010e0/data/constellations.lines.json",
      "geometryLicense": "BSD-3-Clause",
      "licenseFile": "source/D3-CELESTIAL-LICENSE.txt"
    },
    "sources": [
      "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx",
      "https://www.iau.org/static/public/constellations/pdf/GEM.pdf"
    ]
  },
  {
    "id": "constellation-leo",
    "iauCode": "Leo",
    "name": {
      "zh-CN": "狮子座",
      "en": "Leo"
    },
    "fact": {
      "zh-CN": "狮子的头和鬃毛由几颗星连成，像一个反过来的问号。",
      "en": "Leo’s head and mane look like a backward question mark."
    },
    "myth": null,
    "image": {
      "src": "media/constellations/constellation-leo.webp",
      "width": 960,
      "height": 640,
      "alt": {
        "zh-CN": "狮子座主星连线图",
        "en": "Leo constellation line drawing"
      },
      "background": "Edna Mode 原创程序绘制",
      "geometrySource": "https://github.com/ofrohn/d3-celestial/blob/7e720a3de062059d4c5400a379146a601d9010e0/data/constellations.lines.json",
      "geometryLicense": "BSD-3-Clause",
      "licenseFile": "source/D3-CELESTIAL-LICENSE.txt"
    },
    "sources": [
      "https://www.iau.org/IAU/Astronomy-FAQs/Constellations.aspx",
      "https://www.iau.org/static/public/constellations/pdf/LEO.pdf"
    ]
  }
].map(card => Object.freeze({
  ...card,
  name: Object.freeze(card.name),
  fact: Object.freeze(card.fact),
  myth: card.myth ? Object.freeze({ ...card.myth }) : null,
  image: Object.freeze({
    ...card.image,
    alt: Object.freeze(card.image.alt),
  }),
  sources: Object.freeze([...card.sources]),
})));

export const STAR_CARD_BY_ID = Object.freeze(Object.fromEntries(STAR_CARDS.map(card => [card.id, card])));
export const STAR_CARD_IDS = Object.freeze(STAR_CARDS.map(card => card.id));
export const STAR_CARD_TOTAL = STAR_CARDS.length;

export function newStarAlbum() {
  return { collectionId: STAR_COLLECTION_ID, counts: {}, draws: {}, last: null };
}

export function normalizeStarAlbum(album) {
  if (!album || typeof album !== 'object') return newStarAlbum();
  const counts = {};
  for (const [id, value] of Object.entries(album.counts || {})) {
    if (STAR_CARD_BY_ID[id] && Number.isInteger(value) && value > 0) counts[id] = value;
  }
  const draws = {};
  for (const [roundId, draw] of Object.entries(album.draws || {})) {
    if (typeof roundId === 'string' && STAR_CARD_BY_ID[draw?.id] && typeof draw.first === 'boolean'
      && Number.isInteger(draw.count) && draw.count > 0) {
      draws[roundId] = { id: draw.id, first: draw.first, count: draw.count };
    }
  }
  let last = null;
  if (album.last && STAR_CARD_BY_ID[album.last.id] && typeof album.last.roundId === 'string'
    && typeof album.last.first === 'boolean' && Number.isInteger(album.last.count) && album.last.count > 0) {
    last = {
      id: album.last.id,
      first: album.last.first,
      count: album.last.count,
      roundId: album.last.roundId,
    };
  }
  const seed = validStarSeed(album.seed);
  return { collectionId: STAR_COLLECTION_ID, counts, draws, last, ...(seed ? { seed } : {}) };
}

export function validStarSeed(seed) {
  return typeof seed === 'string' && /^[0-9a-f]{32}$/.test(seed) ? seed : null;
}

export function randomStarSeed() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The family's card seed on the album: `seed` (the browser's authoritative seed) wins over the album's own.
 * Tabs that read a stale save still derive the same card for a round, because every tab uses that seed.
 * Other fields (such as the owed `pending` marker) pass through untouched.
 */
export function withStarSeed(album, seed) {
  const base = album && typeof album === 'object' ? album : newStarAlbum();
  return { ...base, seed: validStarSeed(seed) ?? validStarSeed(base.seed) ?? randomStarSeed() };
}

export function collectedStarCount(album) {
  return Object.keys(normalizeStarAlbum(album).counts).length;
}

function pickUniform(list, roll) {
  return list[roll % list.length];
}

// cyrb53: a 53-bit hash of seed and round id. If its output is uniform over 2^53 values, modulo 12 adds a bias
// below 2^-49; the hash is not proven uniform, so the unit test checks the spread over many rounds.
function cyrb53(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** The card a family's seed assigns to a round: equal probability over the catalog, same answer in every tab. */
export function starCardFor(seed, roundId) {
  return pickUniform(STAR_CARD_IDS, cyrb53(`${seed}:${roundId}`));
}

/** Equal-probability draw across the full first-batch catalog. Inject rolls for tests. */
export function chooseStarCard(rolls = []) {
  const next = () => {
    if (rolls.length) return rolls.shift() >>> 0;
    return crypto.getRandomValues(new Uint32Array(1))[0];
  };
  return { id: pickUniform(STAR_CARD_IDS, next()) };
}

/** Idempotent per sudoku round id: one draw, duplicate counts, no score side effects. */
export function applyStarDraw(album, roundId, rolls) {
  const next = normalizeStarAlbum(album);
  if (next.draws[roundId]) {
    const draw = { ...next.draws[roundId], replayed: true };
    next.last = { id: draw.id, first: draw.first, count: draw.count, roundId };
    return { album: next, draw, applied: false };
  }
  next.seed ??= randomStarSeed();
  const chosen = rolls?.length ? chooseStarCard(rolls) : { id: starCardFor(next.seed, roundId) };
  const previous = next.counts[chosen.id] || 0;
  const countAfter = previous + 1;
  next.counts[chosen.id] = countAfter;
  const draw = {
    id: chosen.id,
    first: previous === 0,
    count: countAfter,
  };
  next.draws[roundId] = draw;
  next.last = { ...draw, roundId };
  return { album: next, draw, applied: true };
}

/** Settle one constellation card after a first valid sudoku award. */
export function settleStarDraw(game, roundId, rolls) {
  if (!game || typeof roundId !== 'string' || !roundId) return null;
  game.constellations = normalizeStarAlbum(game.constellations);
  const { album, draw } = applyStarDraw(game.constellations, roundId, rolls);
  game.constellations = album;
  return { id: draw.id, first: draw.first, count: draw.count, replayed: Boolean(draw.replayed) };
}
