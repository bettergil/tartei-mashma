// Offline support: the app files are kept on the device; the page itself is refreshed from the network when possible.
const CACHE = 'tartei-v5.63';
const SHELL = ['./', 'index.html', 'version.json', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || /script\.google(usercontent)?\.com$|firebase(io)?\.com$|firebasedatabase\.app$|googleapis\.com$/.test(u.hostname)) return;   // API calls go straight to the network
  if (r.mode === 'navigate' || u.origin === location.origin) {
    // network first, so updates arrive; the saved copy is used offline
    // (no HTTP cache, so a new version shows at once; after 5 seconds without an answer the saved copy is used)
    const saved = () => caches.match(r, { ignoreSearch: true }).then(m => m || caches.match('index.html'));
    const net = fetch(u.origin === location.origin ? new Request(r.url, { cache: 'no-store', credentials: 'same-origin' }) : r)
      .then(res => { if (res.ok) { const c = res.clone(); caches.open(CACHE).then(x => x.put(r.mode === 'navigate' ? 'index.html' : r, c)); } return res; });
    // (after "update" – the page address carries u= – the network copy is awaited however slow, so the new version arrives)
    const upd = r.mode === 'navigate' && /[?&]u=\d/.test(u.search);
    e.respondWith(upd ? net.catch(() => saved()) : Promise.race([net, new Promise((_, no) => setTimeout(no, 5000))]).catch(() => saved().then(m => m || net)));
    return;
  }
  // fonts etc.: saved copy first
  e.respondWith(caches.match(r).then(m => m || fetch(r).then(res => { const c = res.clone(); caches.open(CACHE).then(x => x.put(r, c)); return res; })));
});
