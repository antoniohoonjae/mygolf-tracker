/**
 * sw.js (v1.3.2.10.261230)
 * 오프라인 실행을 위한 Service Worker (Network-first 전략)
 * iOS Safari / Android Chrome / Samsung Internet 공통
 * - activate 단계에서 접두사(mygolf-pwa-cache-) 일치 캐시만 삭제하도록 개선
 */

const CACHE_PREFIX = 'mygolf-pwa-cache-';
const CACHE_NAME = `${CACHE_PREFIX}v1.3.2.10.261230`;

// 오프라인 실행을 위해 install 시 선캐시할 앱 셸 리소스 목록
const APP_SHELL_FILES = [
  './',
  './index.html',
  './style.css',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png',
  './codes.js',
  './db.js',
  './game_logic.js',
  './drive.js',
  './app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        APP_SHELL_FILES.map((file) =>
          cache.add(new Request(file, { cache: 'reload' })).catch((err) => console.warn('[SW] 캐시 추가 실패:', file, err))
        )
      )
    )
  );
  self.skipWaiting();
});

// 동일 접두사(mygolf-pwa-cache-)의 구버전 캐시만 정리
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

// GET 요청 Network-first(no-cache) 후 성공 시 캐시 갱신, 실패 시 캐시/index.html 폴백
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  if (
    url.origin.includes('googleapis.com') ||
    url.origin.includes('accounts.google.com')
  ) {
    return;
  }

  if (event.request.method !== 'GET') return;

  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
          const responseClone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseClone);
          });
        }
        return networkResponse;
      })
      .catch(() =>
        caches.match(event.request).then((cached) => {
          if (cached) return cached;
          if (event.request.mode === 'navigate') return caches.match('./index.html');
          return Response.error();
        })
      )
  );
});
