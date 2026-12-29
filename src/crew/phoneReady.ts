// Whether this phone would ring, and if not, why – the pill on «Meine Seite» and the card under it.
import type { CrewCheck } from '../lib/native/crewPhone'
import type { CrewState } from './store'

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
  /** nothing speaks against it, but the phone or the station did not confirm it lately */
  | { is: 'unchecked' }
  /** an iPhone that rings while its ring switch is on */
  | { is: 'withSound' }
  | { is: 'silent'; checks: CrewCheck[]; registered: boolean }

/** The location is not among them: without it the phone rings all the same. */
const NEEDED: CrewCheck[] = ['notifications', 'loud', 'battery']

/** The page asks each minute, so an older word of the station means that it was not asked. */
const OLD_MS = 5 * 60_000

/** ⚠️ Never «klingelt» on a guess: that needs the word of the phone and of the station, both fresh. */
export function phoneReady({ me, phone, phoneRead, reached, at, now }: Pick<CrewState, 'me' | 'phone' | 'phoneRead' | 'reached' | 'at' | 'now'>, inApp: boolean, iphone: boolean): PhoneReady {
  if (!inApp) return { is: 'browser' }
  if (!me || !phone) return { is: 'unchecked' }
  if (phone.muted) return { is: 'muted' }
  const missing = NEEDED.filter((c) => !phone.checks[c])
  // the station's word counts too: Google or Apple may have ended the push token since
  const known = me.devices.find((d) => d.id === phone.deviceId)
  const registered = phone.registered && known?.registered !== false
  const checks = missing.filter((c) => !(iphone && c === 'loud'))
  if (checks.length || !registered) return { is: 'silent', checks, registered }
  if (!me.rings) return { is: 'notListed' }
  if (!known || !phoneRead || !reached || now - at > OLD_MS) return { is: 'unchecked' }
  return { is: missing.length ? 'withSound' : 'rings' }
}
