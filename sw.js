// Service worker da Agenda (revisão 1.33): avisos em push e sempre a versão mais nova.
// A página (index.html) vem SEMPRE da internet, sem cache do navegador nem do GitHub Pages.
// Só se estiver sem internet usa a última cópia guardada.
const CACHE = 'agenda-pagina-v1.33';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || r.mode !== 'navigate') return; // resto segue normal
  e.respondWith((async () => {
    try {
      const resp = await fetch(r.url, { cache: 'no-store', credentials: 'same-origin' });
      if (resp.ok) { const c = await caches.open(CACHE); c.put(r.url.split('#')[0], resp.clone()).catch(() => {}); }
      return resp;
    } catch (err) {
      const c = await caches.open(CACHE);
      return (await c.match(r.url.split('#')[0])) || (await c.match(new URL('./', self.registration.scope).href)) || Response.error();
    }
  })());
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Agenda', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Agenda', {
    body: d.body || '',
    icon: 'icones/icone-192.png',
    badge: 'icones/icone-96.png',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    data: { url: d.url || './' }
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const abas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of abas) { if (c.url.startsWith(self.registration.scope)) { await c.focus(); return; } }
    await self.clients.openWindow(url);
  })());
});
