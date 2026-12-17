/* ساعاتي — service worker
   بيحفظ ملفات التطبيق نفسه عشان يفتح من غير نت.
   البيانات بتيجي من جوجل على الشبكة، وآخر نسخة منها محفوظة في المتصفح. */
var CACHE = 'saati-v20';

var SHELL = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-192.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === CACHE ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);
  /* بيانات جوجل وطلبات JSONP بتمشي على الشبكة ومش بتتحفظ هنا */
  if (url.origin !== self.location.origin) return;

  /* فتح الصفحة: بنعرض النسخة المحفوظة على طول (فتح فوري من غير انتظار الشبكة)،
     وبنحدّثها في الخلفية عشان المرة الجاية. رقم CACHE بيتغير مع كل نشر، فالنسخة
     القديمة بتتبدل أول ما الـ service worker الجديد يشتغل. */
  if (req.mode === 'navigate') {
    e.respondWith(
      caches.open(CACHE).then(function (c) {
        return c.match('./index.html').then(function (hit) {
          var net = fetch(req).then(function (r) {
            if (r && r.ok) c.put('./index.html', r.clone());
            return r;
          }).catch(function () { return hit; });
          return hit || net;
        });
      })
    );
    return;
  }

  e.respondWith(
    caches.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (r) {
        if (r && r.ok) {
          var cp = r.clone();
          caches.open(CACHE).then(function (c) { c.put(req, cp); });
        }
        return r;
      });
    })
  );
});
