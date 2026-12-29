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
  /** the member switched the alarms off on this phone: it comes before every other reason */
  | { is: 'muted' }
  /** an iPhone that rings while its ring switch is on */
  | { is: 'withSound' }
  | { is: 'silent'; checks: CrewCheck[]; registered: boolean }

/** The location is not among them: without it the phone rings all the same. */
const NEEDED: CrewCheck[] = ['notifications', 'loud', 'battery']

/** ⚠️ `null` for a phone that has not answered yet: never «klingelt» on a guess. */
export function phoneReady(me: Me, phone: CrewPhoneState | null, inApp: boolean, iphone: boolean): PhoneReady | null {
  if (!inApp) return { is: 'browser' }
  if (!phone) return null
  if (phone.muted) return { is: 'muted' }
  const missing = NEEDED.filter((c) => !phone.checks[c])
  // what the station holds counts too: Google or Apple may have ended the push token. It says «does not
  // ring» for a missing check as well, so its word counts only where none is missing.
  const known = me.devices.find((d) => d.id === phone.deviceId)
  const registered = phone.registered && (!known || known.rings || missing.length > 0)
  const checks = missing.filter((c) => !(iphone && c === 'loud'))
  if (checks.length || !registered) return { is: 'silent', checks, registered }
  if (!me.rings) return { is: 'notListed' }
  return { is: missing.length ? 'withSound' : 'rings' }
}
