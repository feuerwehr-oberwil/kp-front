// «Station wechseln»: the way out of a station, from the login screen and from the app menu (the
// demo signs in by itself, so its visitors never see the login screen).
import { stationCopy as C } from '../config/copy/de/station'
import { appOrigin } from '../lib/appOrigin'
import { fillTemplate } from '../lib/format'
import { has, Inbox } from '../lib/native/features'
import { forgetPushRegistration } from '../lib/push'
import { confirmDialog, toast } from '../lib/ui'
import { unsentAccounts } from '../lib/unsentAccounts'
import { leaveStation } from './station'

export const stationHost = () => new URL(appOrigin()).host

/** Asks; then ends the session, drops all this device holds of the station and asks for the next. */
export async function changeStation() {
  const unsent = await unsentAccounts().catch(() => [])
  const shared = has('Inbox') ? await Inbox.list().then(({ items, others = 0 }) => items.length + others, () => 0) : 0
  const yes = await confirmDialog({
    title: C.changeTitle,
    message: fillTemplate(C.changeBody, { host: stationHost() }),
    note: unsent.length || shared ? C.changeUnsent : undefined,
    confirmLabel: C.changeConfirm,
    cancelLabel: C.cancel,
    danger: true,
  })
  if (!yes) return
  // The phone's push token ends with the session (lib/auth · logout), or the station would go on
  // alarming this phone. Without a net the server keeps both until they run out; the cookie goes either way.
  const token = await forgetPushRegistration(4000)
  await fetch('/api/auth/logout', {
    method: 'POST', signal: AbortSignal.timeout(4000),
    ...(token && { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) }),
  }).catch(() => {})
  await leaveStation().catch(() => { toast(C.changeFailed, { icon: 'warn', tone: 'fail' }) })
}
