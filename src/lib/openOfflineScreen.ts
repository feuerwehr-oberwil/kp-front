import { useEffect, useState, useSyncExternalStore } from 'react'
import { isDemoMode } from './deploymentConfig'
import { onLinkPage } from './linkMode'
import { isNativeApp } from './nativePlatform'

export const setupShownKey = 'kp.native.offline-setup-shown'

export function hasOfflineScreen() {
  return isNativeApp() && !onLinkPage()
}

// Menus and the Karte's sign hand navigation to the native field-app host.
export function openOfflineScreen() {
  window.dispatchEvent(new Event('kp-open-offline'))
}

const setupListeners = new Set<() => void>()
const subscribeSetup = (listener: () => void) => {
  setupListeners.add(listener)
  return () => { setupListeners.delete(listener) }
}
// Not in the public demo: a visitor came to see an Einsatz, not to load its plans.
const setupPending = () => {
  if (!hasOfflineScreen() || isDemoMode()) return false
  try { return !localStorage.getItem(setupShownKey) } catch { return false }
}

/** Whether the Karte still shows the first start's card (karte/DeviceSetupCard). */
export const useSetupPending = () => useSyncExternalStore(subscribeSetup, setupPending)

/** The first start is over: everything is ready, or the operator chose «Später». */
export function finishSetup() {
  try { localStorage.setItem(setupShownKey, '1') } catch { /* Storage unavailable. */ }
  for (const listener of setupListeners) listener()
}

/** End the first start by itself as soon as everything is ready. */
export function useFinishSetup(ready: boolean) {
  useEffect(() => { if (ready) finishSetup() }, [ready])
}

/** The native field app keeps one device screen across home and incident menus. */
export function useOfflinePage() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener('kp-open-offline', show)
    const close = () => setOpen(false)
    window.addEventListener('kp-close-offline', close)
    return () => {
      window.removeEventListener('kp-open-offline', show)
      window.removeEventListener('kp-close-offline', close)
    }
  }, [])
  return [open, setOpen] as const
}
