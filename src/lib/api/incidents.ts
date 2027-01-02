// Incident CRUD + the offline-resilient active list. Other incident subresources live in sibling
// modules: workspace blob (./workspace), audit events (./events), media (./media).
import { createOrKeep, createOwner, flushCreates, localIncident, localIncidentList } from './localIncidents'
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from '../api'
import { idbGet, idbSet, readThrough } from '../idb'
import type { CachedWithout, In, Out } from './wire'
import type { TimelineEvent } from '../../types'

// --- Types (the server's, ./wire) ---------------------------------------------------
// the running rule lives in a leaf (lib/incidentRunning) so incidentClosed can ask it without an
// import ring back through this module and ./workspace
export { isIncidentRunning } from '../incidentRunning'

/**
 * The Einsatzende the record states when nobody entered one: the CURRENT close. After «Wieder
 * öffnen» and a second close, every device and the printed Rapport kept the FIRST close — the
 * Einsatzdauer, the «Einsatzende» line and the end of every Anwesenheit interval — while the
 * Austritte and the close rows sat later on the same paper (D2). `closed_at` stays the first
 * close and marks the Nachträge (lib/verlauf · isNachtrag, lib/report · journalRows); this is
 * everything else.
 */
export function closeTimeOf(i: Pick<IncidentMeta, 'closed_at' | 'last_closed_at'>): string | null {
  return i.last_closed_at ?? i.closed_at ?? null
}

/** One Einsatz as the list and meta routes serve it. `priority` is 'HIGH' | 'LOW' from Divera and
 *  the intake, but a plain string on the server (the demo writes 'NORMAL'); `source` is 'divera' |
 *  'manual' | 'migrated' | a generic intake slug, `source_ref` the foreign alarm id of one;
 *  `auto_opened` = created by an alarm without a human; `is_exercise` = Übung (stats-excluded);
 *  `report_done_at` the Abschluss-Assistent's bookmark (rapportStatus.ts). `last_closed_at` is the
 *  CURRENT close (D2, 25.09.2026) where `closed_at` keeps the first; `exercise_since_creation` =
 *  Übung since creation, never marked real — the only kind an editor may hard-delete;
 *  `editor_opened_at` / `capture_*` are the QR ↔ KP cross-visibility; `atemschutz_due` the
 *  Trupps of a running Einsatz at the alarm tier, list route only (lib/foreignAlarm);
 *  `alarm_update` the pending «Alarm aktualisiert» (backend app/alarm_update); `report_ended_at`
 *  the Rapport's Einsatzende of a closed one, list route only (lib/historyGroups · historyWhen);
 *  `source_number` the opening sender's number, `kp_rueck_numbers` the cards that joined it (list only).
 *  `kp_rueck_link` the live link to its card in KP Rück (docs/LIVE-LINK.md), list route only.
 *  `address_pin` / `address_pin_removed_at` tell
 *  why the alarm left no pin and when a guess was taken back (backend Incident.address_pin,
 *  Banners · ReviewBanner, incidentAlerts · pinTakenBackAfterReview). Older cached lists can lack these fields. */
export type IncidentMeta = CachedWithout<Out<'IncidentMeta'>,
  'last_closed_at' | 'exercise_since_creation' | 'editor_opened_at' | 'capture_writes' | 'capture_last_at' | 'atemschutz_due' | 'alarm_update' | 'report_ended_at' | 'source_number' | 'kp_rueck_numbers' | 'address_pin' | 'address_pin_removed_at' | 'kp_rueck_link'>
export type IncidentFull = IncidentMeta & Pick<Out<'IncidentFull'>, 'text' | 'map_workspace_json' | 'details_json'>
/** `started_at` is the Alarmierungszeit — backdatable so an analog incident can be nachgetragen. */
export type IncidentCreate = In<'IncidentCreate'>

// --- Incidents ----------------------------------------------------------------------
export const listIncidents = (archived?: boolean, limit?: number) => {
  const params = [
    archived === undefined ? null : `archived=${archived}`,
    limit === undefined ? null : `limit=${limit}`,
  ].filter(Boolean).join('&')
  return apiGet<IncidentMeta[]>(`/api/incidents${params ? `?${params}` : ''}`)
}

/** Every Einsatz the caller may see, newest first – page by page at the server's cap (Astra hunt
 *  kp-front-18, 12.12.2026: «Alle Einsätze» read the default 100 and searched only those, so an
 *  older BMA gave «Keine Treffer»). A row a new Einsatz pushed across a page edge comes twice;
 *  the second copy goes. */
