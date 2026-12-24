import { useEffect, useEffectEvent } from 'react'

/** Recheck an unreachable link when the device regains signal. Never retry a refused link. */
export function useLinkRecovery(offline: boolean, onRetry: () => void) {
  // A network can reconnect before the server is reachable. A retry always exchanges
  // the token again, including when the original failure was the subsequent /me probe.
  const retry = useEffectEvent(onRetry)
  useEffect(() => {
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
