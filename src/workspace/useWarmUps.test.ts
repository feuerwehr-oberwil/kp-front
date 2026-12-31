// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDispatchTextAhead } from '../lib/dispatchText'
import { prewarmPlans } from '../lib/pdfRaster'
import { loadAudioPlayerSheet, loadHelpOverlay, loadRecordSurfaces, loadReplayBar, loadReportPreflight, loadWhiteboard } from './lazySurfaces'
import { useWarmUps } from './useWarmUps'

vi.mock('./lazySurfaces', () => {
  const load = () => vi.fn(() => Promise.resolve())
  return {
    loadWhiteboard: load(), loadReportPreflight: load(), loadReplayBar: load(), loadAudioPlayerSheet: load(),
    loadRecordSurfaces: load(), loadHelpOverlay: load(),
  }
})
vi.mock('../lib/pdfRaster', () => ({ prewarmPlans: vi.fn() }))
vi.mock('../lib/dispatchText', () => ({ useDispatchTextAhead: vi.fn() }))

const plans = [{ id: 'p1', imageUrl: '/plans/p1.png' }]
const loaders = [loadWhiteboard, loadReportPreflight, loadReplayBar, loadAudioPlayerSheet, loadRecordSurfaces, loadHelpOverlay]
const started = () => [...loaders, prewarmPlans].reduce((n, f) => n + vi.mocked(f).mock.calls.length, 0)

// WebKit's shape: no requestIdleCallback, so whenIdle is a plain 600 ms timer
let ric: unknown
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  ric = (window as { requestIdleCallback?: unknown }).requestIdleCallback
  delete (window as { requestIdleCallback?: unknown }).requestIdleCallback
})
afterEach(() => {
  vi.useRealTimers()
  if (ric) (window as { requestIdleCallback?: unknown }).requestIdleCallback = ric
})

describe('useWarmUps — speculative warm-ups wait for the opening cover', () => {
  it('starts nothing under the cover but the dispatch text, and everything once it is off', () => {
    const { rerender } = renderHook(({ coverOff }) => useWarmUps({ incidentId: 'e1', coverOff, mapBusy: false, asLink: false, resolvedPlanDocs: plans, activePlanId: 'p1' }),
      { initialProps: { coverOff: false } })
    vi.advanceTimersByTime(5_000)
    expect(started()).toBe(0)
    expect(useDispatchTextAhead).toHaveBeenLastCalledWith('e1')
    rerender({ coverOff: true })
    vi.advanceTimersByTime(600)
    for (const load of loaders) expect(load).toHaveBeenCalledTimes(1)
    expect(prewarmPlans).toHaveBeenCalledTimes(1)
  })

  it('warms up a session that opened without a cover', () => {
    renderHook(() => useWarmUps({ incidentId: 'e1', coverOff: true, mapBusy: false, asLink: false, resolvedPlanDocs: plans, activePlanId: 'p1' }))
    vi.advanceTimersByTime(600)
    expect(started()).toBe(loaders.length + 1)
  })

  it('leaves the link to the Karte in view while its tiles load, but not for ever', () => {
    renderHook(() => useWarmUps({ incidentId: 'e1', coverOff: true, mapBusy: true, asLink: false, resolvedPlanDocs: plans, activePlanId: 'p1' }))
    vi.advanceTimersByTime(5_000)
    expect(started()).toBe(0)
    act(() => { vi.advanceTimersByTime(3_000) })
    vi.advanceTimersByTime(600)
    expect(started()).toBe(loaders.length + 1)
  })

  it('never warms up an Atemschutz-Link phone', () => {
    renderHook(() => useWarmUps({ incidentId: 'e1', coverOff: true, mapBusy: false, asLink: true, resolvedPlanDocs: plans, activePlanId: 'p1' }))
    vi.advanceTimersByTime(5_000)
    expect(started()).toBe(0)
    expect(useDispatchTextAhead).toHaveBeenLastCalledWith(null)
  })
})
