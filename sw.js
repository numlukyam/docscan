// DocScan offline copy (service worker). Template: pwa\build.ps1 fills in the version and the file list.
const VERSION = 'q1-20261208';
const CACHE = 'docscan-' + VERSION;
const FILES = ['index.html', 'quote.js', 'quote.css', 'fonts/sarabun-400-thai.woff2', 'fonts/sarabun-400-latin.woff2', 'fonts/sarabun-600-thai.woff2', 'fonts/sarabun-600-latin.woff2', 'fonts/sarabun-700-thai.woff2', 'fonts/sarabun-700-latin.woff2', 'manifest.webmanifest', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-192.png', 'icons/icon-maskable-512.png'];

self.addEventListener('install', (event) => {
  // fresh copies, not the browser's HTTP cache, so a new version never stores old files
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('docscan-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // opening the app (with or without a network) always gets the stored app page
    if (req.mode === 'navigate') {
      const page = await cache.match('index.html');
      if (page) return page;
    }
    const hit = await cache.match(req, { ignoreSearch: true });
    return hit || fetch(req);
  })());
});
