import { useSyncExternalStore } from 'react'

/** One edge's inset in px, from the token that carries it into JS: `env()` can only be read by CSS. */
function safeEdge(token: '--safe-top' | '--safe-bottom') {
  let px: number | null = null
  const read = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(token)) || 0
  const subscribe = (fn: () => void) => {
    const again = () => { px = read(); fn() } // a turned phone has its bars elsewhere
    px = read() // …also if it was turned while nobody listened
    window.addEventListener('resize', again)
    return () => window.removeEventListener('resize', again)
  }
  return () => useSyncExternalStore(subscribe, () => (px ??= read()), () => 0)
}

/** The height of the phone's own status bar over the app, in px (`env(safe-area-inset-top)`,
 *  01-tokens · `--safe-top`). For what lays itself out in JS under the top bar. */
export const useSafeTop = safeEdge('--safe-top')
/** …and of the system's bar at the foot (`--safe-bottom`): Android's buttons, the iPad's home indicator. */
export const useSafeBottom = safeEdge('--safe-bottom')
