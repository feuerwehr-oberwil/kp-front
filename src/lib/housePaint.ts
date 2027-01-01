// The Gebäude house on its canvas (components/BuildingHouse): paper, pictures and ink, one storey after
// the other, and the marks moved over it. Drawing only – what stands where is lib/house.

import type { BoardAnno } from '../types'
import type { Pt } from './footprint'
import { TEAM_DOT_PX } from './mapView'
import { project, type Camera, type House, type HouseDrawing, type HouseInk, type HouseRiser, type HouseStorey } from './house'
import type { HousePicture } from './housePicture'
import { sideRows } from './houseSide'
import { DPR } from './pdfRaster'
import { directionalGlyph, directionalGlyph2 } from './planProjection'
import { rectPoly } from './storeyClip'

/** a storey's thickness, px */
const SLAB = 7
/** the mark of a spot on its storey, px, and the edge of it and of its line */
const FOOT = 6, LEADER_EDGE = 'black'
/** how wide the side list is with names and without, how wide its symbols, and how far apart two names stand */
export const SIDE_NAMES = 168, SIDE_GLYPHS = 48
const SIDE_GLYPH = 34, NAME_ROW = 24
/** the glass walls have a post where the outline turns by more than 25° (its cosine) */
const POST = 0.9
const WHOLE: Pt[] = rectPoly(0, 0, 1, 1)

/** what the canvas shows at one moment: the camera, and per storey how much it gives way (0..1) */
export interface Look { cam: Camera; ghost: number[] }

/** the outlines read so far, a few numbers each: a house opened again has its shape before its pictures */
const outlines = new Map<string, Pt[]>()
export const keepOutline = (d: HouseDrawing, outline: Pt[]) => { outlines.set(outlineKey(d), outline) }
const outlineKey = (d: HouseDrawing) => `${d.url}@${d.clip.join()}`
/** a storey drawing's outline on the plane */
export const outlineOf = (d: HouseDrawing): Pt[] => {
  const [o, x, y] = d.corners
  return (outlines.get(outlineKey(d)) ?? WHOLE).map(([u, v]) => [o[0] + u * (x[0] - o[0]) + v * (y[0] - o[0]), o[1] + u * (x[1] - o[1]) + v * (y[1] - o[1])])
}

/** the line from a row beside the house to the spot its mark stands on */
export interface Leader { spot: Pt; bend: Pt; end: Pt; color: string; open: boolean }
/** the line from a storey to its name */
export type NameLine = [Pt, Pt]

interface Scene extends Look {
  house: House
  pictures: ReadonlyMap<string, HousePicture>
  ink: readonly HouseInk[]
  risers: readonly HouseRiser[]
  open: number
  night: boolean
  /** someone is near: the storeys over the open one give way all but for their edge */
  near: boolean
  /** the open storey's sharp pictures, in place of its small ones */
  sharp: ReadonlyMap<string, HousePicture>
  leaders: readonly Leader[]
  names: readonly NameLine[]
}

const trace = (ctx: CanvasRenderingContext2D, pts: readonly Pt[], closed: boolean) => {
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
  if (closed) ctx.closePath()
}

