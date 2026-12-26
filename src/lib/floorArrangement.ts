// Where each storey of the Gebäude stands on THIS screen: one stack, or from VERY_WIDE_QUERY up a
// grid – the highest storey first, left to right, then down. Pure, and the only place that knows it.
//
// Two spaces. STACK space is `floorGeometry`'s: x 0..1 over one tile, y 0..1 over all N storeys on top
// of each other. Every rule that writes data works in it, so what is stored does not depend on the
// arrangement. DRAWN space is where a point stands on the board, in the same units (x in tile widths, y
// in N tile heights; px = x · sW, y · sH). In the stack the two are the same numbers.

import type { BoardPoint } from '../types'
import { FREEHAND_SIMPLIFY_PX, isTapStroke, rdpIndices } from './lineStyle'
import { clamp01, floorGeometry, floorSections } from './whiteboard'

/** the air between two columns, and the strip above each storey its label stands in (px at fit) */
const GAP = 24
const LABEL_STRIP = 44
/** a row of folded storeys' strips under the grid (px at fit) */
const FOLDED_ROW = 40
/** The lane the grid leaves each side rail: 16px + the labelled rail's 92px + 16px air. The outer columns
 *  end at it – a storey's name stands at its left edge, where a rail would cover it. */
export const GRID_SIDE = 124
/** …and beside the open Verlauf its lane too (10-journal · --jr-lane) */
export const VERLAUF_LANE = 622
/** the grid has to make a storey at least this much wider than the stack does, else the stack stays */
const MIN_GAIN = 1.25
/** a Präsentation shows its storeys with a little air around them */
const SPAN_AIR = 1.06

/** a grid's measures, in drawn units */
export interface FloorGrid {
  cols: number
  /** the board's size: in tile widths, and in N tile heights */
  spanX: number
  spanY: number
  /** the air between two columns, the label strip above a storey, the top of the folded strips, one row of them */
  gap: number
  strip: number
  foldedTop: number
  foldedRow: number
}

/**
 * The columns that make a storey largest in `room` (px), or null where the stack stays: one storey,
 * no room yet, or too small a gain over `stackW`, a storey's width in the stack.
 */
export function floorGrid({ count, tileAR, room, stackW, folded = 0 }: {
  count: number
  /** a storey tile's height / width */
  tileAR: number
  room: { w: number; h: number }
  stackW: number
  /** storeys folded away on this device */
  folded?: number
}): FloorGrid | null {
  let best = { cols: 1, w: stackW * MIN_GAIN }
  for (let cols = 2; cols <= count; cols++) {
    const rows = Math.ceil(count / cols)
    const w = Math.min(
      (room.w - (cols - 1) * GAP) / cols,
      (room.h - rows * LABEL_STRIP - Math.ceil(folded / cols) * FOLDED_ROW) / (rows * tileAR),
    )
    if (w > best.w) best = { cols, w }
  }
  const { cols, w } = best
  if (cols === 1 || !(stackW > 0)) return null
  const rows = Math.ceil(count / cols), all = count * w * tileAR
  const gap = GAP / w, strip = LABEL_STRIP / all, foldedRow = FOLDED_ROW / all
  const foldedTop = rows / count + rows * strip
  return { cols, gap, strip, foldedRow, foldedTop, spanX: cols + (cols - 1) * gap, spanY: foldedTop + Math.ceil(folded / cols) * foldedRow }
}

type Pair = [number, number]
/** a box in drawn or stack units, by its centre */
export interface Span { x: number; y: number; w: number; h: number }

/** The board's coordinate maps: `floorGeometry` in stack space (its `mapY` is `stackY` here) plus the
 *  way to and from the drawn board. `grid` null = the stack, or a single sheet. */
