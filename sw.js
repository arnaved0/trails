// Offline app shell. Map data for downloaded trails lives in IndexedDB (see js/store.js).
const V = 'trails-v3';
const SHELL = ['./', 'index.html', 'css/app.css', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/app.js?v=20261211b', 'js/dem.js', 'js/geo.js', 'js/gpx.js', 'js/nav.js', 'js/osm.js', 'js/osmapi.js', 'js/profile.js', 'js/route.js', 'js/store.js', 'js/router.js', 'js/polyline.js', 'data/hikes.json',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'vendor/leaflet/images/layers.png', 'vendor/leaflet/images/layers-2x.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
// app files: use the network when online (so updates arrive), fall back to the saved copy offline
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // always ask the server for the newest copy when online (cheap when unchanged), saved copy when offline
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) { const c = r.clone(); caches.open(V).then(ca => ca.put(e.request, c)); } return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
