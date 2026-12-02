// Caches the app so it opens with no internet. Bump VERSION when files change.
const VERSION = 'wayfare-v18';
// Street-map squares you have looked at are kept here so those areas work offline.
// OpenStreetMap allows keeping viewed tiles but not downloading areas in advance.
const TILES = 'wayfare-tiles', TILE_MAX = 4000, FRESH = 7 * 864e5;
const FILES = ['./', './index.html', './app.js', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './vendor/leaflet/leaflet.js', './vendor/leaflet/leaflet.css'];
// cache: 'reload' skips the phone's web cache, so a new version never stores an older copy of a file.
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION && k !== TILES).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method === 'GET' && url.hostname === 'tile.openstreetmap.org') { e.respondWith(tile(e.request)); return; }
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Shared from Google Maps: hand the shared text to the app's "new restaurant" form.
  if (url.pathname.endsWith('/share')) {
    const p = new URLSearchParams(url.search); p.set('share', '1');
    e.respondWith(Response.redirect('./#/r-new?' + p.toString(), 303));
    return;
  }
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).catch(() => caches.match('./index.html'))));
});

// Saved tile younger than 7 days: use it. Otherwise ask the internet, and fall back to the saved copy when offline.
let puts = 0;
async function tile(req) {
  const c = await caches.open(TILES), hit = await c.match(req);
  if (hit && Date.now() - +(hit.headers.get('x-saved') || 0) < FRESH) return hit;
  try {
    const res = await fetch(req);
    if (!res.ok || res.type === 'opaque') return res;
    const h = new Headers(res.headers); h.set('x-saved', String(Date.now()));
    const copy = new Response(await res.clone().blob(), { status: res.status, headers: h });
    await c.delete(req); await c.put(req, copy); // re-insert so the oldest are trimmed first
    if (++puts % 50 === 0) trim(c);
    return res;
  } catch (err) {
    if (hit) return hit;
    throw err;
  }
}
async function trim(c) {
  const keys = await c.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - TILE_MAX))) await c.delete(k);
}