export function boardGeometry(stack: boolean, floorsTTB: number[], N: number, grid: FloorGrid | null) {
  const { mapY: stackY, ...flat } = floorGeometry(stack, floorsTTB, N)
  const { floorAt, localY } = flat
  const cell = (idx: number): Pair => (grid
    ? [(idx % grid.cols) * (1 + grid.gap), Math.floor(idx / grid.cols) * (1 / N + grid.strip) + grid.strip]
    : [0, idx / N])
  /** what is added to a stack-space point of `floor` to draw it (none for a storey not on the board) */
  const offset = (floor: number | undefined): Pair => {
    const idx = grid ? floorsTTB.indexOf(floor ?? 0) : -1
    if (idx < 0) return [0, 0]
    const [x, y] = cell(idx)
    return [x, y - idx / N]
  }
  const mapX = (floor: number | undefined, x: number) => x + offset(floor)[0]
  const mapY = (floor: number | undefined, ly: number) => stackY(floor, ly) + offset(floor)[1]
  /** a drawn point as a stack-space point taken on `floor`: beside its tile it stands on the edge */
  const onFloor = (x: number, y: number, floor: number): Pair => {
    const [dx, dy] = offset(floor), idx = floorsTTB.indexOf(floor)
    // just inside the edge, so `floorAt` reads this storey back and never its neighbour
    const ly = Math.min(1 - 1e-6, Math.max(1e-6, (y - dy) * N - idx))
    return [clamp01(x - dx), (idx + ly) / N]
  }
  /** the storey whose tile is nearest to a drawn point – a gap and an empty cell are no storey */
  const nearest = (x: number, y: number): number => {
    let best = 0, least = Infinity
    floorsTTB.forEach((_, idx) => {
      const [l, t] = cell(idx)
      const d = Math.hypot(Math.max(l - x, 0, x - l - 1), Math.max(t - y, 0, y - t - 1 / N) * N)
      if (d < least) { least = d; best = idx }
    })
    return floorsTTB[best]
  }
  /** a pointer on the drawn board → stack space */
  const toStack = (x: number, y: number): Pair => (grid ? onFloor(x, y, nearest(x, y)) : [x, y])
  /** …and back: where a stack-space point is drawn */
  const toDrawn = ([x, y]: Pair): Pair => {
    const [dx, dy] = offset(floorAt(y))
    return [x + dx, y + dy]
  }
  /** a stack-space point for a gesture that stays on `floor`, whatever tile the pointer is over */
  const held = (n: Pair, floor: number): Pair => (grid && floorAt(n[1]) !== floor ? onFloor(...toDrawn(n), floor) : n)
  /** the stored point for a pointer at stack-space `n`, taken on `floor` */
  const place = (n: Pair, floor: number): BoardPoint => {
    const [x, y] = held(n, floor)
    return [x, localY(y, floor), floor]
  }
  /** a drawn point in the coordinates of `floor` */
  const localAt = (floor: number, x: number, y: number): Pair => {
    const [dx, dy] = offset(floor)
    return [x - dx, localY(y - dy, floor)]
  }
  /** is a drawn point on a storey's tile – not in the air around it */
  const onTile = (x: number, y: number): boolean => floorsTTB.some((_, idx) => {
    const [l, t] = cell(idx)
    return x >= l && x <= l + 1 && y >= t && y <= t + 1 / N
  })
  /** the last spot on `from`'s storey on the straight drawn way to `to` */
  const edgeTowards = (from: BoardPoint, to: BoardPoint): BoardPoint => {
    const dx = mapX(to[2], to[0]) - mapX(from[2], from[0]), dy = (mapY(to[2], to[1]) - mapY(from[2], from[1])) * N
    const until = (at: number, d: number) => (d > 0 ? (1 - at) / d : d < 0 ? -at / d : Infinity)
    const t = clamp01(Math.min(until(from[0], dx), until(from[1], dy)))
    return [clamp01(from[0] + dx * t), clamp01(from[1] + dy * t), from[2] ?? 0]
  }
  /** A drag from stack-space `from` by a drawn step: the storey it ends over, and the step in stack
   *  space – `across` to where the pointer is, `held` for what stays on the storey it started on. */
  const step = (from: Pair, dx: number, dy: number): { floor: number; across: Pair; held: Pair } => {
    if (!grid) return { floor: floorAt(from[1] + dy), across: [dx, dy], held: [dx, dy] }
    const [x, y] = toDrawn(from)
    const less = ([a, b]: Pair): Pair => [a - from[0], b - from[1]]
    const to = toStack(x + dx, y + dy)
    return { floor: floorAt(to[1]), across: less(to), held: less(onFloor(x + dx, y + dy, floorAt(from[1]))) }
  }
  /** each storey's tile on the drawn board */
  const tiles = floorsTTB.map((floor, idx) => { const [x, y] = cell(idx); return { floor, x, y, w: 1, h: 1 / N } })
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))

  /** What a drawn box shows, in stack space – what a Präsentation sends, whatever the arrangement: the
   *  storeys at least half in it, when they are several; null = send the box itself. */
  const spanOf = (box: Span): Span | null => {
    if (!grid) return null
    const seen = tiles.flatMap((t, idx) => (
      overlap(t.x, t.x + 1, box.x - box.w / 2, box.x + box.w / 2) * overlap(t.y, t.y + t.h, box.y - box.h / 2, box.y + box.h / 2) * N >= 0.5 ? [idx] : []))
    if (seen.length < 2) return null
    const first = seen[0], last = seen[seen.length - 1]
    return { x: 0.5, y: (first + last + 1) / 2 / N, w: SPAN_AIR, h: ((last - first + 1) / N) * SPAN_AIR }
  }
  /** …and back: the drawn box that holds the several storeys a stack-space box shows; null = a spot on one */
  const framed = (span: Span): Span | null => {
    if (!grid) return null
    const seen = tiles.filter((_, idx) => overlap(idx / N, (idx + 1) / N, span.y - span.h / 2, span.y + span.h / 2) * N >= 0.5)
    if (seen.length < 2) return null
    const l = Math.min(...seen.map((t) => t.x)), r = Math.max(...seen.map((t) => t.x + 1))
    const top = Math.min(...seen.map((t) => t.y - grid.strip)), foot = Math.max(...seen.map((t) => t.y + t.h))
    return { x: (l + r) / 2, y: (top + foot) / 2, w: (r - l) * SPAN_AIR, h: (foot - top) * SPAN_AIR }
  }

  return {
    ...flat, stackY, mapX, mapY, toStack, toDrawn, held, place, localAt, onTile, edgeTowards, step, tiles, spanOf, framed,
    /** the storeys stand apart: nothing is drawn from one to the next */
    apart: !!grid, cols: grid?.cols ?? 1,
    spanX: grid?.spanX ?? 1, spanY: grid?.spanY ?? 1,
    /** where the `order`th folded storey's strip stands under the grid */
    foldedAt: (order: number): Pair => (grid ? [(order % grid.cols) * (1 + grid.gap), grid.foldedTop + Math.floor(order / grid.cols) * grid.foldedRow] : [0, 0]),
  }
}

