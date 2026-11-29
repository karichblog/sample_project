// Service worker – giúp ứng dụng mở được khi mất mạng và cài như app (PWA).
// Tăng số phiên bản mỗi lần cập nhật giao diện để trình duyệt lấy bản mới.
const CACHE_NAME = 'smart-calendar-static-v5';
const BASE = self.registration.scope; // VD: https://ten-ban.github.io/SmartCalendar/
const ASSETS = [
  './', 'index.html', 'manifest.json',
  'css/style.css?v=5',
  'icons/icon-192.png', 'icons/icon-512.png',
  'vendor/fonts/be-vietnam-pro.css',
  'vendor/bootstrap/bootstrap.min.css',
  'vendor/bootstrap/bootstrap.bundle.min.js',
  'vendor/bootstrap-icons/bootstrap-icons.min.css',
  'vendor/bootstrap-icons/fonts/bootstrap-icons.woff2?dd67030699838ea613ee6dbda90effa6',
  'vendor/lunar/lunar.js',
  'vendor/xlsx/xlsx.full.min.js'
].map((p) => new URL(p, BASE).href);

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(ASSETS)).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('smart-calendar') && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  // Trang HTML: lấy bản mới nhất khi có mạng, mất mạng thì dùng bản đã lưu
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE_NAME).then((c) => c.put(req, copy)); } return res; })
        .catch(() => caches.match(req).then((r) => r || caches.match(new URL('index.html', BASE).href)))
    );
    return;
  }

  // CSS/JS/font: dùng bản đã lưu, đồng thời cập nhật ngầm
  e.respondWith(
    caches.match(req).then((cached) => {
      const net = fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE_NAME).then((c) => c.put(req, copy)); }
        return res;
      }).catch(() => cached);
      return cached || net;
    })
  );
});

// Bấm vào thông báo -> mở / chuyển tới ứng dụng
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((list) => list.length ? list[0].focus() : self.clients.openWindow(BASE)));
});
