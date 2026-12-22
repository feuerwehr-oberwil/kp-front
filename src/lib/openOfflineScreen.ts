import { useEffect, useRef, useState } from 'react'
import { isDemoMode } from './deploymentConfig'
import { onLinkPage } from './linkMode'
import { isNativeApp } from './nativePlatform'

export const setupShownKey = 'kp.native.offline-setup-shown'

export function hasOfflineScreen() {
  return isNativeApp() && !onLinkPage()
}

// Menus and readiness sheets hand navigation to the native field-app host.
export function openOfflineScreen(action?: 'retry') {
  window.dispatchEvent(new CustomEvent('kp-open-offline', { detail: action }))
}

/** Record the first start only once the lazy screen actually mounted. */
export function markSetupShown() {
  try { localStorage.setItem(setupShownKey, '1') } catch { /* Storage unavailable. */ }
}

/** The native field app keeps one device screen across home and incident menus. The first start opens
 *  the setup, except in the public demo: a visitor came to see an Einsatz, not to load its plans. */
export function useOfflinePage() {
  const [page, setPage] = useState<'setup' | 'details' | null>(() => {
    try { return isDemoMode() || localStorage.getItem(setupShownKey) ? null : 'setup' } catch { return null }
  })
  const retryRequested = useRef(false)
  useEffect(() => {
    const open = (event: Event) => {
      retryRequested.current = event instanceof CustomEvent && event.detail === 'retry'
      setPage('details')
    }
    window.addEventListener('kp-open-offline', open)
    const close = () => setPage(null)
    window.addEventListener('kp-close-offline', close)
    return () => {
      window.removeEventListener('kp-open-offline', open)
      window.removeEventListener('kp-close-offline', close)
    }
  }, [])
  // The lazy screen consumes the request once, even if React attaches its ref twice.
  const takeRetryRequest = () => {
    const requested = retryRequested.current
    retryRequested.current = false
    return requested
  }
  return [page, setPage, takeRetryRequest] as const
}
