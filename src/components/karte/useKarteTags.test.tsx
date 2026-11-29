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

it('a pan re-places the tags without measuring the chrome again', async () => {
  vi.useFakeTimers()
  let chromeReads = 0
  const root = document.createElement('div')
  const bar = document.createElement('div')
  bar.getBoundingClientRect = () => { chromeReads++; return { left: 0, top: 0, right: 400, bottom: 60, width: 400, height: 60 } as DOMRect }
  root.appendChild(bar)
  const container = document.createElement('div')
  container.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800 }) as DOMRect
  const moves: (() => void)[] = []
  const map = {
    getZoom: () => 18, getContainer: () => container, project: () => ({ x: 200, y: 400 }),
    getMap: () => ({ on: (_: string, f: () => void) => moves.push(f), off: () => {} }),
  }
  const objects = [{ id: 'o1', name: 'Schulhaus', kind: 'building', lng: 7.5, lat: 47.5, plans: [], floors: [] }] as unknown as StationObject[]
  // the props as the viewer holds them: state and refs, one identity across the hook's renders
  const props = {
    mapRef: { current: map as unknown as MapRef }, rootRef: { current: root as HTMLDivElement },
    view: { center: [7.5, 47.5] as [number, number], zoom: 18 }, objects, selId: null, objectsOn: true, covered: '', phone: true, catOff: () => false,
  }
  renderHook(() => useTagPlacement(props))
  await act(() => vi.advanceTimersByTimeAsync(500)) // the settled passes: the frame and the 400 ms one
  const settled = chromeReads
  expect(settled).toBeGreaterThan(0)
  for (let i = 0; i < 10; i++) {
    act(() => moves.forEach((f) => f()))
    await act(() => vi.advanceTimersByTimeAsync(210))
  }
  expect(chromeReads).toBe(settled)
})
