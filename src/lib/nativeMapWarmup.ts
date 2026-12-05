// Keep the full station GeoJSON used by both native maps in the authenticated worker cache.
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
          const response = await fetch(url, { signal: abort.signal })
          if (response.ok) {
            await response.blob()
            warmed.add(url)
          }
        } catch { /* Try this file again on reconnect. */ }
      }
    } finally { running = false }
  }
  const unsubscribe = subscribeDeploymentConfig(prepare)
  sw?.addEventListener('controllerchange', prepare)
  window.addEventListener('online', prepare)
  void prepare()
  return () => {
    abort.abort()
    unsubscribe()
    sw?.removeEventListener('controllerchange', prepare)
    window.removeEventListener('online', prepare)
  }
}
