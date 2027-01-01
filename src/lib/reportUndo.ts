import type { FahrzeugZeit, ReportMeta } from './workspace'
import { canonicalJson, jsonEqual } from './jsonEqual'
import { PARTNER_TIMES } from './partnerOrgs'

/**
 * What ONE step back on the Einsatzrapport is.
 *
 * The Rapport is the one record surface that had no way back at all (field report 18.09.2026:
 * «Rettungen eingetragen, Zahl war falsch, Rückgängig macht nichts»). It could not simply join
 * the timeline the way Mittel and the Checklisten did, because it does not write once per
 * action: every textarea on it persists on every KEYSTROKE (see ReportPreflight · persist), so
 * a checkpoint per write would have filled the whole history with one Kurzbericht and made ↶
 * give back a single character.
 *
 * So a write is classified here, and the answer is the same shape the Verlauf logger already
 * uses one level up: a burst of typing in the same field is ONE step, and anything that makes a
 * value or a row appear or disappear is its own.
 */

/** ⚠️ Not the operator's edits. `reportMadeAt` (with `reportEinsatz`), `printJob` and `krokiPrint`
 *  are written by the app — a PDF was produced, a print job is outstanding, the last print was
 *  framed like this — and a ↶ that offered to take one of those back would be answering a question nobody asked.
 *  A write that touches only these lays no step down at all. */
export const REPORT_MACHINE_FIELDS: readonly (keyof ReportMeta)[] = ['reportMadeAt', 'reportEinsatz', 'printJob', 'krokiPrint']

/** Fields the paper does not print, so a change there leaves it current: the app's bookkeeping, the
 *  ticks on the station's own forms, and «Material: keine» – which any save clears by itself once
 *  there is Material (lib/report · normalizeReportMeta). */
const OFF_PAPER: readonly string[] = [...REPORT_MACHINE_FIELDS, 'linksDone', 'mittelConfirmedNone']

/** `false`, «» and an empty list say as little as an absent field. */
const saysNothing = (v: unknown) =>
  v == null || v === false || v === '' || (typeof v === 'object' && !Object.keys(v).length)

/** The rows of the Zeiten grid as the paper prints them (lib/report · metaExtrasForPdf): the station's
 *  order, so theirs is none, «n Fahrten» only from two, and no row that holds just an id. Vor Ort and
 *  Zurück stand on the internal «Auswertung» alone, and the server's GPS writes them while a print waits. */
const printedRows = (rows: FahrzeugZeit[] | undefined) => rows
  ?.map(({ manual: _m, vorOrt: _v, zurueck: _z, gps, ...times }) => ({ ...times, ...((gps?.fahrten ?? 0) > 1 && { fahrten: gps?.fahrten }) }))
  .filter((r) => Object.entries(r).some(([k, v]) => k !== 'id' && v))
  .sort((a, b) => a.id.localeCompare(b.id))

/**
 * What a paper of this Rapport says, as one short key: the same key = the same text, whoever wrote
 * it and in whatever key order the server sent it back. Taken at the press of a PDF or a print and
 * compared when its answer comes (useReportOutput), and when two devices' Rapporte are merged
 * (mergeWorkspace · mergeReportMeta): only a paper that still says what the Rapport says earns
 * «Rapport erstellt». For an edit after the paper see `withoutOldPaper`.
 */
export function reportKey(meta: ReportMeta): string {
  const printed: ReportMeta = { ...meta,
    // a reported arrival stands on the screens only
    partnerContacts: meta.partnerContacts?.map(({ expectedAt: _e, reportedAt: _r, ...p }) => p),
    gruppen: printedRows(meta.gruppen), fahrzeuge: printedRows(meta.fahrzeuge) }
  return shortHash(canonicalJson(Object.fromEntries(
    Object.entries(printed).filter(([k, v]) => !OFF_PAPER.includes(k) && !saysNothing(v)),
  )) ?? '')
}

/** 53 bits of a text (cyrb53): enough to tell two versions of one Rapport apart, not a checksum of a document. */
export function shortHash(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
}

/**
 * `next`, without «Rapport erstellt» if it says something else than `prev`: a paper made before is
 * old then (owner pick M5 · A, 17.11.2026). For every way a hand changes the Rapport – its form, a
 * ↶ / ↷, the QR-Bogen.
 */
export function withoutOldPaper(prev: ReportMeta, next: ReportMeta): ReportMeta {
  if (!next.reportMadeAt || reportKey(prev) === reportKey(next)) return next
  const { reportMadeAt: _r, ...rest } = next
  return rest
}

