/**
 * The Gebäude as ONE house (components/BuildingHouse, docs/plans-and-buildings.md · The house): the
 * storeys of a plan pack over each other, seen from the side. Pure geometry, no DOM.
 *
 * Units: TILE WIDTHS. A mark is stored as x = fraction of the board's width, y = fraction of its
 * storey tile's height; here both are measured in tile widths (`onPlane`), so the plane is isotropic.
 * The camera turns that plane (`turn`), flattens it (`tilt`, 1 = seen from straight above, which is
 * how the Karte sees it) and lifts each storey by `z` screen px.
 */
import type { BoardAnno, BoardPoint, BuildingDoc, TrailPoint, Trupp } from '../types'
import type { FloorPackView } from './floorPackBinding'
import { activeViewDeg, buildView, fpBoxFrac, type Pt } from './footprint'
import { packFrameRing, packPagePlacement, regionCorners } from './stackFit'
import { appConfig } from '../config/appConfig'
import { resolvePlanAnnos } from './lineAttachments'
import { stackInstances } from './stackFloors'
import { circleRing, enclosesSection, inSection, storeySections, type Section } from './storeyClip'
import { shownTeamColor } from './teamColors'
import { truppOut } from './truppPhase'
import type { TruppTrail } from './truppTrails'
import { floorSections, tileAspectOf } from './whiteboard'

/** one drawing of a storey: the picture to fetch, and where its (0,0), (1,0), (0,1) lie on the plane */
export interface HouseDrawing {
  key: string
  url: string
  clip: [number, number, number, number]
  /** height / width of the drawing on its page */
  shape: number
  corners: [Pt, Pt, Pt]
}
export interface HouseStorey {
  floor: number
  drawings: HouseDrawing[]
  /** what of the plane the storey shows – its ink is cut to it, as on the sheet (lib/storeyClip) */
  section: Section
}
export interface House {
  /** lowest first, the order they are painted in */
  storeys: HouseStorey[]
  /** the box every storey stands in, centred on `pivot` */
  w: number
  h: number
  pivot: Pt
  /** a tile's height in tile widths */
  tileAR: number
}

/**
 * The house of a stack, or null where the sheets are all there is: a building drawn from an outline,
 * a single storey, a storey without a plan, or a drawing that no join ties to the others
 * (`FloorPackView.joined`) – its place over the storey below would be a guess.
 */
export function houseOf(building: BuildingDoc | null, pack: FloorPackView | null | undefined): House | null {
  if (!building?.pack || !pack?.joined || building.floors.length < 2) return null
  const { aspect } = building.pack
  const floors = [...building.floors].sort((a, b) => a - b)
  if (floors.some((f) => !pack.tiles[f]?.length)) return null
  const tileAR = tileAspectOf(building)
  const view = buildView(packFrameRing(building.pack), activeViewDeg(building))
  const { rw, rh } = fpBoxFrac(view.aspect, 1, floors.length * tileAR, floors.length)
  const box = { w: rw, h: rh * tileAR }
  const placed = floors.map((f) => pack.tiles[f].map((t) => regionCorners(packPagePlacement(view, aspect, t), t.clip)))
  const sections = storeySections({ tiles: floors.map((floor) => ({ floor, x: 0, y: 0 })), w: 1, h: tileAR, box, drawings: (f) => placed[floors.indexOf(f)] ?? [] })
  const plane = ([u, v]: Pt): Pt => [(1 - box.w) / 2 + u * box.w, (tileAR - box.h) / 2 + v * box.h]
  return {
    w: box.w, h: box.h, pivot: [0.5, tileAR / 2], tileAR,
    storeys: floors.map((floor, at) => ({
      floor, section: sections.get(floor) ?? [],
      drawings: pack.tiles[floor].map((t, i) => {
        const [o, x, y] = placed[at][i]
        return {
          key: `${floor}:${t.part}`, url: t.url, clip: t.clip,
          shape: (t.clip[3] - t.clip[1]) / ((t.clip[2] - t.clip[0]) * aspect),
          corners: [plane(o), plane(x), plane(y)],
        }
      }),
    })),
  }
}

/** a stored point on the plane */
export const onPlane = (house: Pick<House, 'tileAR'>, x: number, y: number): Pt => [x, y * house.tileAR]

