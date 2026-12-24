import { useEffect, useState } from 'react'

/**
 * Keep the screen awake while `active` is true (e.g. during a live incident on a
 * station/vehicle tablet, so the map never dims or sleeps mid-operation).
 *
 * Behaviour:
 *  - Requests `navigator.wakeLock.request('screen')` when active.
 *  - The OS silently drops the lock whenever the tab is hidden/backgrounded, so we
 *    re-acquire on `visibilitychange` when the page becomes visible again.
 *  - Releases on unmount or when `active` flips to false.
 *  - Returns true when the screen can sleep. The link phone needs that warning
 *    even if a device preference disabled the lock.
 */
export function useWakeLock(active: boolean) {
  const [unavailable, setUnavailable] = useState(false)
  const wakeLock = typeof navigator === 'undefined' ? undefined : navigator.wakeLock
  useEffect(() => {
    if (!active || !wakeLock) return

    let sentinel: WakeLockSentinel | null = null
    let cancelled = false
    let requesting = false
    const released = () => {
      if (!cancelled && sentinel?.released && document.visibilityState === 'visible') setUnavailable(true)
    }

    const acquire = async () => {
      // Only meaningful while the page is visible — a hidden tab can't hold the lock.
      if (requesting || document.visibilityState !== 'visible') return
      requesting = true
      try {
        const s = await wakeLock.request('screen')
        if (cancelled) {
          // effect tore down mid-request — release immediately
          void s.release().catch(() => {})
          return
        }
        sentinel = s
        s.addEventListener('release', released, { once: true })
        setUnavailable(s.released)
      } catch {
        if (!cancelled) setUnavailable(true)
      } finally {
        requesting = false
      }
    }

    const onVisibility = () => {
      // the lock auto-drops when hidden; re-acquire once we're foreground again
      if (document.visibilityState === 'visible' && (!sentinel || sentinel.released)) {
        void acquire()
      }
    }

    void acquire()
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibility)
      sentinel?.removeEventListener('release', released)
      if (sentinel && !sentinel.released) void sentinel.release().catch(() => {})
      sentinel = null
    }
  }, [active, wakeLock])
  return !active || !wakeLock || unavailable
}
