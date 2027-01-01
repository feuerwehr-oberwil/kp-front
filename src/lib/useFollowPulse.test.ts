// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appConfig } from '../config/appConfig'
import { stubMatchMedia } from '../test/dom.test-utils'
import { useFollowPulse } from './useFollowPulse'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const mount = () => {
  const setPaintProperty = vi.fn()
  const map = { current: { getLayer: () => ({}), setPaintProperty } as unknown as MapLibreMap }
  renderHook(() => useFollowPulse(map, 'l'))
  return setPaintProperty
}

it('runs the line once, off its end, and stops', () => {
  stubMatchMedia(() => false)
  const paint = mount()
  vi.advanceTimersByTime(appConfig.drawing.follow.pulseMs + 50)
  expect(paint.mock.lastCall?.[2][3]).toBeCloseTo(1) // the tail has reached the end
  const frames = paint.mock.calls.length
  vi.advanceTimersByTime(1000)
  expect(paint).toHaveBeenCalledTimes(frames)
})

it('stays still under reduced motion', () => {
  stubMatchMedia(() => true)
  const paint = mount()
  vi.advanceTimersByTime(1000)
  expect(paint).not.toHaveBeenCalled()
})
