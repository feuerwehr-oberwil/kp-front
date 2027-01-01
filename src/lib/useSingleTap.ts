import { useEffect, useRef } from 'react'
import { TAP_GAP_MS, TAP_MAX_DIST_PX } from './tapDragZoom'
import { useLatest } from './useLatest'

/** How long a tap waits for a second one before it opens anything: a double tap's usual gap, and
 *  short enough that a single tap still feels answered. */
export const SINGLE_TAP_WAIT_MS = 300

type PressAt = Pick<PointerEvent, 'clientX' | 'clientY' | 'timeStamp'>

/**
 * Tells a single tap from the first half of a double tap or of tap-and-drag, on a surface where
 * those zoom (lib/tapDragZoom, finger and mouse alike) and a tap opens something. The host reports
 * every press (`down`, true = a tap still waits: the press is the zoom's. After the wait the zoom may
 * still take it, so its click opens nothing, but a still hold is the host's again) and every quick,
 * still release (`up`; `settled` runs when the wait is over), and hands each click to `tap`, which
 * calls the latest `open` once no second press came. A click without a quick press before it (a
 * long hold) opens at once; a keyboard click is the host's to open without `tap`. A press outside
 * `box()` drops the waiting tap: what is pressed there is the newer wish. Used by the Karte
 * (karte/useKartePointer · useMapPress).
 */
export function useSingleTap<T>(open: (what: T) => void, box: () => Node | null | undefined) {
  const latest = useLatest({ open, box })
  /** `last`: the quick tap a next press may pair with; `quick`: its click has yet to come;
   *  `second`: the press under way pairs with it */
  const st = useRef<{ last: PressAt | null; quick: boolean; second: boolean; wait?: number; settle?: number }>({ last: null, quick: false, second: false })
  useEffect(() => {
    const s = st.current
    const outside = (e: PointerEvent) => {
      if (!(e.target instanceof Node && latest.current.box()?.contains(e.target))) window.clearTimeout(s.wait)
    }
    window.addEventListener('pointerdown', outside, true)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.clearTimeout(s.wait)
      window.clearTimeout(s.settle)
    }
  }, [latest])

  const down = (e: PressAt): boolean => {
    const s = st.current
    window.clearTimeout(s.settle)
    const { last } = s
    const gap = last ? e.timeStamp - last.timeStamp : Infinity
    s.second = !!last && gap <= TAP_GAP_MS && Math.hypot(e.clientX - last.clientX, e.clientY - last.clientY) <= TAP_MAX_DIST_PX
    if (s.second) window.clearTimeout(s.wait)
    s.last = null
    s.quick = false
    return s.second && gap <= SINGLE_TAP_WAIT_MS
  }
  const up = (e: PressAt, settled: () => void) => {
    const s = st.current
    s.last = { clientX: e.clientX, clientY: e.clientY, timeStamp: e.timeStamp }
    s.quick = true
    s.settle = window.setTimeout(settled, SINGLE_TAP_WAIT_MS)
  }
  const tap = (what: T) => {
    const s = st.current
    if (s.second) return
    window.clearTimeout(s.wait)
    if (!s.quick) { latest.current.open(what); return }
    s.quick = false
    s.wait = window.setTimeout(() => latest.current.open(what), SINGLE_TAP_WAIT_MS)
  }
  /** another gesture answered meanwhile (a right click): the waiting tap opens nothing and pairs with no later one */
  const drop = () => { window.clearTimeout(st.current.wait); st.current.last = null }
  return { down, up, tap, drop }
}
