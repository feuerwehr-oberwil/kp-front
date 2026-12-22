import { describe, expect, it } from 'vitest'
import { truppPicture } from './useTruppWatch'
import type { Trupp } from '../../types'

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
