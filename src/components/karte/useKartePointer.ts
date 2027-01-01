// «Karte & Objekte» — what the pointer is about to open (docs/karte-objekte.md · «Die Häuser»):
// the mouse's hover and the finger's hold, one highlight with two ways in – and whether a tap opens
// it at all, or was half of a double tap. All listen on the map's canvas container, added once when
// the map has settled (`watchHover`, `watchPress`), and call the handler of the latest render.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { MapRef } from 'react-map-gl/maplibre'
import { LONG_PRESS_MOVE_TOL_PX, LONG_PRESS_MS } from '../../lib/useLongPress'
import { useSingleTap } from '../../lib/useSingleTap'
import { buzz } from '../../lib/haptics'
import type { NamedPoint } from '../../lib/karte/places'
import { sameHover, type Hover } from '../../lib/karte/selection'
import type { LngLat } from '../../types'

/** how close (px) the mouse must come to a hydrant on the map to name it */
const HYDRANT_HOVER_PX = 14

/** The hydrant within HYDRANT_HOVER_PX of the mouse (`at`, canvas px; `c`, its lng/lat) */
function hydrantUnder(map: MapRef, at: { x: number; y: number }, c: LngLat, hydrants: readonly NamedPoint[]): string | null {
  // only the hydrants within the hover reach (degrees, with room for a turned map) are projected
  const edge = map.unproject([at.x + HYDRANT_HOVER_PX, at.y + HYDRANT_HOVER_PX])
  const reach = Math.max(Math.abs(edge.lng - c[0]), Math.abs(edge.lat - c[1])) * 1.5
  let best: string | null = null
  let bestPx: number = HYDRANT_HOVER_PX
  for (const h of hydrants) {
    if (Math.abs(h.coord[0] - c[0]) > reach || Math.abs(h.coord[1] - c[1]) > reach) continue
    const q = map.project(h.coord)
    const d = Math.hypot(q.x - at.x, q.y - at.y)
    if (d < bestPx) { bestPx = d; best = h.id }
  }
  return best
}

/**
 * The mouse and the trackpad only (owner, Karte Haus round 1). Touch never shows a hover state:
 * only `pointerType === 'mouse'` moves are read (a finger's tap also sends compat mouse events,
 * which never reach here). The pointer cursor stands over whatever a click opens — an object's
 * building, a plain building (`buildingAt`; a tag has its own) — and the normal one elsewhere and
 * while a tool takes the taps. Over a hydrant (`hydrants`: only while their layer is on) the label
 * says how far and which way it lies from the selected place — and it stays not clickable.
 * `shownHover` is the target (state: it changes rarely, and goes at once when a tool is armed
 * under a still mouse); the label (`tipRef`) follows the pointer by its style, inside `rootRef`,
 * so a mouse move re-renders nothing.
 */
