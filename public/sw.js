// Shows a friendly page when there is no internet. Records are never cached, so nobody sees an old balance.
const CACHE = 'khata-offline-1', FILES = ['/offline.html', '/style.css'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).catch(() => caches.match('/offline.html')));
  else if (new URL(e.request.url).pathname === '/style.css') e.respondWith(fetch(e.request).catch(() => caches.match('/style.css')));
});
