const CACHE = 'calendar-ops-shell-v13'
const BASE = new URL('.', self.location).pathname
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE)
  const response = await fetch(BASE, { cache: 'reload' })
  if (!response.ok) throw new Error('App shell unavailable')
  const html = await response.clone().text()
  const assets = [...html.matchAll(/(?:src|href)="([^"]+\/assets\/[^"]+)"/g)].map(match => new URL(match[1], self.location.origin + BASE).pathname)
  await cache.put(BASE, response)
  await cache.addAll([...new Set(assets.concat(['manifest.webmanifest', 'icon.svg', 'favicon.svg'].map(path => new URL(path, self.location.origin + BASE).pathname)))])
  await self.skipWaiting()
})()))
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('calendar-ops-shell-') && key !== CACHE) await caches.delete(key)
  await self.clients.claim()
})()))
self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith(BASE + 'api/')) return
  if (request.mode === 'navigate' && [BASE, BASE + 'calendar', BASE + 'schedule'].includes(url.pathname)) {
    event.respondWith(fetch(request).catch(() => caches.match(BASE)))
    return
  }
  if (url.pathname.startsWith(BASE + 'assets/') || ['icon.svg', 'favicon.svg', 'manifest.webmanifest'].some(path => url.pathname === BASE + path)) {
    event.respondWith((async () => {
      const cached = await caches.match(request)
      if (cached) return cached
      const response = await fetch(request)
      if (response.ok) {
        const cache = await caches.open(CACHE)
        await cache.put(request, response.clone())
      }
      return response
    })())
  }
})