export function useMapHover(p: {
  mapRef: RefObject<MapRef | null>
  rootRef: RefObject<HTMLDivElement | null>
  takesTaps: boolean
  hydrants: readonly NamedPoint[]
  buildingAt: (c: LngLat) => Hover | null
}) {
  const { mapRef, rootRef, takesTaps, hydrants, buildingAt } = p
  const [hover, setHover] = useState<Hover | null>(null)
  const hoverNow = useRef<Hover | null>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const placeTip = useCallback(() => {
    const el = tipRef.current, pt = pointer.current, root = rootRef.current
    if (!el || !pt || !root) return
    const r = root.getBoundingClientRect()
    const x = pt.x - r.left, y = pt.y - r.top
    const left = x + 16 + el.offsetWidth > r.width - 8 ? x - el.offsetWidth - 12 : x + 16
    const top = y + 18 + el.offsetHeight > r.height - 8 ? y - el.offsetHeight - 12 : y + 18
    el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
  }, [rootRef])
  const onHoverMove = (e: PointerEvent | null) => {
    const map = mapRef.current
    const canvas = map && typeof map.getCanvas === 'function' ? map.getCanvas() : null
    let next: Hover | null = null
    pointer.current = e ? { x: e.clientX, y: e.clientY } : null
    // over the canvas itself, no button held (a pan), no tool taking the taps
    if (map && canvas && e && e.target === canvas && !e.buttons && !takesTaps) {
      const r = canvas.getBoundingClientRect()
      const at = { x: e.clientX - r.left, y: e.clientY - r.top }
      const ll = map.unproject([at.x, at.y])
      const c: LngLat = [ll.lng, ll.lat]
      const hy = hydrants.length ? hydrantUnder(map, at, c, hydrants) : null
      next = hy ? { kind: 'hydrant', id: hy } : buildingAt(c)
    }
    if (canvas) canvas.style.cursor = next && next.kind !== 'hydrant' ? 'pointer' : 'default'
    if (!sameHover(hoverNow.current, next)) { hoverNow.current = next; setHover(next) }
    placeTip()
  }
  const hoverMove = useRef(onHoverMove)
  useEffect(() => { hoverMove.current = onHoverMove })
  const watchingHover = useRef(false)
  const watchHover = useCallback(() => {
    const map = mapRef.current?.getMap?.()
    if (!map || typeof map.getCanvasContainer !== 'function' || watchingHover.current) return
    watchingHover.current = true
    const box = map.getCanvasContainer()
    let frame = 0
    let last: PointerEvent | null = null
    box.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse') return
      last = e
      frame ||= requestAnimationFrame(() => { frame = 0; hoverMove.current(last) })
    })
    box.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hoverMove.current(null) })
  }, [mapRef])
  // a tool armed under a still mouse: the hover goes at once, not on the next move
  const shownHover = takesTaps ? null : hover
  // the label's place, after the render that changed what it says (it is only mounted with a text)
  useLayoutEffect(() => { placeTip() }, [shownHover, placeTip])
  return { shownHover, tipRef, watchHover }
}

/** What a tap on the map is about: the spot, or an object's own dot or name tag */
export type MapTap = { at: LngLat } | { objectId: string }

/**
 * The finger's hold (owner, review round 7, points 7 + 11). A touch has no hover, so until the
 * finger lifted nothing on screen said WHAT it was about to open («highlight the building outlines
 * on hold so we know what we're pressing before we let go»). Now the press itself answers
 * (`pressed`), with the mouse's own outline:
 *  · a building or an object (`buildingAt`, a dot, a tag) lights up while the finger is down, and a
 *    short press opens it on the release;
 *  · past the long press (lib/useLongPress · LONG_PRESS_MS, the OFFER window of lib/holdTimings) a
 *    pin drops where the finger is (`dropPin`), on free map and on a building alike: no button sets
 *    one, so a roof or an entrance has only this. The pin's card has the row that opens the building.
 * A mouse has no hold: its right click sets the pin (a right-drag turns the map and sets none).
 * Nothing of it while a tool takes the taps (`takesTaps`): holding a measure node is how Messen
 * removes it (MapView · vertexPress). Any movement past the drag tolerance is a pan and cancels
 * both — the map must stay a map.
 *
 * `swallowClick()` is the first question of the map's click handler and of a dot's or tag's: the
 * release after a hold that dropped a pin may still click, on both of them, and that would replace
 * the pin. True until the next press.
 *
 * ⚠️ The finger's own times decide (`undoPin`): on a busy device the release of a short press, or the
 * start of a pan, waits behind the timer that dropped the pin. It is taken back then.
 *
 * `singleTap(tap)` hands a tap to `openTap` only when no second press follows (lib/useSingleTap):
 * a double tap and tap-and-drag are the map's zoom and may not open, switch or close anything. Such
 * a second press lights nothing and sets no pin.
 */
