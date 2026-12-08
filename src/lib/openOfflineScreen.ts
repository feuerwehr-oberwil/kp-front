import { useEffect, useState } from 'react'
import { onLinkPage } from './linkMode'
import { isNativeApp } from './nativePlatform'

export const setupShownKey = 'kp.native.offline-setup-shown'

export function hasOfflineScreen() {
  return isNativeApp() && !onLinkPage()
}

// Menus and readiness sheets hand navigation to the native field-app host.
export function openOfflineScreen() {
  window.dispatchEvent(new Event('kp-open-offline'))
}

/** Record the first start only once the lazy screen actually mounted. */
export function markSetupShown() {
  try { localStorage.setItem(setupShownKey, '1') } catch { /* Storage unavailable. */ }
}

/** The native field app keeps one device screen across home and incident menus. */
export function useOfflinePage() {
  const [page, setPage] = useState<'setup' | 'details' | null>(() => {
    try { return localStorage.getItem(setupShownKey) ? null : 'setup' } catch { return null }
  })
  useEffect(() => {
    const open = () => setPage('details')
    window.addEventListener('kp-open-offline', open)
    const close = () => setPage(null)
    window.addEventListener('kp-close-offline', close)
    return () => {
      window.removeEventListener('kp-open-offline', open)
      window.removeEventListener('kp-close-offline', close)
    }
  }, [])
  return [page, setPage] as const
}
