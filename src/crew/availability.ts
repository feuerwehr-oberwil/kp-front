// The member's status in words, and the two ways to change it.
import { serverNow } from '../lib/serverClock'
import type { CrewPhoneState } from '../lib/native/crewPhone'
import type { CrewApi, CrewStatus } from './api'

/** Which sentence stands under «Verfügbar» / «Abwesend». `until` belongs to manual and planned. */
export type StatusWhy = 'areaIn' | 'areaOut' | 'manual' | 'manualUntil' | 'absence' | 'default'

export function statusWhy(status: CrewStatus): StatusWhy {
  if (status.source === 'location') return status.available ? 'areaIn' : 'areaOut'
  if (status.source === 'manual') return status.until ? 'manualUntil' : 'manual'
  return status.source
}

/** The status comes from the phone's area or from nobody, so there is nothing to take back. */
export const isAutomatic = (status: CrewStatus) => status.source === 'location' || status.source === 'default'

export const iso = (ms: number) => new Date(ms).toISOString()

/** Away until `until`; null = until the member is back in the area, or says so. */
export const goAway = (api: CrewApi, until: string | null) =>
  api.status({ available: false, until, source: 'manual', at: iso(serverNow()) })

/** Back to what the phone knows. ⚠️ Between a word by hand without an end and the area the newer one
 *  holds, so the area's word goes last. Without an area the member is simply available again. */
export async function backToAutomatic(api: CrewApi, status: CrewStatus, area: CrewPhoneState['area'] | undefined): Promise<CrewStatus> {
  const now = serverNow()
  const running = status.absences.filter((a) => Date.parse(a.from) <= now && Date.parse(a.to) > now)
  for (const a of running) await api.dropAbsence(a.id)
  const plain = await api.status({ available: true, until: null, source: 'manual', at: iso(now - 1) })
  if (!area?.on || area.inside === null) return plain
  return api.status({ available: area.inside, until: null, source: 'location', at: iso(now) })
}
