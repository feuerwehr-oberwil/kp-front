import { describe, expect, it } from 'vitest'
import type { CrewPhoneState } from '../lib/native/crewPhone'
import type { Me } from './api'
import { phoneReady } from './phoneReady'

const CHECKS = { notifications: true, loud: true, battery: true, location: true }
const quiet = { ...CHECKS, loud: false }
/** `station` = what it says about this phone; null = it does not know it */
function ready({ phone, station = {}, rings = true, iphone = false, ...said }: { phone?: Partial<CrewPhoneState>; station?: object | null; rings?: boolean; iphone?: boolean; reached?: boolean; phoneRead?: boolean; at?: number }) {
  const now: CrewPhoneState = { deviceId: 'd', registered: true, checks: CHECKS, sound: 'pager', area: { on: false, inside: null }, waiting: 0, muted: false, ...phone }
  const me = { rings, devices: station ? [{ id: 'd', registered: true, ...station }] : [] } as unknown as Me
  return phoneReady({ me, phone: now, phoneRead: true, reached: true, at: 0, now: 1_000, ...said }, true, iphone)
}

describe('phoneReady', () => {
  it('says «klingelt» only with everything in order', () => {
    expect(ready({})).toEqual({ is: 'rings' })
  })

  it('says a phone switched off by its member before every other reason', () => {
    expect(ready({ phone: { muted: true, registered: false, checks: quiet }, station: { registered: false } })).toEqual({ is: 'muted' })
  })

  it('never rings without a push token, by the word of the phone or of the station, also an iPhone that is not loud', () => {
    expect(ready({ phone: { registered: false } })).toMatchObject({ is: 'silent', registered: false })
    expect(ready({ station: { registered: false } })).toMatchObject({ is: 'silent', registered: false })
    expect(ready({ station: { registered: false }, phone: { checks: quiet }, iphone: true })).toEqual({ is: 'silent', checks: [], registered: false })
  })

  it('takes an iPhone that is not loud as one that rings with its sound on, an Android phone as silent', () => {
    expect(ready({ phone: { checks: quiet }, iphone: true })).toEqual({ is: 'withSound' })
    expect(ready({ phone: { checks: quiet } })).toMatchObject({ is: 'silent', checks: ['loud'] })
  })

  it('names only what an iPhone can allow when more is missing', () => {
    expect(ready({ phone: { checks: { ...quiet, notifications: false } }, iphone: true })).toMatchObject({ is: 'silent', checks: ['notifications'] })
  })

  it.each([
    ['the station does not know this phone', { station: null }],
    ['the station does not answer', { reached: false }],
    ['its last answer is old', { at: -10 * 60_000 }],
    ['the phone does not say how it is', { phoneRead: false }],
  ])('is not checked while %s', (_, said) => {
    expect(ready(said)).toEqual({ is: 'unchecked' })
    // what is known to be wrong stays said
    expect(ready({ ...said, phone: { checks: quiet } }).is).toBe('silent')
  })
})
