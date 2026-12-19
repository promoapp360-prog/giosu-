// Cache offline solo per pagine pubbliche e risorse statiche; API e token di
// gestione appuntamenti non vengono mai salvati nel browser.
const CACHE = 'gio-pwa-v6';
const CACHE_PREFIX = 'gio-pwa-';
const LEGACY_CACHES = ['pa-static-v2'];
const SHELL = [
  '/', '/servizi', '/offline.html',
  '/assets/site.css', '/assets/site.js', '/assets/gio/logo.jpg', '/assets/gio/logo-tile.png', '/assets/gio/favicon.png',
  '/assets/gio/salone/panoramica.jpg',
  '/assets/pwa-icon-180.png', '/assets/pwa-icon-192.png', '/assets/pwa-icon-512.png',
  '/admin/', '/admin/assets/admin.css', '/admin/assets/app.js',
  '/admin/assets/lib.js', '/favicon.svg',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(Promise.all([
    caches.keys().then(keys => Promise.all(
      keys.filter(key => (key.startsWith(CACHE_PREFIX) && key !== CACHE) || LEGACY_CACHES.includes(key)).map(key => caches.delete(key))
    )),
    self.clients.claim(),
  ]));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(response => {
      if (response.ok && !url.pathname.startsWith('/prenotazione/') && !url.pathname.startsWith('/area-clienti')) {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(request, copy));
      }
      return response;
    }).catch(async () => {
      if (!url.pathname.startsWith('/prenotazione/') && !url.pathname.startsWith('/area-clienti')) {
        const page = await caches.match(request, { ignoreSearch: true });
        if (page) return page;
      }
      return caches.match('/offline.html');
    }));
    return;
  }

  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/admin/assets/') ||
      url.pathname === '/favicon.svg') {
    event.respondWith(fetch(request).then(response => {
      if (response.ok) caches.open(CACHE).then(cache => cache.put(request, response.clone()));
      return response;
    }).catch(async () => {
      const cached = await caches.match(request, { ignoreSearch: true });
      return cached || Response.error();
    }));
  }
});