/** How big the pictures of a house may be, together and each (long side). Nine storeys at 4 bytes a
 *  pixel are 24 MB: an old iPad closes a tab that takes much more. See `SHARP_PIXELS` for the one that is read. */
export const PICTURE_PIXELS = 6_000_000
export const PICTURE_SIDE = 1024
/** …and of the open storey's own, which is there only while someone is near: 16 MB more */
export const SHARP_PIXELS = 4_000_000
export const SHARP_SIDE = 2560
/** the long side for one of `count` drawings of this shape (height / width) */
export function pictureSide(count: number, shape: number, pixels = PICTURE_PIXELS, most = PICTURE_SIDE): number {
  const long = Math.max(shape, 1 / shape)
  return Math.min(most, Math.floor(Math.sqrt((pixels / Math.max(1, count)) * long)))
}

export interface Camera {
  /** where the pivot of the ground plane stands, screen px */
  cx: number
  cy: number
  /** px per tile width */
  s: number
  /** radians */
  turn: number
  tilt: number
  /** how far up each storey stands, in the order of `House.storeys` */
  z: number[]
  /** how high the walls of the open storey stand, px */
  wall: number
}
/** a free area on the screen */
export interface Lane { left: number; top: number; right: number; bottom: number }

/** How a person looks at the house. `k` = how near, 1 is the whole house; `focus` = the point of the open
 *  storey in the middle of the lane, null where the whole house stands in it. */
export interface HouseView { turn: number; tilt: number; k: number; focus: Pt | null }
/** the view a house opens with */
export const HOUSE_VIEW: HouseView = { turn: -0.62, tilt: 0.52, k: 1, focus: null }
/** the nearest, and the flattest and the steepest look from above */
export const NEAREST = 8
export const TILT_MIN = 0.32, TILT_MAX = 1
/** the room over the open storey, and under the storeys above it, in gaps between two closed ones */
const OPEN_GAP = 4, ABOVE_GAP = 0.8
/** the smallest gap that still shows each storey's edge (px), and the largest as a share of the house's width */
const GAP_MIN = 14, GAP_MAX = 0.1

export function project(cam: Camera, house: Pick<House, 'pivot'>, [x, y]: Pt, z: number): Pt {
  const c = Math.cos(cam.turn), q = Math.sin(cam.turn), X = x - house.pivot[0], Y = y - house.pivot[1]
  return [cam.cx + (X * c - Y * q) * cam.s, cam.cy + (X * q + Y * c) * cam.s * cam.tilt - z]
}

/** the point of the plane that stands at a spot of the screen, on a storey standing `z` up – the way back
 *  from `project` */
export function unproject(cam: Camera, house: Pick<House, 'pivot'>, [x, y]: Pt, z: number): Pt {
  const X = (x - cam.cx) / cam.s, Y = (y + z - cam.cy) / (cam.s * cam.tilt), c = Math.cos(cam.turn), q = Math.sin(cam.turn)
  return [house.pivot[0] + X * c + Y * q, house.pivot[1] - X * q + Y * c]
}

/** The largest value between `low` and `high` that still `fits`, where less always fits better. */
function largest(low: number, high: number, fits: (v: number) => boolean): number {
  if (fits(high)) return high
  for (let i = 0; i < 24; i++) { const mid = (low + high) / 2; if (fits(mid)) low = mid; else high = mid }
  return low
}

