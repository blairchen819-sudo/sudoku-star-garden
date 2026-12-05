// First 15 = shared pool for both modes; last 15 = three-card exclusive.
// Order matches the confirmed design-doc table (fixed card IDs).

export const DINO_CARD_POOL = Object.freeze({
  shared: Object.freeze([
    'triceratops', 'stegosaurus', 'ankylosaurus', 'parasaurolophus', 'brachiosaurus',
    'diplodocus', 'apatosaurus', 'iguanodon', 'maiasaura', 'velociraptor',
    'protoceratops', 'pachycephalosaurus', 'allosaurus', 'carnotaurus', 'tyrannosaurus',
  ]),
  exclusive: Object.freeze([
    'psittacosaurus', 'styracosaurus', 'kentrosaurus', 'edmontosaurus', 'lambeosaurus',
    'coelophysis', 'plateosaurus', 'dilophosaurus', 'microraptor', 'sinornithosaurus',
    'mamenchisaurus', 'baryonyx', 'therizinosaurus', 'spinosaurus', 'argentinosaurus',
  ]),
});

export const DINO_CARDS = Object.freeze([
  Object.freeze({
    id: 'triceratops', name: '三角龙', genus: 'Triceratops', era: '白垩纪晚期', diet: '植食',
    region: '北美', fact: '三只角和宽宽的头盾，是它最醒目的地方。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/triceratops.html',
  }),
  Object.freeze({
    id: 'stegosaurus', name: '剑龙', genus: 'Stegosaurus', era: '侏罗纪晚期', diet: '植食',
    region: '北美', fact: '背上有高高的骨板，尾巴末端还有尖刺。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/stegosaurus.html',
  }),
  Object.freeze({
    id: 'ankylosaurus', name: '甲龙', genus: 'Ankylosaurus', era: '白垩纪晚期', diet: '植食',
    region: '北美', fact: '身上有骨甲，尾巴末端有个大骨锤。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/ankylosaurus.html',
  }),
  Object.freeze({
    id: 'parasaurolophus', name: '副栉龙', genus: 'Parasaurolophus', era: '白垩纪晚期', diet: '植食',
    region: '北美', fact: '鸭嘴一样的嘴上方，长着向后伸的长头冠。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/parasaurolophus.html',
  }),
  Object.freeze({
    id: 'brachiosaurus', name: '腕龙', genus: 'Brachiosaurus', era: '侏罗纪晚期', diet: '植食',
    region: '北美', fact: '前腿比后腿长，肩膀高高抬起。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/brachiosaurus.html',
  }),
  Object.freeze({
    id: 'diplodocus', name: '梁龙', genus: 'Diplodocus', era: '侏罗纪晚期', diet: '植食',
    region: '北美', fact: '长脖子前面是小脑袋，身后拖着长长的尾巴。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/diplodocus.html',
  }),
  Object.freeze({
    id: 'apatosaurus', name: '迷惑龙', genus: 'Apatosaurus', era: '侏罗纪晚期', diet: '植食',
    region: '北美', fact: '又粗又长的脖子，是这种大型植食恐龙的特征。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/apatosaurus.html',
  }),
  Object.freeze({
    id: 'iguanodon', name: '禽龙', genus: 'Iguanodon', era: '白垩纪早期', diet: '植食',
    region: '欧洲', fact: '它的拇指长成尖刺状，一眼就能认出来。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/iguanodon.html',
  }),
  Object.freeze({
    id: 'maiasaura', name: '慈母龙', genus: 'Maiasaura', era: '白垩纪晚期', diet: '植食',
    region: '北美', fact: '科学家发现了它的巢和幼龙化石。',
    museumUrl: 'https://www.nhm.ac.uk/discover/were-dinosaurs-good-parents.html',
  }),
  Object.freeze({
    id: 'velociraptor', name: '伶盗龙', genus: 'Velociraptor', era: '白垩纪晚期', diet: '肉食',
    region: '亚洲', fact: '它身形不大，前肢有羽毛，脚上还有弯弯的爪。',
    museumUrl: 'https://www.nhm.ac.uk/discover/velociraptor-facts.html',
  }),
  Object.freeze({
    id: 'protoceratops', name: '原角龙', genus: 'Protoceratops', era: '白垩纪晚期', diet: '植食',
    region: '亚洲', fact: '它有一张像鹦鹉的嘴，脖子上方有骨质头盾。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/protoceratops.html',
  }),
  Object.freeze({
    id: 'pachycephalosaurus', name: '厚头龙', genus: 'Pachycephalosaurus', era: '白垩纪晚期', diet: '植食',
    region: '北美', fact: '头顶圆圆鼓起，头骨在这里特别厚。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/pachycephalosaurus.html',
  }),
  Object.freeze({
    id: 'allosaurus', name: '异特龙', genus: 'Allosaurus', era: '侏罗纪晚期', diet: '肉食',
    region: '北美', fact: '这只侏罗纪的肉食恐龙，眼睛上方有骨脊。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/allosaurus.html',
  }),
  Object.freeze({
    id: 'carnotaurus', name: '食肉牛龙', genus: 'Carnotaurus', era: '白垩纪晚期', diet: '肉食',
    region: '南美', fact: '它的眼睛上方，各长着一只短短的角。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/carnotaurus.html',
  }),
  Object.freeze({
    id: 'tyrannosaurus', name: '霸王龙', genus: 'Tyrannosaurus', era: '白垩纪晚期', diet: '肉食',
    region: '北美', fact: '它有大脑袋、粗壮的后腿，还有很短的前臂。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/tyrannosaurus.html',
  }),
  Object.freeze({
    id: 'psittacosaurus', name: '鹦鹉嘴龙', genus: 'Psittacosaurus', era: '白垩纪早期', diet: '植食',
    region: '亚洲', fact: '它的嘴像鹦鹉，名字也由此而来。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/psittacosaurus.html',
  }),
  Object.freeze({
    id: 'styracosaurus', name: '戟龙', genus: 'Styracosaurus', era: '白垩纪晚期', diet: '植食',
    region: '北美', fact: '它的头盾边缘伸出一圈长刺。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/styracosaurus.html',
  }),
  Object.freeze({
    id: 'kentrosaurus', name: '钉状龙', genus: 'Kentrosaurus', era: '侏罗纪晚期', diet: '植食',
    region: '非洲', fact: '它是剑龙的亲戚，背部和尾部有骨板和尖刺。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/kentrosaurus.html',
  }),
  Object.freeze({
    id: 'edmontosaurus', name: '埃德蒙顿龙', genus: 'Edmontosaurus', era: '白垩纪晚期', diet: '植食',
    region: '北美', fact: '它有宽宽的鸭嘴，嘴里还有几排用来磨碎植物的牙。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/edmontosaurus.html',
  }),
  Object.freeze({
    id: 'lambeosaurus', name: '赖氏龙', genus: 'Lambeosaurus', era: '白垩纪晚期', diet: '植食',
    region: '北美', fact: '它是有头冠的鸭嘴恐龙，头冠的形状特别显眼。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/lambeosaurus.html',
  }),
  Object.freeze({
    id: 'coelophysis', name: '腔骨龙', genus: 'Coelophysis', era: '三叠纪晚期', diet: '肉食',
    region: '北美', fact: '它生活在三叠纪，身体细长，远早于霸王龙。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/coelophysis.html',
  }),
  Object.freeze({
    id: 'plateosaurus', name: '板龙', genus: 'Plateosaurus', era: '三叠纪晚期', diet: '植食',
    region: '欧洲', fact: '它是三叠纪的长颈恐龙，有长长的尾巴。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/plateosaurus.html',
  }),
  Object.freeze({
    id: 'dilophosaurus', name: '双脊龙', genus: 'Dilophosaurus', era: '侏罗纪早期', diet: '肉食',
    region: '北美', fact: '它的头顶有两道骨冠。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/dilophosaurus.html',
  }),
  Object.freeze({
    id: 'microraptor', name: '小盗龙', genus: 'Microraptor', era: '白垩纪早期', diet: '肉食',
    region: '亚洲', fact: '它的前肢和后肢都有长羽毛。',
    museumUrl: 'https://www.nhm.ac.uk/discover/how-did-birds-and-other-dinosaurs-learn-to-fly.html',
  }),
  Object.freeze({
    id: 'sinornithosaurus', name: '中国鸟龙', genus: 'Sinornithosaurus', era: '白垩纪早期', diet: '肉食',
    region: '亚洲', fact: '中国辽宁发现的化石上留下了羽毛状结构。',
    museumUrl: 'https://www.amnh.org/exhibitions/dinosaurs-ancient-fossils/liaoning-diorama/the-liaoning-forest',
  }),
  Object.freeze({
    id: 'mamenchisaurus', name: '马门溪龙', genus: 'Mamenchisaurus', era: '侏罗纪晚期', diet: '植食',
    region: '亚洲', fact: '中国发现的一类长颈恐龙，脖子特别长。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/mamenchisaurus.html',
  }),
  Object.freeze({
    id: 'baryonyx', name: '重爪龙', genus: 'Baryonyx', era: '白垩纪早期', diet: '肉食',
    region: '欧洲', fact: '它有醒目的大爪，化石附近的鱼鳞是它吃鱼的线索。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/baryonyx.html',
  }),
  Object.freeze({
    id: 'therizinosaurus', name: '镰刀龙', genus: 'Therizinosaurus', era: '白垩纪晚期', diet: '植食',
    region: '亚洲', fact: '它的手指末端有很长的爪，外形像镰刀。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/therizinosaurus.html',
  }),
  Object.freeze({
    id: 'spinosaurus', name: '棘龙', genus: 'Spinosaurus', era: '白垩纪中期', diet: '肉食',
    region: '非洲', fact: '它背上的骨刺很高，撑起了帆一样的轮廓。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/spinosaurus.html',
  }),
  Object.freeze({
    id: 'argentinosaurus', name: '阿根廷龙', genus: 'Argentinosaurus', era: '白垩纪晚期', diet: '植食',
    region: '南美', fact: '这是从阿根廷发现的巨型长颈恐龙之一。',
    museumUrl: 'https://www.nhm.ac.uk/discover/dino-directory/argentinosaurus.html',
  }),
]);