export function useMapPress(p: {
  mapRef: RefObject<MapRef | null>
  takesTaps: boolean
  buildingAt: (c: LngLat) => Hover | null
  dropPin: (c: LngLat) => void
  undoPin: () => void
  openTap: (tap: MapTap) => void
}) {
  const { mapRef, takesTaps, buildingAt, dropPin, undoPin, openTap } = p
  const [pressed, setPressed] = useState<Hover | null>(null)
  /** set while the hold has already answered this press */
  const heldClick = useRef(false)
  const { down: tapDown, up: tapUp, tap: singleTap, drop: dropTap } = useSingleTap(openTap, () => mapRef.current?.getMap?.()?.getCanvasContainer?.())
  const taps = useRef({ tapDown, tapUp, dropTap })
  /** What this press means, decided the moment the finger lands: what its hold does, or `null` =
   *  not ours (a mouse, an armed tool) */
  const onPressDown = (e: PointerEvent): (() => void) | null => {
    const map = mapRef.current
    const canvas = map && typeof map.getCanvas === 'function' ? map.getCanvas() : null
    // touch/pen only (a mouse has the hover), and never under a tool that takes the map's taps
    if (!map || !canvas || takesTaps) return null
    if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return null
    // an object's dot or tag lights that object; it stays lit while the tap waits
    const objectId = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-object]')?.dataset.object : undefined
    const r = canvas.getBoundingClientRect()
    const ll = map.unproject([e.clientX - r.left, e.clientY - r.top])
    const c: LngLat = [ll.lng, ll.lat]
    // under another marker (a vehicle) nothing is lit: its short press is its own
    const hit: Hover | null = objectId ? { kind: 'object', id: objectId, ring: null } : e.target === canvas ? buildingAt(c) : null
    if (hit) setPressed(hit)
    // the release that follows the hold is not a tap any more
    return () => { heldClick.current = true; setPressed(null); dropPin(c); buzz() }
  }
  /** the mouse's right click, wherever it lands but under a tool */
  const onRightClick = (c: LngLat) => { if (!takesTaps) dropPin(c) }
  const pressDown = useRef(onPressDown)
  const rightClick = useRef(onRightClick)
  const undo = useRef(undoPin)
  useEffect(() => { pressDown.current = onPressDown; rightClick.current = onRightClick; undo.current = undoPin })
  const watchingPress = useRef(false)
  const watchPress = useCallback(() => {
    const map = mapRef.current?.getMap?.()
    if (!map || typeof map.getCanvasContainer !== 'function' || watchingPress.current) return
    watchingPress.current = true
    const box = map.getCanvasContainer()
    /** the press under way; `ours`: it lit a building or may set a pin */
    let live: { x: number; y: number; at: number; timer: number; held: boolean; ours: boolean } | null = null
    const unlight = () => setPressed((v) => (v ? null : v))
    let mouse = false
    /** the pin of this press came too early: it was no hold (`e`: what was queued behind the timer) */
    const takeBack = (e: PointerEvent) => {
      if (!live?.held || !heldClick.current || e.timeStamp - live.at >= LONG_PRESS_MS) return
      heldClick.current = false
      undo.current()
    }
    const end = () => {
      if (live) { clearTimeout(live.timer); live = null }
      unlight()
    }
    box.addEventListener('pointerdown', (e) => {
      end()
      mouse = e.pointerType === 'mouse'
      heldClick.current = false // a hold whose click never came swallows no later tap
      if (e.isPrimary === false) return // a second finger: the pair zooms or turns the map, and holds nothing
      if (e.button) return // a right click is no half of a double tap
      const press = taps.current.tapDown(e) ? null : pressDown.current(e)
      const down = { x: e.clientX, y: e.clientY, at: e.timeStamp, held: false, ours: !!press, timer: window.setTimeout(() => { down.held = true; press?.() }, LONG_PRESS_MS) }
      live = down
    })
    // past the tolerance the finger is panning, not pressing: the pin disarms and the lit
    // outline goes out, or the map would answer a drag with a selection
    box.addEventListener('pointermove', (e) => {
      if (live && Math.hypot(e.clientX - live.x, e.clientY - live.y) > LONG_PRESS_MOVE_TOL_PX) { takeBack(e); end() }
    })
    box.addEventListener('pointerup', (e) => {
      takeBack(e)
      if (!live || live.held) { end(); return }
      clearTimeout(live.timer)
      live = null
      // the outline stands while the tap waits, so the wait does not read as a missed tap
      taps.current.tapUp(e, unlight)
    })
    box.addEventListener('pointercancel', end)
    // Android answers a long press with its own context menu — ours is the pin (lib/holdTooltip
    // does the same for the buttons it explains)
    box.addEventListener('contextmenu', (e) => { if (live?.ours || heldClick.current) e.preventDefault() })
    // maplibre's own event: it stays silent after a right-drag
    map.on('contextmenu', (e) => {
      if (!mouse) return
      e.preventDefault()
      taps.current.dropTap() // a left click just before it
      rightClick.current([e.lngLat.lng, e.lngLat.lat])
    })
  }, [mapRef])
  const swallowClick = () => heldClick.current
  return { pressed, watchPress, swallowClick, singleTap }
}