/**
 * A restored snapshot, with the app's own bookkeeping taken from the LIVE state instead.
 *
 * Those fields lay no step down (above), so they ride along inside whatever step stands — and a
 * ↶ of that step would hand back the bookkeeping as it was when the step was taken. That wipes
 * a `printJob` that is still outstanding: `settlePrintJob` then finds nothing to stamp and the
 * «in der Warteschlange» / «Rapport erstellt» marks are simply gone, for an undo of a sentence
 * somebody typed. So they ride OUTSIDE the snapshot: a step back moves the operator's Rapport
 * and leaves the machine's answer about the world exactly as it is. The one that is about the
 * text goes with it: a paper of the text just taken back is old (`withoutOldPaper`).
 */
export function keepMachineFields(restored: ReportMeta, live: ReportMeta): ReportMeta {
  const out: Record<string, unknown> = { ...restored }
  for (const k of REPORT_MACHINE_FIELDS) {
    if (live[k] === undefined) delete out[k]
    else out[k] = live[k]
  }
  return withoutOldPaper(live, out as ReportMeta)
}

/** How long a burst of typing stays ONE step. Deliberately the same beat as the Verlauf's
 *  `META_LOG_SETTLE_MS`: what reaches the record as one line is what ↶ takes back as one step. */
export const REPORT_COALESCE_MS = 4000

export interface ReportStep {
  /** which edit this is — two writes with the same key, close enough together, are one step */
  key: string
  /** something appeared or disappeared: always its own step, however fast it followed the last
   *  one. «Keine» on the Rettungen deletes both counts; unticking a Partnerorganisation deletes
   *  its Bemerkung with it — those are exactly the presses somebody wants back, and folding one
   *  into the keystrokes before it would hand back the typing instead. */
  structural: boolean
}

const partnerTimesKey = (m: ReportMeta) =>
  JSON.stringify((m.partnerContacts ?? []).flatMap((p) => PARTNER_TIMES.flatMap((k) => (p[k] ? [[p.org, k, p[k]]] : []))))

const same = (a: unknown, b: unknown) => jsonEqual(a ?? null, b ?? null)

/** The `ReportMeta` fields this write moved — by value, so a re-serialised identical list is
 *  not a change (the sheet rebuilds its arrays on every render). */
export function changedReportFields(prev: ReportMeta, next: ReportMeta): (keyof ReportMeta)[] {
  const keys = new Set<string>([...Object.keys(prev), ...Object.keys(next)])
  return [...keys]
    .filter((k) => !same(prev[k as keyof ReportMeta], next[k as keyof ReportMeta]))
    .sort() as (keyof ReportMeta)[]
}

/**
 * Classify one Rapport write. `null` = nothing an operator would want back (no change at all,
 * or only the app's own bookkeeping).
 */
export function reportStep(prev: ReportMeta, next: ReportMeta): ReportStep | null {
  const changed = changedReportFields(prev, next)
  if (!changed.length) return null
  if (changed.every((k) => REPORT_MACHINE_FIELDS.includes(k))) return null
  let structural = false
  const parts = changed.map((k) => {
    const a = prev[k]
    const b = next[k]
    if (Array.isArray(a) || Array.isArray(b)) {
      const an = Array.isArray(a) ? a.length : 0
      const bn = Array.isArray(b) ? b.length : 0
      // a row appeared or went — a Partnerorganisation, a Gruppe's Alarmzeit, a Fahrzeugzeile.
      // The LENGTH rides in the key as well, so the edits either side of it can never merge
      // across the add: «Sanität ergänzt» and «Bemerkung getippt» are two different things.
      if (an !== bn) structural = true
      // a time is a step of its own: two «Vor Ort» in a row are two, and a remark typed after one is not part of it
      if (k === 'partnerContacts' && partnerTimesKey(prev) !== partnerTimesKey(next)) { structural = true; return `${k}#${bn}@` }
      return `${k}#${bn}`
    }
    // a value was CLEARED (the ✕ on a Stepper, «Entfällt», the trash on a free row)
    if (b === undefined && a !== undefined) structural = true
    return k as string
  })
  return { key: parts.join('+'), structural }
}

/** Does this write belong to the step that already stands? Only a non-structural write, on the
 *  same field(s), within the burst window. */
export function foldsIntoPrevious(
  last: { key: string; at: number } | null,
  cur: ReportStep,
  now: number,
  windowMs = REPORT_COALESCE_MS,
): boolean {
  if (!last || cur.structural) return false
  return last.key === cur.key && now - last.at <= windowMs && now >= last.at
}
