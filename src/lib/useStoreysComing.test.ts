// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { STOREYS_WAIT_MS, useStoreysComing } from './useStoreysComing'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('waits a bounded time, and again for the next building', () => {
  const h = renderHook(({ open, at }) => useStoreysComing(open, at), { initialProps: { open: true, at: 'Bahnhofstrasse 6' } })
  expect(h.result.current).toBe(true)
  // no answer: the outline can be picked, and the wait does not come back under a pick
  act(() => { vi.advanceTimersByTime(STOREYS_WAIT_MS) })
  expect(h.result.current).toBe(false)
  h.rerender({ open: true, at: 'Bahnhofstrasse 6' })
  expect(h.result.current).toBe(false)
  // the address is corrected while nothing has answered yet
  h.rerender({ open: true, at: 'Hauptstrasse 24' })
  expect(h.result.current).toBe(true)
  act(() => { vi.advanceTimersByTime(STOREYS_WAIT_MS - 1) })
  expect(h.result.current).toBe(true)
})
