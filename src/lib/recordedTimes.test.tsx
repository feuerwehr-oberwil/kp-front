// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { SetStateAction } from 'react'
import { noteServerTime, resetServerClock } from './serverClock'
import { useAttendanceActions } from './useAttendanceActions'
import { useMittelActions } from './useMittelActions'
import { useChecklistActions } from './useChecklistActions'
import { useReminders } from './useReminders'
import { conflictResolvedRow, type OpenConflict } from './attendanceConflict'
import { resolveRecordingStart } from './audioImport'
import { newVisitDoc } from '../objectVisits/doc'
import type { AttendanceState, MittelEntry, Person, TimelineEvent } from '../types'
import type { ChecklistState, ChecklistTemplate, Item } from './checklists'

// Every time this device writes into a record is the server's, whatever the device clock says: rows
// of several devices are sorted and read together. Here the device runs two hours ahead.
const DEVICE = Date.parse('2026-06-30T14:00:00.000Z')
const REAL = '2026-06-30T12:00:00.000Z'

beforeEach(() => {
  vi.useFakeTimers({ now: DEVICE })
  noteServerTime(REAL, DEVICE)
})
afterEach(() => { vi.useRealTimers(); resetServerClock() })

/** a slice the writers set, and what it holds */
function slice<T>(value: T) {
  const box = { value, set: (u: SetStateAction<T>) => { box.value = typeof u === 'function' ? (u as (v: T) => T)(box.value) : u } }
  return box
}

it('Anwesenheit: «gegangen», and coming back', () => {
  const p = { id: 'p1', displayName: 'Muster Anna' } as Person
  const att = slice<AttendanceState>({})
  const actions = () => renderHook(() => useAttendanceActions({
    attendance: att.value, setAttendance: att.set, blockedAttendanceIds: new Set(), startedAt: '2026-06-30T11:00:00.000Z',
    reportDoneAt: null, noteMemory: { current: {} }, log: () => {},
  })).result.current
  actions().markPresent(p)
  actions().markLeft(p)
  actions().markPresent(p)
  expect(JSON.stringify(att.value)).toContain(REAL)
  expect(JSON.stringify(att.value)).not.toContain('T14:')
})

it('Mittel and a Checkliste tick', () => {
  const mittel = slice<MittelEntry[]>([])
  const m = renderHook(() => useMittelActions({ mittel: mittel.value, setMittel: mittel.set, authorName: 'FU', log: () => {} }))
  act(() => { m.result.current.saveMittel({ label: 'Schlauch', unit: 'Stk.', menge: 1 }) })
  expect(mittel.value[0].at).toBe(REAL)

  const lists = slice<ChecklistState>({})
  const c = renderHook(() => useChecklistActions({
    canTick: true, checklists: lists.value, setChecklists: lists.set, authorName: 'FU', log: () => {}, emit: () => {},
  }))
  act(() => { c.result.current.toggleTick({ id: 'fu' } as ChecklistTemplate, { id: 'i1', text: 'Funk' } as Item) })
  expect(lists.value.fu.ticks.i1.t).toBe(REAL)
})

it('a snoozed Pendenz is due in the minutes that were picked', () => {
  const rows: { reminder?: TimelineEvent['reminder'] }[] = []
  const copy = { dueTitle: '', doneLog: '', pendenzDoneLog: '', snoozeLog: '', reopenLog: '', pendenzReopenLog: '' }
  const r = renderHook(() => useReminders([], (row) => { rows.push(row) }, copy))
  act(() => { r.result.current.snooze({ id: 'r1', text: 'Keller', dueAt: REAL } as Parameters<typeof r.result.current.snooze>[0], 10) })
  expect(rows[0].reminder?.dueAt).toBe('2026-06-30T12:10:00.000Z')
})

it('a settled conflict, an imported recording and an Objektbesuch', () => {
  const open: OpenConflict = { rowId: 'x', sig: 's', key: 'p1', name: 'Muster Anna', what: 'bis', sides: [] }
  expect(conflictResolvedRow(open, 'both', 'FU').at).toBe(REAL)
  // 13:00 by the clock on the wall is still to come: it was yesterday
  const real = new Date(REAL)
  const inAnHour = `${String(real.getHours() + 1).padStart(2, '0')}:00`
  expect(resolveRecordingStart(inAnHour)?.getDate()).toBe(real.getDate() - 1)
  const visit = newVisitDoc({ place: { kind: 'place' } as unknown as NonNullable<Parameters<typeof newVisitDoc>[0]['place']>, checklist: null })
  expect(new Date(visit.visitedAt).toISOString()).toBe(REAL)
})
