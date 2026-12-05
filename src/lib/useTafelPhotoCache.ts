import { useEffect, useRef, useState } from 'react'
import { timeoutSignal } from './api'
import { isOnline, onReachable } from './connectivity'

/** The service worker's cache of photo-page renditions (public/sw-media-cache.js): owner-scoped
 *  like `incident-media`, bounded, purged on the same explicit denial – and apart from it, so the
 *  shared media cache trimming a fat Einsatz's thumbnails never pushes a page out. */
export const TAFEL_PAGE_CACHE = 'tafel-pages'

/** how many renditions the worker keeps (public/sw-media-cache.js · KP_TAFEL_PAGE_MAX_ENTRIES –
 *  keep the two equal): warming more would evict one just warmed, round after round */
export const TAFEL_PAGE_MAX = 40

/** a page fetched but not stored is asked again after this pause */
const RETRY_MS = 30_000
/** how long one page's fetch may take before the round goes on to the next page */
const FETCH_TIMEOUT_MS = 30_000

const ready = async (url: string): Promise<boolean> => {
  const cache = await caches.open(TAFEL_PAGE_CACHE)
  return !!(await cache.match(url))
}

/**
 * Keep the rendition of every live Tafel photo page ready OFFLINE on this device
 * (lib/tafelPhoto, docs/board-templates.md · Foto-Seiten), as soon as the page arrives – not
 * when somebody first opens it, which may be after the network is gone.
 *
 * ⚠️ Readiness is what the cache's `match` says, never what a fetch answered: the worker answers
 * 200 without storing while its auth handshake is open or when a cache write fails. So each URL
 * is matched; a missing one is fetched through the worker, then the whole set is matched again
 * (a write may push out a page found there earlier), and one still missing after that gets
 * another round after a pause – so does a fetch that failed while the device counts as online.
 * A round also runs when the pages change, on every `again` change (the caller's board: «the next
 * board change»), on `online`, on the server answering again (lib/connectivity · onReachable) and
 * on `controllerchange` (a worker that took over late). Only the newest `TAFEL_PAGE_MAX` distinct
 * renditions (`urls` oldest first; a picture on two pages counts where it was used last) – the
 * cache holds no more. One request per rendition at a time: a round started while an earlier
 * round's fetch of a page is still open (its lookup, headers or body) skips that page and asks
 * again after the pause, and a fetch that stalls is given up after `FETCH_TIMEOUT_MS`, so it never
 * holds up the later pages.
 *
 * `on` only where the worker keeps media at all – editor and EL sessions; a viewer's media is
 * network-only by policy (public/sw-media-cache.js, docs/roles-and-access.md).
 */
export function useTafelPhotoCache(urls: readonly string[], on: boolean, again?: unknown): void {
  const [round, setRound] = useState(0)
  // the renditions a fetch is open for, across rounds (a board change restarts the round, not the fetch)
  const inFlight = useRef(new Set<string>())
  const key = urls.filter((u, i) => urls.lastIndexOf(u) === i).slice(-TAFEL_PAGE_MAX).join('\n')
  useEffect(() => {
    if (!on || !key || typeof caches === 'undefined') return
    let live = true
    let later: ReturnType<typeof setTimeout> | undefined
    void (async () => {
      const list = key.split('\n')
      let fetched = false
      let missing = false
      for (const url of list) {
        if (!live) return
        if (inFlight.current.has(url)) { missing = true; continue }
        // claimed before the cache is asked: a round started during that lookup skips the page too
        inFlight.current.add(url)
        try {
          if (await ready(url)) continue
          // the body read to its end: the claim holds until the download is over, not its headers
          const res = await fetch(url, { credentials: 'same-origin', signal: timeoutSignal(FETCH_TIMEOUT_MS) })
          await res.arrayBuffer()
          fetched = true
        } catch {
          // offline: `online` / the server answering again / the next board change asks again –
          // but a fetch that failed while the device counts as online is asked again after a pause
          if (isOnline()) missing = true
        } finally {
          inFlight.current.delete(url)
        }
      }
      // answered is not stored: only the cache says a page is ready – and asked after ALL the
      // writes, since a write may have pushed out a page this round found there earlier
      try {
        for (const url of list) if (fetched && live && !(await ready(url))) missing = true
      } catch {
        return
      }
      // fetched but not stored (the worker's handshake was open, its write failed, or a page went
      // out to make room for another): once more soon
      if (missing && live) later = setTimeout(() => setRound((r) => r + 1), RETRY_MS)
    })()
    return () => { live = false; clearTimeout(later) }
  }, [on, key, again, round])
  useEffect(() => {
    if (!on) return
    const next = () => setRound((r) => r + 1)
    window.addEventListener('online', next)
    // the server answering again after this device failed to reach it, with no `online` event
    const offReach = onReachable(next)
    navigator.serviceWorker?.addEventListener('controllerchange', next)
    return () => {
      offReach()
      window.removeEventListener('online', next)
      navigator.serviceWorker?.removeEventListener('controllerchange', next)
    }
  }, [on])
}
