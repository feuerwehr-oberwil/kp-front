import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { motionDuration } from './reducedMotion'
import { releaseVelocity, rubberBand, swallowNextClick, type Sample } from './overlays/swipeDismiss'

// The Meldeleiste goes INTO the top bar, the way it came: by its arrow or by a swipe
// (lib/meldungenFold). Up where it hangs under the bar, left where it stands beside it on a wide
// screen (lib/stripPlace). The phone sheets' gesture (overlays/swipeDismiss) and smaller: the strip is
// 67px high where a sheet is half a screen, so the release is measured against its own height – or,
// beside the bar, against SIDE_PX. A press on a button starts it too; the click such a swipe ends in
// is swallowed.

/** Travel before the strip follows the finger – above the 8px a tap may drift. */
const ENGAGE_PX = 10
/** Let go: pushed by this part of its way out, or flicked after a shorter push. */
const FOLD_PART = 0.4
const FLICK_PX = 16
/** px per ms */
const FLICK_VPX = 0.4
/** The way out beside the bar: the strip is far wider than a finger's swipe. */
const SIDE_PX = 160
const SNAP_MS = 180
const FOLD_MS = 160

/** `push` = px towards the bar. */
type Drag = { id: number; el: HTMLElement; beside: boolean; x0: number; y0: number; engaged: boolean; push: number; samples: Sample[]; off: () => void }

/** Does a push of `push` px towards the bar, let go at `v` px/ms, put a strip away whose way out is
 *  `size` px? Never while the finger is already bringing it back. */
export const isFoldPush = (push: number, v: number, size: number) =>
  v > -FLICK_VPX && (push > size * FOLD_PART || (push > FLICK_PX && v > FLICK_VPX))

const isBeside = (el: HTMLElement) => el.dataset.beside !== undefined
const wayOut = (el: HTMLElement, beside: boolean) => (beside ? SIDE_PX : el.offsetHeight || 1)
const shift = (beside: boolean, px: number) => `translate${beside ? 'X' : 'Y'}(${px}px)`

const atRest = (el: HTMLElement) => { el.style.transition = el.style.transform = el.style.opacity = el.style.pointerEvents = '' }

/** The strip and its sign take turns: the button that was pressed by KEYBOARD (`detail` 0) goes, so
 *  the focus goes on to the other one once it is there. A finger or a mouse left no focus to keep. */
export function handFocus(e: { detail: number }, to: '.ml-fold' | '.tb-sign') {
  if (e.detail === 0) requestAnimationFrame(() => document.querySelector<HTMLElement>(to)?.focus())
}

const leaving = new WeakSet<HTMLElement>()

/** Take the strip out into the bar from where it stands (a swipe keeps its own way), then `done`. The next press anywhere ends the
 *  way out at once: it is meant for the screen without the strip. */
export function foldAway(el: HTMLElement | null, done: () => void, beside = !!el && isBeside(el)) {
  const ms = motionDuration(FOLD_MS)
  if (!el) { done(); return }
  // a row that came meanwhile keeps the strip: it stands in its place
  if (!ms) { atRest(el); done(); return }
  if (leaving.has(el)) return
  leaving.add(el)
  el.style.transition = `transform ${ms}ms var(--ease), opacity ${ms}ms var(--ease)`
  el.style.transform = shift(beside, -wayOut(el, beside))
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
    const v = -releaseVelocity([...d.samples, { t: e.timeStamp, y: d.beside ? e.clientX : e.clientY }])
    if (e.type === 'pointerup' && isFoldPush(d.push, v, wayOut(d.el, d.beside))) foldAway(d.el, onFold, d.beside)
    else back(d.el)
  }

  return {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      const el = e.currentTarget
      // the mouse has the arrow. A press in the menu of a row's button arrives here through React's
      // tree, but it is not on the strip.
      if (drag.current || e.pointerType === 'mouse' || !(e.target instanceof Node) || !el.contains(e.target)) return
      const beside = isBeside(el)
      // a strip too long for the screen scrolls: the swipe up is its own until the last row is in view
      if (!beside && el.scrollHeight - el.clientHeight - el.scrollTop > 1) return
      const x0 = e.clientX, y0 = e.clientY
      // iOS decides at the FIRST touchmove whether it pans the page: towards the bar is ours (as swipeDismiss)
      const claim = (t: TouchEvent) => {
        const p = t.touches[0]
        if (!drag.current || !t.cancelable || t.touches.length !== 1 || !p) return
        const up = y0 - p.clientY, left = x0 - p.clientX
        const [push, across] = beside ? [left, up] : [up, left]
        if (drag.current.engaged || (push > 0 && push >= Math.abs(across))) t.preventDefault()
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
      drag.current = { id: e.pointerId, el, beside, x0, y0, engaged: false, push: 0, samples: [{ t: e.timeStamp, y: beside ? x0 : y0 }], off }
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const d = drag.current
      if (!d || d.id !== e.pointerId) return
      const up = d.y0 - e.clientY, left = d.x0 - e.clientX
      const [push, across] = d.beside ? [left, up] : [up, left]
      d.samples.push({ t: e.timeStamp, y: d.beside ? e.clientX : e.clientY })
      if (!d.engaged) {
        // away from the bar, or mostly across: not this gesture
        if (push < -2 || Math.abs(across) > Math.abs(push)) { drop(); return }
        if (push < ENGAGE_PX) return
        d.engaged = true
        d.el.style.transition = 'none'
      }
      d.push = push - ENGAGE_PX
      const size = wayOut(d.el, d.beside)
      d.el.style.transform = shift(d.beside, d.push >= 0 ? -d.push : rubberBand(-d.push, size))
      d.el.style.opacity = String(1 - Math.min(1, Math.max(0, d.push) / size))
    },
  }
}
