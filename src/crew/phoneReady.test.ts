import { describe, expect, it } from 'vitest'
import type { CrewPhoneState } from '../lib/native/crewPhone'
import type { Me } from './api'
import { phoneReady } from './phoneReady'

const CHECKS = { notifications: true, loud: true, battery: true, location: true }
const phone = (more: Partial<CrewPhoneState> = {}): CrewPhoneState => ({ deviceId: 'd', registered: true, checks: CHECKS, sound: 'pager', area: { on: false, inside: null }, waiting: 0, muted: false, ...more })
/** `heard` = what the station says about this phone */
const me = (heard = true, rings = true) => ({ rings, devices: [{ id: 'd', rings: heard }] }) as unknown as Me
const quiet = { ...CHECKS, loud: false }

describe('phoneReady', () => {
  it('says a phone switched off by its member before every other reason', () => {
    expect(phoneReady(me(false), phone({ muted: true, registered: false, checks: quiet }), true, false)).toEqual({ is: 'muted' })
  })

  it('never rings without the station, also right after the alarms were switched on again', () => {
    expect(phoneReady(me(), phone({ registered: false }), true, false)).toMatchObject({ is: 'silent', registered: false })
    expect(phoneReady(me(false), phone({ registered: false, checks: quiet }), true, true)).toEqual({ is: 'silent', checks: [], registered: false })
  })

  it('takes an iPhone that is not loud as one that rings with its sound on, an Android phone as silent', () => {
    // the station counts such a phone as not ringing
    expect(phoneReady(me(false), phone({ checks: quiet }), true, true)).toEqual({ is: 'withSound' })
    expect(phoneReady(me(false), phone({ checks: quiet }), true, false)).toMatchObject({ is: 'silent', checks: ['loud'] })
  })

  it('names only what an iPhone can allow when more is missing', () => {
    expect(phoneReady(me(false), phone({ checks: { ...quiet, notifications: false } }), true, true)).toMatchObject({ is: 'silent', checks: ['notifications'] })
  })

  it('believes the station when a complete phone lost its push token', () => {
    expect(phoneReady(me(false), phone(), true, true)).toMatchObject({ is: 'silent', registered: false })
  })
})