/** The camera that shows the whole house in `lane`, turned by `turn`, with room over the `open` storey. */
export function houseCamera(house: House, lane: Lane, turn: number, open: number, tilt = HOUSE_VIEW.tilt): Camera {
  const unit: Camera = { cx: 0, cy: 0, s: 1, turn, tilt, z: [], wall: 0 }
  // what each storey covers on a screen of one px per tile width, and how many gaps it stands up
  let up = 0
  const last = house.storeys.length - 1
  const boxes = house.storeys.map((st, i) => {
    const pts = st.drawings.flatMap(({ corners: [o, x, y] }) => [o, x, y, [x[0] + y[0] - o[0], x[1] + y[1] - o[1]] satisfies Pt]).map((p) => project(unit, house, p, 0))
    const gap = st.floor === open ? OPEN_GAP : st.floor > open ? ABOVE_GAP : 1
    const box = {
      x0: Math.min(...pts.map((p) => p[0])), x1: Math.max(...pts.map((p) => p[0])),
      y0: Math.min(...pts.map((p) => p[1])), y1: Math.max(...pts.map((p) => p[1])),
      // an open storey at the top still needs room for its walls
      up, head: i === last && st.floor === open ? up + OPEN_GAP / 2 : up,
    }
    up += gap
    return box
  })
  const x0 = Math.min(...boxes.map((b) => b.x0)), x1 = Math.max(...boxes.map((b) => b.x1))
  const span = (s: number, gap: number) => ({ top: Math.min(...boxes.map((b) => s * b.y0 - gap * b.head)), bottom: Math.max(...boxes.map((b) => s * b.y1 - gap * b.up)) })
  const W = Math.max(1, lane.right - lane.left), H = Math.max(1, lane.bottom - lane.top)
  const fits = (s: number, gap: number) => { const v = span(s, gap); return v.bottom - v.top <= H }
  // on a phone held sideways nine storeys have no room for that: the gaps take half of what there is
  const least = Math.min(GAP_MIN, H / 2 / Math.max(1, up))
  const s = largest(1, W / (x1 - x0), (v) => fits(v, least))
  const gap = largest(least, Math.max(least, GAP_MAX * s * (x1 - x0)), (v) => fits(s, v))
  const at = span(s, gap)
  return {
    cx: (lane.left + lane.right) / 2 - (s * (x0 + x1)) / 2, cy: (lane.top + lane.bottom) / 2 - (at.top + at.bottom) / 2,
    s, turn, tilt, z: boxes.map((b) => b.up * gap), wall: (gap * OPEN_GAP) / 2,
  }
}

const middleOf = (lane: Lane): Pt => [(lane.left + lane.right) / 2, (lane.top + lane.bottom) / 2]
const heightOf = (house: House, cam: Camera, floor: number) => cam.z[house.storeys.findIndex((s) => s.floor === floor)] ?? 0

/** The camera of a view: the whole house in `lane`, or near, with the view's focus in the lane's middle. */
export function viewCamera(house: House, lane: Lane, { turn, tilt, k, focus }: HouseView, open: number): Camera {
  const whole = houseCamera(house, lane, turn, open, tilt)
  if (!focus) return whole
  const near = { ...whole, s: whole.s * k, z: whole.z.map((z) => z * k), wall: whole.wall * k }
  const [mx, my] = middleOf(lane), [x, y] = project(near, house, focus, heightOf(house, near, open))
  return { ...near, cx: near.cx + mx - x, cy: near.cy + my - y }
}

/** the point of the open storey under a spot of the screen */
export const pointUnder = (house: House, cam: Camera, open: number, spot: Pt): Pt => unproject(cam, house, spot, heightOf(house, cam, open))

/** The view at nearness `k` that holds `point` of the open storey under the spot `at` – what a finger took
 *  stays under it. The focus stays on the house, so that it is never lost from the screen. */
export function viewHolding(house: House, lane: Lane, view: HouseView, open: number, point: Pt, at: Pt, k: number): HouseView {
  const near = { ...view, k: Math.min(NEAREST, Math.max(1, k)), focus: point }
  const [mx, my] = middleOf(lane)
  const [x, y] = pointUnder(house, viewCamera(house, lane, near, open), open, [2 * mx - at[0], 2 * my - at[1]])
  const [px, py] = house.pivot, inside = (v: number, p: number, size: number) => Math.min(p + size / 2, Math.max(p - size / 2, v))
  return { ...near, focus: [inside(x, px, house.w), inside(y, py, house.h)] }
}

/** the way from one camera to another, `t` 0..1 – the turn goes the short way round */
export function between(a: Camera, b: Camera, t: number): Camera {
  const mix = (x: number, y: number) => x + (y - x) * t
  const way = Math.atan2(Math.sin(b.turn - a.turn), Math.cos(b.turn - a.turn))
  return {
    cx: mix(a.cx, b.cx), cy: mix(a.cy, b.cy), s: mix(a.s, b.s), tilt: mix(a.tilt, b.tilt),
    turn: t === 1 ? b.turn : a.turn + way * t, z: b.z.map((z, i) => mix(a.z[i] ?? 0, z)), wall: mix(a.wall, b.wall),
  }
}

