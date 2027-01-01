import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import type { LngLat } from '../types'
import type { Pt } from './footprint'
import type { GeorefFit } from './georef'
import { between, cameraFromAbove, houseCamera, HOUSE_TURN, storeyAt, type House, type HouseInk, type HouseRiser, type HouseStorey } from './house'
import { outlineOf, paintHouse, placeMarks, type Look, type Placed } from './housePaint'
import { freeCanvas, type HousePicture } from './housePicture'
import { glide, prefersReducedMotion } from './reducedMotion'
import { useLatest } from './useLatest'

/** where a point of the earth stands on the screen (client px) – the Karte the house was opened from */
export type MapSpot = (at: LngLat) => Pt | null

/** The room the head, the rails and the bottom row take. `sideways`: a phone held sideways, with the chips
 *  left of this many px – the list stands right of them, and the switch beside the house, not over it. */
export interface HouseInset { top: number; bottom: number; right: number; sideways?: number }

/** the Karte a house is opened from, and where a storey tile lies on the ground */
export interface HouseFrom { spot: MapSpot; fit: GeorefFit }

/** how far a finger moves before a press is a turn, and how much a px of it turns (radians) */
const DRAG_PX = 6, TURN_PER_PX = 0.005
const RISE_MS = 420, OPEN_MS = 260, WAIT_MS = 300

/**
 * The house on its stage (components/BuildingHouse): the camera and its ways – rising when it opens,
 * making room over another storey, turning under a finger – and the tap that opens a storey. It paints
 * (lib/housePaint) when something moved or changed, and never otherwise.
 */
