// Auth-aware incident-media cache. Imported before Workbox registers its routes, so this
// listener owns /api/media/* and stops Workbox from installing a second, auth-blind route.
// Only editor and EL sessions may keep originals, thumbnails and Tafel pages offline. A viewer’s
// incident window can close or shorten between reads; the server authorizes each one.
// Reference caches belong to real account clients only. A link or unknown client must ask the
// server, past BOTH Workbox and the browser's HTTP cache: a cached station register/plan must
// never bypass the link's incident scope. Account reference reads keep Workbox's offline cache.
// A worker's memory disappears on idle termination, without controllerchange. Unknown clients
// re-announce their CURRENT context on request; Workbox's async plugins await that handshake.
const KP_MEDIA_CACHE = 'incident-media'
// The Tafel photo pages' renditions (`/api/media/<id>/page`, docs/board-templates.md › Foto-Seiten)
// in a small cache of their own: the 200 thumbnails of a fat Einsatz must not push out a page the
// device has to hold offline (lib/useTafelPhotoCache checks it with `match`). Owner-scoped and
// purged exactly like `incident-media`.
const KP_TAFEL_PAGE_CACHE = 'tafel-pages'
const KP_TAFEL_PAGE_MAX_ENTRIES = 40
const KP_MEDIA_OWNER_CACHE = 'kp-media-cache-owner'
// Station reference data (symbols + geojson), cached by Workbox (vite.config · reference-data).
// Not owner-scoped, so an EXPLICIT denial has to purge it here too — otherwise a revoked device
// keeps reading the station's reference datasets. A mere loss of connectivity never reaches this
// worker with «logged-out», so offline reads of reference data are untouched.
const KP_REFERENCE_CACHE = 'reference-data'
// …and the whole station layers the Karte draws (vite.config · station-geodata).
const KP_STATION_GEODATA_CACHE = 'station-geodata'
// …and the pinned plan revisions, cached separately because they are PDFs of tens of megabytes
// (vite.config · reference-plans). Same rule: a revoked device keeps nothing of the station.
const KP_REFERENCE_PLAN_CACHE = 'reference-plans'
// …and the same sheets as tiles, with their manifests (sw-tile-store.js), plus the Cache Storage
// copies of releases before 08.11.2026 that are not moved over yet.
const KP_PLAN_TILE_CACHES = ['plan-tiles', 'plan-tile-manifests']
// …and the checklist images: Anleitung step pictures + playbook diagrams (vite.config · checklist-assets).
const KP_CHECKLIST_ASSET_CACHE = 'checklist-assets'
const KP_MEDIA_OWNER_URL = new URL('/__kp/media-cache-owner', self.location.origin).toString()
const KP_MEDIA_MAX_ENTRIES = 200
const KP_MEDIA_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const kpMediaClients = new Map()
const kpMediaAuthRequests = new Map()

function kpFinishMediaAuth(clientId) {
  kpMediaAuthRequests.get(clientId)?.finish(kpMediaClients.get(clientId) ?? null)
}

async function kpClientAuth(event) {
  const known = kpMediaClients.get(event.clientId)
  if (known || !event.clientId || !self.clients?.get) return known ?? null
  const pending = kpMediaAuthRequests.get(event.clientId)
  if (pending) return pending.promise

  // Deduplicate concurrent plan/tile reads after an idle restart. No cached permission is
  // inferred from a cookie, URL or an old owner: the live page must report its latest state.
  let finish
  const promise = new Promise((resolve) => {
    let settled = false
    const timeout = setTimeout(() => finish(null), 1000)
    finish = (auth) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      kpMediaAuthRequests.delete(event.clientId)
      resolve(auth)
    }
  })
  kpMediaAuthRequests.set(event.clientId, { promise, finish })
  void self.clients.get(event.clientId).then((client) => {
    if (client) client.postMessage({ type: 'kp-media-auth-request' })
    else finish(null)
  }).catch(() => finish(null))
  return promise
}

// Called by the generated Workbox plugins before reading/storing a reference response or
// choosing network cache mode. Async here preserves CacheFirst/NetworkFirst/SWR unchanged.
self.kpReferenceCacheAllowed = async (event, request) => {
  if (request.headers.get('X-Incident-Link') === 'use') return false
  return (await kpClientAuth(event))?.kind === 'user'
}

