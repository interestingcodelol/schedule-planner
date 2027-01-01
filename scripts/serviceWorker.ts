/**
 * The small worker that opens the planner without a signal.
 *
 * It keeps the app's own files, never anybody's plan (that stays in the
 * browser's storage, where the app itself reads it). Opening the planner asks
 * the network first, so a new version always wins when there is one, and falls
 * back to the kept copy when the network is gone or slow.
 */
export function serviceWorkerSource(build: string, files: string[]): string {
  return `const CACHE = 'planner-${build}'
const FILES = ${JSON.stringify(files)}
const BASE = new URL('./', self.location).pathname
const WAIT = 3000
// A file is the same for whoever asks, also when the host says it may differ
// by the asking page (Vary: Origin): then a kept one would never be found.
const ANY = { ignoreVary: true }

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', ...FILES])).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  // The build before this one stays, for a tab that is still open on it.
  event.waitUntil(
    caches.keys()
      .then((names) => names.filter((n) => n.startsWith('planner-') && n !== CACHE).slice(0, -1))
      .then((old) => Promise.all(old.map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  )
})

async function open(request) {
  const kept = await caches.match('./', { cacheName: CACHE, ...ANY })
  const fresh = fetch(request)
  if (!kept) return fresh
  const late = new Promise((done) => setTimeout(() => done(kept), WAIT))
  return Promise.race([fresh.then((r) => (r.ok ? r : kept), () => kept), late])
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (request.mode === 'navigate') {
    if (url.pathname === BASE || url.pathname === BASE + 'index.html') event.respondWith(open(request))
    return
  }
  // Built files have their content in their name, so a kept one is never old.
  if (url.pathname.startsWith(BASE + 'assets/')) {
    event.respondWith(caches.match(request, ANY).then((hit) => hit || fetch(request)))
  }
})
`
}
