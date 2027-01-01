// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { alarmedAt, shownAlarms, waitingAlarms } from './diveraDismiss'
import type { DiveraAlarm } from './incidents'

const alarm = { divera_id: 1, title: 'Brandmeldeanlage', address: 'Bachweg 1, Musterdorf', received_at: '' } as DiveraAlarm
const now = Date.parse('2026-11-17T03:00:00Z')
const at = (id: number, minutesAgo: number) =>
  ({ ...alarm, divera_id: id, received_at: new Date(now - minutesAgo * 60_000).toISOString() })

/** One that reached the board just now, sent `minutesAgo`. */
const sent = (id: number, minutesAgo: number) => ({ ...at(id, 0), ts_create: now / 1000 - minutesAgo * 60 })

// Sweep 09.11.2026, UX.6: «Neuer Einsatz» waited for an EMPTY pool, but the pool keeps every
// untaken alarm for ever – App gates on what this returns instead.
describe('shownAlarms', () => {
  it('leaves out what is hidden on this device and what is older than 3 h', () => {
    const pool = [at(1, 5), at(2, 10), at(3, 181)]
    expect(shownAlarms(pool, new Set([2]), now).map((a) => a.divera_id)).toEqual([1])
  })

  it('leaves out an alarm that was over before the board heard of it – the list keeps it', () => {
    const pool = [{ ...at(1, 5), closed: true }, at(2, 10)]
    expect(shownAlarms(pool, new Set(), now).map((a) => a.divera_id)).toEqual([2])
    expect(waitingAlarms(pool, now).map((a) => a.divera_id)).toEqual([1, 2])
  })

  it('is empty for a pool of only stale and hidden alarms', () => {
    expect(shownAlarms([at(2, 10), at(3, 600)], new Set([2]), now)).toEqual([])
  })
})

// Owner, 17.11.2026 («Just list it, no hidden state»): ✕ puts the banner away, never the alarm.
describe('waitingAlarms', () => {
  it('lists the alarms younger than 3 h – it knows nothing of a ✕', () => {
    const pool = [at(1, 5), at(2, 10), at(3, 181)]
    expect(waitingAlarms(pool, now).map((a) => a.divera_id)).toEqual([1, 2])
  })

  it('puts the alarm that went out last first, whenever each one reached the board', () => {
    const pool = [sent(1, 300), sent(2, 20), sent(3, 1), at(4, 10)]
    expect(waitingAlarms(pool, now).map((a) => a.divera_id)).toEqual([3, 4, 2, 1])
  })

  it('lists a closed one for 24 h from its alarm, not for 3 h from its arrival', () => {
    const closed = (id: number, hours: number, arrived: number) => ({ ...sent(id, hours * 60), closed: true, received_at: at(id, arrived).received_at })
    const pool = [closed(1, 5, 240), closed(2, 23, 0), closed(3, 25, 120)]
    expect(waitingAlarms(pool, now).map((a) => a.divera_id)).toEqual([1, 2])
  })
})

describe('alarmedAt', () => {
  it('falls back to the arrival for a time no clock can show', () => {
    for (const ts_create of [null, 0, -5, 1e17]) expect(alarmedAt({ ...at(1, 5), ts_create })).toBe(at(1, 5).received_at)
  })
})
