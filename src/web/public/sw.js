// Says so when the computer cannot be reached, instead of leaving the browser's error page. The apps under /apps/ look after themselves.
const CACHE = 'homeport 4';
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.add(new Request('/offline.html', { cache: 'reload' })))); });
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('homeport ') && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate' || /^\/(apps|api)\//.test(new URL(e.request.url).pathname)) return; // downloads go straight to the browser
  const away = async () => (await (await caches.open(CACHE)).match('/offline.html')) ?? Response.error();
  e.respondWith(fetch(e.request).then((page) => (page.status === 502 ? away() : page), away));
});
