import { useEffect, useEffectEvent, useRef } from 'react'
import { buzz } from './haptics'
import { HOLD_DRAG_MS } from './holdTimings'

const DELAY_MS = HOLD_DRAG_MS // touch: hold this long (still) before a drag arms — a quick flick stays a pan
// Shared drag deadzone: movement must pass this before a drag begins — on the map (here and in
// MapMarkers, where it also absorbs the tremble AFTER a hold has armed) AND on the Plan's chip
// drag (useWbChipDrag / useWbBodyDrag) — so a tap never nudges a placed symbol on either surface.
export const DRAG_DEADZONE_PX = 8
const MOVE_TOL_PX = DRAG_DEADZONE_PX
export const TAP_TOL_PX = 16    // release within this much total movement still counts as a tap — generous for fat fingers

export interface HoldDragCbs {
  /** a tap (quick press that didn't become a drag) — select the marker. Owned here, NOT via the
   *  browser click, because a slightly-moved touch often fires no click at all (the map panned). */
  onTap?: () => void
  /** the drag armed (touch: held still past the delay; mouse: moved) — disable map pan, snapshot start */
  onHoldStart?: () => void
  /** the armed pointer moved — current viewport coords (clientX/clientY) */
  onDragMove?: (clientX: number, clientY: number) => void
  /** the gesture ended after arming — re-enable map pan, commit */
  onDragEnd?: () => void
}

export interface HoldDragOpts {
  /** 'mouse' arms a drag on the first move (desktop click-drag); 'touch' waits for a still hold */
  mode?: 'mouse' | 'touch'
  /** when false the marker can be tapped/selected but never dragged (non-select tool / locked) */
  canDrag?: boolean
}

/**
 * Tap-to-select + press-and-hold-to-drag for placed map markers, without stealing a pan/zoom.
 *
 * Markers are deliberately NOT react-map-gl-draggable: that claims the pointer on pointerdown and
 * suppresses the map's pan, so any pan starting on a symbol drags the symbol instead of the map.
 * Instead this hook leaves the gesture with the map and only takes over when the intent is clear:
 *   • mouse  — a click selects; a press-and-move drags at once (desktop expectation).
 *   • touch  — a tap selects (generous TAP_TOL slop for fat fingers); a still hold past the delay
 *              arms a drag; anything else stays a map pan/zoom.
 * Tap is reported here (onTap) rather than relying on the synthetic click, which a slightly-moved
 * touch often never fires — the cause of "selection didn't register" on mobile.
 *
 * Movement/release are tracked on `window` (capture) so the gesture stays correct once the finger
 * leaves the small marker element. One instance serves a whole list of markers (only one gesture
 * is ever live); `cancel()` lets a sibling gesture (e.g. a transform handle) abort it.
 *
 * ⚠️ A gesture belongs to ONE pointer. Two fingers mean the operator is pinching the map, which is
 * the same grammar the canvas gestures use (useMapCanvasGestures: one finger draws, two pan/zoom).
 * Without that rule the window listeners fed EVERY pointer's moves into the same drag — the second
 * finger of a pinch dragged the symbol it happened to land on, the two fingers took turns steering
 * it, and the pinch changed the map transform the drag was anchored against. So: a non-primary
 * pointer never starts a gesture, a foreign pointer's moves/releases are ignored, and a second
 * pointer going down anywhere ends the live gesture and hands the pinch back to the map.
 */
