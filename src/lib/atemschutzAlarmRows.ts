import type { TimelineEvent } from '../types'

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

/** An alarm line the record opened and has not ended yet; `at` is when its opening row was written. */
export interface OpenAlarmLine { turnus: string; notfall: boolean; id: string; at?: string }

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
    open.set(trupp, [...(open.get(trupp) ?? []), { turnus, notfall, id: r.id, at: r.at }])
  }
  return open
}

/**
 * The plain alarm rows the Verlauf and the Rapport show as their Notfall twin: ONE line for ONE
 * deadline. A device that learns of the Notfall only after the contact deadline writes the plain
 * «Überfällig» row, another device the Notfall row (useAtemschutzAlarm · prevClock) — the record
 * keeps both, and a reader sees the Notfall one. The end rows fold the same way, once the Notfall
 * line has its own end. A plain alarm that ENDED before the Notfall line opened was an alarm of
 * its own (a longer interval ended it, a shorter one under the Notfall crossed again) and keeps
 * its rows. Display only: every row stays in the record.
 */
export function alarmTwinRows(rows: readonly TimelineEvent[]): Set<string> {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const hide = new Set<string>()
  for (const nf of rows) {
    if (!nf.id.startsWith('azal-') || !nf.id.endsWith(NF)) continue
    const plainOpen = nf.id.slice(0, -NF.length)
    if (!byId.has(plainOpen)) continue
    const plainEnd = byId.get(`azcl-${plainOpen.slice('azal-'.length)}`)
    if (plainEnd && Date.parse(plainEnd.at ?? '') <= Date.parse(nf.at ?? '')) continue
    hide.add(plainOpen)
    if (plainEnd && byId.has(`azcl-${nf.id.slice('azal-'.length)}`)) hide.add(plainEnd.id)
  }
  return hide
}
