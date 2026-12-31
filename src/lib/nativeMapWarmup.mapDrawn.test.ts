// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

beforeEach(() => { vi.resetModules(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('waits for the first complete map, and no longer than its limit', async () => {
  const { mapDrawn } = await import('./nativeMapWarmup')
  const go = vi.fn()
  void mapDrawn().then(go)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(go).not.toHaveBeenCalled()
  window.dispatchEvent(new Event('kp-map-whole'))
  await vi.advanceTimersByTimeAsync(0)
  expect(go).toHaveBeenCalledOnce()
})

it('a page without a map is held back once, not at every ask', async () => {
  const { mapDrawn } = await import('./nativeMapWarmup')
  const go = vi.fn()
  void mapDrawn().then(go)
  await vi.advanceTimersByTimeAsync(6_000)
  expect(go).toHaveBeenCalledOnce()
  void mapDrawn().then(go)
  await vi.advanceTimersByTimeAsync(0)
  expect(go).toHaveBeenCalledTimes(2)
})
