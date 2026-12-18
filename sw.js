/**
 * sw.js
 * 오프라인 실행을 위한 Service Worker (Network-first 전략)
 * iOS Safari / Android Chrome / Samsung Internet 공통
 */

const CACHE_NAME = 'mygolf-pwa-cache-v6';

const APP_SHELL_FILES = [
  './',
  './index.html',
  './style.css',
  './manifest.json',
  './codes.js',
  './db.js',
  './game_logic.js',
  './drive.js',
  './app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(APP_SHELL_FILES);
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  if (
    url.origin.includes('googleapis.com') ||
    url.origin.includes('accounts.google.com')
  ) {
    return;
  }

  if (event.request.method !== 'GET') return;

  // 온라인일 때는 최신 파일을 먼저 받아 캐시를 갱신하고, 오프라인일 때만 캐시 사용
  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const responseClone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseClone);
          });
        }
        return networkResponse;
      })
      .catch(() => caches.match(event.request))
  );
});