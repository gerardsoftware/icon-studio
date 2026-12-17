const { revision, assets } = self.studioCache;
// The production build supplies the paths and a content-based revision. Wait for existing editing sessions
// to close before activating a new version so a tab never mixes two builds.
const prefix = 'icon-studio-';
const cacheName = prefix + revision;
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(assets)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key.startsWith(prefix) && key !== cacheName).map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) {
    return;
  }
  const path =
    request.mode === 'navigate' && /^\/(?:(?:design|build|recipe)(?:\/[^/]+)?\/?)?$/.test(url.pathname)
      ? '/index.html'
      : url.pathname;
  if (assets.includes(path)) {
    event.respondWith(caches.match(path, { cacheName }).then((response) => response ?? fetch(request)));
  }
});
