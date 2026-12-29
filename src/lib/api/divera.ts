// Divera alarm pool: the mirrored dispatch feed. Most alarms never appear here for long —
// they open their own Einsatz on arrival — but the split-dispatch guard parks an alarm that
// lands while another Einsatz is running, and that one is the EL's call: open it, or attach
// it to the Einsatz already on the map.
import { apiGet, apiPost, apiRequestRaw, throwResponseError } from '../api'
import type { IncidentFull } from './incidents'
import type { Out } from './wire'

export type DiveraAlarm = Out<'DiveraEmergencyOut'>
export const getDiveraPool = () => apiGet<DiveraAlarm[]>('/api/divera/pool')
export const refreshDiveraPool = () => apiPost<{ new: number }>('/api/divera/pool/refresh')
/** Open a pooled alarm as-is. Corrections are made afterwards, in the incident view — the
 *  endpoint still accepts them as a body for other clients, this one has nothing to send.
 *  `created`: THIS call opened the Einsatz (201). An alarm another device took first answers 200
 *  with its Einsatz – that take is not this device's to undo (App · takeUndo). */
export async function takeDiveraAlarm(diveraId: number): Promise<{ incident: IncidentFull; created: boolean }> {
  const res = await apiRequestRaw(`/api/divera/pool/${diveraId}/take`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })
  if (!res.ok) return throwResponseError(res)
  return { incident: await res.json() as IncidentFull, created: res.status === 201 }
}
/** Attach a pool alarm to an EXISTING incident (split/Nachalarm dispatch) instead of
 *  opening a duplicate: the alarm's Meldung lands in the Verlauf and its GPS milestones
 *  follow to this incident; the incident's own title/location stay untouched. `exercise`: the
 *  operator confirmed the target is an Übung – without it the server refuses one (409). */
export const attachDiveraAlarm = (diveraId: number, incidentId: string, { exercise = false } = {}) =>
  apiPost<{ ok: boolean; incident_id: string }>(
    `/api/divera/pool/${diveraId}/attach/${incidentId}${exercise ? '?exercise=true' : ''}`, {})

/** Who answered the Divera alarm, yes / no and nothing else (owner, 09.10.2026). The server maps
 *  Divera users onto OUR personnel ids and sends only those; anybody not on the Mannschaftsliste
 *  is a count. «Andere» answers («Rückruf erbeten») are not sent at all. */
export interface DiveraResponses {
  /** false = nothing to show: no Divera answers on this Einsatz (`no_data`), or it is closed */
  available: boolean
  reason?: 'no_data' | 'closed'
  /** personnel ids */
  coming?: string[]
  not_coming?: string[]
  /** every answer, unknown people included */
  counts?: { coming: number; not_coming: number; unmapped: number; open?: number }
  /** KP Alarm answered instead of Divera (docs/alarm-server.md) */
  source?: 'alarm_server'
  /** its alarm groups, and the key of the one to call next */
  groups?: { key: string; name: string; available: number; total: number; alarmed: boolean }[]
  next_group?: string | null
  /** KP Alarm is connected and did not answer: these are Divera's answers */
  unreachable?: boolean
}
/** The stored Divera Rückmeldungen of one Einsatz (editor-only). READ-ONLY: the server's own
 *  poll keeps them; this never makes the server call Divera. */
export const getDiveraResponses = (incidentId: string) =>
  apiGet<DiveraResponses>(`/api/divera/responses/${encodeURIComponent(incidentId)}`)
