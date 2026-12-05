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
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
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