export type BoardGeometry = ReturnType<typeof boardGeometry>

/** A freehand stroke, thinned: each storey's piece on its own, with the spot where the stroke leaves the
 *  storey and the one where it comes onto the next – so every piece is a line on its storey, in the grid
 *  and in the stack. In the stack that includes a storey a quick finger jumped between two samples. A
 *  piece too short to show goes, unless the end there is `docked`; empty when none is left. */
export function thinAcross(stroke: BoardPoint[], geo: BoardGeometry, toPx: (p: BoardPoint) => [number, number], docked: { start: boolean; end: boolean }): BoardPoint[] {
  const order = (p: BoardPoint) => geo.tiles.findIndex((t) => t.floor === p[2])
  const jumped = (a: BoardPoint, b: BoardPoint): BoardPoint[] => {
    const i = order(a), j = order(b), way = Math.sign(j - i)
    if (geo.apart || i < 0 || j < 0) return []
    return Array.from({ length: Math.max(0, Math.abs(j - i) - 1) }, (_, k): BoardPoint => {
      const idx = i + way * (k + 1), t = (idx + 0.5 - i - a[1]) / (j + b[1] - i - a[1])
      return [a[0] + (b[0] - a[0]) * t, 0.5, geo.tiles[idx].floor]
    })
  }
  const whole = stroke.flatMap((p, i) => (i ? [...jumped(stroke[i - 1], p), p] : [p]))
  const pieces = floorSections(whole, undefined).map((piece, i, all) => {
    const last = all[i - 1], before = last?.[last.length - 1], after = all[i + 1]?.[0]
    return [...(before ? [geo.edgeTowards(piece[0], before)] : []), ...piece, ...(after ? [geo.edgeTowards(piece[piece.length - 1], after)] : [])]
  }).filter((piece, i, all) => (docked.start && i === 0) || (docked.end && i === all.length - 1) || !isTapStroke(piece.map(toPx), FREEHAND_SIMPLIFY_PX))
  return pieces.flatMap((piece) => rdpIndices(piece.map(toPx), FREEHAND_SIMPLIFY_PX).map((i) => piece[i]))
}
