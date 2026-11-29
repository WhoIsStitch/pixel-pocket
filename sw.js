// Offline support. Always tries the network first so updates show up straight away,
// and falls back to the saved copy when there is no connection.
const CACHE = 'pixel-pocket-v3';
const ASSETS = [
  './', 'index.html', 'css/style.css', 'manifest.webmanifest',
  'js/app.js', 'js/editor.js', 'js/model.js', 'js/util.js', 'js/data.js', 'js/ui.js',
  'js/store.js', 'js/cloud.js', 'js/sync.js', 'js/gif.js', 'js/export.js', 'js/sheet-templates.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-180.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // GitHub calls go straight through
  e.respondWith(
    // no-cache = always ask GitHub Pages if the file changed (cheap when it hasn't),
    // so a new version never mixes with old cached files.
    fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' })
      .then(r => {
        if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
