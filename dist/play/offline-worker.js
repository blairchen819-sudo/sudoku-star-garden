const OFFLINE_MANIFEST = {"version":"e367d834c75263129afca670f87756904feacfab61c47d27e5a7d363fe29aa44","paths":["/play/","/family-config.js","/family-play.js","/client.js","/events.js","/game-link.js","/account-sync.js","/sudoku-observation.js","/public-game-login.js","/play/account-evidence.js","/play/style.css","/play/game.js","/play/games-common.js","/play/lobby-host.js","/play/family.js","/play/progress.js","/play/puzzles.js","/play/library.js","/play/rewards.js","/play/reward-view.js","/play/dino.js","/play/dino-view.js","/play/dino-album.js","/play/egg-delivery.js","/play/egg-delivery-view.js","/play/insect-light.js","/play/insect-light-view.js","/play/number-detective.js","/play/number-detective-view.js","/play/library/manifest.js","/play/library/membership.js","/play/library/membership6-new.js","/play/library/warmup.js","/play/library/easy.js","/play/library/medium.js","/play/library/hard.js","/play/library/easy6.js","/play/library/medium6.js","/play/library/hard6.js","/play/library/easy6-new.js","/play/library/medium6-new.js","/play/library/hard6-new.js","/play/library/dino-two.js","/play/library/dino-three.js","/play/library/dino-wide.js","/play/library/dino-two-ext.js","/play/library/dino-three-ext.js","/play/library/dino-two-observe.js","/play/library/dino-three-observe.js","/play/library/egg-routes.js","/play/library/insect-sequences.js","/play/library/detective-questions.js","/play/media/egg/dino.svg","/play/media/egg/fern.svg","/play/media/egg/nest.svg","/play/media/egg/pond.svg","/play/media/egg/rocks.svg","/play/media/insect/ladybug.svg","/play/media/insect/dragonfly.svg","/play/media/insect/bee.svg","/play/family-stars.js","/play/star-album.js","/play/star-ledger.js","/play/star-view.js","/play/star-cards.css","/play/media/constellations/catalog.js","/play/media/constellations/credits.html","/play/media/constellations/D3-CELESTIAL-LICENSE.txt","/play/media/constellations/constellation-ori.webp","/play/media/constellations/constellation-cas.webp","/play/media/constellations/constellation-cru.webp","/play/media/constellations/constellation-uma.webp","/play/media/constellations/constellation-umi.webp","/play/media/constellations/constellation-cyg.webp","/play/media/constellations/constellation-lyr.webp","/play/media/constellations/constellation-aql.webp","/play/media/constellations/constellation-sco.webp","/play/media/constellations/constellation-tau.webp","/play/media/constellations/constellation-gem.webp","/play/media/constellations/constellation-leo.webp","/play/media/constellations/constellation-and.webp","/play/media/constellations/constellation-peg.webp","/play/media/constellations/constellation-per.webp","/play/media/constellations/constellation-aur.webp","/play/media/constellations/constellation-cma.webp","/play/media/constellations/constellation-cmi.webp","/play/media/constellations/constellation-boo.webp","/play/media/constellations/constellation-vir.webp","/play/media/constellations/constellation-lib.webp","/play/media/constellations/constellation-sgr.webp","/play/media/constellations/constellation-cap.webp","/play/media/constellations/constellation-aqr.webp","/play/media/constellations/constellation-psc.webp","/play/media/constellations/constellation-ari.webp","/play/media/constellations/constellation-cnc.webp","/play/media/constellations/constellation-oph.webp","/play/media/constellations/constellation-dra.webp","/play/media/constellations/constellation-cep.webp","/play/media/constellations/constellation-her.webp","/play/media/constellations/constellation-del.webp","/play/media/constellations/constellation-col.webp","/play/media/constellations/constellation-gru.webp","/play/media/constellations/constellation-pav.webp","/play/media/constellations/constellation-tra.webp"]};
// The server injects the content version and exact static manifest.
const { version, paths } = OFFLINE_MANIFEST;
const prefix = 'star-garden-private-shell:';
const cacheName = prefix + version;
const assets = new Set(paths);
const upgradeQuery = '?shell=' + version;
const credits = '/play/media/constellations/credits.html';
const creditsUrls = [credits, '/play/media/constellations/credits'].map(path => new URL(path, self.location.origin).href);

async function fetchCredits() {
  const response = await fetch(credits, { cache: 'reload', credentials: 'omit', redirect: 'follow' });
  const type = response.headers.get('Content-Type');
  if (response.status !== 200 || !/^text\/html(?:;|$)/i.test(type) || !creditsUrls.includes(response.url)) {
    throw new Error('Invalid family credits asset');
  }
  return new Response(response.body, { headers: { 'Content-Type': type } });
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    try {
      const licensePage = await fetchCredits();
      await cache.addAll(paths.filter(path => path !== credits).map(path => new Request(path, {
        cache: 'reload', credentials: 'omit', redirect: 'error',
      })));
      await cache.put(credits, licensePage);
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const older = keys.filter(key => key.startsWith(prefix) && key !== cacheName);
    await Promise.all(older.map(key => caches.delete(key)));
    await self.clients.claim();
    if (!older.length) return;
    // A query change forces a document load even when the tab is on #sudoku.
    for (const page of await self.clients.matchAll({ type: 'window' })) {
      const url = new URL(page.url);
      if (url.pathname !== '/play/') continue;
      url.search = upgradeQuery;
      void page.navigate(url.href).catch(() => null);
    }
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  const upgrading = request.mode === 'navigate' && url.pathname === '/play/' && url.search === upgradeQuery;
  if (request.method !== 'GET' || url.origin !== self.location.origin || (url.search && !upgrading) ||
      request.headers.has('Authorization') || !assets.has(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(url.pathname);
    if (cached) return cached;
    try {
      const response = url.pathname === credits ? await fetchCredits() : await fetch(request, { redirect: 'error' });
      if (response.ok && response.headers.get('X-Private-Shell-Version') === version) {
        try { await cache.put(url.pathname, response.clone()); } catch { /* Online asset remains usable. */ }
      }
      return response;
    }
    catch {
      return new Response('私库离线资源暂不可用，请联网后刷新。', {
        status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  })());
});
