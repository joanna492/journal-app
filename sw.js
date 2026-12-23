/* sw.js - the page works offline, accepts recordings from the voice recorder and sends overdue things in the background. */
importScripts('core.js');
const CACHE = 'journal-1';
const SHELL = ['./', 'index.html', 'style.css', 'fonts.css', 'core.js', 'app.js', 'qrcode.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png',
  'fonts/onest-latin.woff2', 'fonts/onest-latin-ext.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return; // GitHub and Anki: go directly
  if (e.request.method === 'POST' && url.pathname.endsWith('/share')) { e.respondWith(receive(e.request)); return; }
  if (e.request.method !== 'GET') return;
  e.respondWith(/\.woff2$/.test(url.pathname) ? cacheFirst(e.request) : fresh(e.request));
});

async function cacheFirst(req) {
  return (await caches.match(req, { ignoreSearch: true })) || fetch(req);
}
// The newest version of the page, or the saved one if the network doesn't answer within 2.5 s.
async function fresh(req) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(req, { ignoreSearch: true });
  const net = fetch(req).then((r) => { if (r.ok) cache.put(req, r.clone()); return r; });
  if (!saved) return net;
  const wait = new Promise((res) => setTimeout(() => res(saved), 2500));
  return Promise.race([net.then((r) => (r.ok ? r : saved)).catch(() => saved), wait]);
}

// “Share” from the voice recorder: the recording waits until you choose a document.
async function receive(req) {
  try {
    const form = await req.formData();
    for (const f of form.getAll('recording')) {
      if (!f || !f.size) continue;
      await Core.putRec({ id: Core.newId(), doc: null, date: null, created: new Date(f.lastModified || Date.now()).toISOString(), seconds: 0, mime: f.type || 'audio/mp4', levels: null, state: 'inbox', blob: f });
    }
  } catch (_) { /* show the page even if the file was damaged */ }
  return Response.redirect('./#/', 303);
}

self.addEventListener('sync', (e) => {
  if (e.tag !== 'send') return;
  e.waitUntil(Core.sync().then((r) => { if (!r.ok && r.error && r.error.offline) throw new Error('offline'); }));
});
