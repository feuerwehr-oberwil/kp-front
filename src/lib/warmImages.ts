const started = new Set<string>()

/**
 * Fetch pictures once in the background, so they are there when somebody opens them offline for
 * the first time: an Anleitung's step pictures (lib/checklists), the vehicle photos (lib/inventory).
 *
 * The fetches only pass through the service worker, whose `checklist-assets` route keeps them
 * (vite.config) — same pattern as lib/planTilePrefetch. On the first visit that worker takes over
 * a moment later (clientsClaim), so they wait for it. Offline or «Datensparmodus» → nothing
 * fetched. One at a time; each URL once a session.
 */
export async function warmImages(urls: readonly string[]): Promise<void> {
  if (typeof navigator === 'undefined' || typeof caches === 'undefined') return
  const worker = navigator.serviceWorker
  if (!worker || !urls.length) return
  if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true) return
  if (!worker.controller) await new Promise((r) => { worker.addEventListener('controllerchange', r, { once: true }) })
  for (const url of urls) {
    if (started.has(url)) continue
    if (!navigator.onLine) return
    started.add(url)
    try {
      if (await caches.match(url)) continue
      const r = await fetch(url, { credentials: 'same-origin' })
      if (!r.ok) throw new Error(String(r.status))
      await r.arrayBuffer()
    } catch {
      started.delete(url) // try again on the next warm
    }
  }
}
/** test seam */
export function resetWarmImages() { started.clear() }
