// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { boardGeometry, floorGrid } from './floorArrangement'
import { useArrangedView } from './useArrangedView'

const FLOORS = [2, 1, 0, -1]
const grid = floorGrid({ count: 4, tileAR: 0.5, room: { w: 2000, h: 1100 }, stackW: 500 })
const side = { geo: boardGeometry(true, FLOORS, 4, grid), fit: { w: 900, h: 1800 }, floorsTTB: FLOORS }
const stack = { geo: boardGeometry(true, FLOORS, 4, null), fit: { w: 500, h: 1000 }, floorsTTB: FLOORS }

const mount = (first: typeof side, at: { s: number; x: number; y: number }, savedCols?: number) => {
  const view = {
    scaleRef: { current: at.s }, posRef: { current: { x: at.x, y: at.y } }, restRef: { current: { scale: 1 } }, rested: { current: at.s === 1 },
    applyView: vi.fn((s: number, p: { x: number; y: number }) => { view.scaleRef.current = s; view.posRef.current = p }),
    fitView: vi.fn(), clamp: (s: number) => s,
  }
  const h = renderHook((p: typeof side) => useArrangedView({ ...p, view, planId: 'g', savedCols, colsNow: { current: 1 } }), { initialProps: first })
  return { view, to: h.rerender }
}

describe('useArrangedView', () => {
  it('keeps the spot in the middle and its size when the grid folds back into the stack', () => {
    const s = 3, w = side.fit.w * s, h = side.fit.h * s
    const { view, to } = mount(side, { s, x: (side.geo.spanX / 2 - side.geo.mapX(1, 0.3)) * w, y: (side.geo.spanY / 2 - side.geo.mapY(1, 0.6)) * h })
    to(stack)
    const [now, pos] = view.applyView.mock.calls[0]
    expect(now * stack.fit.w).toBeCloseTo(w)
    expect(0.5 - pos.x / w).toBeCloseTo(0.3)
    expect(0.5 - pos.y / (stack.fit.h * now)).toBeCloseTo(stack.geo.stackY(1, 0.6))
  })

  it('leaves a board at rest to «eingepasst», and a stack that stays one as it is', () => {
    const rest = mount(stack, { s: 1, x: 0, y: 0 })
    rest.to(side)
    const zoomed = mount(stack, { s: 3, x: 40, y: 0 })
    zoomed.to({ ...stack, fit: { w: 400, h: 800 } })
    for (const { view } of [rest, zoomed]) { expect(view.applyView).not.toHaveBeenCalled(); expect(view.fitView).not.toHaveBeenCalled() }
  })

  it('fits when the storey in the middle is gone, or the remembered view was of other columns', () => {
    const gone = mount(side, { s: 3, x: (side.geo.spanX / 2 - 0.5) * 2700, y: (side.geo.spanY / 2 - side.geo.mapY(2, 0.5)) * 5400 })
    gone.to({ ...side, floorsTTB: [1, 0, -1], geo: boardGeometry(true, [1, 0, -1], 3, null) })
    expect(gone.view.fitView).toHaveBeenCalledOnce()
    expect(mount(side, { s: 3, x: 0, y: 0 }, 1).view.fitView).toHaveBeenCalledOnce()
  })
})
