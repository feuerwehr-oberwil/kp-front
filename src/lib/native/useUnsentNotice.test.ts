// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { unsentHere, useUnsentNotice } from './useUnsentNotice'

const phone = vi.hoisted(() => ({
  store: new Map<string, unknown>(), hidden: false, online: true, asleep: '',
  set: vi.fn(async (_: { count: number; sending: boolean; incident?: string; notice?: { title: string } }) => undefined),
  tap: undefined as ((o: { incident: string }) => void) | undefined,
}))
vi.mock('./features', () => ({ has: () => true, Unsent: { set: phone.set, addListener: async (_: string, tap: typeof phone.tap) => { phone.tap = tap; return { remove: () => { phone.tap = undefined } } } } }))
vi.mock('../connectivity', async (original) => ({ ...await original<typeof import('../connectivity')>(), isOnline: () => phone.online }))
vi.mock('../api/localIncidents', () => ({ localIncidentList: async () => [], localIncident: () => undefined }))
vi.mock('../idb', async (original) => ({
  ...await original<typeof import('../idb')>(),
  idbRead: async (key: string) => phone.asleep === 'read' ? { ok: false, error: 'asleep' } : { ok: true, value: phone.store.get(key) ?? null },
  idbKeys: async (prefix: string) => phone.asleep === 'keys' ? { ok: false, error: 'asleep' } : { ok: true, value: [...phone.store.keys()].filter((k) => k.startsWith(prefix)) },
}))

const row = (id: string, at: string) => ({ id, at })
const capture = (rowId: string, owner: string, status = 'pending') => ({ id: rowId, rowId, owner, status, incidentId: 'i1', kind: 'photo' })
beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(phone, { hidden: false, online: true, asleep: '' })
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => phone.hidden)
  phone.store = new Map<string, unknown>([
    ['kp-journal-i1:anna:login', { outbox: [row('r1', '2026-12-24T10:00:00Z'), row('r2', '2026-12-24T10:01:00Z'), { ...row('p1-r2', '2026-12-24T10:02:00Z'), patchOf: 'r2' }] }],
    // the photo of r2 waits as well (one entry), r3 has only its photo left, r4 only the link to its uploaded one
    ['kp-front-mediaq-i1', [capture('r2', 'anna:login'), capture('r3', 'anna:login'), capture('r4', 'anna:login', 'uploaded'), capture('r5', 'ben:login')]],
    ['kp-front-ws-i2', { dirty: true, owner: 'anna', editedAt: Date.parse('2026-12-24T11:00:00Z') }],
    ['kp-front-ws-i3::ben', { dirty: true, owner: 'ben', editedAt: 1 }],
  ])
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); phone.set.mockClear() })

const leave = async (hidden: boolean) => { phone.hidden = hidden; document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0) }

it('counts the own work of every Einsatz once and names the newest Einsatz', async () => {
  expect(await unsentHere('anna')).toEqual({ rows: 4, other: 1, incident: 'i2' })
  phone.store.set('kp-front-mediaq-i4', [{ ...capture('r9', 'anna:login'), incidentId: 'i4', createdAt: '2026-12-24T12:00:00Z' }])
  expect(await unsentHere('anna')).toMatchObject({ rows: 5, incident: 'i4' })
  expect(await unsentHere('cleo')).toEqual({ rows: 0, other: 0, incident: undefined })
})

it('tells the phone while the app is left, also what comes to the store late', async () => {
  const { unmount } = renderHook(() => useUnsentNotice('anna', true, () => {}))
  await vi.advanceTimersByTimeAsync(5000)
  expect(phone.set).not.toHaveBeenCalled() // in front the app says it itself
  await leave(true)
  expect(phone.set).toHaveBeenLastCalledWith({ count: 5, sending: true, incident: 'i2', notice: expect.objectContaining({ title: '4 Einträge sind noch nicht gesendet' }) })
  phone.online = false
  phone.store.delete('kp-journal-i1:anna:login'); phone.store.delete('kp-front-mediaq-i1')
  await vi.advanceTimersByTimeAsync(2000)
  expect(phone.set).toHaveBeenLastCalledWith(expect.objectContaining({ count: 1, sending: false, notice: expect.objectContaining({ title: 'Änderungen sind noch nicht gesendet' }) }))
  phone.store.clear()
  await vi.advanceTimersByTimeAsync(2000)
  expect(phone.set).toHaveBeenLastCalledWith(expect.objectContaining({ count: 0, sending: false }))
  phone.store.set('kp-front-mediaq-i1', [capture('r6', 'anna:login')])
  await vi.advanceTimersByTimeAsync(4000)
  expect(phone.set).toHaveBeenLastCalledWith(expect.objectContaining({ count: 1, incident: 'i1' }))
  await leave(false)
  const calls = phone.set.mock.calls.length
  await vi.advanceTimersByTimeAsync(20_000)
  expect(phone.set).toHaveBeenCalledTimes(calls) // in front again
  unmount() // signed out
  expect(phone.set).toHaveBeenLastCalledWith({ count: 0, sending: false })
})

it.each(['keys', 'read'])('keeps the last number when the phone puts the store to sleep (%s)', async (asleep) => {
  const { unmount } = renderHook(() => useUnsentNotice('anna', true, () => {}))
  await leave(true)
  phone.asleep = asleep
  await vi.advanceTimersByTimeAsync(6000)
  expect(phone.set.mock.calls.map(([o]) => o.count)).toEqual([5])
  phone.asleep = ''
  phone.store.clear() // sent after all
  await vi.advanceTimersByTimeAsync(2000)
  expect(phone.set).toHaveBeenLastCalledWith(expect.objectContaining({ count: 0 }))
  unmount()
})

it('opens the Einsatz of the notice', async () => {
  const open = vi.fn()
  renderHook(() => useUnsentNotice('anna', true, open))
  phone.tap?.({ incident: 'i2' })
  expect(open).toHaveBeenCalledWith('i2')
})
