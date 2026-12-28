// The open Wiedervorlagen of the Einsatz as the phone's own notifications: they come on time with the
// app closed and without a network. A phone app has no `Notification`, so without this a reminder
// was silent as soon as the phone was locked.
import { useEffect, useMemo } from 'react'
import type { OpenReminder } from '../reminders'
import { deviceAheadMs } from '../serverClock'
import { has, Notices } from './features'

let ending: ReturnType<typeof setTimeout> | undefined
const send = (list: string) => {
  clearTimeout(ending)
  void Notices.set({ items: JSON.parse(list) }).catch(() => undefined)
}

/** Asks the phone once. Only from the tap that sets a time. */
export function askForNotices(): void {
  if (has('Notices')) void Notices.allow().catch(() => undefined)
}

/** Hands the phone every open one with a time, also after it: the phone keeps what it already showed
 *  until it is done here, each at its time by the phone's own clock. `wanted` false (a viewer, a replay) hands it none. */
export function useNotices(open: readonly OpenReminder[], { wanted, title, closedAt }: { wanted: boolean; title: string; closedAt?: string | null }): void {
  const offered = has('Notices')
  const ahead = deviceAheadMs()
  const list = useMemo(() => JSON.stringify(!offered || !wanted ? [] : open.flatMap(({ id, text, dueAt }) => {
    const at = Date.parse(dueAt ?? '')
    // due before the Einsatzende: silent, as in the app (reminders · isDue)
    return Number.isNaN(at) || (closedAt && at < Date.parse(closedAt)) ? [] : [{ id, at: at + ahead, title, text }]
  })), [offered, wanted, open, title, closedAt, ahead])
  useEffect(() => { if (offered) send(list) }, [offered, list])
  // a moment later: a workspace that mounts again at once keeps them
  useEffect(() => offered ? () => { clearTimeout(ending); ending = setTimeout(() => send('[]'), 1500) } : undefined, [offered])
}
