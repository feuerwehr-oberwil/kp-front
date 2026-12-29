// Whether this phone would ring, and if not, why – the pill on «Meine Seite» and the card under it.
import type { CrewCheck, CrewPhoneState } from '../lib/native/crewPhone'
import type { Me } from './api'

/** What the phone must allow, in the order the set-up asks for it. */
export const CHECKS: { id: CrewCheck; icon: string }[] = [
  { id: 'notifications', icon: 'bell' }, { id: 'loud', icon: 'phone' }, { id: 'battery', icon: 'play' }, { id: 'location', icon: 'locate' },
]

export type PhoneReady =
  | { is: 'rings' }
  | { is: 'browser' }
  /** the station has not switched this member on */
  | { is: 'notListed' }
  | { is: 'silent'; checks: CrewCheck[]; registered: boolean }

/** The location is not among them: without it the phone rings all the same. */
const NEEDED: CrewCheck[] = ['notifications', 'loud', 'battery']

/** ⚠️ `null` for a phone that has not answered yet: never «klingelt» on a guess. */
export function phoneReady(me: Me, phone: CrewPhoneState | null, inApp: boolean): PhoneReady | null {
  if (!inApp) return { is: 'browser' }
  if (!phone) return null
  const checks = NEEDED.filter((c) => !phone.checks[c])
  // what the station holds counts too: Google or Apple may have ended the push token
  const known = me.devices.find((d) => d.id === phone.deviceId)
  const registered = phone.registered && (!known || known.rings || checks.length > 0)
  if (checks.length || !registered) return { is: 'silent', checks, registered }
  return me.rings ? { is: 'rings' } : { is: 'notListed' }
}
