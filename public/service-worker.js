/**
 * SAMX-VM Enterprise Service Worker
 * Version: 1.8.5
 * Cache Version: samx-vm-v1.8.5
 * Strategy: Network-First for HTML/Control files, Cache-First + SWR for hashed/static assets, instant SKIP_WAITING
 */

const CACHE_NAME = 'samx-vm-v1.8.5';

const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './apple-touch-icon.png',
  './favicon.ico',
  './assets/alshiak_logo.png',
  './assets/alshiak_logo_2x.png'
];

// Explicit message listener to activate waiting updates immediately on request
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Install Event: Precaching core shell assets and activating immediately
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(CORE_ASSETS).catch((err) => {
        console.warn('ServiceWorker: Some assets failed to precache during install', err);
      });
    })
  );
});

// Activate Event: Purge old cache versions and claim all clients immediately
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name.startsWith('samx-vm-') && name !== CACHE_NAME)
          .map((name) => {
            console.log('ServiceWorker: Removing old cache:', name);
            return caches.delete(name);
          })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch Event: Network-Only for /api/, Network-First for HTML/control files, Cache-First for static assets
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Skip non-GET requests
  if (event.request.method !== 'GET') {
    return;
  }

  // Never intercept service-worker.js so update checks always hit Cloudflare directly
  if (url.origin === location.origin && url.pathname.endsWith('/service-worker.js')) {
    return;
  }

  // API calls: Network-only with error fallback
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(event.request).catch(() => {
        return new Response(JSON.stringify({ error: 'offline', offline: true }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' }
        });
      })
    );
    return;
  }

  // Navigation requests & control files (index.html, /, manifest.json): Network-First with cache fallback
  const isControlNavigation =
    event.request.mode === 'navigate' ||
    (url.origin === location.origin && (
      url.pathname === '/' ||
      url.pathname.endsWith('/index.html') ||
      url.pathname.endsWith('/manifest.json')
    ));

  if (isControlNavigation) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, responseToCache);
            });
          }
          return networkResponse;
        })
        .catch(() => {
          return caches.match(event.request).then((cached) => {
            if (cached) return cached;
            if (event.request.mode === 'navigate') {
              return caches.match('./index.html').then((idx) => idx || caches.match('/'));
            }
            return new Response('Offline', { status: 503, statusText: 'Offline' });
          });
        })
    );
    return;
  }

  // Static & Hashed Assets: Stale-While-Revalidate / Cache-First with network fallback
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        // Fetch update in background for revalidation
        fetch(event.request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, networkResponse.clone()));
          }
        }).catch(() => {/* Offline */});

        return cachedResponse;
      }

      return fetch(event.request).then((networkResponse) => {
        // Cache successful local & trusted CDN asset responses (including Tailwind CDN for offline resilience)
        const isTrustedOrigin =
          url.origin === location.origin ||
          url.hostname.includes('cdn.tailwindcss.com') ||
          url.hostname.includes('unpkg.com') ||
          url.hostname.includes('googleapis.com') ||
          url.hostname.includes('gstatic.com');
        if (networkResponse && isTrustedOrigin && (networkResponse.status === 200 || networkResponse.type === 'opaque')) {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return networkResponse;
      }).catch(() => {
        if (event.request.mode === 'navigate') {
          return caches.match('./index.html') || caches.match('/');
        }
      });
    })
  );
});