export async function listAllIncidents(): Promise<IncidentMeta[]> {
  const PAGE = 500
  const seen = new Set<string>()
  const all: IncidentMeta[] = []
  for (let skip = 0; ; skip += PAGE) {
    const page = await apiGet<IncidentMeta[]>(`/api/incidents?limit=${PAGE}&skip=${skip}`)
    for (const i of page) if (!seen.has(i.id)) { seen.add(i.id); all.push(i) }
    if (page.length < PAGE) return all
  }
}

// Offline support: cache the active (non-archived) incident list so an installed PWA can
// reopen the last incident with no signal (its workspace blob is already in WorkspaceSync's
// per-incident cache). The list itself is NetworkOnly for the SW, so we cache it here.
const INCIDENT_LIST_CACHE = 'kp-front-incidents'
/** A cache entry that is not a list at all is no list. The launcher filters this on every
 *  offline boot, so a corrupt entry used to throw at the root boundary on every launch, with
 *  no incident open to escape from. */
const isIncidentList = (v: unknown): v is IncidentMeta[] => Array.isArray(v)
export async function cacheIncidentList(list: IncidentMeta[]): Promise<void> {
  await idbSet(INCIDENT_LIST_CACHE, list)
}
/** The cached list, or [] — see `isIncidentList`. */
export async function readCachedIncidentList(): Promise<IncidentMeta[]> {
  const cached = await idbGet<unknown>(INCIDENT_LIST_CACHE)
  return isIncidentList(cached) ? cached : []
}
/** Fetch the active list online (and cache it); when the server could not be asked (offline,
 *  timeout, or a gateway in front of a restarting server — api · isUnverifiable) fall back to
 *  the cache. A real refusal (401, 500, …) still throws: that is an answer, not silence. */
export async function listIncidentsResilient(): Promise<{ list: IncidentMeta[]; offline: boolean }> {
  // The creates go out beside the list: a slow one must not hold it. Read what waits here first,
  // so that an Einsatz published meanwhile stays in this answer.
  const author = createOwner()
  const local = await localIncidentList()
  void flushCreates()
  const { source, value } = await readThrough<IncidentMeta[]>(INCIDENT_LIST_CACHE, () => listIncidents(false), {
    validate: isIncidentList,
    fallback: () => [],
  })
  const offline = source !== 'network'
  // Another editor signed in meanwhile and joined this request (listIncidentsShared): their own drafts.
  const mine = author === createOwner() ? local : await localIncidentList()
  return { list: withLocal(offline ? asOfflineList(value) : value, mine), offline }
}
/** ⚠️ A cached list's alarm tiers are as old as the cache: offline, nothing is known about the
 *  other Einsätze' Trupps, and a mark from hours ago must not stand as if it were now. */
const asOfflineList = (list: IncidentMeta[]): IncidentMeta[] => list.map(({ atemschutz_due: _stale, ...i }) => i)
/** The device's copy of the list as an offline answer gives it — for the boot that stopped
 *  waiting for the server (lib/bootWait). */
export async function readOfflineIncidentList(): Promise<IncidentMeta[]> {
  return withLocal(asOfflineList(await readCachedIncidentList()), await localIncidentList())
}

const withLocal = (list: IncidentMeta[], local: IncidentMeta[]) =>
  [...local.filter(i => !list.some(other => i.id === other.id)), ...list]
/** `listIncidentsResilient` for the callers that ask at the same moment: the boot list and the
 *  watch's first round start in one commit and used to send two identical requests. While a
 *  round is in flight every caller gets its answer; nothing is kept once it has landed.
 *
 *  ⚠️ Not for a list read AFTER a write (a take, a create, the legacy migration): that one must
 *  be sent after the write, so it calls `listIncidentsResilient` itself. */
let listInFlight: ReturnType<typeof listIncidentsResilient> | null = null
export function listIncidentsShared(): ReturnType<typeof listIncidentsResilient> {
  listInFlight ??= listIncidentsResilient().finally(() => { listInFlight = null })
  return listInFlight
}
export const getIncident = async (id: string) => localIncident(id) ?? apiGet<IncidentFull>(`/api/incidents/${id}`)
/** The Einsatz without its workspace blob – for a boot that opens it through WorkspaceSync,
 *  which reads the workspace itself (hunt 24.11.2026, performance F4: the link phone fetched it
 *  twice). */
