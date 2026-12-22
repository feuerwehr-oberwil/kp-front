// Read the WebView's injected bridge without pulling Capacitor into the PWA entry.
import type { CapacitorGlobal } from '@capacitor/core'

type BridgeWindow = Window & { Capacitor?: Partial<Pick<CapacitorGlobal, 'isNativePlatform' | 'isPluginAvailable'>> }

export function isNativeApp(): boolean {
  return typeof window !== 'undefined' && (window as BridgeWindow).Capacitor?.isNativePlatform?.() === true
}

/** The iOS-Labor: only debug builds of the iOS app carry its plugin (ios/App/App/IosLab.swift). */
export function hasIosLab(): boolean {
  return isNativeApp() && (window as BridgeWindow).Capacitor?.isPluginAvailable?.('IosLab') === true
}

/** Called once at boot, outside the React render tree. */
export async function bootNativeApp(): Promise<void> {
  if (isNativeApp()) await import('./native/index')
}
