import { useSyncExternalStore } from 'react'
import { isOnline, subscribeOnline } from './connectivity'

// True unless the browser said `offline` and nothing has answered since (lib/connectivity): the
// `online` event OR any fresh successful answer from our server turns it back on, so a missed
// `online` event no longer leaves it stuck. Still only a hint — use it to CHOOSE a
// richer-vs-cached data path, never to gate a hard failure; the service worker's
// stale-while-revalidate still serves the cache if an "online" fetch fails.
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, isOnline, () => true)
}

// A cached server response can arrive after flight mode starts. For external tile
// hosts the browser's link state decides which raster source the map should use.
function subscribeNetworkLink(listener: () => void) {
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

export function useNetworkLink() {
  return useSyncExternalStore(subscribeNetworkLink, () => navigator.onLine !== false, () => true)
}
