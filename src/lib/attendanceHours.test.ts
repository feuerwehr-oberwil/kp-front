import { describe, expect, it } from 'vitest'
import { hoursRows } from './attendanceHours'
import type { AttendanceState } from '../types'

const ALARM = '2026-07-08T03:12:00Z'
const ENDE = '2026-07-08T05:42:00Z'

describe('hoursRows', () => {
  it('uses own timestamps when present, fallbacks when missing', () => {
    const att: AttendanceState = {
      p1: { status: 'present', checkedInAt: '2026-07-08T03:20:00Z', displayNameSnapshot: 'Meier' },
      p2: { status: 'left', checkedInAt: '2026-07-08T03:15:00Z', leftAt: '2026-07-08T04:15:00Z', displayNameSnapshot: 'Huber' },
      p3: { status: 'present', displayNameSnapshot: 'Arnold' }, // no timestamps at all
    }
    const rows = hoursRows(att, { alarmedAt: ALARM, endedAt: ENDE })
    expect(rows.map((r) => r.name)).toEqual(['Arnold', 'Huber', 'Meier']) // stable name sort
    const by = Object.fromEntries(rows.map((r) => [r.personId, r]))
    expect(by.p2.minutes).toBe(60) // own von–bis
    expect(by.p1.minutes).toBe(142) // 03:20 → Einsatzende fallback
    expect(by.p3.from).toBe(ALARM) // full fallback span
    expect(by.p3.to).toBe(ENDE)
    expect(by.p3.minutes).toBe(150)
  })

  it('yields null minutes while the Einsatzende is unknown, and for an inverted block', () => {
    const att: AttendanceState = {
      p1: { status: 'present', checkedInAt: ALARM, displayNameSnapshot: 'Meier' },
      p2: { status: 'left', checkedInAt: ENDE, leftAt: ALARM, displayNameSnapshot: 'Huber' }, // inverted
    }
    const rows = hoursRows(att, { alarmedAt: ALARM, endedAt: null })
    const by = Object.fromEntries(rows.map((r) => [r.personId, r]))
    expect(by.p1.minutes).toBeNull()
    expect(by.p2.minutes).toBeNull() // inverted: unresolvable, not «measured as nothing»
  })

  it('takes «von / bis» from the measurable blocks — an unresolved one never becomes the end', () => {
    // CodeRabbit on #510: mergeCloseBlocks puts an unresolved block last
    const att: AttendanceState = {
      p1: {
        status: 'left', displayNameSnapshot: 'Meier', checkedInAt: '2026-07-08T03:15:00Z', leftAt: '2026-07-08T04:15:00Z',
        intervals: [
          { from: '2026-07-08T03:15:00Z', to: '2026-07-08T04:15:00Z' },
          { from: '2026-07-08T05:00:00Z', to: '2026-07-08T03:00:00Z' }, // reversed
        ],
      },
    }
    const [row] = hoursRows(att, { alarmedAt: ALARM, endedAt: ENDE })
    expect([row.from, row.to]).toEqual(['2026-07-08T03:15:00Z', '2026-07-08T04:15:00Z'])
    expect(row.minutes).toBeNull()
  })

  it('keeps rows for people who left — presence is a record', () => {
    const att: AttendanceState = {
      p1: { status: 'left', checkedInAt: ALARM, leftAt: '2026-07-08T04:12:00Z', displayNameSnapshot: 'Weg' },
    }
    expect(hoursRows(att, { alarmedAt: ALARM, endedAt: ENDE })).toHaveLength(1)
  })

  it('bills the blocks, not the span, for someone who left and came back', () => {
    const att: AttendanceState = {
      p1: {
        status: 'left', displayNameSnapshot: 'Rückkehr',
        checkedInAt: '2026-07-08T03:12:00Z', leftAt: '2026-07-08T05:42:00Z',
        intervals: [
          { from: '2026-07-08T03:12:00Z', to: '2026-07-08T04:12:00Z' }, // 60
          { from: '2026-07-08T05:12:00Z', to: '2026-07-08T05:42:00Z' }, // 30
        ],
      },
    }
    const [row] = hoursRows(att, { alarmedAt: ALARM, endedAt: ENDE })
    expect(row.minutes).toBe(90) // NOT the 150 of the outer span — the hour away isn't served
    expect(row.from).toBe('2026-07-08T03:12:00Z')
    expect(row.to).toBe('2026-07-08T05:42:00Z')
    expect(row.intervals).toHaveLength(2)
  })

  // review of #887: the Rapport memoises the rows, so the station's merge gap comes in as an option
  it('merges two blocks by the gap it is given', () => {
    const att: AttendanceState = {
      p1: { status: 'left', displayNameSnapshot: 'Meier', intervals: [
        { from: '2026-07-08T03:20:00Z', to: '2026-07-08T03:30:00Z' },
        { from: '2026-07-08T03:35:00Z', to: '2026-07-08T03:50:00Z' },
      ] },
    }
    const blocks = (mergeGapMin: number) => hoursRows(att, { alarmedAt: ALARM, endedAt: ENDE, mergeGapMin })[0].intervals.length
    expect(blocks(15)).toBe(1)
    expect(blocks(0)).toBe(2)
  })
})
