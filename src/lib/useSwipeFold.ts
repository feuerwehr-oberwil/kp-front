import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { motionDuration } from './reducedMotion'
import { releaseVelocity, rubberBand, swallowNextClick, type Sample } from './overlays/swipeDismiss'

// The Meldeleiste goes UP under the top bar, the way it came: by its arrow or by a swipe
// (lib/meldungenFold, owner picks 24.12.2026). The phone sheets' gesture turned over
// (overlays/swipeDismiss) and smaller: the strip is 67px high where a sheet is half a screen, so the
// release is measured against its own height. A press on a button starts it too; the click such a
// swipe ends in is swallowed.

/** Travel before the strip follows the finger – above the 8px a tap may drift. */
const ENGAGE_PX = 10
/** Let go: pushed up by this part of its height, or flicked after a shorter push. */
const FOLD_PART = 0.4
const FLICK_PX = 16
/** px per ms */
const FLICK_VPX = 0.4
const SNAP_MS = 180
const FOLD_MS = 160

type Drag = { id: number; el: HTMLElement; x0: number; y0: number; engaged: boolean; up: number; samples: Sample[]; off: () => void }

/** Does a push of `up` px, let go at `v` px/ms (+ up), put a strip of height `h` aside? Never while
 *  the finger is already bringing it back. */
export const isFoldPush = (up: number, v: number, h: number) =>
  v > -FLICK_VPX && (up > h * FOLD_PART || (up > FLICK_PX && v > FLICK_VPX))

const atRest = (el: HTMLElement) => { el.style.transition = el.style.transform = el.style.opacity = el.style.pointerEvents = '' }

/** The strip and its sign take turns: the button that was pressed by KEYBOARD (`detail` 0) goes, so
 *  the focus goes on to the other one once it is there. A finger or a mouse left no focus to keep. */
export function handFocus(e: { detail: number }, to: '.ml-fold' | '.tb-sign') {
  if (e.detail === 0) requestAnimationFrame(() => document.querySelector<HTMLElement>(to)?.focus())
}

const leaving = new WeakSet<HTMLElement>()

/** Take the strip out upwards from where it stands, then `done`. The next press anywhere ends the
 *  way out at once: it is meant for the screen without the strip. */
export function foldAway(el: HTMLElement | null, done: () => void) {
  const ms = motionDuration(FOLD_MS)
  if (!el) { done(); return }
  // a row that came meanwhile keeps the strip: it stands in its place
  if (!ms) { atRest(el); done(); return }
  if (leaving.has(el)) return
  leaving.add(el)
  el.style.transition = `transform ${ms}ms var(--ease), opacity ${ms}ms var(--ease)`
  el.style.transform = 'translateY(-100%)'
  el.style.opacity = '0'
  el.style.pointerEvents = 'none'
  const end = () => {
    window.clearTimeout(timer)
    window.removeEventListener('pointerdown', end, true)
    leaving.delete(el)
    atRest(el)
    done()
  }
  const timer = window.setTimeout(end, ms)
  window.addEventListener('pointerdown', end, true)
}

/** The swipe, as handlers to spread on the strip. `null` while there is nowhere to put it. */
export function useSwipeFold(onFold: (() => void) | null) {
  const drag = useRef<Drag | null>(null)
  const drop = () => {
    const d = drag.current
    d?.off()
    drag.current = null
    return d
  }
  useEffect(() => () => { drop() }, [])
  if (!onFold) return {}

  const back = (el: HTMLElement) => {
    el.style.transition = `transform ${motionDuration(SNAP_MS)}ms var(--ease), opacity ${motionDuration(SNAP_MS)}ms var(--ease)`
    el.style.transform = el.style.opacity = ''
  }
  // a cancel is the browser taking the touch: never a decision
  const end = (e: PointerEvent) => {
    if (drag.current?.id !== e.pointerId) return
    const d = drop()
    if (!d?.engaged || !d.el.isConnected) return
    swallowNextClick(d.el)
    const v = -releaseVelocity([...d.samples, { t: e.timeStamp, y: e.clientY }])
    if (e.type === 'pointerup' && isFoldPush(d.up, v, d.el.offsetHeight)) foldAway(d.el, onFold)
    else back(d.el)
  }

  return {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      const el = e.currentTarget
      // the mouse has the arrow. A press in the menu of a row's button arrives here through React's
      // tree, but it is not on the strip.
      if (drag.current || e.pointerType === 'mouse' || !(e.target instanceof Node) || !el.contains(e.target)) return
      // a strip too long for the screen scrolls: the swipe is its own until the last row is in view
      if (el.scrollHeight - el.clientHeight - el.scrollTop > 1) return
      const x0 = e.clientX, y0 = e.clientY
      // iOS decides at the FIRST touchmove whether it pans the page: up is ours (as swipeDismiss)
      const claim = (t: TouchEvent) => {
        const p = t.touches[0]
        if (!drag.current || !t.cancelable || t.touches.length !== 1 || !p) return
        const up = y0 - p.clientY
        if (drag.current.engaged || (up > 0 && up >= Math.abs(p.clientX - x0))) t.preventDefault()
      }
      document.addEventListener('touchmove', claim, { passive: false })
      // on the window: the strip, or the pressed row, can go mid-press (its message ended), and the
      // finger then comes up on something else
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', end)
      const off = () => {
        document.removeEventListener('touchmove', claim)
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', end)
      }
      drag.current = { id: e.pointerId, el, x0, y0, engaged: false, up: 0, samples: [{ t: e.timeStamp, y: y0 }], off }
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const d = drag.current
      if (!d || d.id !== e.pointerId) return
      const up = d.y0 - e.clientY
      d.samples.push({ t: e.timeStamp, y: e.clientY })
      if (!d.engaged) {
        // downwards, or mostly sideways: not this gesture
        if (up < -2 || Math.abs(e.clientX - d.x0) > Math.abs(up)) { drop(); return }
        if (up < ENGAGE_PX) return
        d.engaged = true
        d.el.style.transition = 'none'
      }
      d.up = up - ENGAGE_PX
      const h = d.el.offsetHeight || 1
      d.el.style.transform = `translateY(${d.up >= 0 ? -d.up : rubberBand(-d.up, h)}px)`
      d.el.style.opacity = String(1 - Math.min(1, Math.max(0, d.up) / h))
    },
  }
}
