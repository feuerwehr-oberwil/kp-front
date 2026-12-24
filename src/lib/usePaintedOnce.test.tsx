// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePaintedOnce } from './usePaintedOnce'

afterEach(() => { vi.useRealTimers() })

describe('usePaintedOnce', () => {
  it('is false on the first render and true after the frame', async () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => usePaintedOnce())
    expect(result.current).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(result.current).toBe(true)
  })

  it('does nothing after an unmount', async () => {
    vi.useFakeTimers()
    const { result, unmount } = renderHook(() => usePaintedOnce())
    unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(result.current).toBe(false)
  })
})