async function kpReadMediaOwner() {
  const cache = await caches.open(KP_MEDIA_OWNER_CACHE)
  const response = await cache.match(KP_MEDIA_OWNER_URL)
  return response ? response.text() : null
}

async function kpSetMediaOwner(userId) {
  const previous = await kpReadMediaOwner()
  if (previous !== userId) {
    // This also retires auth-blind entries left by releases before ownership existed.
    await Promise.all([caches.delete(KP_MEDIA_CACHE), caches.delete(KP_TAFEL_PAGE_CACHE)])
    const cache = await caches.open(KP_MEDIA_OWNER_CACHE)
    await cache.put(KP_MEDIA_OWNER_URL, new Response(userId))
  }
}

async function kpClearOnDenial() {
  await Promise.all([
    caches.delete(KP_MEDIA_CACHE),
    caches.delete(KP_TAFEL_PAGE_CACHE),
    caches.delete(KP_MEDIA_OWNER_CACHE),
    caches.delete(KP_REFERENCE_CACHE),
    caches.delete(KP_STATION_GEODATA_CACHE),
    caches.delete(KP_REFERENCE_PLAN_CACHE),
    ...KP_PLAN_TILE_CACHES.map((name) => caches.delete(name)),
    self.kpClearTiles?.(['plan', 'manifest']),
    caches.delete(KP_CHECKLIST_ASSET_CACHE),
  ])
}

self.addEventListener('message', (event) => {
  if (!event.data || event.data.type !== 'kp-media-auth' || !event.source?.id) return
  const clientId = event.source.id
  if (event.data.kind === 'user' && typeof event.data.userId === 'string' && event.data.userId) {
    const { userId, role } = event.data
    const cacheMedia = role === 'editor' || role === 'el'
    kpMediaClients.set(clientId, { kind: 'user', userId, cacheMedia })
    // Changing to viewer retires copies kept by older builds or by the previous role.
    const owner = cacheMedia ? userId : 'restricted/' + userId
    event.waitUntil(kpSetMediaOwner(owner).finally(() => kpFinishMediaAuth(clientId)))
  } else if (event.data.kind === 'link') {
    // A link may fetch media/reference data the backend authorizes, never the account's cache.
    kpMediaClients.set(clientId, { kind: 'link' })
    kpFinishMediaAuth(clientId)
  } else if (event.data.kind === 'logged-out') {
    // Sign-out AND explicit server denial arrive here (lib/auth · denySession). Both are about
    // the whole browser, not one tab: every client shares the one cookie the server just
    // refused, so every grant is dropped, not only the sender's. Other tabs must affirm their
    // latest context before any cache read; auth's cross-tab denial updates that context too.
    // The media, owner AND station reference caches are all purged — see kpClearOnDenial.
    kpMediaClients.clear()
    for (const pending of kpMediaAuthRequests.values()) pending.finish(null)
    event.waitUntil(kpClearOnDenial())
  }
})

async function kpStoreMedia(cache, request, response, maxEntries) {
  const copy = response.clone()
  const headers = new Headers(copy.headers)
  headers.set('x-kp-cached-at', String(Date.now()))
  await cache.put(request, new Response(copy.body, {
    status: copy.status,
    statusText: copy.statusText,
    headers,
  }))
  const keys = await cache.keys()
  await Promise.all(keys.slice(0, Math.max(0, keys.length - maxEntries)).map((key) => cache.delete(key)))
}

// A rendition – the media thumbnail, the Tafel page (api/media · ensure_thumbnail,
// ensure_page_rendition) and the Objektbesuch thumbnail (api/object_visits · attachment_response) –
// answers 503 while its render waits behind others. `kpFetchRendition` asks again after each of
// these pauses – never more often, never for another status – so the picture fills in instead of
// staying empty until the next view asks. `init` is passed to every try.
const KP_RENDITION_RETRY_MS = [1000, 2000, 4000]

async function kpFetchRendition(request, init) {
  let response = await fetch(request, init)
  for (const pause of KP_RENDITION_RETRY_MS) {
    if (response.status !== 503) break
    await new Promise((resolve) => setTimeout(resolve, pause))
    response = await fetch(request, init)
  }
  return response
}

