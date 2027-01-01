// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useFilmClock } from './useFilmClock'

afterEach(() => vi.useRealTimers())

describe('useFilmClock', () => {
  it('ends on its second from where it started, and a new run starts over', () => {
    vi.useFakeTimers()
    const frame = vi.fn()
    const { rerender } = renderHook(({ run, from }) => useFilmClock(run, 40_000, from, frame), { initialProps: { run: null as number | null, from: 0.5 } })
    act(() => { vi.advanceTimersByTime(1000) })
    expect(frame).not.toHaveBeenCalled()
    rerender({ run: 1, from: 0.5 })
    act(() => { vi.advanceTimersByTime(19_750) })
    expect(frame.mock.lastCall?.[0]).toBeCloseTo(0.99375)
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(frame).toHaveBeenLastCalledWith(1)
    expect(frame).toHaveBeenCalledTimes(80)
    rerender({ run: 2, from: 0 })
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(frame.mock.lastCall?.[0]).toBeCloseTo(0.25)
  })
})
