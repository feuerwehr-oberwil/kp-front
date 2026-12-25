// The phone's own notice for work that is still only on this phone when the app is left (owner pick
// 24.12.2026: «Yes, and again with a network»). A closed app cannot send, and without a notice nobody
// knows that the others do not see the entries. While the app is in front its own sync sign says it.
import { useEffect } from 'react'
import { appConfig } from '../../config/appConfig'
import { localIncidentList } from '../api/localIncidents'
import { unsentWorkspaces } from '../api/workspaceCacheOwner'
import { isOnline } from '../connectivity'
import { fillTemplate } from '../format'
import { unsentJournals } from '../journalSlots'
import { waitingCaptures } from '../mediaQueue'
import { useSteadyFns } from '../useSteadyFns'
import { has, Unsent } from './features'

/** How often the phone hears the new number while the app is left and still runs. */
const AGAIN_MS = 2000

/** What `userId` has not sent from this phone, over all its Einsätze. A Verlauf row counts once, also
 *  when its photos wait as well; `other`: Einsätze whose map, plans or lists wait, or that the server
 *  does not know yet. `incident`: the one with the newest work. Null = the store did not answer, so
 *  nobody knows. */
export async function unsentHere(userId: string) {
  let unknown = false
  const unreadable = () => { unknown = true }
  const [workspaces, journals, captures, created] = await Promise.all([unsentWorkspaces(unreadable), unsentJournals(unreadable), waitingCaptures(`${userId}:login`, unreadable), localIncidentList()])
  if (unknown) return null
  const maps = workspaces.filter((w) => w.owner === userId)
  const lists = journals.filter((j) => j.owner === userId)
  const rows = new Set([...lists.flatMap((j) => j.rows), ...captures.map((c) => c.rowId)])
  const other = new Set([...maps.map((w) => w.incidentId), ...created.map((c) => c.id)])
  const work = [...maps.map((w) => ({ id: w.incidentId, at: w.editedAt })), ...[...lists, ...captures].map((w) => ({ id: w.incidentId, at: w.at })), ...created.map((c) => ({ id: c.id, at: 0 }))]
  return { rows: rows.size, other: other.size, incident: work.sort((a, b) => b.at - a.at)[0]?.id }
}

function title(rows: number): string {
  const say = appConfig.copy.incidentSwitcher
  return rows === 0 ? say.unsentChanges : rows === 1 ? say.unsentOne : fillTemplate(say.unsentMany, { n: rows })
}

/** Tells the phone what is unsent while the app is left, until the phone stops the page: a photo that is
 *  still being prepared comes to the store later. `userId` null (signed out, a link page): nothing, and a notice that shows goes away.
 *  `ready`: the app can open an Einsatz; the phone keeps a tap that started the app until then. */
export function useUnsentNotice(userId: string | null, ready: boolean, onOpen: (incidentId: string) => void): void {
  const { open } = useSteadyFns({ open: onOpen })
  useEffect(() => {
    if (!userId || !has('Unsent')) return
    let timer: ReturnType<typeof setTimeout> | undefined
    /** one per time the app is left: a read that comes back later belongs to none */
    let away = 0
    const look = async (mine: number) => {
      const unsent = await unsentHere(userId)
      if (mine !== away) return
      // The phone closes the store when it puts the app to sleep. Read as «nothing is unsent», that took
      // back the notice that already waited: the last number stands instead.
      if (unsent) {
        const { rows, other, incident } = unsent, count = rows + other
        await Unsent.set({ count, sending: count > 0 && isOnline(), incident, notice: { title: title(rows), text: appConfig.copy.incidentSwitcher.unsentText } }).catch(() => undefined)
      }
      if (mine === away) timer = setTimeout(() => void look(mine), AGAIN_MS)
    }
    const changed = () => { clearTimeout(timer); away++; if (document.hidden) void look(away) }
    document.addEventListener('visibilitychange', changed)
    return () => {
      away++
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', changed)
      void Unsent.set({ count: 0, sending: false }).catch(() => undefined)
    }
  }, [userId])
  useEffect(() => {
    if (!ready || !userId || !has('Unsent')) return
    const listener = Unsent.addListener('open', ({ incident }) => open(incident))
    return () => { void listener.then((l) => l.remove()) }
  }, [ready, userId, open])
}