/** The whole house on the canvas, the lowest storey first. */
export function paintHouse(el: HTMLCanvasElement, { w, h }: { w: number; h: number }, { house, pictures, ink, risers, open, night, near, sharp, leaders, names, cam, ghost }: Scene) {
  const ctx = el.getContext('2d'), ratio = DPR()
  if (!ctx) return
  const W = Math.round(w * ratio), H = Math.round(h * ratio)
  if (el.width !== W || el.height !== H) { el.width = W; el.height = H }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, w, h)
  ctx.imageSmoothingQuality = 'high'
  const theme = getComputedStyle(el), token = (name: string) => theme.getPropertyValue(name).trim()
  const edge = token('--ink-dim'), strong = token('--ink'), paper = token('--house-paper'), shade = token('--house-shade')
  ctx.lineJoin = 'round'
  const on = (z: number) => (p: Pt) => project(cam, house, p, z)

  const strokes = (floor: number, z: number, section: HouseStorey['section'], alpha: number) => {
    const here = ink.filter((l) => l.floor === floor)
    if (!here.length) return
    ctx.save()
    ctx.beginPath()
    for (const poly of section) trace(ctx, poly.map(on(z)), true)
    ctx.clip()
    for (const l of here) {
      const pts = l.pts.map(on(z))
      ctx.strokeStyle = ctx.fillStyle = l.color
      ctx.lineWidth = l.width * 0.8
      ctx.lineCap = l.dashed ? 'butt' : 'round'
      ctx.setLineDash(l.dashed ? [6, 5] : [])
      ctx.beginPath()
      if (pts.length === 1) { ctx.globalAlpha = alpha; ctx.arc(pts[0][0], pts[0][1], l.width, 0, 7); ctx.fill(); continue }
      trace(ctx, pts, l.fill != null)
      if (l.fill != null) { ctx.globalAlpha = alpha * l.fill; ctx.fill() }
      ctx.globalAlpha = alpha
      ctx.stroke()
      if (l.arrow) arrowHead(ctx, pts[pts.length - 2], pts[pts.length - 1], l.width * 2.4)
    }
    ctx.restore()
  }

  house.storeys.forEach((st, i) => {
    const z = cam.z[i], give = ghost[i], isOpen = st.floor === open
    for (const d of st.drawings) {
      const picture = sharp.get(d.key) ?? pictures.get(d.key)
      const ring = outlineOf(d).map(on(z))
      // the sides that face the viewer; on a screen y grows downwards
      const middle = ring.reduce((sum, p) => [sum[0] + p[0] / ring.length, sum[1] + p[1] / ring.length], [0, 0])
      ctx.globalAlpha = 1 - 0.85 * give
      ring.forEach((a, j) => {
        const b = ring[(j + 1) % ring.length]
        const nx = b[1] - a[1], ny = a[0] - b[0], out = nx * (a[0] - middle[0]) + ny * (a[1] - middle[1]) > 0 ? 1 : -1
        if (ny * out <= 0) return
        ctx.beginPath()
        trace(ctx, [a, b, [b[0], b[1] + SLAB], [a[0], a[1] + SLAB]], true)
        ctx.fillStyle = paper; ctx.fill()
        const was = ctx.globalAlpha
        ctx.globalAlpha = was * ((nx * out > 0 ? 0.36 : 0.22) + (night ? 0.2 : 0))
        ctx.fillStyle = shade; ctx.fill()
        ctx.globalAlpha = was
      })
      ctx.beginPath()
      trace(ctx, ring, true)
      // white paper over a dark ground would outshine the open storey under it
      ctx.globalAlpha = 1 - (night || near ? 0.9 : 0.5) * give
      ctx.fillStyle = paper; ctx.fill()
      if (picture) {
        ctx.save()
        ctx.clip()
        const [o, x, y] = d.corners.map(on(z)), pw = picture.canvas.width, ph = picture.canvas.height
        ctx.globalAlpha = 1 - (near ? 0.95 : 0.86) * give
        ctx.transform((x[0] - o[0]) / pw, (x[1] - o[1]) / pw, (y[0] - o[0]) / ph, (y[1] - o[1]) / ph, o[0], o[1])
        ctx.drawImage(picture.canvas, 0, 0)
        ctx.restore()
      }
      if (night) { ctx.globalAlpha = 0.18 * (1 - give); ctx.fillStyle = shade; ctx.fill() }
      ctx.globalAlpha = 1 - 0.3 * give
      ctx.setLineDash([])
      ctx.lineWidth = isOpen ? 2 : 1
      ctx.strokeStyle = isOpen ? strong : night && !give ? shade : edge
      ctx.stroke()
      if (isOpen && cam.wall > 1) {
        ctx.lineWidth = 1
        ctx.strokeStyle = ctx.fillStyle = edge
        ring.forEach((a, j) => {
          const b = ring[(j + 1) % ring.length]
          ctx.beginPath()
          trace(ctx, [a, b, [b[0], b[1] - cam.wall], [a[0], a[1] - cam.wall]], true)
          ctx.globalAlpha = 0.05; ctx.fill()
        })
        // a post only where the outline really turns: a round wall has many small corners
        ctx.globalAlpha = 0.3
        ctx.beginPath()
        ring.forEach((a, j) => {
          const was = ring[(j + ring.length - 1) % ring.length], next = ring[(j + 1) % ring.length]
          const bend = Math.atan2(next[1] - a[1], next[0] - a[0]) - Math.atan2(a[1] - was[1], a[0] - was[0])
          if (Math.cos(bend) < POST) trace(ctx, [a, [a[0], a[1] - cam.wall]], false)
        })
        trace(ctx, ring.map(([x, y]): Pt => [x, y - cam.wall]), true)
        ctx.stroke()
      }
    }
    strokes(st.floor, z, st.section, 1 - 0.35 * give)
  })
  // what the storeys above cover is still there, faintly
  house.storeys.forEach((st, i) => { if (i < house.storeys.length - 1) strokes(st.floor, cam.z[i], st.section, 0.35) })
  const height = new Map(house.storeys.map((st, i) => [st.floor, cam.z[i]]))
  ctx.setLineDash([2, 7])
  ctx.lineCap = 'round'
  ctx.globalAlpha = 1
  for (const r of risers) {
    const a = height.get(r.from.floor), b = height.get(r.to.floor)
    if (a == null || b == null) continue
    ctx.beginPath()
    trace(ctx, [project(cam, house, r.from.at, a), project(cam, house, r.to.at, b)], false)
    ctx.lineWidth = r.width * 0.8
    ctx.strokeStyle = r.color
    ctx.stroke()
  }
  ctx.setLineDash([2, 3])
  ctx.lineCap = 'butt'
  ctx.lineWidth = 1
  ctx.strokeStyle = edge
  for (const line of names) { ctx.beginPath(); trace(ctx, line, false); ctx.stroke() }
  ctx.setLineDash([])
  ctx.lineCap = 'round'
  for (const { spot: [x, y], bend, end, color, open: here } of leaders) {
    const own = color.startsWith('var(') ? token(color.slice(4, -1)) : color
    ctx.globalAlpha = here ? 1 : 0.7
    // dark under the colour: a yellow line on white paper is none
    for (const [width, stroke] of [[4, LEADER_EDGE], [2, own]] as const) {
      ctx.beginPath(); trace(ctx, [[x, y], bend, end], false)
      ctx.lineWidth = width; ctx.strokeStyle = stroke; ctx.stroke()
    }
    ctx.beginPath(); ctx.ellipse(x, y, FOOT, FOOT * Math.max(0.45, cam.tilt), 0, 0, 7)
    ctx.fillStyle = own; ctx.fill()
    ctx.lineWidth = 1.5; ctx.strokeStyle = LEADER_EDGE; ctx.stroke()
  }
  ctx.globalAlpha = 1
}

