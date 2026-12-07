/* Marginalia web apps (viewer at …/, editor at …/app/).
 *
 * - On install, the whole app is downloaded and cached (the list of files is
 *   written into this file at build time), so every feature works offline,
 *   even ones not used yet.
 * - Requests go to the network first and fall back to the cache, so an
 *   installed app always gets updates when online and still opens offline.
 * - Python packages (numpy, sympy…) and the other languages' runtimes (R, Ruby,
 *   PHP, C/C++) come from versioned CDN paths: cached the first time they're
 *   used, then served from the cache.
 * - The handwriting engine (ort/, up to 45 MB) is only downloaded once handwriting
 *   is set up, then kept in a cache of its own until the engine's version changes
 *   (not re-downloaded with every app update).
 * - Each build has its own cache; old ones are deleted once the new one is ready.
 */
const BUILD = 'dev' // replaced at build time
const PRECACHE = [] // replaced at build time: every file of this app, relative to the scope
const ORT_VERSION = 'dev' // replaced at build time

const APP = new URL(self.registration.scope).pathname.endsWith('/app/') ? 'marginalia-app' : 'marginalia-viewer'
const CACHE = `${APP}-${BUILD}`
const PACKAGES = 'marginalia-pyodide-packages'
const ORT_CACHE = `marginalia-ort-${ORT_VERSION}`
const PACKAGE_HOST = 'https://cdn.jsdelivr.net/pyodide/'
/* Language runtimes (R, Ruby, PHP, C/C++) from the npm CDN, always at a fixed version (name@1.2.3). */
const RUNTIME = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(@[^/]+\/)?[^/@]+@[0-9][^/]*\//

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then(async (c) => {
        // One by one, so a single failure doesn't stop the rest (retried later as files are used).
        for (const path of ['./', './manifest.webmanifest', ...PRECACHE]) await c.add(new Request(path, { cache: 'reload' })).catch(() => {})
      })
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => (k.startsWith(`${APP}-`) && k !== CACHE) || (k.startsWith('marginalia-ort-') && k !== ORT_CACHE)).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  )
})

// The page sends everything it loaded before this worker took over (dev builds have no precache list).
self.addEventListener('message', (e) => {
  if (e.data?.type !== 'cache' || !Array.isArray(e.data.urls)) return
  const urls = e.data.urls.filter((u) => {
    try {
      return new URL(u).origin === self.location.origin
    } catch {
      return false
    }
  })
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(urls.map((u) => c.match(u).then((hit) => hit || c.add(u)).catch(() => {})))))
})

/*
 * Cross-origin isolation (lets handwriting recognition use several CPU threads).
 * GitHub Pages can't send these headers, so the worker adds them to the app's
 * own responses; from the second launch the page is isolated.
 */
function isolate(res) {
  if (!res || res.type === 'opaque' || res.status === 0) return res
  const h = new Headers(res.headers)
  h.set('Cross-Origin-Opener-Policy', 'same-origin')
  h.set('Cross-Origin-Embedder-Policy', 'credentialless')
  h.set('Cross-Origin-Resource-Policy', 'same-origin')
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h })
}

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  // Python packages: versioned and never change, so cache first.
  if (req.url.startsWith(PACKAGE_HOST) || RUNTIME.test(req.url)) {
    e.respondWith(
      caches.open(PACKAGES).then(async (cache) => {
        const hit = await cache.match(req)
        if (hit) return hit
        const res = await fetch(req)
        if (res.ok) cache.put(req, res.clone())
        return res
      }),
    )
    return
  }
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  // Handwriting engine: versioned, so cache first (kept across app updates).
  if (url.pathname.includes('/ort/') && ORT_VERSION !== 'dev') {
    e.respondWith(
      caches.open(ORT_CACHE).then(async (cache) => {
        const hit = await cache.match(req, { ignoreSearch: true })
        if (hit) return isolate(hit)
        const res = await fetch(req)
        if (res.ok) cache.put(req, res.clone())
        return isolate(res)
      }),
    )
    return
  }
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      try {
        const res = await fetch(req)
        if (res.ok) cache.put(req, res.clone())
        return isolate(res)
      } catch (err) {
        const hit = (await cache.match(req, { ignoreSearch: req.mode === 'navigate' })) || (req.mode === 'navigate' && (await cache.match('./')))
        if (hit) return isolate(hit)
        throw err
      }
    }),
  )
})
