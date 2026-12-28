import { useEffectEvent, useLayoutEffect } from 'react'

/** Recheck an unreachable link when the device regains signal. Never retry a refused link. */
export function useLinkRecovery(offline: boolean, onRetry: () => void) {
  // A network can reconnect before the server is reachable. A retry always exchanges
  // the token again, including when the original failure was the subsequent /me probe.
  const retry = useEffectEvent(onRetry)
  // Layout, not passive: the listeners change together with the message on screen. In between, an
  // `online` would be missed (the next try is 15 s away), or would ask again after a refusal.
  useLayoutEffect(() => {
    if (!offline) return
    const check = () => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) retry()
    }
    const timer = window.setTimeout(check, 15_000)
    window.addEventListener('online', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('online', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [offline])
}
