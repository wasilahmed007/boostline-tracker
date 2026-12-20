// Keeps the page itself on the phone, so it opens without signal. Trips always come from the tracker.
const CACHE = 'boostline-4', FILES = ['./', 'style.css', 'app.js', 'config.js', 'icon.svg', 'manifest.webmanifest', 'maplibre-gl.js', 'jsqr.js', 'maplibre-gl.css', 'red_hat_text.ttf', 'red_hat_display.ttf'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((n) => n !== CACHE).map((n) => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