export function useHoldToDrag(opts?: { delayMs?: number; moveTolerancePx?: number; tapTolerancePx?: number; enabled?: boolean }) {
  const delayMs = opts?.delayMs ?? DELAY_MS
  const tol = opts?.moveTolerancePx ?? MOVE_TOL_PX
  const tapTol = opts?.tapTolerancePx ?? TAP_TOL_PX
  const st = useRef<{
    timer: number
    sx: number
    sy: number
    /** the one pointer this gesture answers to (undefined only where the host has no id to give) */
    pid: number | undefined
    phase: 'pending' | 'pan' | 'drag'
    mode: 'mouse' | 'touch'
    canDrag: boolean
    cbs: HoldDragCbs
    onDown: (e: PointerEvent) => void
    onMove: (e: PointerEvent) => void
    onUp: (e: PointerEvent) => void
  } | null>(null)

  const teardown = () => {
    const s = st.current
    if (!s) return
    clearTimeout(s.timer)
    window.removeEventListener('pointerdown', s.onDown, true)
    window.removeEventListener('pointermove', s.onMove, true)
    window.removeEventListener('pointerup', s.onUp, true)
    window.removeEventListener('pointercancel', s.onUp, true)
    st.current = null
  }

  /** the event belongs to the pointer that started this gesture (a pinch's other finger does not) */
  const isOurs = (s: NonNullable<typeof st.current>, ev: PointerEvent) => s.pid === undefined || ev.pointerId === s.pid

  /** abort a pending/active gesture from the outside (e.g. a transform handle took over) */
  const cancel = () => {
    const s = st.current
    if (s?.phase === 'drag') s.cbs.onDragEnd?.()
    teardown()
  }

  const arm = (s: NonNullable<typeof st.current>, clientX: number, clientY: number) => {
    clearTimeout(s.timer)
    s.phase = 'drag'
    s.cbs.onHoldStart?.()
    s.cbs.onDragMove?.(clientX, clientY)
  }

  const begin = (e: { clientX: number; clientY: number; pointerId?: number; isPrimary?: boolean }, cbs: HoldDragCbs, o?: HoldDragOpts) => {
    // A second finger landing on a symbol is the operator reaching for a pinch, not a second grab.
    // It must not start a gesture of its own — and the live one is already gone (onDown, below).
    if (e.isPrimary === false) { cancel(); return }
    teardown()
    const mode = o?.mode ?? 'touch'
    const canDrag = o?.canDrag ?? true
    // any OTHER pointer going down = a two-finger map gesture starting → give it up, keeping
    // whatever the drag has already committed (cancel ends an armed drag properly)
    const onDown = (ev: PointerEvent) => { const s = st.current; if (s && !isOurs(s, ev)) cancel() }
    const onMove = (ev: PointerEvent) => {
      const s = st.current
      if (!s || !isOurs(s, ev)) return
      if (s.phase === 'drag') { s.cbs.onDragMove?.(ev.clientX, ev.clientY); return }
      if (s.phase !== 'pending') return
      const dist = Math.hypot(ev.clientX - s.sx, ev.clientY - s.sy)
      // mouse: any real move past the slop starts the drag immediately
      if (s.canDrag && s.mode === 'mouse' && dist > tol) { arm(s, ev.clientX, ev.clientY); return }
      // moved too far for a still hold → it can no longer arm a (touch) drag
      if (dist > tol) clearTimeout(s.timer)
      // moved far enough that it's a pan/scroll, not a tap → drop the select-on-release
      if (dist > tapTol) s.phase = 'pan'
    }
    const onUp = (ev: PointerEvent) => {
      const s = st.current
      if (!s || !isOurs(s, ev)) return // some other finger lifting is not this gesture's release
      if (s.phase === 'drag') s.cbs.onDragEnd?.()
      else if (s.phase === 'pending') s.cbs.onTap?.() // released within tap slop → select
      teardown()
    }
    // touch: a still hold arms the drag (mouse arms on move instead, above). Any movement past the
    // slop clears this timer in onMove, so if it fires the finger was held still → arm the drag.
    const timer = (canDrag && mode === 'touch')
      ? window.setTimeout(() => {
          const s = st.current
          if (!s || s.phase !== 'pending') return
          s.phase = 'drag'
          buzz() // the still hold armed the drag — the finger learns it holds the object now
          s.cbs.onHoldStart?.()
        }, delayMs)
      : 0
    st.current = { timer, sx: e.clientX, sy: e.clientY, pid: e.pointerId, phase: 'pending', mode, canDrag, cbs, onDown, onMove, onUp }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
  }

  useEffect(() => teardown, [])  // drop a live gesture if the host unmounts mid-press
  // `enabled: false` (the Plan: a tool armed – by a key, while the finger still rests on a chip)
  // drops the live gesture, so its release cannot select under the tool (UX sweep 29.11.2026)
  const enabled = opts?.enabled ?? true
  const drop = useEffectEvent(cancel)
  useEffect(() => { if (!enabled) drop() }, [enabled])

  return { cancel, begin }
}
