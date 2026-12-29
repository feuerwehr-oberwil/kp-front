// The Einsatz that runs, on the own phone of somebody who also has a KP Front login there (an
// officer). A phone without one never asks.
import { apiGet } from '../lib/api'
import type { IncidentMeta } from '../lib/incidents'
import { isIncidentRunning } from '../lib/incidentRunning'
import { loadPrefs, savePrefs } from '../lib/prefs'
import { hasCachedUser } from '../lib/userCache'
import { asking } from './alarms'
import { CREW_PATH, incomingInvite, openEinsaetze } from './start'
import type { CrewStore } from './store'

/** Longer than this somebody already reads their page: then the Einsatz is a card on it. */
const JUMP_MS = 3_000

/** Newest first in the station's list; null = none runs, or nobody could say. */
async function runningEinsatz(): Promise<IncidentMeta | null> {
  if (!await hasCachedUser()) return null
  const list = await apiGet<IncidentMeta[]>('/api/incidents?archived=false').catch(() => [])
  return list.find(isIncidentRunning) ?? null
}

/** The field app opens the Einsatz this device remembers. */
export function openEinsatz(id: string) {
  savePrefs({ ...loadPrefs(), incidentId: id })
  openEinsaetze()
}

/** For the card on «Meine Seite». Where the app was started, not sent to this page, it opens the running
 *  Einsatz by itself, once: an opened invitation or an alarm without an answer comes first, then a tapped message, then the Einsatz,
 *  then the page. ⚠️ Not before the station gave its alarms: this phone may have received none of them. */
export async function findEinsatz(store: CrewStore): Promise<{ found: IncidentMeta | null }> {
  const started = Date.now(), coldStart = location.pathname !== CREW_PATH
  if (coldStart) history.replaceState(null, '', CREW_PATH)
  const [found] = await Promise.all([runningEinsatz(), store.ready()])
  const first = () => { const { alarms, now, called } = store.get(); return !!incomingInvite() || called?.id === null || asking(alarms, now).length > 0 }
  if (coldStart && found && !first()) {
    void store.asked().then(() => { if (!first() && Date.now() - started < JUMP_MS) openEinsatz(found.id) })
  }
  return { found }
}