function arrowHead(ctx: CanvasRenderingContext2D, from: Pt, tip: Pt, size: number) {
  const a = Math.atan2(tip[1] - from[1], tip[0] - from[0])
  const wing = (side: number): Pt => [tip[0] - Math.cos(a + side) * size, tip[1] - Math.sin(a + side) * size]
  ctx.beginPath()
  trace(ctx, [tip, wing(0.5), wing(-0.5)], true)
  ctx.fill()
}

/** what stands on a storey: a mark, or a recorded position of a Trupp, which is always upright */
export interface Placed {
  floor: number
  at: Pt
  anno?: BoardAnno
  /** of the line to its spot: a colour or a token */
  color?: string
}

/** the column beside the house: where its rows begin and end, and where a row's symbol stands. `sight`: from
 *  which height on a spot is in sight, which can be above the first row. `names`: its rows say a name, so
 *  they all begin at one line; else they end at the right edge */
export interface SideLane { left: number; right: number; top: number; bottom: number; sight: number; names: boolean }

/** what gets a row beside the house: a symbol and a Trupp. Words, a shape, and what lies in the floor
 *  because it points somewhere, stand on the plan */
export const besideHouse = (a: BoardAnno) => (a.kind === 'symbol' || a.kind === 'resource') && !directionalGlyph(a) && !directionalGlyph2(a)

/** Puts each mark in its place: a symbol or a Trupp in its row beside the house, where `side` has room for
 *  it and its spot is in sight, and everything else on its spot – upright, except what points somewhere (a
 *  door, a shape): it lies in the storey's plane, so it keeps its wall when the house turns. A shape is as
 *  big as it is on the plan. Returns the lines from the rows to the spots. */
