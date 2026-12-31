// Read the WebView's injected bridge without pulling Capacitor into the PWA entry.
import type { CapacitorGlobal } from '@capacitor/core'

type BridgeWindow = Window & { Capacitor?: Partial<Pick<CapacitorGlobal, 'isNativePlatform' | 'isPluginAvailable' | 'getPlatform'>> }

export function isNativeApp(): boolean {
  return typeof window !== 'undefined' && (window as BridgeWindow).Capacitor?.isNativePlatform?.() === true
}

/** The iPhone and iPad app. It has no push: a new Einsatz rings these devices
 *  only through the web app. The Atemschutz alarms on the device itself do ring. */
export function isIosApp(): boolean {
  return isNativeApp() && (window as BridgeWindow).Capacitor?.getPlatform?.() === 'ios'
}

/** Called once at boot, outside the React render tree. */
export async function bootNativeApp(): Promise<void> {
  if (isNativeApp()) await import('./native/index')
}