// An original is asked once; a thumbnail or a Tafel page is a rendition (above).
async function kpFetchMedia(request) {
  const { pathname } = new URL(request.url)
  const rendition = pathname.endsWith('/thumb') || pathname.endsWith('/page')
  return rendition ? kpFetchRendition(request, { cache: 'no-store' }) : fetch(request, { cache: 'no-store' })
}

async function kpNetworkMedia(request, cache, maxEntries) {
  const response = await kpFetchMedia(request)
  if (cache && response.status === 200) {
    // A full device can still display the online response.
    await kpStoreMedia(cache, request, response, maxEntries).catch(() => {})
  }
  return response
}

async function kpHandleMedia(event) {
  const auth = await kpClientAuth(event)
  if (!auth?.cacheMedia || event.request.headers.get('X-Incident-Link') === 'use') return kpNetworkMedia(event.request, null)

  const owner = await kpReadMediaOwner().catch(() => null)
  if (owner !== auth.userId) return kpNetworkMedia(event.request, null)

  // Range responses are request-specific and must not be confused with the complete object.
  if (event.request.headers.has('range')) return kpNetworkMedia(event.request, null)

  const page = new URL(event.request.url).pathname.endsWith('/page')
  const cache = await caches.open(page ? KP_TAFEL_PAGE_CACHE : KP_MEDIA_CACHE).catch(() => null)
  const maxEntries = page ? KP_TAFEL_PAGE_MAX_ENTRIES : KP_MEDIA_MAX_ENTRIES
  const cached = await cache?.match(event.request).catch(() => null)
  if (cached) {
    const storedAt = Number(cached.headers.get('x-kp-cached-at'))
    if (Number.isFinite(storedAt) && Date.now() - storedAt <= KP_MEDIA_MAX_AGE_MS) return cached
  }

  try {
    return await kpNetworkMedia(event.request, cache, maxEntries)
  } catch (error) {
    // Preserve the old offline promise even after max-age; refresh it when signal returns.
    if (cached) return cached
    throw error
  }
}

// An Objektbesuch thumbnail and the Foto sheet's view (`…/view`) render behind the same gate as
// the media thumbnail (api/object_visits · attachment_response) and get the same retry. They stay
// out of this worker's caches; the browser's own HTTP cache keeps them as before (their answer is
// immutable), so they are asked without `no-store`. The original passes by untouched.
const KP_VISIT_ATTACHMENT = /^\/api\/object-visits\/[^/]+\/attachments\/[^/]+$/
const KP_VISIT_VIEW = /^\/api\/object-visits\/[^/]+\/attachments\/[^/]+\/view$/

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) return
  if ((KP_VISIT_ATTACHMENT.test(url.pathname) && url.searchParams.get('thumb') === '1') || KP_VISIT_VIEW.test(url.pathname)) {
    event.stopImmediatePropagation()
    event.respondWith(kpFetchRendition(event.request))
    return
  }

  const auth = kpMediaClients.get(event.clientId)
  if (url.pathname.startsWith('/api/reference/') &&
      (auth?.kind === 'link' || event.request.headers.get('X-Incident-Link') === 'use')) {
    // Workbox matches URLs, not the session whose cookie/header answers the request. Its
    // StaleWhileRevalidate would return the account's cached 200 even while the server says
    // 403 to this link; pinned PDFs/tiles are CacheFirst and never ask the server at all.
    // A headerless <img> is gated by its client, and an explicit link header wins even before
    // the page's new auth message arrives. Unknown clients are resolved by Workbox's async
    // session plugins; no reply or a denied context remains network-only.
    event.stopImmediatePropagation()
    event.respondWith(fetch(event.request, { cache: 'no-store' }))
    return
  }
  if (!url.pathname.startsWith('/api/media/')) return

  event.stopImmediatePropagation()
  // Subroutes such as transcription return mutable JSON, including status while a job runs.
  const immutable = /^\/api\/media\/[^/]+(?:\/thumb|\/page)?$/.test(url.pathname)
  event.respondWith(immutable ? kpHandleMedia(event) : fetch(event.request, { cache: 'no-store' }))
})
