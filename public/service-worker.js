/* ============================================================================
 * 3S NURSING REFERENCE — service-worker.js
 * ----------------------------------------------------------------------------
 * Service Worker offline-first untuk App Shell PWA.
 * Menjaga IndexedDB tetap utuh saat pembaruan versi cache.
 * ========================================================================== */

'use strict';

var CACHE_VERSION = '3s-nursing-shell-v1';

var APP_SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/assets/css/style.css',
  '/assets/css/components.css',
  '/assets/css/responsive.css',
  '/assets/icons/icon.svg',
  '/assets/icons/icon-192.png',
  '/assets/icons/icon-512.png',
  '/assets/icons/icon-maskable-512.png',
  '/assets/icons/apple-touch-icon.png',
  '/js/utils.js',
  '/js/notifications.js',
  '/js/schema.js',
  '/js/database.js',
  '/js/import-json.js',
  '/js/export-json.js',
  '/js/search.js',
  '/js/record-view.js',
  '/js/sdki.js',
  '/js/slki.js',
  '/js/siki.js',
  '/js/dashboard.js',
  '/js/settings.js',
  '/js/navigation.js',
  '/js/app.js'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(function (cache) {
      return cache.addAll(APP_SHELL_ASSETS);
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.map(function (key) {
          if (key !== CACHE_VERSION) {
            return caches.delete(key);
          }
          return null;
        })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') {
    return;
  }

  var url = new URL(req.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match('/index.html').then(function (cachedHtml) {
        return fetch(req).then(function (networkRes) {
          if (networkRes && networkRes.ok) {
            var copy = networkRes.clone();
            caches.open(CACHE_VERSION).then(function (cache) {
              cache.put('/index.html', copy);
            });
          }
          return networkRes;
        }).catch(function () {
          return cachedHtml || Response.error();
        });
      })
    );
    return;
  }

  event.respondWith(
    caches.match(req).then(function (cached) {
      if (cached) {
        return cached;
      }
      return fetch(req).then(function (networkRes) {
        if (networkRes && networkRes.ok && networkRes.type === 'basic') {
          var copy = networkRes.clone();
          caches.open(CACHE_VERSION).then(function (cache) {
            cache.put(req, copy);
          });
        }
        return networkRes;
      });
    })
  );
});
