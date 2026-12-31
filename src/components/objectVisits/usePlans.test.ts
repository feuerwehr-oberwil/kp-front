// @vitest-environment jsdom
// The plan reader's close: a double tap on its ‹ must not leave the visit (reported on v0.12.0).

import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../lib/api'
import { getObjectResilient } from '../../lib/incidents'
import { usePlanReader, useVisitPlans } from './usePlans'
import { useStopDocs } from './useStopDocs'
import { getVisit } from '../../objectVisits/api'

vi.mock('../../lib/incidents', async (orig) => ({ ...await orig<typeof import('../../lib/incidents')>(), getObjectResilient: vi.fn() }))
vi.mock('../../objectVisits/api', async (orig) => ({ ...await orig<typeof import('../../objectVisits/api')>(), getVisit: vi.fn() }))

afterEach(() => { vi.useRealTimers() })

describe('usePlanReader', () => {
  it('settles briefly after closing, so the visit ‹ underneath ignores the second tap', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => usePlanReader())
    expect(result.current.settling()).toBe(false)
    act(() => result.current.open(1))
    act(() => { result.current.close(); result.current.close() })
    expect(result.current.index).toBeNull()
    expect(result.current.settling()).toBe(true)
    vi.advanceTimersByTime(600)
    expect(result.current.settling()).toBe(false)
  })
})

describe('what did not load at an object', () => {
  it('the plans say so and are asked for again; an object the station no longer has has none', async () => {
    vi.mocked(getObjectResilient).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ id: 'o', plans: [] } as never)
    const { result } = renderHook(() => useVisitPlans('o'))
    await act(async () => {})
    expect(result.current.failed).toBe(true)
    await act(async () => { result.current.again() })
    expect(result.current.failed).toBe(false)
    vi.mocked(getObjectResilient).mockRejectedValueOnce(new ApiError(404, 'gone'))
    const gone = renderHook(() => useVisitPlans('x'))
    await act(async () => {})
    expect(gone.result.current.failed).toBe(false)
  })

  it('so do the other visits at the stop', async () => {
    vi.mocked(getVisit).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ id: 'v' } as never)
    const { result } = renderHook(() => useStopDocs(['v'], []))
    await act(async () => {})
    expect(result.current.failed).toBe(true)
    await act(async () => { result.current.again() })
    expect(result.current.failed).toBe(false)
    expect(result.current.docs.has('v')).toBe(true)
  })
})
