// Incrementar a versão força a limpeza dos caches antigos no próximo acesso.
const VERSION = 'v6'
const STATIC_CACHE = `mercadia-static-${VERSION}`
const API_CACHE = 'mercadia-api'
const ASSETS = [
  '/',
  '/index.html',
  '/decks.html',
  '/login.html',
  '/style.css',
  '/app.js',
  '/ui.js',
  '/charts.js',
  '/inventory.js',
  '/decks.js',
  '/login.js',
  '/scryfallParser.js',
  '/utils.js',
  '/site.webmanifest'
]

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(STATIC_CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== STATIC_CACHE && k !== API_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  )
})

// Rede primeiro, cache só como reserva offline: um deploy novo aparece na hora.
const networkFirst = (request, cacheName) =>
  fetch(request)
    .then((res) => {
      if (res.ok) {
        const copy = res.clone()
        caches.open(cacheName).then((c) => c.put(request, copy)).catch(() => { })
      }
      return res
    })
    .catch(() => caches.match(request).then((r) => r || Promise.reject(new Error('offline'))))

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  // A Cache API só aceita GET; o resto (login, sync, overrides) vai direto pra rede.
  // Recursos de outros domínios (CDN, imagens do Scryfall) ficam com o navegador.
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return

  e.respondWith(networkFirst(e.request, url.pathname.startsWith('/api/') ? API_CACHE : STATIC_CACHE))
})
