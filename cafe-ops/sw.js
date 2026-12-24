/* 커피사피엔스 가산 한라원앤원 관리수첩 (cafe-ops) — 설치형 앱 요건 + Web Push 수신 서비스 워커 (캐시하지 않음, 항상 최신) */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (event) {
  event.waitUntil((async function () {
    var keys = await caches.keys();
    await Promise.all(keys.filter(function (k) { return k.indexOf('cafe-ops') === 0; }).map(function (k) { return caches.delete(k); }));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request, { cache: 'no-store' }).catch(function () { return caches.match(event.request); }));
});

/* ---------- Web Push (새 항목 알림) ---------- */
self.addEventListener('push', function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) {
    data = { body: event.data ? event.data.text() : '' };
  }
  if (!data || typeof data !== 'object') data = {};
  var scopeUrl = self.registration.scope;
  var target = scopeUrl;
  try { if (data.url) target = new URL(data.url, scopeUrl).href; } catch (e) {}
  var title = data.title || '커피사피엔스 관리수첩';
  var opts = {
    body: data.body || '',
    icon: data.icon || (scopeUrl + 'icon-192.png'),
    badge: data.badge || (scopeUrl + 'icon-192.png'),
    data: { url: target }
  };
  if (data.tag) { opts.tag = String(data.tag); opts.renotify = true; }
  if (data.tab) opts.data.tab = String(data.tab);
  event.waitUntil(self.registration.showNotification(title, opts));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var scopeUrl = self.registration.scope;
  var target = (event.notification.data && event.notification.data.url) || scopeUrl;
  event.waitUntil((async function () {
    var winList = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (var i = 0; i < winList.length; i++) {
      var c = winList[i];
      if (c.url && c.url.indexOf(scopeUrl) === 0) {
        try { if (c.url !== target && 'navigate' in c) { await c.navigate(target); } } catch (e) {}
        try { return await c.focus(); } catch (e) {}
      }
    }
    if (clients.openWindow) return clients.openWindow(target);
  })());
});