export const DINO_CARD_BY_ID = Object.freeze(Object.fromEntries(DINO_CARDS.map(card => [card.id, card])));
export const DINO_CARD_TOTAL = DINO_CARDS.length;
export const EXCLUSIVE_DRAW_CHANCE = 70;

// Open-license image registry assembled from Peter's verified manifests.
// Missing entries intentionally omit `file` so the UI can fall back to the museum link.
export const DINO_IMAGE_LICENSE = Object.freeze({
  triceratops: Object.freeze({
    file: "media/dino/triceratops.webp",
    author: "TotalDino", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Triceratops_TD.png",
  }),
  stegosaurus: Object.freeze({
    file: "media/dino/stegosaurus.webp",
    author: "TotalDino", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Stegosaurus_TD.png",
  }),
  ankylosaurus: Object.freeze({
    file: "media/dino/ankylosaurus.webp",
    author: "TotalDino", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Ankylosaurus_TD.png",
  }),
  parasaurolophus: Object.freeze({
    file: "media/dino/parasaurolophus.webp",
    author: "TotalDino", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Parasaurolophus_TD.png",
  }),
  brachiosaurus: Object.freeze({
    file: "media/dino/brachiosaurus.webp",
    author: "TotalDino", license: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Brachiosaurus_TD.png",
  }),
  diplodocus: Object.freeze({
    file: "media/dino/diplodocus.webp",
    author: "TotalDino", license: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Diplodocus_TD.png",
  }),
  apatosaurus: Object.freeze({
    file: "media/dino/apatosaurus.webp",
    author: "TotalDino", license: "CC0",
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Apatosaurus_TD.png",
  }),
  iguanodon: Object.freeze({
    file: "media/dino/iguanodon.webp",
    author: "Davide Bonadonna", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Iguanodon_bernissartensis_(Davide_Bonadonna,_cropped).png",
  }),
  maiasaura: Object.freeze({
    file: "media/dino/maiasaura.webp",
    author: "TotalDino", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Maiasaura_TD.png",
  }),
  velociraptor: Object.freeze({
    file: "media/dino/velociraptor.webp",
    author: "TotalDino", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Velociraptor_TD.png",
  }),
  kentrosaurus: Object.freeze({
    file: "media/dino/kentrosaurus.webp",
    author: "TotalDino", license: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Kentrosaurus_TD.png",
  }),
  edmontosaurus: Object.freeze({
    file: "media/dino/edmontosaurus.webp",
    author: "Connor Ashbridge", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Edmontosaurus_annectens.png",
  }),
  styracosaurus: Object.freeze({
    file: "media/dino/styracosaurus.webp",
    author: "TotalDino", license: "CC0",
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Styracosaurus_TD.png",
  }),
  carnotaurus: Object.freeze({
    file: "media/dino/carnotaurus.webp",
    author: "TotalDino", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Carnotaurus_TD.png",
  }),
  tyrannosaurus: Object.freeze({
    file: "media/dino/tyrannosaurus.webp",
    author: "myfavoritedinosaur.com and LadyofHats", license: "CC BY 3.0",
    licenseUrl: "https://creativecommons.org/licenses/by/3.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Tyrannosaurus_Rex_colored.png",
  }),
  protoceratops: Object.freeze({
    file: "media/dino/protoceratops.webp",
    author: "PaleoNeolitic", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Protoceratops_hellenikorhinus_Restoration.png",
  }),
  allosaurus: Object.freeze({
    file: "media/dino/allosaurus.webp",
    author: "DataBase Center for Life Science (DBCLS)", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:202009_Allosaurus_fragilis.png",
  }),
  psittacosaurus: Object.freeze({
    file: "media/dino/psittacosaurus.webp",
    author: "TotalDino", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Psittacosaurus_TD.png",
  }),
  pachycephalosaurus: Object.freeze({
    file: "media/dino/pachycephalosaurus.webp",
    author: "DataBase Center for Life Science (DBCLS)", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:202004_Pachycephalosaurus_wyomingensis.png",
  }),
  lambeosaurus: Object.freeze({
    file: "media/dino/lambeosaurus.webp",
    author: "TotalDino", license: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0",
    imageSource: "https://commons.wikimedia.org/wiki/File:Lambeosaurus_TD.png",
  }),
  coelophysis: Object.freeze({
    file: "media/dino/coelophysis.webp",
    author: "TotalDino", license: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Coelophysis_TD.png",
  }),
  plateosaurus: Object.freeze({
    file: "media/dino/plateosaurus.webp",
    author: "TotalDino", license: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Plateosaurus_TD.png",
  }),
  dilophosaurus: Object.freeze({
    file: "media/dino/dilophosaurus.webp",
    author: "Petr Menshikov", license: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Dilophosaurus_2020.jpg",
  }),
  microraptor: Object.freeze({
    file: "media/dino/microraptor.webp",
    author: "Fred Wierum", license: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Microraptor_Restoration_(cropped).png",
  }),
  sinornithosaurus: Object.freeze({
    file: "media/dino/sinornithosaurus.webp",
    author: "Michael B. H. (FunkMonk)", license: "CC BY-SA 3.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/3.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Sinornithosaurus_(flipped).jpg",
  }),
  mamenchisaurus: Object.freeze({
    file: "media/dino/mamenchisaurus.webp",
    author: "TotalDino", license: "CC BY-SA 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Mamenchisaurus_TD.png",
  }),
  baryonyx: Object.freeze({
    file: "media/dino/baryonyx.webp",
    author: "Andrey Atuchin", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Baryonyx_Andrey_Atuchin.jpg",
  }),
  therizinosaurus: Object.freeze({
    file: "media/dino/therizinosaurus.webp",
    author: "PaleoNeolitic", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Therizinosaurus_Restoration.png",
  }),
  spinosaurus: Object.freeze({
    file: "media/dino/spinosaurus.webp",
    author: "TotalDino", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Spinosaurus_TD.png",
  }),
  argentinosaurus: Object.freeze({
    file: "media/dino/argentinosaurus.webp",
    author: "TotalDino", license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    imageSource: "https://commons.wikimedia.org/wiki/File:Argentinosaurus_TD.png",
  }),
});

