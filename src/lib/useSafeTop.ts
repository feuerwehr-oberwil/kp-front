import { useSyncExternalStore } from 'react'

let top: number | null = null
const read = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0
const subscribe = (fn: () => void) => {
  const again = () => { top = read(); fn() } // a turned phone has its status bar elsewhere
  top = read() // …also if it was turned while nobody listened
  window.addEventListener('resize', again)
  return () => window.removeEventListener('resize', again)
}

/** The height of the phone's own status bar over the app, in px (`env(safe-area-inset-top)`, which
 *  only CSS can read – 01-tokens · `--safe-top`). For what lays itself out in JS under the top bar. */
export const useSafeTop = (): number => useSyncExternalStore(subscribe, () => (top ??= read()), () => 0)
