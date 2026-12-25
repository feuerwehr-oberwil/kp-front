// Imported by the service worker before Workbox (vite.config · workbox.importScripts): an update
// arrives as a patch of the files this device already has (backend app/app_patches.py).
//
// A deploy gives most chunks a new name and changes a few lines of some. Workbox fetches every
// file whose name is new, whole: ~1 MB per deploy and device (25.12.2026, last ten merges; the
// patches of the same ten: ~50 kB each).
//
// Workbox still decides WHAT the new build needs, stores it and activates nothing until all of it
// is there. Only while this worker installs, its `fetch` is ours: a file of the patch is rebuilt
// from the installed one and must match its SHA-256. Everything else, and every doubt – no patch, an
// older server, a missing base, a wrong sum – is the plain request Workbox asked for.

const kpNetwork = self.fetch.bind(self)
const KP_PATCH_TYPE = 'application/vnd.kp-front.app-patch'
/** An install waits this long for patches, all of them together; the server makes one in 1–3 s when it is
 *  the first to ask. */
const KP_PATCH_WAIT_MS = 30_000

self.addEventListener('install', () => {
  // read now: Workbox adds the new build's own index.html to the same cache during this install
  const installed = kpInstalledBuilds()
  const patches = new Map() // build → Promise of its patch, or of null
  self.fetch = async (input, init) => await kpRebuild(input, installed, patches).catch(() => null)
    ?? kpSameBuild(await kpNetwork(input, init), patches)
})
self.addEventListener('activate', () => { self.fetch = kpNetwork })

/** ⚠️ A deploy in the middle of this install: index.html comes from the new server while the files were
 *  rebuilt with the old one's patch, and Workbox would store a mix. Without patches the old files answer
 *  404 and the install fails, to be tried again; so it fails here too. An older server names no build. */
async function kpSameBuild(response, patches) {
  const build = response.headers.get('X-App-Build')
  if (!build) return response
  const patched = (await Promise.all(patches.values())).filter(Boolean)
  if (patched.some((patch) => patch.headers.get('X-App-Build') !== build)) throw new Error('the server changed its build during this install')
  return response
}

const kpPrecache = () => caches.open(`workbox-precache-v2-${self.registration.scope}`)

/** The builds in the precache, newest first: the running one, and one that installed after it and
 *  still waits. Workbox writes the MD5 of index.html into its key; the server names a build by it. */
async function kpInstalledBuilds() {
  const urls = (await (await kpPrecache()).keys()).map((request) => new URL(request.url))
  return urls.filter((url) => url.pathname === '/index.html')
    .map((url) => url.searchParams.get('__WB_REVISION__')).filter(Boolean).reverse()
}

/** The file of `input` made from an installed one, or null: load it. */
async function kpRebuild(input, installed, patches) {
  const url = new URL(typeof input === 'string' ? input : input.url, self.location.href)
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/assets/')) return null
  for (const build of await installed) {
    patches.until ??= Date.now() + KP_PATCH_WAIT_MS
    if (!patches.has(build)) patches.set(build, kpLoadPatch(build, patches.until - Date.now()).catch(() => null))
    const patch = await patches.get(build)
    if (!patch) continue
    const file = patch.files.get(url.pathname.slice('/assets/'.length))
    if (!file) return null // new in this build
    const base = await (await kpPrecache()).match(`/assets/${file.from}`)
    if (!base) continue // that build's own install never finished
    const body = kpApply(file, new Uint8Array(await base.arrayBuffer()))
    const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', body))
    if (Array.from(sum, (byte) => byte.toString(16).padStart(2, '0')).join('') !== file.sha256) return null
    // The security headers are those this server sends with every answer, so the patch's own: a
    // worker script runs under the CSP of its response.
    const headers = new Headers(patch.headers)
    for (const name of ['Content-Encoding', 'Content-Length', 'ETag', 'Last-Modified', 'X-App-Build']) headers.delete(name)
    for (const name of ['Content-Type', 'Cache-Control']) headers.set(name, base.headers.get(name) ?? '')
    return new Response(body, { headers })
  }
  return null
}

async function kpLoadPatch(build, wait) {
  if (wait <= 0) return null
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), wait)
  try {
    const response = await kpNetwork(`/app-patch/${build}`, { credentials: 'omit', cache: 'no-store', signal: abort.signal })
    if (!response.ok || !response.headers.get('Content-Type')?.startsWith(KP_PATCH_TYPE)) return null
    return { headers: response.headers, files: kpReadPatch(new Uint8Array(await response.arrayBuffer())) }
  } finally {
    clearTimeout(timer)
  }
}

/** The body's layout is in app/app_patches.py: name → the file with its four parts cut out. */
function kpReadPatch(body) {
  const end = body.indexOf(10)
  const { files } = JSON.parse(new TextDecoder().decode(body.subarray(0, end)))
  let at = end + 1
  const sections = [0, 1, 2, 3].map((i) => {
    const start = at
    at += files.reduce((sum, file) => sum + file.parts[i], 0)
    return start
  })
  return new Map(files.map((file) => [file.name, { ...file, parts: file.parts.map((length, i) => body.subarray(sections[i], sections[i] += length)) }]))
}

function kpApply({ size, parts: [steps, gaps, changed, appended] }, base) {
  const out = new Uint8Array(size)
  const next = kpVarints(steps)
  let to = 0, from = 0, added = 0
  while (to < size) {
    const copy = next(), append = next(), move = next()
    out.set(base.subarray(from, from + copy), to)
    out.set(appended.subarray(added, added + append), to + copy)
    to += copy + append
    added += append
    from += copy + (move % 2 ? -(move + 1) / 2 : move / 2)
  }
  const gap = kpVarints(gaps)
  for (let i = 0, place = -1; i < changed.length; i++) {
    place += gap() + 1
    out[place] = changed[i]
  }
  return out
}

/** Reads the numbers of a part one after the other: seven bits per byte, the eighth says «more». */
function kpVarints(bytes) {
  let at = 0
  return () => {
    let value = 0, unit = 1, byte
    do {
      if (at >= bytes.length) throw new RangeError('the patch ends early')
      byte = bytes[at++]
      value += (byte & 127) * unit
      unit *= 128
    } while (byte & 128)
    return value
  }
}
