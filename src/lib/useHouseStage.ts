import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { LngLat } from '../types'
import type { Pt } from './footprint'
import type { GeorefFit } from './georef'
import { between, cameraFromAbove, HOUSE_VIEW, pointUnder, storeyAt, viewCamera, viewHolding, type House, type HouseInk, type HouseRiser, type HouseView } from './house'
import { outlineOf, paintHouse, placeMarks, placeNames, SIDE_GLYPHS, SIDE_NAMES, type Look, type Placed } from './housePaint'
import { freeCanvas, type HousePicture } from './housePicture'
import { glide, prefersReducedMotion } from './reducedMotion'
import { useHousePress } from './useHousePress'
import { useSharpStorey } from './useHousePictures'
import { useLatest } from './useLatest'

/** where a point of the earth stands on the screen (client px) – the Karte the house was opened from */
export type MapSpot = (at: LngLat) => Pt | null

/** The room the head, the rails and the bottom row take. `sideways`: a phone held sideways, with the chips
 *  left of this many px – the list stands right of them, and the switch beside the house, not over it. */
export interface HouseInset { top: number; bottom: number; right: number; sideways?: number }

/** the Karte a house is opened from, and where a storey tile lies on the ground */
export interface HouseFrom { spot: MapSpot; fit: GeorefFit }

/** what the board's «Einpassen» and zoom keys do to the house */
export interface HouseControls { reset: () => void; zoom: (by: number) => void }

/** the room that stands beside the storey list for the names of the storeys and of the symbols; with less,
 *  neither is written and the house keeps the width */
const ROOMY = 600, NAMES = 76
/** nearer than `in` the plan is read: it gets sharp, and the storeys over it turn clear. Until `out`, so
 *  that the two do not take turns under a finger; below `rest` it is the whole house again */
const NEAR = { in: 1.6, out: 1.3, rest: 1.08 }
const RISE_MS = 420, OPEN_MS = 260, WAIT_MS = 300

/**
 * The house on its stage (components/BuildingHouse): the camera and its ways – rising when it opens,
 * making room over another storey, turning and coming near under the fingers (lib/useHousePress). It paints
 * (lib/housePaint) when something moved or changed, and never otherwise.
 */
export function useHouseStage({ house, pictures, marks, ink, risers, open, night, board, inset, phone, sheet, from, viewRef, controlsRef, onTurned, onOpen }: {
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
  /** how the house was looked at last, kept by the board: a house that comes back stands as it was left */
  viewRef: RefObject<HouseView | null>
  controlsRef: RefObject<HouseControls | null>
  onTurned: (turned: boolean) => void
  onOpen: (storey: number) => void
}) {
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const markLayer = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const names = useRef<HTMLDivElement>(null)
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

  /** someone reads the open storey: it gets a sharp picture, and the storeys over it turn clear */
  const [near, setNear] = useState(false)
  const sharp = useSharpStorey(house, open, near)

  // ── what is on the screen ──
  const look = useRef<Look | null>(null)
  const view = () => viewRef.current ?? HOUSE_VIEW
  const stop = useRef<(() => void) | null>(null)
  // on a phone the switch stands over the house, elsewhere beside it; the hint has its line under it
  const edge = { left: size.list + (phone ? 12 : 24), right: size.w - inset.right - (phone ? 12 : 24), top: inset.top + (inset.sideways ? 4 : phone ? 64 : 16), bottom: size.h - inset.bottom - (phone ? 16 : 32) }
  const roomy = edge.right - edge.left >= ROOMY
  // the rows' room is kept without a row too: the first symbol must not move the house
  const lane = { ...edge, left: edge.left + (roomy ? NAMES : 0), right: edge.right - (roomy ? SIDE_NAMES : SIDE_GLYPHS) }
  // the rows begin under the switch «Blätter | 3D»
  const side = { ...edge, sight: edge.top, top: Math.max(edge.top, inset.top + (inset.sideways ? 0 : 64)), names: roomy }
  const aim = (): Look => ({
    cam: viewCamera(house, lane, view(), open),
    ghost: house.storeys.map((st) => (st.floor > open ? 1 : 0)),
  })
  const paint = useLatest(() => {
    const el = canvas.current, now = look.current
    if (!el || !now || !size.w || !size.h) return
    const leaders = placeMarks(markLayer.current, marks, house, now.cam, open, sheet, side)
    paintHouse(el, size, { house, pictures, ink, risers, open, night, near, sharp, leaders, names: placeNames(names.current, house, now.cam, edge), ...now })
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
  /** looks at the house another way, at once under a finger, else in `ms` */
  const see = (to: HouseView, ms = 0) => {
    viewRef.current = to
    onTurned(to !== HOUSE_VIEW)
    const nearer = to.k > (near ? NEAR.out : NEAR.in)
    if (nearer !== near) setNear(nearer)
    go(aim(), ms)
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
    else if (viewRef.current) see(viewRef.current)
    else go(to, RISE_MS, look.current ?? flat(to))
  })
  useLayoutEffect(() => { settle.current() }, [settle, house, open, size, left, right, top, bottom, risen])
  useLayoutEffect(() => { paint.current() }, [paint, marks, ink, risers, night, pictures, sharp, near, board])
  useEffect(() => {
    const el = canvas.current
    return () => { stop.current?.(); if (el) freeCanvas(el) }
  }, [])
  const under = (spot: Pt) => pointUnder(house, look.current?.cam ?? aim().cam, open, spot)
  /** the point that was taken stands under the finger, at the nearness `k` */
  const hold = (point: Pt, at: Pt, k: number, turn = view().turn) => see(viewHolding(house, lane, { ...view(), turn }, open, point, at, k))
  const zoomAt = (at: Pt, by: number) => hold(under(at), at, view().k * by)
  /** nearly the whole house: then all of it, in the middle */
  const rest = () => { const { k, focus } = view(); if (focus && k < NEAR.rest) see({ ...view(), k: 1, focus: null }, OPEN_MS) }
  useEffect(() => {
    controlsRef.current = {
      reset: () => see(HOUSE_VIEW, OPEN_MS),
      zoom: (by) => { zoomAt([(lane.left + lane.right) / 2, (lane.top + lane.bottom) / 2], by); rest() },
    }
    return () => { controlsRef.current = null }
  })
  // a long list keeps the open storey in view
  useEffect(() => { list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' }) }, [open])

  const press = useHousePress(stage, {
    view, isNear: () => view().k >= NEAR.rest, under, hold, zoomAt, rest,
    turn: (turn, tilt) => see({ ...view(), turn, tilt }),
    tap: (at) => {
      const hit = look.current && storeyAt(look.current.cam, house, at, open, (st) => st.drawings.map(outlineOf))
      if (hit != null && hit !== open) onOpen(hit)
    },
  })

  return {
    stage, canvas, markLayer, list, names, press,
    /** there is room to write the names of storeys and symbols */
    roomy, near,
    /** the free area: how high it is, and how far the house's own lane stays from the sides */
    room: { height: Math.max(0, size.h - inset.top - inset.bottom), left, right: size.w - right },
  }
}