export function newAlbum() {
  return { counts: {}, companion: null, draws: {} };
}

export function normalizeAlbum(album) {
  if (!album || typeof album !== 'object') return newAlbum();
  const counts = {};
  for (const [id, value] of Object.entries(album.counts || {})) {
    if (DINO_CARD_BY_ID[id] && Number.isInteger(value) && value > 0) counts[id] = value;
  }
  const companion = DINO_CARD_BY_ID[album.companion] && counts[album.companion] ? album.companion : null;
  const draws = {};
  for (const [runId, draw] of Object.entries(album.draws || {})) {
    if (typeof runId === 'string' && DINO_CARD_BY_ID[draw?.id] && typeof draw.first === 'boolean'
      && Number.isInteger(draw.count) && draw.count > 0) {
      draws[runId] = { id: draw.id, first: draw.first, count: draw.count, pool: draw.pool };
    }
  }
  return { counts, companion, draws };
}

export function collectedCount(album) {
  return Object.keys(normalizeAlbum(album).counts).length;
}

export function cardImage(id) {
  return DINO_IMAGE_LICENSE[id] || null;
}

/** Same-origin English narration keyed by card id. */
export function cardVoice(id) {
  return DINO_CARD_BY_ID[id] ? `media/dino/voice/${id}.mp3` : null;
}