export function useHouseStage({ house, pictures, marks, ink, risers, open, night, board, inset, phone, sheet, from, resetRef, onTurned, onOpen }: {
  house: House
  pictures: ReadonlyMap<string, HousePicture>
  /** in the order of the mark layer's children */
  marks: readonly Placed[]
  ink: readonly HouseInk[]
  risers: readonly HouseRiser[]
  open: number
  night: boolean
  /** another one = the marks were drawn anew and stand at no place yet */
  board: unknown
  inset: HouseInset
  phone: boolean
  /** the width a shape is laid out at (housePaint · placeMarks) */
  sheet: number
  from?: HouseFrom | null
  resetRef: RefObject<(() => void) | null>
  onTurned: (turned: boolean) => void
  onOpen: (storey: number) => void
}) {
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const markLayer = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  /** the room, and where in it the storey list ends: the house stands right of it */
  const [size, setSize] = useState({ w: 0, h: 0, list: 0 })
  useLayoutEffect(() => {
    const el = stage.current, beside = list.current
    if (!el || !beside) return
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight, list: beside.offsetLeft + beside.offsetWidth })
    const ro = new ResizeObserver(measure)
    ro.observe(el); ro.observe(beside); measure()
    return () => ro.disconnect()
  }, [])

  // ── what is on the screen ──
  const look = useRef<Look | null>(null)
  const turn = useRef(HOUSE_TURN)
  const stop = useRef<(() => void) | null>(null)
  // on a phone the switch stands over the house, elsewhere beside it; the hint has its line under it
  const lane = { left: size.list + (phone ? 12 : 24), right: size.w - inset.right - (phone ? 12 : 24), top: inset.top + (inset.sideways ? 4 : phone ? 64 : 16), bottom: size.h - inset.bottom - (phone ? 16 : 32) }
  const aim = (): Look => ({
    cam: houseCamera(house, lane, turn.current, open),
    ghost: house.storeys.map((st) => (st.floor > open ? 1 : 0)),
  })
  const paint = useLatest(() => {
    const el = canvas.current, now = look.current
    if (!el || !now || !size.w || !size.h) return
    paintHouse(el, size, { house, pictures, ink, risers, open, night, ...now })
    placeMarks(markLayer.current, marks, house, now.cam, open, sheet)
  })
  const go = (to: Look, ms: number, start = look.current) => {
    stop.current?.()
    stop.current = null
    const land = () => { look.current = to; paint.current() }
    if (!start || !ms) { land(); return }
    stop.current = glide(ms, (t) => {
      look.current = { cam: between(start.cam, to.cam, t), ghost: to.ghost.map((g, i) => (start.ghost[i] ?? 0) + (g - (start.ghost[i] ?? 0)) * t) }
      paint.current()
    }, land)
  }
  /** flat on the ground: on the Karte where the house stands there, else where it will stand */
  const flat = (to: Look): Look => {
    const ghost = to.ghost.map(() => 0), at = stage.current?.getBoundingClientRect()
    if (from && at) {
      const spot = (x: number, y: number) => { const g = from.fit.toMap({ x, y }), p = from.spot([g.lng, g.lat]); return p && ([p[0] - at.left, p[1] - at.top] satisfies Pt) }
      const o = spot(0, 0), across = spot(1, 0)
      const cam = o && across && cameraFromAbove(house, o, across)
      // the building is in sight there, and big enough to be seen
      if (cam && cam.cx > 0 && cam.cy > 0 && cam.cx < at.width && cam.cy < at.height && cam.s > 8 && cam.s < 8 * to.cam.s) return { cam, ghost }
    }
    return { cam: { ...to.cam, s: to.cam.s * 0.8, tilt: 1, turn: 0, z: to.cam.z.map(() => 0), wall: 0 }, ghost }
  }

  // it rises with its first plan in it, or without one where that takes long
  const [waited, setWaited] = useState(prefersReducedMotion)
  useEffect(() => { const t = setTimeout(() => setWaited(true), WAIT_MS); return () => clearTimeout(t) }, [])
  const risen = waited || pictures.size > 0
  const stood = useRef<{ open: number; house: House } | null>(null)
  const { left, right, top, bottom } = lane
  const settle = useLatest(() => {
    if (!size.w || !size.h) return
    const was = stood.current, to = aim()
    if (!was && !risen) { look.current = flat(to); paint.current(); return }
    stood.current = { open, house }
    if (was) go(to, was.open !== open ? OPEN_MS : 0)
    else go(to, RISE_MS, look.current ?? flat(to))
  })
  useLayoutEffect(() => { settle.current() }, [settle, house, open, size, left, right, top, bottom, risen])
  useLayoutEffect(() => { paint.current() }, [paint, marks, ink, risers, night, pictures, board])
  useEffect(() => {
    const el = canvas.current
    return () => { stop.current?.(); if (el) freeCanvas(el) }
  }, [])
  useEffect(() => {
    resetRef.current = () => { turn.current = HOUSE_TURN; go(aim(), OPEN_MS); onTurned(false) }
    return () => { resetRef.current = null }
  })
  // a long list keeps the open storey in view
  useEffect(() => { list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' }) }, [open])

  // ── tap and turn ──
  const held = useRef<{ id: number; x: number; turn: number; moved: boolean } | null>(null)
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (held.current || e.button !== 0) return
    held.current = { id: e.pointerId, x: e.clientX, turn: turn.current, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const move = (e: PointerEvent) => {
    const p = held.current
    if (!p || p.id !== e.pointerId) return
    const dx = e.clientX - p.x
    if (!p.moved && Math.abs(dx) < DRAG_PX) return
    if (!p.moved) { p.moved = true; onTurned(true) }
    turn.current = p.turn - dx * TURN_PER_PX
    go(aim(), 0)
  }
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const p = held.current
    if (!p || p.id !== e.pointerId) return
    held.current = null
    if (p.moved || e.type === 'pointercancel' || !look.current) return
    const at = e.currentTarget.getBoundingClientRect()
    const outline = (st: HouseStorey) => st.drawings.map((d) => outlineOf(d))
    const hit = storeyAt(look.current.cam, house, [e.clientX - at.left, e.clientY - at.top], open, outline)
    if (hit != null && hit !== open) onOpen(hit)
  }

  return {
    stage, canvas, markLayer, list,
    /** the free area: how high it is, and how far the house's own lane stays from the sides */
    room: { height: Math.max(0, size.h - inset.top - inset.bottom), left, right: size.w - right },
    press: { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up },
  }
}
