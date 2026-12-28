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

// Shows what this computer says while Homeport is closed. Safari can show the same message by itself, without this.
self.addEventListener('push', (e) => {
  let told = {};
  try { told = e.data.json().notification; } catch { /* still says that there is something */ }
  e.waitUntil(self.registration.showNotification(told.title ?? 'Homeport', { body: told.body, tag: told.tag, icon: '/icon-192.png', data: { to: told.navigate } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const to = new URL(e.notification.data?.to ?? '/', self.location.origin);
  if (to.origin !== self.location.origin) return;
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window' })).find((c) => new URL(c.url).pathname === '/');
    if (open) try { await open.focus(); if (to.pathname !== '/' || to.hash) await open.navigate(to.href); return; } catch { /* another window, then */ }
    await self.clients.openWindow(to.href);
  })());
});