function pickUniform(list, roll) {
  return list[roll % list.length];
}

/** Draw one card for a settled run. Inject `rolls` for deterministic tests. */
export function chooseDrawCard(count, rolls = []) {
  const next = () => {
    if (rolls.length) return rolls.shift() >>> 0;
    return crypto.getRandomValues(new Uint32Array(1))[0];
  };
  if (count === 2) {
    return { id: pickUniform(DINO_CARD_POOL.shared, next()), pool: 'shared' };
  }
  if (count === 3) {
    const groupRoll = next() % 100;
    const pool = groupRoll < EXCLUSIVE_DRAW_CHANCE ? 'exclusive' : 'shared';
    const list = DINO_CARD_POOL[pool];
    return { id: pickUniform(list, next()), pool };
  }
  throw new RangeError('Invalid draw count');
}

export function applyDraw(album, runId, count, rolls) {
  const next = normalizeAlbum(album);
  if (next.draws[runId]) {
    return { album: next, draw: { ...next.draws[runId], replayed: true }, applied: false };
  }
  const chosen = chooseDrawCard(count, rolls);
  const previous = next.counts[chosen.id] || 0;
  const countAfter = previous + 1;
  next.counts[chosen.id] = countAfter;
  const draw = {
    id: chosen.id,
    pool: chosen.pool,
    first: previous === 0,
    count: countAfter,
  };
  next.draws[runId] = draw;
  if (!next.companion) next.companion = chosen.id;
  return { album: next, draw, applied: true };
}

export function setCompanion(album, id) {
  const next = normalizeAlbum(album);
  if (!DINO_CARD_BY_ID[id] || !next.counts[id]) return next;
  next.companion = id;
  return next;
}
