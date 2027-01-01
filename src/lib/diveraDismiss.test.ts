// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { shownAlarms, waitingAlarms } from './diveraDismiss'
import type { DiveraAlarm } from './incidents'

const alarm = { divera_id: 1, title: 'Brandmeldeanlage', address: 'Bachweg 1, Musterdorf', received_at: '' } as DiveraAlarm
const now = Date.parse('2026-11-17T03:00:00Z')
const at = (id: number, minutesAgo: number) =>
  ({ ...alarm, divera_id: id, received_at: new Date(now - minutesAgo * 60_000).toISOString() })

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
})
