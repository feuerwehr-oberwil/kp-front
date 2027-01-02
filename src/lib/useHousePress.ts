import { useEffect, useRef, type PointerEvent, type RefObject } from 'react'
import type { Pt } from './footprint'
import { TILT_MAX, TILT_MIN, type HouseView } from './house'
import { useLatest } from './useLatest'

/** how far a finger moves before a press is more than a tap, and how much a px of it turns (radians) and tilts */
const DRAG_PX = 6, TURN_PER_PX = 0.005, TILT_PER_PX = 0.0022
/** how much a step of the wheel zooms; a pinch on a trackpad comes as a wheel with ctrl, in smaller steps */
const WHEEL = 0.0016, PINCH = 0.01

interface Hands {
  view: () => HouseView
  /** near: one finger moves the plan, as on the Karte. Else it turns the house */
  isNear: () => boolean
  /** the point of the open storey under a spot */
  under: (spot: Pt) => Pt
  /** that point stands under the spot `at`, at nearness `k` */
  hold: (point: Pt, at: Pt, k: number, turn?: number) => void
  zoomAt: (at: Pt, by: number) => void
  turn: (turn: number, tilt: number) => void
  /** the fingers are off */
  rest: () => void
  tap: (at: Pt) => void
}

const between = ([a, b]: Pt[]) => ({ middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] satisfies Pt, apart: Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1])), angle: Math.atan2(b[1] - a[1], b[0] - a[0]) })

/**
 * The hands on the house (lib/useHouseStage): a tap; one finger turns and tilts the whole house, and moves
 * the plan when near; two fingers zoom, move and turn at once; the wheel zooms, the right mouse button
 * always turns. Returns the handlers of the stage.
 */
export function useHousePress(stage: RefObject<HTMLElement | null>, hands: Hands) {
  const fingers = useRef(new Map<number, Pt>())
  const one = useRef<{ from: Pt; view: HouseView; point: Pt; moves: boolean } | null>(null)
  const two = useRef<{ apart: number; angle: number; view: HouseView; point: Pt } | null>(null)
  const moved = useRef(false)
  const spotOf = (e: { clientX: number; clientY: number }): Pt => {
    const at = stage.current?.getBoundingClientRect()
    return [e.clientX - (at?.left ?? 0), e.clientY - (at?.top ?? 0)]
  }
  /** what the fingers that are down now take hold of */
  const take = (turns = false) => {
    const down = [...fingers.current.values()], view = hands.view()
    one.current = two.current = null
    if (down.length === 1) one.current = { from: down[0], view, point: hands.under(down[0]), moves: hands.isNear() && !turns }
    if (down.length === 2) {
      const { middle, apart, angle } = between(down)
      moved.current = true
      two.current = { apart, angle, view, point: hands.under(middle) }
    }
  }
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (fingers.current.size > 1 || e.button === 1) return
    if (!fingers.current.size) moved.current = false
    fingers.current.set(e.pointerId, spotOf(e))
    e.currentTarget.setPointerCapture(e.pointerId)
    take(e.button === 2)
  }
  const onPointerMove = (e: PointerEvent) => {
    if (!fingers.current.has(e.pointerId)) return
    const here = spotOf(e), a = one.current, b = two.current
    fingers.current.set(e.pointerId, here)
    if (b) {
      const { middle, apart, angle } = between([...fingers.current.values()]), twist = angle - b.angle
      hands.hold(b.point, middle, (b.view.k * apart) / b.apart, b.view.turn + Math.atan2(Math.sin(twist), Math.cos(twist)))
    } else if (a) {
      const dx = here[0] - a.from[0], dy = here[1] - a.from[1]
      if (!moved.current && Math.hypot(dx, dy) < DRAG_PX) return
      moved.current = true
      if (a.moves) hands.hold(a.point, here, a.view.k)
      else hands.turn(a.view.turn - dx * TURN_PER_PX, Math.min(TILT_MAX, Math.max(TILT_MIN, a.view.tilt + dy * TILT_PER_PX)))
    }
  }
  const onPointerUp = (e: PointerEvent) => {
    if (!fingers.current.delete(e.pointerId)) return
    take()
    if (fingers.current.size) return
    if (moved.current || e.type !== 'pointerup' || e.button === 2) hands.rest()
    else hands.tap(spotOf(e))
  }
  const wheel = useLatest((e: WheelEvent) => {
    // else the page scrolls, or the browser zooms all of it
    e.preventDefault()
    if (!e.deltaY) return
    const by = Math.exp(-e.deltaY * (e.ctrlKey ? PINCH : WHEEL))
    hands.zoomAt(spotOf(e), by)
    // only on the way out: a trackpad comes near in steps so small that each would be taken back
    if (by < 1) hands.rest()
  })
  useEffect(() => {
    const el = stage.current
    const turn = (e: WheelEvent) => wheel.current(e), noMenu = (e: Event) => e.preventDefault()
    el?.addEventListener('wheel', turn, { passive: false })
    el?.addEventListener('contextmenu', noMenu)
    return () => { el?.removeEventListener('wheel', turn); el?.removeEventListener('contextmenu', noMenu) }
  }, [stage, wheel])
  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onLostPointerCapture: onPointerUp }
}
