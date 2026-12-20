// Jednostavan service worker: sprema izgled aplikacije, a podatke (API) uvijek traži sa servera.
const CACHE = 'nomad-v4';
const SHELL = ['/', '/app.css', '/app.js', '/venue.js', '/vendor/html5-qrcode.min.js', '/logo-192.png', '/manifest.webmanifest'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/osoblje') || url.pathname.startsWith('/inventura')
    || url.pathname.startsWith('/platforma') || url.pathname.startsWith('/registracija') || /^\/v\/[^/]+\/(osoblje|admin|a)(\/|$)/.test(url.pathname)) return;
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request).then(r => r || (url.pathname.startsWith('/v/') ? Response.error() : caches.match('/')))));
});
