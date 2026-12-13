// How old what this device holds offline is (Astra hunt kp-front-15, 12.12.2026): after three
// months away a tablet reopened an old Einsatz at once and said only «Offline» – no date for the
// station's data, no word that its login had run out. The facts are noted where they are known
// (lib/deploymentConfig on a full read, lib/auth on a user) and said with the offline line
// (lib/bootWait · offlineLine).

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
