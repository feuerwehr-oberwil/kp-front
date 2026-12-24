// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useFreshPoint } from './useFreshPoint'
import { TAP_GAP_MS } from './tapDragZoom'

afterEach(() => { vi.useRealTimers() })

/** a path of `n` points, the same point objects every time – as a path that grows by appending */
const POINTS = Array.from({ length: 8 }, (_, i) => [i, i] as const)
const pts = (n: number) => POINTS.slice(0, n)

// Messen (sweep 27.10.2026 #8): the point a tap just placed lets the tap pair's second press
// through to the zoom for one tap gap, then is an ordinary handle again
describe('useFreshPoint', () => {
  it('marks the point just added, for one tap gap', () => {
    vi.useFakeTimers()
    const h = renderHook(({ n }) => useFreshPoint(pts(n), 'line'), { initialProps: { n: 1 } })
    expect(h.result.current).toBeNull() // what was there on mount is not new
    h.rerender({ n: 2 })
    expect(h.result.current).toBe(1)
    act(() => { vi.advanceTimersByTime(TAP_GAP_MS - 1) })
    expect(h.result.current).toBe(1)
    act(() => { vi.advanceTimersByTime(1) })
    expect(h.result.current).toBeNull()
  })

  it('a second point restarts the window on the newest one', () => {
    vi.useFakeTimers()
    const h = renderHook(({ n }) => useFreshPoint(pts(n), 'line'), { initialProps: { n: 0 } })
    h.rerender({ n: 1 })
    act(() => { vi.advanceTimersByTime(TAP_GAP_MS - 100) })
    h.rerender({ n: 2 })
    act(() => { vi.advanceTimersByTime(200) })
    expect(h.result.current).toBe(1)
  })

  it('a deleted point or a reset is nothing new', () => {
    const h = renderHook(({ n }) => useFreshPoint(pts(n), 'line'), { initialProps: { n: 3 } })
    h.rerender({ n: 4 })
    h.rerender({ n: 3 })
    expect(h.result.current).toBeNull()
    h.rerender({ n: 0 })
    expect(h.result.current).toBeNull()
  })

  // UX sweep 29.11.2026 #10: a kept measurement comes back after Esc or on its own sheet – its last
  // node is not new; nor is a node put in through «+»
  it('a path shown again, or a point inserted mid-path, is nothing new', () => {
    const h = renderHook(({ p, path }) => useFreshPoint(p, path), { initialProps: { p: pts(0), path: 'none' } })
    h.rerender({ p: pts(3), path: 'line' })
    expect(h.result.current).toBeNull()
    const [a, b, c] = pts(3)
    h.rerender({ p: [a, [9, 9] as const, b, c], path: 'line' })
    expect(h.result.current).toBeNull()
  })
})