/** The camera that sees the plane as the Karte does, from where the Karte draws the tile's corners
 *  (0,0) and (1,0) – a similarity, so two points say it all. */
export function cameraFromAbove(house: House, origin: Pt, across: Pt): Camera {
  const dx = across[0] - origin[0], dy = across[1] - origin[1]
  const s = Math.hypot(dx, dy), turn = Math.atan2(dy, dx)
  const c = Math.cos(turn), q = Math.sin(turn), [px, py] = house.pivot
  return { cx: origin[0] + (px * c - py * q) * s, cy: origin[1] + (px * q + py * c) * s, s, turn, tilt: 1, z: house.storeys.map(() => 0), wall: 0 }
}

/** The storey under a tap: the open one where it is seen, else the highest one there. `outline` is a
 *  storey's drawn outline on the plane. */
export function storeyAt(cam: Camera, house: House, at: Pt, open: number, outline: (s: HouseStorey) => Section): number | null {
  const hits = house.storeys.filter((s, i) => inSection(at, outline(s).map((poly) => poly.map((p) => project(cam, house, p, cam.z[i])))))
  return hits.find((s) => s.floor === open)?.floor ?? hits[hits.length - 1]?.floor ?? null
}

/** a mark that stands on one storey: everything but ink, which is drawn on the storey itself */
export interface HouseMark { id: string; floor: number; at: Pt; anno: BoardAnno }

/** every mark on every storey – a symbol over several storeys stands on each of them, as on the sheet */
export function houseMarks(house: House, annos: readonly BoardAnno[]): HouseMark[] {
  const floors = house.storeys.map((s) => s.floor)
  return annos.filter((a) => a.kind !== 'draw' && a.kind !== 'area' && a.kind !== 'circle' && a.x != null && a.y != null)
    .flatMap((a) => stackInstances(a, floors))
    .filter((a) => floors.includes(a.floor ?? 0))
    .map((a) => ({ id: `${a.id}:${a.floor ?? 0}`, floor: a.floor ?? 0, at: onPlane(house, a.x ?? 0, a.y ?? 0), anno: a }))
}

/** a stroke on one storey, its points on the plane */
export interface HouseInk {
  floor: number
  pts: Pt[]
  color: string
  width: number
  dashed: boolean
  /** a closed one, filled this strongly */
  fill?: number
  /** an arrowhead at its last point */
  arrow?: boolean
}
/** where a line leaves one storey and goes on on another */
export interface HouseRiser { from: { floor: number; at: Pt }; to: { floor: number; at: Pt }; color: string; width: number }

/** a recorded position of a Trupp on its storey; `ghost` = of a removed one, `last` = where its trail ends */
export interface HousePoint { id: string; floor: number; at: Pt; anno?: BoardAnno; ghost?: TruppTrail; last: boolean }

/** every recorded position on the storey it was recorded on, as the sheet dots them – also a single one,
 *  which no line (houseInk) shows */
export function houseTrail(house: House, annos: readonly BoardAnno[], opts: { hiddenTrails?: ReadonlySet<string>; ghosts?: readonly TruppTrail[] }): HousePoint[] {
  const walked = [
    ...annos.filter((a) => a.kind === 'resource' && !opts.hiddenTrails?.has(a.id)).map((anno) => ({ id: anno.id, anno, points: anno.trail, floor: anno.floor ?? 0 })),
    ...(opts.ghosts ?? []).map((ghost) => ({ id: ghost.id, ghost, points: ghost.points, floor: 0 })),
  ]
  return walked.flatMap(({ points = [], floor, id, ...of }) => points.map((p, i) => ({
    ...of, id: `${id}:${i}`, floor: p.floor ?? floor, at: onPlane(house, p.x, p.y), last: i === points.length - 1,
  }))).filter((p) => house.storeys.some((s) => s.floor === p.floor))
}

/** a removed Trupp's trail */
const GHOST_INK = 'gray'

/** Every line, area, circle and trail on the house. An area that holds a whole storey is left out, as
 *  on the sheet (Whiteboard · paperZones): it would only tint it. */
