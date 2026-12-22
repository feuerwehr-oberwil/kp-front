// How old what this device holds offline is (Astra hunt kp-front-15, 12.12.2026): after three
// months away a tablet reopened an old Einsatz at once and said only «Offline» – no date for the
// station's data, no word that its login had run out. The facts are noted where they are known
// (lib/deploymentConfig on a full read, lib/auth on a user) and said with the offline line
// (lib/bootWait · offlineLine, and the Einsatz menu's card – panels/IncidentSwitcher).

import { appConfig } from '../config/appConfig'
import { fillTemplate, formatTime, localeDate } from './format'

let stationAt: number | null = null
let sessionUntil: number | null = null

/** A full read of the station's config was stored at `at` (epoch ms). */
export const noteStationData = (at: number | null): void => { stationAt = at }
/** The login's refresh token runs out at `iso` (`session_until`, /api/auth/me). */
export const noteSessionUntil = (iso: string | null | undefined): void => {
  const t = iso ? Date.parse(iso) : Number.NaN
  sessionUntil = Number.isFinite(t) ? t : null
}
export const offlineFacts = (): { stationAt: number | null; sessionUntil: number | null } => ({ stationAt, sessionUntil })

const DAY_MS = 24 * 60 * 60 * 1000

/** What to say about the device's offline data, each null when there is nothing to say: the
 *  station's data once it is older than `minAgeMs` («Stationsdaten vom 10.09. 08:12.») – a day
 *  for the launcher's line, any age on the Einsatz card (mock pick kpf-08 A) – and a login that
 *  has run out («Für den Abgleich voraussichtlich neu anmelden.»). Offline use stays open; only
 *  the server can refuse a sync. */
export function offlineAge(now = Date.now(), minAgeMs = DAY_MS): { station: string | null; relogin: string | null } {
  const C = appConfig.copy.incidentSwitcher
  return {
    station: stationAt != null && now - stationAt > minAgeMs
      // always with the day – «vom 08:12» for a same-day save reads like a time, not a date
      ? fillTemplate(C.bootOfflineStation, { time: `${localeDate(stationAt, { day: '2-digit', month: '2-digit' })} ${formatTime(new Date(stationAt))}` })
      : null,
    relogin: sessionUntil != null && sessionUntil <= now ? C.bootOfflineRelogin : null,
  }
}
