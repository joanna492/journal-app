/* sw.js - the page opens from this device at once, also offline. It accepts recordings from the voice recorder and sends overdue things in the background. */
importScripts('core.js');
const CACHE = 'journal-1';
const SHELL = ['./', 'style.css', 'fonts.css', 'core.js', 'app.js', 'qrcode.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png',
  'fonts/onest-latin.woff2', 'fonts/onest-latin-ext.woff2'];

self.addEventListener('install', (e) => { e.waitUntil(update().then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// The page asks for this after it has opened. Nothing has to be changed here when a new version is published.
self.addEventListener('message', (e) => { if (e.data === 'check') e.waitUntil(update().catch(() => { /* offline: next time */ })); });

// Downloads the whole page and swaps all the files at once, so an old file never works with a new one.
async function update() {
  const cache = await caches.open(CACHE);
  const got = await Promise.all(SHELL.map(async (u) => {
    const r = await fetch(u, { cache: 'no-cache' });
    if (!r.ok) throw new Error(u + ': HTTP ' + r.status);
    const old = await cache.match(u);
    const [body, had] = await Promise.all([r.arrayBuffer(), old ? old.arrayBuffer() : null]);
    return { u, body, type: r.headers.get('Content-Type') || '', same: !!had && equal(body, had), first: !had };
  }));
  const changed = got.filter((g) => !g.same);
  // “no-cache”: without it the browser would keep old scripts in memory for 10 minutes, as GitHub Pages tells it to.
  await Promise.all(changed.map((g) => cache.put(g.u, new Response(g.body, { headers: { 'Content-Type': g.type, 'Cache-Control': 'no-cache' } }))));
  if (changed.some((g) => !g.first)) for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage('new-version');
}
function equal(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a), y = new Uint8Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return; // GitHub and Anki: go directly
  if (e.request.method === 'POST' && url.pathname.endsWith('/share')) { e.respondWith(receive(e.request)); return; }
  if (e.request.method === 'GET') e.respondWith(saved(e.request, url));
});
async function saved(req, url) {
  const cache = await caches.open(CACHE);
  return (await cache.match(url.pathname.endsWith('/index.html') ? './' : req, { ignoreSearch: true })) || fetch(req);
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