export function houseInk(house: House, annos: readonly BoardAnno[], opts: { hiddenTrails?: ReadonlySet<string>; ghosts?: readonly TruppTrail[] } = {}): { ink: HouseInk[]; risers: HouseRiser[] } {
  const ink: HouseInk[] = [], risers: HouseRiser[] = []
  const [accent] = appConfig.drawing.colors
  const at = (p: BoardPoint) => onPlane(house, p[0], p[1])
  const whole = (ring: Pt[], floor: number) => enclosesSection(ring, house.storeys.find((s) => s.floor === floor)?.section ?? [])
  const trail = (points: readonly TrailPoint[], floor: number, color: string) => {
    for (const run of floorSections(points.map((p): BoardPoint => [p.x, p.y, p.floor ?? floor]), floor)) {
      if (run.length > 1) ink.push({ floor: run[0][2] ?? floor, pts: run.map(at), color, width: 2, dashed: true })
    }
  }
  for (const a of resolvePlanAnnos([...annos])) {
    const floor = a.floor ?? 0, color = a.color || accent, dashed = !!a.dashed
    if (a.kind === 'area' && a.pts && a.pts.length >= 3) {
      const pts = a.pts.map(at)
      if (!whole(pts, floor)) ink.push({ floor, pts, color, width: a.width || 3, dashed, fill: a.fillOpacity ?? 0.14 })
    } else if (a.kind === 'circle' && a.x != null && a.y != null && a.radiusN) {
      const [x, y] = onPlane(house, a.x, a.y), pts = circleRing(x, y, a.radiusN)
      if (!whole(pts, floor)) ink.push({ floor, pts, color: a.color || appConfig.drawing.circleColor, width: a.width || appConfig.drawing.circleLineWidth, dashed, fill: a.fillOpacity ?? appConfig.drawing.circleFillOpacity })
    } else if (a.kind === 'draw' && a.pts?.length) {
      const width = a.width || 5, runs = floorSections(a.pts, floor)
      runs.forEach((run, i) => {
        const on = run[0][2] ?? floor, next = runs[i + 1]
        ink.push({ floor: on, pts: run.map(at), color, width, dashed, arrow: !!a.arrow && !next })
        if (next) risers.push({ from: { floor: on, at: at(run[run.length - 1]) }, to: { floor: next[0][2] ?? floor, at: at(next[0]) }, color, width })
      })
    } else if (a.kind === 'resource' && a.trail && !opts.hiddenTrails?.has(a.id)) trail(a.trail, floor, shownTeamColor(a.color))
  }
  for (const g of opts.ghosts ?? []) trail(g.points ?? [], 0, GHOST_INK)
  return { ink, risers }
}

/** What a storey's row says about it: its Trupps first, then what stands there, each with its colour.
 *  A Trupp that is out stands nowhere. */
export function storeyDots(marks: readonly HouseMark[], floor: number, trupps: readonly Trupp[], svgOf: (symbol: string) => string | undefined): { id: string; color: string; name: string }[] {
  const here = marks.filter((m) => m.floor === floor)
  const teams = here.filter((m) => m.anno.kind === 'resource' && !trupps.some((t) => t.id === m.anno.truppId && truppOut(t)))
  const things = here.filter((m) => m.anno.kind === 'symbol')
  return [
    ...teams.map((m) => ({ id: m.id, color: shownTeamColor(m.anno.color), name: m.anno.text ?? '' })),
    ...things.map((m) => ({ id: m.id, color: glyphColor(svgOf(m.anno.symbol ?? '')), name: m.anno.label || m.anno.symbol || '' })),
  ]
}

/** the colour a symbol is known by: the first one in its picture that is not black, white or grey */
export function glyphColor(svg: string | undefined): string {
  for (const [hex] of (svg ?? '').matchAll(/#[0-9a-f]{6}\b/gi)) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
    if (Math.max(r, g, b) - Math.min(r, g, b) > 60) return hex
  }
  return 'var(--ink-dim)'
}

/** The storey a house opens on: where most Trupps are, then where most marks stand – the lowest of
 *  equals – else the EG. */
export function busiestStorey(house: House, marks: readonly HouseMark[]): number {
  const floors = house.storeys.map((s) => s.floor)
  const weight = (f: number) => marks.reduce((n, m) => n + (m.floor !== f ? 0 : m.anno.kind === 'resource' ? 1000 : 1), 0)
  const best = floors.reduce((a, f) => (weight(f) > weight(a) ? f : a), floors[0])
  return weight(best) ? best : floors.includes(0) ? 0 : floors[0]
}