export const getIncidentMeta = async (id: string) => localIncident(id) ?? apiGet<IncidentFull>(`/api/incidents/${id}?workspace=false`)
export const createIncident = createOrKeep
// `text` (Meldungstext / Alarmmeldung) is not part of IncidentMeta but the backend PATCH
// accepts it (and started_at) — the Einsatzdaten panel corrects both in place.
export const patchIncident = (id: string, body: Partial<IncidentMeta> & { text?: string | null }) =>
  apiPatch<IncidentFull>(`/api/incidents/${id}`, body)
/** «Alarm aktualisiert»: the pending (or hidden – `state`) Divera update of an open Einsatz (backend app/alarm_update).
 *  Online only, like the Einsatzdaten panel they belong to – each answers with the incident as it
 *  now stands, and the server writes the Verlauf row. */
export type AlarmUpdate = NonNullable<Out<'IncidentMeta'>['alarm_update']>
export type AlarmUpdateField = AlarmUpdate['fields'][number]
/** take every changed field nobody edited by hand – or exactly `fields` */
export const acceptAlarmUpdate = (id: string, fields?: AlarmUpdateField['field'][]) =>
  apiPost<IncidentFull>(`/api/incidents/${id}/alarm-update/accept`, fields ? { fields } : {})
/** hide it for every device of the Einsatz */
export const dismissAlarmUpdate = (id: string) => apiPost<IncidentFull>(`/api/incidents/${id}/alarm-update/dismiss`, {})
/** «Zeigen» on the strip a hide left: pending again, for every device */
export const showAlarmUpdate = (id: string) => apiPost<IncidentFull>(`/api/incidents/${id}/alarm-update/show`, {})
/** «Rückgängig» after a take: the old values back, the update pending again */
export const undoAlarmUpdate = (id: string) => apiPost<IncidentFull>(`/api/incidents/${id}/alarm-update/undo`, {})
/** The live link of an Einsatz to its card in KP Rück (backend app/kp_rueck_link). */
export type KpRueckLink = NonNullable<Out<'IncidentMeta'>['kp_rueck_link']>
/** «Verbindung lösen» / «Wieder verbinden», for every device. */
export const decideKpRueckLink = (id: string, released: boolean) => apiPost<void>(`/api/incidents/${id}/kp-rueck-link`, { released })
/** What only a device derives for KP Rück (lib/useKpRueckReport). */
export const noteKpRueckDerived = (id: string, derived: In<'KpRueckLinkDerived'>) =>
  apiPut<void>(`/api/incidents/${id}/kp-rueck-link/derived`, derived)
/** What KP Rück says about this Einsatz: who it assigned, its address, contact and photos
 *  (lib/useKpRueckDetails). Refused for a link and a viewer. */
export type KpRueckDetails = Out<'KpRueckDetails'>
export const getKpRueckDetails = (id: string) => apiGet<KpRueckDetails | null>(`/api/incidents/${id}/kp-rueck-link`)
/** «Übernehmen» or «behalten» for the question that was shown (`rev`); 409 when it is another one by now, or
 *  was answered. A taken contact is in the Rapport with it: the workspace poll brings it. */
export const answerKpRueck = (id: string, answer: In<'KpRueckAnswer'>) =>
  apiPost<void>(`/api/incidents/${id}/kp-rueck-link/answer`, answer)
/** A photo of KP Rück into the Verlauf; 409 when it is gone there. */
export const takeKpRueckPhoto = (id: string, photo: string) => apiPost<void>(`/api/incidents/${id}/kp-rueck-link/photos/${photo}`, {})
export const archiveIncident = (id: string) => patchIncident(id, { is_archived: true })
/** Every Verlauf row of an Einsatz as the server has it now – the last look before a fresh take
 *  is undone (App · undoTake): a row another tablet saved may not have reached this one yet. */
export const getJournalRows = async (id: string): Promise<TimelineEvent[]> =>
  (await apiGet<{ entries: { row: TimelineEvent }[] }>(`/api/incidents/${id}/journal?since_seq=0`)).entries.map((e) => e.row)
export const reactivateIncident = (id: string) => patchIncident(id, { is_archived: false })
/** Hard delete — the backend only permits this for Übungen (403 otherwise). */
export const deleteIncident = (id: string) => apiDelete(`/api/incidents/${id}`)
