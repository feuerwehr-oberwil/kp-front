// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useRadarFrameIndex, useRadarPlayback } from './useRadarPlayback'
import type { WeatherRadar } from './weatherLayer'

// Ported from kp-rueck (R5, weather-radar-controls.test.tsx).

function radar(keys: string[]): WeatherRadar {
  return {
    frames: keys.map((key) => ({ key, time: `2026-10-08T${key.slice(8, 10)}:${key.slice(10)}:00Z` })),
    coordinates: null,
    data_time: null,
    stale: false,
    stale_after_seconds: 900,
    status: { last_attempt_at: null, last_success_at: null, last_error: null, last_error_at: null },
    legend: [],
    attribution: 'MeteoSchweiz',
    source_url: '',
  }
}

/** the playback with the frame its readers show (the map's radar source, the pill) */
function usePlaybackAndFrame(r: WeatherRadar) {
  const playback = useRadarPlayback(r)
  return { ...playback, frameIndex: useRadarFrameIndex(r, playback.picked) }
}

describe('useRadarPlayback', () => {
  it('follows the newest frame until somebody scrubs', () => {
    const { result, rerender } = renderHook(({ r }) => usePlaybackAndFrame(r), {
      initialProps: { r: radar(['202610081700', '202610081705']) },
    })
    expect(result.current.frameIndex).toBe(1)
    rerender({ r: radar(['202610081700', '202610081705', '202610081710']) })
    expect(result.current.frameIndex).toBe(2)
  })

  it('stays on the picked FRAME when the hour shifts by one', () => {
    const { result, rerender } = renderHook(({ r }) => usePlaybackAndFrame(r), {
      initialProps: { r: radar(['202610081700', '202610081705', '202610081710']) },
    })
    act(() => result.current.pick(1)) // 17:05
    rerender({ r: radar(['202610081705', '202610081710', '202610081715']) })
    expect(result.current.frameIndex).toBe(0) // still 17:05, now first in the list
  })

  it('falls back to now when the picked frame aged out, and on reset', () => {
    const { result, rerender } = renderHook(({ r }) => usePlaybackAndFrame(r), {
      initialProps: { r: radar(['202610081700', '202610081705', '202610081710']) },
    })
    act(() => result.current.pick(0)) // 17:00
    rerender({ r: radar(['202610081705', '202610081710', '202610081715']) })
    expect(result.current.frameIndex).toBe(2)
    act(() => result.current.pick(1))
    act(() => result.current.reset())
    expect(result.current.frameIndex).toBe(2)
    expect(result.current.playing).toBe(false)
  })
})

// KP phone, 29.11.2026: the loop's step was state of the host (IncidentWorkspace, KarteApp), so a
// playing radar rendered the whole workspace every 650 ms. A step is a store write its readers follow.
describe('useRadarPlayback · the loop', () => {
  afterEach(() => { vi.useRealTimers() })

  it('steps the frame without rendering its host', () => {
    vi.useFakeTimers()
    const r = radar(['202610081700', '202610081705', '202610081710', '202610081715'])
    let hostRenders = 0
    const { result } = renderHook(() => { hostRenders++; return useRadarPlayback(r) })
    const frame = renderHook(() => useRadarFrameIndex(r, result.current.picked))
    act(() => result.current.togglePlaying())
    hostRenders = 0
    // it rests on the newest frame for three steps, then starts over from the oldest
    act(() => { vi.advanceTimersByTime(650 * 3) })
    expect(frame.result.current).toBe(3)
    act(() => { vi.advanceTimersByTime(650) })
    expect(frame.result.current).toBe(0)
    act(() => { vi.advanceTimersByTime(650) })
    expect(frame.result.current).toBe(1)
    act(() => { vi.advanceTimersByTime(10_000) }) // ~15 steps: the loop keeps going
    expect(hostRenders).toBe(0)
    // stopping lands back on «now»
    act(() => result.current.togglePlaying())
    expect(frame.result.current).toBe(3)
    expect(result.current.playing).toBe(false)
  })
})
