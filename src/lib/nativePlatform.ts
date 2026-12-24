// Read the WebView's injected bridge without pulling Capacitor into the PWA entry.
import type { CapacitorGlobal } from '@capacitor/core'

type BridgeWindow = Window & { Capacitor?: Partial<Pick<CapacitorGlobal, 'isNativePlatform' | 'isPluginAvailable'>> }

export function isNativeApp(): boolean {
  return typeof window !== 'undefined' && (window as BridgeWindow).Capacitor?.isNativePlatform?.() === true
}

/** Called once at boot, outside the React render tree. */
export async function bootNativeApp(): Promise<void> {
  if (isNativeApp()) await import('./native/index')
}
