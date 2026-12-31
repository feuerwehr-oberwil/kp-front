// How long this page was in a pocket or behind another app, where the phone may not warn.
import { useEffect, useState } from 'react'
import { useLatest } from './useLatest'

const KEY = 'kp-front-link-away'
/** Shorter is a look at another app, not a phone put away. */
const AWAY_MIN_MS = 20_000

const visible = () => document.visibilityState === 'visible'

/** The time since the page went away, if it is back and that was long enough to say. In sessionStorage,
 *  because a phone may throw the page away in the background and load it afresh. */
function awayMs(): number {
  try {
    const since = visible() ? Number(sessionStorage.getItem(KEY)) : 0
    const ms = since ? Date.now() - since : 0
    return ms >= AWAY_MIN_MS ? ms : 0
  } catch { return 0 }
}

/** ms the page was away the last time (0: nothing to say), and the way to forget it. Counts only while
 *  `watching`: with nobody inside no alarm was missed. */
export function usePageAway(watching: boolean): [away: number, forget: () => void] {
  const [away, setAway] = useState(awayMs)
  const counts = useLatest(watching)
  useEffect(() => {
    const drop = () => { try { sessionStorage.removeItem(KEY) } catch { /* no storage: nothing was kept */ } }
    const turned = () => {
      if (visible()) {
        const ms = awayMs()
        if (ms) setAway(ms)
        drop()
      } else if (counts.current) try { sessionStorage.setItem(KEY, String(Date.now())) } catch { /* no storage: no note */ }
    }
    if (visible()) drop()
    document.addEventListener('visibilitychange', turned)
    return () => document.removeEventListener('visibilitychange', turned)
  }, [counts])
  return [away, () => setAway(0)]
}
