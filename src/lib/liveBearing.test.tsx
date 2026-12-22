// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { liveValue } from './liveValue'
import { setLiveBearing, useLiveBearing, useLiveBearingIf, useMapBearing } from './liveBearing'
import type { MapCamera } from '../types'

afterEach(() => { act(() => setLiveBearing(null)) })

describe('liveBearing — the wind arrow turns with the finger', () => {
  it('falls back to the settled bearing while no Karte is mounted', () => {
    const { result } = renderHook(() => useLiveBearing(42))
    expect(result.current).toBe(42)
  })

  it('follows every rotate frame, not only the end of the gesture', () => {
    const { result } = renderHook(() => useLiveBearing(0))
    act(() => setLiveBearing(10))
    expect(result.current).toBe(10)
    act(() => setLiveBearing(27.5))
    expect(result.current).toBe(27.5)
  })

  it('a live bearing of 0 is a bearing, not «no Karte»', () => {
    const { result } = renderHook(() => useLiveBearing(90))
    act(() => setLiveBearing(0))
    expect(result.current).toBe(0)
  })

  it('hands back to the fallback once the Karte unmounts', () => {
    const { result } = renderHook(() => useLiveBearing(15))
    act(() => setLiveBearing(200))
    act(() => setLiveBearing(null))
    expect(result.current).toBe(15)
  })
})

describe('useLiveBearingIf — only the glyphs that turn with the map', () => {
  it('a reader that does not turn stays at its fallback and is not rendered per frame', () => {
    let renders = 0
    const { result } = renderHook(() => { renders++; return useLiveBearingIf(false, 30) })
    const before = renders
    act(() => setLiveBearing(10))
    act(() => setLiveBearing(12))
    expect(result.current).toBe(30)
    expect(renders).toBe(before)
  })

  it('a reader that turns follows the live bearing', () => {
    const { result } = renderHook(() => useLiveBearingIf(true, 30))
    act(() => setLiveBearing(12))
    expect(result.current).toBe(12)
  })
})

describe('useMapBearing — a read-out beside the map', () => {
  const cam = (bearing: number) => liveValue<MapCamera>({ bearing, center: [7.55, 47.51], zoom: 17 })

  it('keeps the last settled bearing once the Karte unmounts', () => {
    const camera = cam(0)
    const { result } = renderHook(() => useMapBearing(camera))
    act(() => { setLiveBearing(60); camera.set({ ...camera.get(), bearing: 60 }) })
    act(() => setLiveBearing(null))
    expect(result.current).toBe(60)
  })

  it('is not rendered by a pan, only by a turn', () => {
    const camera = cam(30)
    let renders = 0
    renderHook(() => { renders++; return useMapBearing(camera) })
    const before = renders
    act(() => camera.set({ ...camera.get(), center: [7.56, 47.52] }))
    expect(renders).toBe(before)
    act(() => camera.set({ ...camera.get(), bearing: 45 }))
    expect(renders).toBe(before + 1)
  })
})
