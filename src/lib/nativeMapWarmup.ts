// Keep the full station GeoJSON used by both native maps in the authenticated worker cache.
import { useEffect } from 'react'
import { layerFileUrl } from './compactReference'
import { isNativeApp } from './nativePlatform'
import { referenceLayersFromConfig, subscribeDeploymentConfig } from './deploymentConfig'

export function startNativeMapWarmup() {
  const sw = navigator.serviceWorker
  const abort = new AbortController()
  const warmed = new Set<string>()
  let running = false
  async function prepare() {
    if (running || !sw?.controller || !navigator.onLine) return
    running = true
    try {
      // Read the config again between files in case a session config arrived during a download.
      const attempted = new Set<string>()
      while (!abort.signal.aborted && navigator.onLine) {
        const url = referenceLayersFromConfig().map(l => l.geojson).find(u =>
          u?.startsWith('/api/reference/geo:') && !warmed.has(u) && !attempted.has(u))
        if (!url) break
        attempted.add(url)
        try {
          const response = await fetch(layerFileUrl(url), { signal: abort.signal })
          if (response.ok) {
            await response.blob()
            warmed.add(url)
          }
        } catch { /* Try this file again on reconnect. */ }
      }
    } finally { running = false }
  }
  const refresh = () => { warmed.clear(); void prepare() }
  window.addEventListener('kp-native-sync', refresh)
  const unsubscribe = subscribeDeploymentConfig(prepare)
  sw?.addEventListener('controllerchange', prepare)
  window.addEventListener('online', prepare)
  void prepare()
  return () => {
    abort.abort()
    unsubscribe()
    window.removeEventListener('kp-native-sync', refresh)
    sw?.removeEventListener('controllerchange', prepare)
    window.removeEventListener('online', prepare)
  }
}

/** A page without a map (an open list, a plan), or a map whose tiles hang, holds nothing back for longer. */
const MAX_WAIT_MS = 6_000
const drawn = new Promise<void>((resolve) => { window.addEventListener('kp-map-whole', () => resolve(), { once: true }) })
let first: Promise<void> | null = null
/** Resolves once the first map of this page stands complete (MapView · `kp-map-whole`), or MAX_WAIT_MS after the
 *  first caller asked. Work that only prepares or counts what the device holds waits for it: at the start
 *  of a phone app it would run against the map's own tiles. */
export const mapDrawn = () => first ??= Promise.race([drawn, new Promise<void>((resolve) => { setTimeout(resolve, MAX_WAIT_MS) })])

/** Prepare the exit screen and station layers even when boot resumes an incident directly. */
export function useNativeMapWarmup(account: string | null, loadKarte: () => Promise<unknown>) {
  useEffect(() => {
    if (!account || !isNativeApp()) return
    const prepare = () => { if (navigator.onLine) void loadKarte().catch(() => {}) }
    prepare()
    window.addEventListener('online', prepare)
    const abort = new AbortController()
    let running = false
    let stop = () => {}
    const syncArea = () => {
      if (running) return
      running = true
      void import('./native/basemapSync').then(m => m.syncBasemap(abort.signal))
        .catch(() => {}).finally(() => { running = false })
    }
    void mapDrawn().then(() => {
      if (abort.signal.aborted) return
      syncArea()
      window.addEventListener('kp-native-sync', syncArea)
      stop = startNativeMapWarmup()
    })
    return () => {
      abort.abort()
      stop()
      window.removeEventListener('kp-native-sync', syncArea)
      window.removeEventListener('online', prepare)
    }
  }, [account, loadKarte])
}
