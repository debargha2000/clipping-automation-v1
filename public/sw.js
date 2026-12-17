const SHELL_CACHE = 'clipsmith-shell-v1';

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE).then(cache => cache.addAll(['/', '/manifest.webmanifest', '/favicon.svg']).catch(() => {}))
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/') || url.pathname === '/metrics' || url.pathname === '/mcp') {
    return;
  }
  event.respondWith(
    fetch(request)
      .then(res => {
        if (res.ok && url.origin === self.location.origin) {
          const copy = res.clone();
          void caches.open(SHELL_CACHE).then(cache => cache.put(request, copy).catch(() => {}));
        }
        return res;
      })
      .catch(() => caches.match(request))
  );
});

self.addEventListener('push', event => {
  let payload = { title: 'ClipSmith', body: 'Job update available.' };
  try {
    if (event.data) payload = event.data.json();
  } catch {}
  event.waitUntil(
    self.registration.showNotification(payload.title || 'ClipSmith', {
      body: payload.body || '',
      icon: '/favicon.svg',
      badge: '/favicon.svg',
    })
  );
});
