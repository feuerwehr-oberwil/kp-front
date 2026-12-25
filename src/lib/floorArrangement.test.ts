import { describe, expect, it } from 'vitest'
import type { BoardPoint } from '../types'
import { boardGeometry, floorGrid, thinAcross } from './floorArrangement'

/** a storey's width in the plain stack of the same room, as containFit gives it */
const stackW = (room: { w: number; h: number }, count: number, tileAR: number) => Math.min(room.w - 80, room.h / (count * tileAR))
const colsFor = (count: number, tileAR: number, room: { w: number; h: number }, folded = 0) =>
  floorGrid({ count, tileAR, room, stackW: stackW(room, count, tileAR), folded })?.cols ?? 1
const FULL = { w: 3200, h: 1200 }, HALF = { w: 1500, h: 1200 }

describe('floorGrid', () => {
  it.each([
    [1, 0.5, FULL, 1],
    [2, 0.5, FULL, 2],
    [5, 0.48, FULL, 3],
    [6, 0.8, FULL, 3],
    [12, 0.8, FULL, 6],
    // beside the Karte
    [5, 0.48, HALF, 2],
    [6, 0.8, HALF, 3],
    // a tall narrow pane, and flat halls that fill the width on top of each other
    [5, 0.48, { w: 700, h: 1900 }, 1],
    [3, 0.2, HALF, 1],
  ])('%i storeys of %f stand in columns by the room they have', (count, tileAR, room, cols) => {
    expect(colsFor(count, tileAR, room)).toBe(cols)
  })

  it('waits for a measured canvas', () => {
    expect(floorGrid({ count: 5, tileAR: 0.5, room: { w: 0, h: 0 }, stackW: 0 })).toBeNull()
  })

  it('keeps room under the storeys for the folded ones', () => {
    const at = (folded: number) => floorGrid({ count: 4, tileAR: 0.5, room: FULL, stackW: 400, folded })!
    expect(at(1).spanY).toBeGreaterThan(at(0).spanY)
  })
})

// five storeys in three columns: 2 1 0 / -1 -2 and an empty cell
const FLOORS = [2, 1, 0, -1, -2]
const grid = floorGrid({ count: 5, tileAR: 0.48, room: FULL, stackW: stackW(FULL, 5, 0.48) })!
const board = boardGeometry(true, FLOORS, 5, grid)
const stack = boardGeometry(true, FLOORS, 5, null)

describe('boardGeometry', () => {
  it('stands the highest storey first, left to right, then down', () => {
    const [a, b, c, d] = board.tiles
    expect(a.x).toBe(0)
    expect(b.x).toBeGreaterThan(1)
    expect([b.y, c.y]).toEqual([a.y, a.y])
    expect(d.x).toBe(0)
    expect(d.y).toBeGreaterThan(a.y + a.h)
  })

  it.each(FLOORS)('takes a point of storey %i back to itself, and stores what the stack stores', (floor) => {
    for (const geo of [board, stack]) {
      const [x, y, f] = geo.place(geo.toStack(geo.mapX(floor, 0.3), geo.mapY(floor, 0.7)), floor)
      expect(x).toBeCloseTo(0.3, 6); expect(y).toBeCloseTo(0.7, 6); expect(f).toBe(floor)
      expect(geo.floorAt(geo.toStack(geo.mapX(floor, 0.3), geo.mapY(floor, 0.7))[1])).toBe(floor)
    }
  })

  it('leaves the stack as it is: both spaces are the same numbers', () => {
    expect(stack.toStack(0.4, 0.9)).toEqual([0.4, 0.9])
    expect(stack.toDrawn([0.4, 0.9])).toEqual([0.4, 0.9])
    expect([stack.mapX(1, 0.4), stack.mapY(1, 0.5)]).toEqual([0.4, stack.stackY(1, 0.5)])
    expect(stack.step([0.5, 0.1], 0.2, 0.3)).toEqual({ floor: 0, across: [0.2, 0.3], held: [0.2, 0.3] })
    expect(stack.spanOf({ x: 0.5, y: 0.5, w: 1, h: 1 })).toBeNull()
  })

  it('takes a point in a gap or an empty cell at the edge of the nearest storey', () => {
    const beside = board.toStack(1 + grid.gap / 4, board.mapY(2, 0.5))
    expect(board.floorAt(beside[1])).toBe(2)
    expect(beside[0]).toBe(1)
    const empty = board.toStack(board.tiles[2].x + 0.5, board.mapY(-1, 0.95))
    expect(board.floorAt(empty[1])).toBe(-2)
  })

  it('reads a drag to the next column as the storey there, and holds what stays on its own', () => {
    const from: [number, number] = [0.5, board.stackY(2, 0.5)]
    const drag = board.step(from, 1 + grid.gap, 0)
    expect(drag.floor).toBe(1)
    expect(drag.across[0]).toBeCloseTo(0, 6)
    expect(drag.across[1]).toBeCloseTo(1 / 5, 6)
    expect(from[0] + drag.held[0]).toBe(1)
    expect(drag.held[1]).toBeCloseTo(0, 6)
    // a point held on a storey never reads as its neighbour
    expect(board.floorAt(board.held([0.5, board.stackY(-2, 0.99)], 0)[1])).toBe(0)
  })

  it('sends a Präsentation the storeys in sight, and frames them whatever the arrangement', () => {
    const all = board.spanOf({ x: board.spanX / 2, y: board.spanY / 2, w: board.spanX, h: board.spanY })!
    expect(all.y).toBeCloseTo(0.5, 6)
    expect(all.h).toBeGreaterThanOrEqual(1)
    const back = board.framed(all)!
    expect(back.w).toBeGreaterThanOrEqual(board.spanX)
    // a spot on one storey goes out as it is
    expect(board.spanOf({ x: 0.5, y: board.mapY(2, 0.5), w: 0.5, h: 0.05 })).toBeNull()
    expect(board.framed({ x: 0.5, y: 0.1, w: 0.5, h: 0.05 })).toBeNull()
  })

  it('knows the air around the storeys from their tiles', () => {
    const [first, , , fourth] = board.tiles
    expect(board.onTile(first.x + 0.5, first.y + first.h / 2)).toBe(true)
    expect(board.onTile(1 + grid.gap / 2, first.y + first.h / 2)).toBe(false)
    expect(board.onTile(fourth.x + 0.5, fourth.y - grid.strip / 2)).toBe(false)
  })

  it('thins a stroke storey by storey, and drops one it only grazed unless its end is docked', () => {
    const toPx = ([x, y, f]: BoardPoint): [number, number] => [board.mapX(f, x) * 1000, board.mapY(f, y) * 2500]
    const straight: BoardPoint[] = [[0.5, 0.5, 2], [0.7, 0.5, 2], [0.2, 0.5, 1], [0.4, 0.5, 1]]
    const across = thinAcross(straight, board, toPx, { start: false, end: false })
    expect(across.map(([x, , f]) => [Number(x.toFixed(3)), f])).toEqual([[0.5, 2], [1, 2], [0, 1], [0.4, 1]])
    const grazed: BoardPoint[] = [[0.5, 0.5, 2], [1, 0.5, 2], [0, 0.5, 1]]
    expect(thinAcross(grazed, board, toPx, { start: false, end: false }).every((p) => p[2] === 2)).toBe(true)
    expect(thinAcross(grazed, board, toPx, { start: false, end: true }).some((p) => p[2] === 1)).toBe(true)
  })
})
