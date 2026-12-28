// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OpenReminder } from '../reminders'
import { noteServerTime, resetServerClock } from '../serverClock'
import { useNotices } from './notices'

const phone = vi.hoisted(() => ({ set: vi.fn(async (_: { items: unknown[] }) => undefined) }))
vi.mock('./features', () => ({ has: () => true, Notices: phone }))
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); resetServerClock() })

const item = (id: string, dueAt?: string) => ({ id, rowId: id, text: `Text ${id}`, dueAt, createdAt: '' }) as OpenReminder
const open = [item('r1', '2026-12-24T03:10:00Z'), item('pendenz'), item('before', '2026-12-23T20:00:00Z')]

it('hands the phone the timed ones, none due before the Einsatzende, and takes them back on leaving', () => {
  const { rerender, unmount } = renderHook(({ wanted }) => useNotices(open, { wanted, title: 'Pendenz fällig', closedAt: '2026-12-23T21:00:00Z' }), { initialProps: { wanted: true } })
  expect(phone.set).toHaveBeenLastCalledWith({ items: [{ id: 'r1', at: Date.parse('2026-12-24T03:10:00Z'), title: 'Pendenz fällig', text: 'Text r1' }] })
  rerender({ wanted: false }) // a viewer, a replay
  expect(phone.set).toHaveBeenLastCalledWith({ items: [] })
  rerender({ wanted: true })
  unmount()
  expect(phone.set).toHaveBeenCalledTimes(3)
  vi.advanceTimersByTime(1500)
  expect(phone.set).toHaveBeenLastCalledWith({ items: [] })
})

it.each([['fast', 5], ['slow', -5]])('a phone 5 min %s is handed the due time by its own clock, also when the difference is known only later', (_case, min) => {
  const ahead = min * 60_000, due = Date.parse('2026-12-24T03:10:00Z')
  vi.setSystemTime(Date.parse('2026-12-24T03:00:00Z') + ahead)
  const { rerender } = renderHook(() => useNotices(open, { wanted: true, title: 'Pendenz fällig', closedAt: '2026-12-23T21:00:00Z' }))
  noteServerTime('2026-12-24T03:00:00Z', Date.now(), Date.now())
  rerender()
  // the reminder before the Einsatzende stays out: both of those times are the station's
  expect(phone.set).toHaveBeenLastCalledWith({ items: [expect.objectContaining({ id: 'r1', at: due + ahead })] })
})
