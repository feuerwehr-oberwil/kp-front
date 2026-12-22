// «Station wechseln»: the way out of a station, from the login screen and from the app menu (the
// demo signs in by itself, so its visitors never see the login screen).
import { stationCopy as C } from '../config/copy/de/station'
import { appOrigin } from '../lib/appOrigin'
import { fillTemplate } from '../lib/format'
import { confirmDialog } from '../lib/ui'
import { unsentAccounts } from '../lib/unsentAccounts'
import { leaveStation } from './station'

export const stationHost = () => new URL(appOrigin()).host

/** Asks; then ends the session, drops all this device holds of the station and asks for the next. */
export async function changeStation() {
  const unsent = await unsentAccounts().catch(() => [])
  const yes = await confirmDialog({
    title: C.changeTitle,
    message: fillTemplate(C.changeBody, { host: stationHost() }),
    note: unsent.length ? C.changeUnsent : undefined,
    confirmLabel: C.changeConfirm,
    cancelLabel: C.cancel,
    danger: true,
  })
  if (!yes) return
  // without a net the server keeps the session until it runs out; its cookie goes either way
  await fetch('/api/auth/logout', { method: 'POST', signal: AbortSignal.timeout(4000) }).catch(() => {})
  await leaveStation()
}
