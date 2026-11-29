/* Marginalia web apps (viewer at …/, editor at …/app/): network first, falling
   back to the cache, so the installed app always gets updates when online and
   still opens offline. Each app has its own cache (they share an origin). */
const CACHE = new URL(self.registration.scope).pathname.endsWith('/app/') ? 'marginalia-app-v1' : 'marginalia-viewer-v1'

self.addEventListener('install', (e) => {
  // The app shell, so the first offline launch works.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', './manifest.webmanifest']).catch(() => {})).then(() => self.skipWaiting()))
})

// The page sends everything it loaded before this worker took over.
self.addEventListener('message', (e) => {
  if (e.data?.type !== 'cache' || !Array.isArray(e.data.urls)) return
  const urls = e.data.urls.filter((u) => {
    try {
      return new URL(u).origin === self.location.origin
    } catch {
      return false
    }
  })
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(urls.map((u) => c.add(u).catch(() => {})))))
})
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      try {
        const res = await fetch(req)
        if (res.ok) cache.put(req, res.clone())
        return res
      } catch (err) {
        const hit = (await cache.match(req)) || (req.mode === 'navigate' && (await cache.match('./')))
        if (hit) return hit
        throw err
      }
    }),
  )
})
