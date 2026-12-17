const CACHE_NAME = 'marc-tracker-v37';
const URLS_TO_CACHE = ['./tracker.html', './index.html', './exercises.js', './backup.js', './semaforo.js', './analisis.js', './resumen.js', './objetivo.js', './sw.js'];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(URLS_TO_CACHE.map(u => new Request(u, { cache: 'reload' }))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Primero la red (sin la caché HTTP del navegador, para no servir una versión vieja);
// sin conexión, lo último guardado. Solo los ficheros de la propia app: las llamadas a
// otras webs (copia en GitHub, IA) pasan sin tocar.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then(resp => {
      if (resp && resp.status === 200) {
        const clone = resp.clone();
        caches.open(CACHE_NAME).then(c => c.put(req, clone));
      }
      return resp;
    }).catch(() => caches.match(req, { ignoreSearch: true }))
  );
});
