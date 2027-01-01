// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiveraAlarm, IncidentMeta } from './incidents'
import { useArrival, useArrivalTone } from './useArrivalTone'

const { arrivalTone } = vi.hoisted(() => ({ arrivalTone: vi.fn() }))
vi.mock('./alarm', () => ({ arrivalTone }))

describe('useArrivalTone', () => {
  beforeEach(() => arrivalTone.mockReset())

  it('rings once per new alarm on the Karte, never again for the same row', () => {
    const { rerender } = renderHook(({ k, ring }) => useArrivalTone(k, ring), { initialProps: { k: null as string | null, ring: true } })
    expect(arrivalTone).not.toHaveBeenCalled()
    rerender({ k: 'alarm:7', ring: true })
    expect(arrivalTone).toHaveBeenCalledTimes(1)
    rerender({ k: 'alarm:7', ring: true })
    rerender({ k: null, ring: true })
    rerender({ k: 'alarm:7', ring: true }) // ✕-ed and back: the same alarm
    expect(arrivalTone).toHaveBeenCalledTimes(1)
    rerender({ k: 'incident:a', ring: true })
    expect(arrivalTone).toHaveBeenCalledTimes(2)
  })

  it('an alarm that arrived inside an Einsatz stays quiet when the device goes back to the Karte', () => {
    const { rerender } = renderHook(({ k, ring }) => useArrivalTone(k, ring), { initialProps: { k: 'alarm:9' as string | null, ring: false } })
    rerender({ k: 'alarm:9', ring: true })
    expect(arrivalTone).not.toHaveBeenCalled()
  })
})

describe('useArrival', () => {
  const NOW = Date.parse('2027-01-01T12:00:00Z')
  const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString()
  const alarm = (divera_id: number, minutesAgo: number) => ({ divera_id, ts_create: NOW / 1000 - minutesAgo * 60, received_at: iso(0) }) as DiveraAlarm
  const einsatz = (id: string, minutesAgo: number, more = {}) => ({ id, source: 'divera', started_at: iso(minutesAgo), created_at: iso(0), ...more }) as IncidentMeta
  const arrival = (a: DiveraAlarm | null, i: IncidentMeta | null) => renderHook((p) => useArrival(p.a, p.i, true), { initialProps: { a, i } })
  beforeEach(() => arrivalTone.mockReset())

  it('an older alarm that reached the board late leaves row and tone to the Einsatz of a minute ago', () => {
    const { result, rerender } = arrival(alarm(5, 300), null)
    expect(result.current).toBe('alarm')
    rerender({ a: alarm(5, 300), i: einsatz('a', 1) })
    expect(result.current).toBe('incident')
    expect(arrivalTone).toHaveBeenCalledTimes(2)
    rerender({ a: alarm(5, 300), i: null }) // the Einsatz is open: the older one comes forward, unrung
    expect(result.current).toBe('alarm')
    expect(arrivalTone).toHaveBeenCalledTimes(2)
  })

  it('a second alarm after the Einsatz, or of the same moment, waits for a decision and takes the row', () => {
    expect(arrival(alarm(2, 1), einsatz('a', 20)).result.current).toBe('alarm')
    expect(arrival(alarm(2, 20), einsatz('a', 20)).result.current).toBe('alarm')
  })

  it('a hand-over counts from its arrival here, not from the card it came from', () => {
    expect(arrival(alarm(2, 20), einsatz('a', 240, { source: 'kp-rueck' })).result.current).toBe('incident')
  })

  it('is nobody when nothing arrived', () => {
    expect(arrival(null, null).result.current).toBeNull()
    expect(arrivalTone).not.toHaveBeenCalled()
  })
})
