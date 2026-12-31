// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePageAway } from './usePageAway'

const turn = (state: 'hidden' | 'visible') => act(() => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
  document.dispatchEvent(new Event('visibilitychange'))
})
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); vi.useRealTimers() })
const awayFor = (sec: number) => { turn('hidden'); vi.advanceTimersByTime(sec * 1000); turn('visible') }

it('tells how long the page was away, until it is forgotten', () => {
  const { result } = renderHook(() => usePageAway(0))
  awayFor(10)
  expect(result.current[0]).toBe(0)
  awayFor(120)
  expect(result.current[0]).toBe(120_000)
  act(() => result.current[1]())
  expect(result.current[0]).toBe(0)
})

it('tells it after the phone threw the page away, too', () => {
  const { unmount } = renderHook(() => usePageAway(0))
  turn('hidden'); unmount(); vi.advanceTimersByTime(60_000)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  expect(renderHook(() => usePageAway(0)).result.current[0]).toBe(60_000)
})

it('says nothing while nobody is inside', () => {
  const { result } = renderHook(() => usePageAway(null))
  awayFor(120)
  expect(result.current[0]).toBe(0)
})

it('counts a Trupp that went in while the page was away, not one that goes in after it', () => {
  const { result, rerender } = renderHook(({ since }: { since: number | null }) => usePageAway(since), { initialProps: { since: null as number | null } })
  awayFor(120)
  rerender({ since: Date.now() + 5_000 })
  expect(result.current[0]).toBe(0)
  rerender({ since: Date.now() - 60_000 })
  expect(result.current[0]).toBe(120_000)
})
