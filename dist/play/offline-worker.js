const OFFLINE_MANIFEST = {"version":"75f658cf99732ed0e8a1c02a78e661bb776cab8bcc6d223c7b920d2d84075617","paths":["/play/","/family-config.js","/family-play.js","/client.js","/events.js","/game-link.js","/account-sync.js","/sudoku-observation.js","/public-game-login.js","/guest-archive.js","/play/account-evidence.js","/play/style.css","/play/game.js","/play/games-common.js","/play/lobby-host.js","/play/family.js","/play/progress.js","/play/puzzles.js","/play/library.js","/play/rewards.js","/play/reward-view.js","/play/dino.js","/play/dino-view.js","/play/dino-album.js","/play/egg-delivery.js","/play/egg-delivery-view.js","/play/insect-light.js","/play/insect-light-view.js","/play/number-detective.js","/play/number-detective-view.js","/play/library/manifest.js","/play/library/membership.js","/play/library/membership6-new.js","/play/library/warmup.js","/play/library/easy.js","/play/library/medium.js","/play/library/hard.js","/play/library/easy6.js","/play/library/medium6.js","/play/library/hard6.js","/play/library/easy6-new.js","/play/library/medium6-new.js","/play/library/hard6-new.js","/play/library/dino-two.js","/play/library/dino-three.js","/play/library/dino-wide.js","/play/library/dino-two-ext.js","/play/library/dino-three-ext.js","/play/library/dino-two-observe.js","/play/library/dino-three-observe.js","/play/library/egg-routes.js","/play/library/insect-sequences.js","/play/library/detective-questions.js","/play/media/egg/dino.svg","/play/media/egg/fern.svg","/play/media/egg/nest.svg","/play/media/egg/pond.svg","/play/media/egg/rocks.svg","/play/media/insect/ladybug.svg","/play/media/insect/dragonfly.svg","/play/media/insect/bee.svg"]};
// The server injects the content version and exact static manifest.
const { version, paths } = OFFLINE_MANIFEST;
const prefix = 'star-garden-private-shell:';
const cacheName = prefix + version;
const assets = new Set(paths);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(paths.map(path => new Request(path, {
      cache: 'reload', credentials: 'omit', redirect: 'error',
    })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const older = keys.filter(key => key.startsWith(prefix) && key !== cacheName);
    await Promise.all(older.map(key => caches.delete(key)));
    await self.clients.claim();
    // The Edge only accepts settlements made under the current rules, so pages
    // loaded from an older shell reload once; first installs leave pages alone.
    if (!older.length) return;
    // Not awaited: the reload is a fetch that waits for this worker to activate.
    for (const page of await self.clients.matchAll({ type: 'window' })) page.navigate(page.url).catch(() => null);
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search ||
      request.headers.has('Authorization') || !assets.has(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(url.pathname);
    if (cached) return cached;
    try {
      const response = await fetch(request);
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
