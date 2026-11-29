// @vitest-environment jsdom
// The tag pass during a pan reads no layout of the chrome: the bars, rails and panels over the map
// do not move with it (perf sweep 2, 29.11.2026, block 17f – every MOVE_PASS_MS of a pan forced a
// layout). The settled passes measure it; a move pass reuses what they found.
import { act, renderHook } from '@testing-library/react'
import type { MapRef } from 'react-map-gl/maplibre'
import { afterEach, expect, it, vi } from 'vitest'
import type { StationObject } from '../../lib/api/stationReference'
import { useTagPlacement } from './useKarteTags'

afterEach(() => { vi.useRealTimers() })

/** the viewer's DOM as the hook reads it: a bar over a 400×800 map, its rect counted */
function stage() {
  const reads = { chrome: 0 }
  let barBottom = 60
  const root = document.createElement('div')
  const bar = document.createElement('div')
  bar.getBoundingClientRect = () => { reads.chrome++; return { left: 0, top: 0, right: 400, bottom: barBottom, width: 400, height: barBottom } as DOMRect }
  root.appendChild(bar)
  const container = document.createElement('div')
  container.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800 }) as DOMRect
  const on: Record<string, (() => void)[]> = {}
  const map = {
    getZoom: () => 18, getContainer: () => container, project: () => ({ x: 200, y: 400 }),
    getMap: () => ({ on: (ev: string, f: () => void) => { (on[ev] ??= []).push(f) }, off: () => {} }),
  }
  const objects = [{ id: 'o1', name: 'Schulhaus', kind: 'building', lng: 7.5, lat: 47.5, plans: [], floors: [] }] as unknown as StationObject[]
  // the props as the viewer holds them: state and refs, one identity across the hook's renders
  const props = {
    mapRef: { current: map as unknown as MapRef }, rootRef: { current: root as HTMLDivElement },
    view: { center: [7.5, 47.5] as [number, number], zoom: 18 }, objects, selId: null, objectsOn: true, covered: '', phone: true, catOff: () => false,
  }
  /** one pan: its start, then ten move samples 210 ms apart */
  const pan = async () => {
    act(() => (on.movestart ?? []).forEach((f) => f()))
    for (let i = 0; i < 10; i++) {
      act(() => (on.move ?? []).forEach((f) => f()))
      await act(() => vi.advanceTimersByTimeAsync(210))
    }
  }
  return { reads, props, pan, fold: (bottom: number) => { barBottom = bottom } }
}

it('a pan measures the chrome once at its start, not on every move pass', async () => {
  vi.useFakeTimers()
  const s = stage()
  renderHook(() => useTagPlacement(s.props))
  await act(() => vi.advanceTimersByTimeAsync(500)) // the settled passes: the frame and the 400 ms one
  const settled = s.reads.chrome
  expect(settled).toBeGreaterThan(0)
  await s.pan()
  expect(s.reads.chrome).toBe(settled + 1)
})

// review of #890: a panel that folds a section while it stays open re-runs no effect
it('sees chrome that changed between two pans', async () => {
  vi.useFakeTimers()
  const s = stage()
  renderHook(() => useTagPlacement(s.props))
  await act(() => vi.advanceTimersByTimeAsync(500))
  await s.pan()
  const before = s.reads.chrome
  s.fold(20)
  await s.pan()
  expect(s.reads.chrome).toBe(before + 1)
})
