// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SINGLE_TAP_WAIT_MS, useSingleTap } from './useSingleTap'

describe('useSingleTap', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  const setup = () => {
    const open = vi.fn()
    const box = document.createElement('div')
    const { result, unmount } = renderHook(() => useSingleTap<string>(open, () => box))
    const at = (x: number, t: number) => ({ clientX: x, clientY: 0, timeStamp: t })
    /** one quick tap with its click; true = it was the second of a pair */
    const tap = (what: string, x: number, t: number) => {
      const second = result.current.down(at(x, t))
      result.current.up(at(x, t + 50), () => {})
      result.current.tap(what)
      return second
    }
    return { open, result, unmount, at, tap }
  }

  it('opens a single tap after the wait', () => {
    const { open, tap } = setup()
    tap('house', 0, 0)
    expect(open).not.toHaveBeenCalled()
    vi.advanceTimersByTime(SINGLE_TAP_WAIT_MS)
    expect(open.mock.calls).toEqual([['house']])
  })

  it('opens nothing for a double or triple tap', () => {
    const { open, tap } = setup()
    expect([tap('a', 0, 0), tap('a', 5, 200), tap('a', 0, 400)]).toEqual([false, true, true])
    vi.advanceTimersByTime(1000)
    expect(open).not.toHaveBeenCalled()
  })

  it('opens nothing for tap-and-drag, whose second press never clicks', () => {
    const { open, result, at, tap } = setup()
    tap('a', 0, 0)
    expect(result.current.down(at(0, 200))).toBe(true)
    vi.advanceTimersByTime(1000)
    expect(open).not.toHaveBeenCalled()
  })

  it('gives a press after the wait back to the host, but still swallows its click', () => {
    const { open, result, at, tap } = setup()
    tap('a', 0, 0)
    vi.advanceTimersByTime(SINGLE_TAP_WAIT_MS)
    expect(result.current.down(at(0, 450))).toBe(false)
    result.current.tap('a')
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('takes the later of two quick taps on different places', () => {
    const { open, tap } = setup()
    tap('a', 0, 0)
    tap('b', 100, 200)
    vi.advanceTimersByTime(1000)
    expect(open.mock.calls).toEqual([['b']])
  })

  it('opens at once without a quick press before the click', () => {
    const { open, result, at } = setup()
    result.current.down(at(0, 0)) // held long: the host reports no quick release
    result.current.tap('held')
    expect(open.mock.calls).toEqual([['held']])
  })

  it('drops the waiting tap on a press outside the box, and on unmount', () => {
    const { open, tap, unmount } = setup()
    tap('a', 0, 0)
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    vi.advanceTimersByTime(1000)
    tap('b', 0, 5000)
    unmount()
    vi.advanceTimersByTime(1000)
    expect(open).not.toHaveBeenCalled()
  })
})
