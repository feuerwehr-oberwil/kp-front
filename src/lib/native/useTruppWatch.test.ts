// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SESSION_REFUSED_EVENT } from '../api'
import { truppPicture, useTruppWatchLost, useTruppWatchOpened } from './useTruppWatch'
import type { Trupp } from '../../types'

const phone = vi.hoisted(() => ({ set: vi.fn(async () => undefined), tap: undefined as undefined | ((o: { trupp: string }) => void) }))
vi.mock('./features', () => ({
  has: () => true,
  TruppWatch: { set: phone.set, addListener: async (_: 'open', tap: typeof phone.tap) => { phone.tap = tap; return { remove: async () => { phone.tap = undefined } } } },
}))

const at = (time: string) => Date.parse(`2026-12-23T${time}:00Z`)
const trupp = (over: Partial<Trupp>) => ({
  id: 't1', no: 1, name: 'Muster Anna', status: 'aktiv', entryTime: '2026-12-23T01:00:00Z', lastContactTime: '2026-12-23T01:10:00Z', ...over,
}) as Trupp
const station = { incident: 'Zimmerbrand', startedAt: '2026-12-23T00:50:00Z', intervalMin: 5, graceSec: 60, ahead: 0 }

describe('truppPicture', () => {
  it('rings one alarm per Trupp inside, at the overdue time, and shows the most urgent one', () => {
    const picture = truppPicture([trupp({}), trupp({ id: 't2', no: 2, name: 'Beispiel Urs', lastContactTime: '2026-12-23T01:08:00Z' })], station)
    expect(picture.alarms.map((a) => [a.trupp, a.at])).toEqual([['t2', at('01:14')], ['t1', at('01:16')]])
    expect(picture.alarms[0].title).toBe('Trupp 2 · Beispiel Urs: Kontakt überfällig')
    expect(picture.status).toMatchObject({ trupp: 't2', contact: at('01:08'), due: at('01:13'), others: 1, incident: 'Zimmerbrand' })
  })

  it('puts a Trupp in Notfall first, whatever its clock says', () => {
    const picture = truppPicture([trupp({}), trupp({ id: 't2', lastContactTime: '2026-12-23T01:12:00Z', notfallAt: '2026-12-23T01:12:30Z' })], station)
    expect(picture.status?.trupp).toBe('t2')
  })

  it('is silent with nobody inside', () => {
    const out = [trupp({ status: 'raus', exitTime: '2026-12-23T01:11:00Z' }), trupp({ status: 'angemeldet', entryTime: undefined, lastContactTime: undefined })]
    expect(truppPicture(out, station)).toEqual({ alarms: [], status: null })
  })

  it('counts from the entry before the first contact, on this device’s clock', () => {
    const picture = truppPicture([trupp({ lastContactTime: undefined })], { ...station, ahead: 30_000 })
    expect(picture.status?.contact).toBe(at('01:00') + 30_000)
    expect(picture.alarms[0].at).toBe(at('01:06') + 30_000)
  })
})

describe('useTruppWatchOpened', () => {
  afterEach(() => localStorage.clear())

  it('waits until the app is ready, then opens the Trupp in the Einsatz this device rings for', async () => {
    localStorage.setItem('kp.atemschutz.watch', 'einsatz-1')
    const open = vi.fn()
    const { rerender } = renderHook(({ ready }) => useTruppWatchOpened(ready, open), { initialProps: { ready: false } })
    expect(phone.tap).toBeUndefined()
    rerender({ ready: true })
    await act(async () => phone.tap?.({ trupp: 't2' }))
    expect(open).toHaveBeenCalledExactlyOnceWith('einsatz-1', 't2')
  })
})

describe('useTruppWatchLost', () => {
  it('ends the alarms with a word when the server refuses the session, and only then', () => {
    const { unmount } = renderHook(() => useTruppWatchLost())
    expect(phone.set).not.toHaveBeenCalled()
    window.dispatchEvent(new Event(SESSION_REFUSED_EVENT))
    expect(phone.set).toHaveBeenCalledExactlyOnceWith({
      alarms: [], status: null, lost: { title: 'Alarm beendet: KP Front ist abgemeldet', text: expect.stringContaining('klingelt nicht mehr') },
    })
    unmount()
  })
})
