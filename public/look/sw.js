// QLX panel service worker (served at /sw.js). Network first: the engine box is always the source, so a new
// release shows on the next load. The app's own files are kept so a reload with the engine away still opens the
// panel (it then shows CONNECTING… until the engine is back). The API, the WebSocket and the CA certificate are
// never cached: live state and commands always go to the engine.
const CACHE = 'qlx-__QLX_VERSION__';
const KEEP = /^\/($|setup\/?$|status$|sacn\/?$|viewer\/?$|kiosk\/|look\/|v2\/|sacn\/|viewer\/(?!pack\/)|qlx-src\/|manifest\.webmanifest)/;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !KEEP.test(u.pathname)) return;
  e.respondWith((async () => {
    try {
      const r = await fetch(e.request);
      if (r.ok) { const c = await caches.open(CACHE); await c.put(e.request, r.clone()); }
      return r;
    } catch (err) {
      const hit = await caches.match(e.request, { ignoreSearch: u.pathname.startsWith('/kiosk/') });
      if (hit) return hit;
      throw err;
    }
  })());
});
