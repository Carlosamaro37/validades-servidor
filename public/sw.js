/* Service worker — guarda a interface para abrir depressa.
   Os pedidos à API nunca são servidos da cache: os dados vêm sempre do servidor. */
const CACHE = 'validades-srv-v19';
const SHELL = ['./', 'index.html', 'app.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'vendor/pdf.min.js', 'vendor/pdf.worker.min.js', 'vendor/zxing.min.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.origin !== location.origin || u.pathname.includes('/api/')) return;   // API: sempre rede
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
