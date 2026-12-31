// How long this page was in a pocket or behind another app, where the phone may not warn.
import { useEffect, useState } from 'react'
import { serverNow } from './serverClock'

const KEY = 'kp-front-link-away'
/** Shorter is a look at another app, not a phone put away. */
const AWAY_MIN_MS = 20_000

const visible = () => document.visibilityState === 'visible'

interface Away { ms: number; until: number }

/** How long the page was away and when it came back (serverNow ms), if that was long enough to say. In
 *  sessionStorage, because a phone may throw the page away in the background and load it afresh. */
function readAway(): Away | null {
  try {
    const since = visible() ? Number(sessionStorage.getItem(KEY)) : 0
    const ms = since ? Date.now() - since : 0
    return ms >= AWAY_MIN_MS ? { ms, until: serverNow() } : null
  } catch { return null }
}

/** ms the page was away the last time (0: nothing to say), and the way to forget it. `insideSince`: when
 *  the first Trupp still inside went in (ms), null with nobody inside. It is read on return, because a
 *  Trupp can go in while the page is away; one that went in afterwards missed no alarm. */
export function usePageAway(insideSince: number | null): [away: number, forget: () => void] {
  const [away, setAway] = useState(readAway)
  useEffect(() => {
    const drop = () => { try { sessionStorage.removeItem(KEY) } catch { /* no storage: nothing was kept */ } }
    const turned = () => {
      if (visible()) {
        const back = readAway()
        if (back) setAway(back)
        drop()
      } else try { sessionStorage.setItem(KEY, String(Date.now())) } catch { /* no storage: no note */ }
    }
    if (visible()) drop()
    document.addEventListener('visibilitychange', turned)
    return () => document.removeEventListener('visibilitychange', turned)
  }, [])
  return [away && insideSince != null && insideSince < away.until ? away.ms : 0, () => setAway(null)]
}
