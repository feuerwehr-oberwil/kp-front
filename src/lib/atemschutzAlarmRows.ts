import { appConfig } from '../config/appConfig'
import type { TimelineEvent, Trupp, TruppReading } from '../types'

// The Atemschutz-Alarm rows of the Verlauf, by id: the ONE grammar the writer mints
// (truppActions/clock · logTruppAlarm) and the readers parse — the engine's recovery after a
// reload (useAtemschutzAlarm · recoverLines) and the Verlauf's / Rapport's fold (verlauf · repeatRuns).
//
//   open `azal-<trupp>-<turnus>`   end `azcl-<trupp>-<turnus>`   the Notfall line: the same + `-nf`
//
// `<turnus>` is the contact stamp the alarm ran from (an ISO instant, or `''`), so every device
// mints the same id for the same alarm and the server keeps one (docs/sync-and-offline.md ·
// «Observed facts get derived ids»). Trupp ids carry `-` (lib/ids · newId), so an id is never
// split on it: a reader goes from the row's `subjectId` (the Trupp) to the rest.

const NF = '-nf'

/** The row id of an alarm line's opening (`open`) or end (`end`) row. */
export function alarmRowId(row: 'open' | 'end', trupp: string, turnus: string, notfall: boolean): string {
  return `${row === 'open' ? 'azal' : 'azcl'}-${trupp}-${turnus}${notfall ? NF : ''}`
}

/** An alarm line the record opened and has not ended yet. */
export interface OpenAlarmLine { turnus: string; notfall: boolean; id: string }

/**
 * The alarm lines the record holds OPEN, per Trupp: an opening row without the end row of the
 * same turnus. What the engine recovers after a reload or a remount, when its own memory of the
 * lines it opened is gone (useAtemschutzAlarm · recoverLines).
 */
export function openAlarmLines(rows: readonly TimelineEvent[]): Map<string, OpenAlarmLine[]> {
  const ids = new Set(rows.map((r) => r.id))
  const open = new Map<string, OpenAlarmLine[]>()
  for (const r of rows) {
    const trupp = r.subjectId
    const head = `azal-${trupp}-`
    if (!trupp || !r.id.startsWith(head)) continue
    const rest = r.id.slice(head.length)
    const notfall = rest.endsWith(NF)
    const turnus = notfall ? rest.slice(0, -NF.length) : rest
    if (ids.has(alarmRowId('end', trupp, turnus, notfall))) continue
    open.set(trupp, [...(open.get(trupp) ?? []), { turnus, notfall, id: r.id }])
  }
  return open
}

/**
 * The plain alarm rows the Verlauf and the Rapport show as their Notfall twin: ONE line for ONE
 * deadline. A device that learns of the Notfall only after the contact deadline writes the plain
 * «Überfällig» row, another device the Notfall row (useAtemschutzAlarm · prevClock) — the record
 * keeps both, and a reader sees the Notfall one. The end rows fold the same way, once the Notfall
 * line has its own end. Matched by Trupp and turnus alone: a row's time is when a device wrote it,
 * so the order of the two pairs proves nothing. Display only: every row stays in the record.
 */
export function alarmTwinRows(rows: readonly TimelineEvent[]): Set<string> {
  const ids = new Set(rows.map((r) => r.id))
  const hide = new Set<string>()
  for (const nf of rows) {
    if (!nf.id.startsWith('azal-') || !nf.id.endsWith(NF)) continue
    const plainOpen = nf.id.slice(0, -NF.length)
    if (!ids.has(plainOpen)) continue
    hide.add(plainOpen)
    const plainEnd = `azcl-${plainOpen.slice('azal-'.length)}`
    if (ids.has(plainEnd) && ids.has(`azcl-${nf.id.slice('azal-'.length)}`)) hide.add(plainEnd)
  }
  return hide
}

/** The report a line's end row credits (truppActions/clock · logTruppAlarmCleared). A Notfall
 *  line: the first report after its turnus – a Funkkontakt and a Druckmeldung synced in together,
 *  the Funkkontakt ended it. A plain line: the latest measured or lifecycle row – it ends when the
 *  tier leaves 2, and a Druckmeldung at the Alarmdruck keeps it there, so an Austritt after it is
 *  what ended the line (Sol r3 S2). A legacy `''` turnus counts from the entry. */
export function alarmEndReport(t: Trupp, turnus: string, notfall: boolean): TruppReading | undefined {
  const readings = t.readings ?? []
  if (!notfall) return readings.filter((r) => r.kind !== 'crew').slice(-1)[0]
  const from = Date.parse(turnus || t.entryTime || '')
  const by = appConfig.copy.atemschutz.alarmClearedBy
  return readings.find((r) => (r.kind in by || r.kind === 'alarm') && Date.parse(r.t) > from)
}