export function placeMarks(layer: HTMLElement | null, marks: readonly Placed[], house: House, cam: Camera, open: number, sheet: number, side: SideLane): Leader[] {
  const index = new Map(house.storeys.map((st, i) => [st.floor, i]))
  const placed = marks.flatMap(({ floor, at, anno, color = 'var(--ink-dim)' }, i) => {
    const el = layer?.children[i]
    if (!(el instanceof HTMLElement)) return []
    const spot = project(cam, house, at, cam.z[index.get(floor) ?? 0])
    return [{ el, spot, anno, color, open: floor === open, size: anno?.kind === 'shape' ? cam.s / sheet : floor === open ? 1 : 0.8 }]
  })
  const inSight = ([x, y]: Pt) => x > side.left && x < side.right && y > side.sight && y < side.bottom
  // read all sizes before the first write
  const rows = placed.flatMap((m) => {
    if (!m.anno || !besideHouse(m.anno) || !inSight(m.spot)) return []
    const box = m.el.firstElementChild, trupp = m.anno.kind === 'resource'
    const [w, h] = box instanceof HTMLElement ? [box.offsetWidth * m.size, box.offsetHeight * m.size] : [0, 0]
    return [{ m, trupp, w, h, y: m.spot[1], open: m.open, color: m.color }]
  })
  const at = sideRows(rows, side.top, side.bottom)
  const leaders: Leader[] = [], inRow = new Set<HTMLElement>()
  rows.forEach(({ m, trupp, w, color }, i) => {
    const y = at[i]
    if (y == null) return
    // a Trupp's chip begins with its dot, a symbol stands on its middle
    const before = trupp ? TEAM_DOT_PX / 2 : w / 2
    const x = Math.min(side.right - w + before, side.names ? side.right - SIDE_NAMES + SIDE_GLYPH / 2 : Infinity)
    const end: Pt = [x - before - 3, y]
    m.el.style.transform = `translate(${x}px, ${y}px) scale(${m.size})`
    inRow.add(m.el)
    leaders.push({ spot: m.spot, bend: [Math.min(end[0] - 14, Math.max(m.spot[0], end[0] - 40)), y], end, color, open: m.open })
  })
  for (const { el, spot: [x, y], anno, size } of placed) {
    el.toggleAttribute('data-row', inRow.has(el))
    if (inRow.has(el)) continue
    if (!anno || (!directionalGlyph(anno) && !directionalGlyph2(anno))) { el.style.transform = `translate(${x}px, ${y}px) scale(${size})`; continue }
    const c = Math.cos(cam.turn) * size, q = Math.sin(cam.turn) * size
    el.style.transform = `matrix(${c}, ${q * cam.tilt}, ${-q}, ${c * cam.tilt}, ${x}, ${y})`
  }
  return leaders
}

/** Each storey's name left of the house, level with the storey's left corner, in the order of
 *  `House.storeys`. None covers another. One whose corner is out of the lane, as when someone is near, is hidden. Returns the
 *  lines to the storeys. */
export function placeNames(layer: HTMLElement | null, house: House, cam: Camera, { left, top, bottom }: { left: number; top: number; bottom: number }): NameLine[] {
  const corners = house.storeys.map((st, i) => st.drawings.flatMap((d) => outlineOf(d)).map((p) => project(cam, house, p, cam.z[i])).reduce((a, p) => (p[0] < a[0] ? p : a), [Infinity, 0] satisfies Pt))
  const edge = Math.min(...corners.map(([x]) => x))
  const names = [...(layer?.children ?? [])].filter((el) => el instanceof HTMLElement)
  const widths = names.map((el) => el.offsetWidth)
  let free = Infinity
  return names.flatMap((el, i): NameLine[] => {
    const corner = corners[i]
    const x = Math.max(edge - 14, left + widths[i]), y = corner ? Math.min(corner[1], free) : NaN
    const shown = y > top && y < bottom && corner[0] > left
    el.style.visibility = shown ? '' : 'hidden'
    if (!shown) return []
    free = y - NAME_ROW
    el.style.transform = `translate(${x}px, ${y}px) translate(-100%, -50%)`
    return [[[x, y], corner]]
  })
}
