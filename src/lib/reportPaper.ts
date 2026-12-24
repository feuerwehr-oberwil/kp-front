import type { IncidentMeta } from './incidents'
import { shortHash } from './reportUndo'
import type { ReportMeta } from './workspace'

/** The Einsatzdaten the paper prints: they are the Einsatz's own, not a field of the Rapport. */
type PrintedEinsatz = Partial<Pick<IncidentMeta, 'title' | 'type' | 'address' | 'started_at' | 'is_exercise'>>

/** …as one short key, taken at the press of a PDF or a print and kept with «Rapport erstellt»
 *  (`ReportMeta.reportEinsatz`). The Alarmzeit to the minute, as it is printed. */
export const einsatzKey = (e: PrintedEinsatz): string =>
  shortHash(JSON.stringify([e.title?.trim() || null, e.type || null, e.address?.trim() || null, Math.floor(Date.parse(e.started_at ?? '') / 60_000) || null, !!e.is_exercise]))

/**
 * When the current paper was made – nothing while there is none, or while it says other
 * Einsatzdaten than the Einsatz has now (owner pick, 23.12.2026: a corrected address left
 * «Rapport erstellt» over the old one).
 *
 * Compared, never dropped: the Einsatzdaten also change on the start page, on another device or by
 * «Alarm aktualisiert», where nobody holds the Rapport – and taken back, the paper is current again.
 * A mark from before this key counts as it always did.
 */
export const paperMadeAt = (meta: ReportMeta, einsatz: PrintedEinsatz): string | undefined =>
  !meta.reportEinsatz || meta.reportEinsatz === einsatzKey(einsatz) ? meta.reportMadeAt : undefined
