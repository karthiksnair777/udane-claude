/* Keeps the app screens on the phone so they open without a network, and shows alerts. */
const V = 'udane-7', FILES = ['/style.css', '/common.js', '/ml.js', '/art.js', '/sheet.js', '/shop.js', '/order.js', '/ride.js', '/admin.js', '/shop/', '/order/', '/ride/', '/latin.woff2', '/latin-ext.woff2', '/malayalam.woff2', '/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith((async () => { const c = await caches.open(V), old = await c.match(e.request, { ignoreSearch: true }); const net = fetch(e.request).then(r => { if (r.ok && r.type === 'basic' && !r.redirected) c.put(e.request, r.clone()); return r; }); if (!old) return net; net.catch(() => { }); return Promise.race([net.catch(() => old), new Promise(r => setTimeout(() => r(old), 2500))]); })());
});
self.addEventListener('push', e => { let d = {}; try { d = e.data.json(); } catch { } e.waitUntil(self.registration.showNotification(d.title || 'Udane', { body: d.body || '', icon: '/icon-192.png', badge: '/icon-192.png', vibrate: [300, 120, 300, 120, 300], requireInteraction: true, tag: d.title, renotify: true, data: d.url || '/' })); });
self.addEventListener('notificationclick', e => { e.notification.close(); const u = e.notification.data; e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => { const c = cs.find(c => new URL(c.url).pathname.startsWith(u)); return c ? c.focus() : clients.openWindow(u); })); });
