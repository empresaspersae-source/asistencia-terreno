// service-worker.js — Permite abrir la aplicación sin Internet.
// IMPORTANTE: al publicar una nueva versión, cambia CACHE_VERSION.
const CACHE_VERSION = 'asistencia-v3.5.0';

const ARCHIVOS = [
  './',
  './index.html',
  './css/styles.css',
  './js/app.js',
  './js/config.js',
  './js/empresas.js',
  './js/db.js',
  './js/utils.js',
  './js/attendance.js',
  './js/sync.js',
  './js/trabajadores.js',
  './js/contratistas.js',
  './js/usuarios.js',
  './js/search.js',
  './js/scanner.js',
  './js/auth.js',
  './js/documentos.js',
  './js/salud-telefono.js',
  './js/rapidas.js',
  './js/instalar.js',
  './js/bus.js',
  './js/modo-bus.js',
  './js/escaner-continuo.js',
  './js/vendor/qrcode.js',
  './js/vendor/jsQR.min.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(ARCHIVOS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Estrategia: primero caché (abre al instante y sin señal); si hay red, actualiza la caché en segundo plano.
// Las peticiones a otros dominios (futura API de sincronización) NO se interceptan.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Nunca guardar en caché la API ni el inicio de sesión: siempre deben ir al servidor
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.auth/')) return;

  if (req.mode === 'navigate') {
    // Solo la app del teléfono (raíz o index.html) se sirve desde caché. Otras páginas (panel.html)
    // van directo a la red: si no, abrirían la app y además pisarían la copia guardada de la app.
    const base = new URL('./', self.location).pathname;
    if (url.pathname !== base && url.pathname !== base + 'index.html') return;
    event.respondWith(
      caches.match('./index.html').then((cached) => {
        const red = fetch(req).then((resp) => {
          if (resp.ok) caches.open(CACHE_VERSION).then((c) => c.put('./index.html', resp.clone()));
          return resp;
        }).catch(() => cached);
        return cached || red;
      })
    );
    return;
  }

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const red = fetch(req).then((resp) => {
        if (resp.ok) caches.open(CACHE_VERSION).then((c) => c.put(req, resp.clone()));
        return resp;
      }).catch(() => cached);
      return cached || red;
    })
  );
});
