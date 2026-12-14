const CACHE_NAME = 'quickbeam-cache-v3';
const ASSETS = [
  '/',
  '/index.html',
  '/share.html',
  '/send.html',
  '/magic.html',
  '/images/icon-192.png',
  '/images/icon-512.png',
  '/js/registry-client.js',
  '/js/share.js',
  '/js/qb.js',
  '/js/firestore-rest.js',
  '/js/firebase-config.js',
  '/js/roku-probe.js',
  '/js/send-contacts.js',
  '/js/contact-trust.js'
];

// Install Service Worker and cache resources
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS);
    })
  );
});

// Activate Service Worker and clean up old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
});

// Fetch policy: Network first, cache fallback
self.addEventListener('fetch', (event) => {
  // Only intercept HTTP/S GET requests (avoid chrome-extension:// or post endpoints)
  if (event.request.method !== 'GET' || !event.request.url.startsWith(self.location.origin)) {
    return;
  }
  
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        // Cache successful network responses
        if (response.status === 200) {
          const responseClone = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseClone);
          });
        }
        return response;
      })
      .catch(() => {
        return caches.match(event.request);
      })
  );
});
