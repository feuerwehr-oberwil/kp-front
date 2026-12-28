import type { TimelineEvent } from '../types'

// The Atemschutz-Alarm rows of the Verlauf, by id: the ONE grammar the writer mints
// (truppActions/clock · logTruppAlarm) and the readers parse — the engine's recovery after a
// reload (atemschutzAlarmLedger · recover) and the Verlauf's / Rapport's fold (verlauf · repeatRuns).
//
//   open `azal-<trupp>-<turnus>`   end `azcl-<trupp>-<turnus>`   the Notfall line: the same + `-nf`
//   run again after its end (↶ of the report that ended it): `<turnus>~2`, `~3` … in both rows
//
// `<turnus>` is the contact stamp the alarm ran from (an ISO instant, or `''`), so every device
// mints the same id for the same alarm and the server keeps one (docs/sync-and-offline.md ·
// «Observed facts get derived ids»). Trupp ids carry `-` (lib/ids · newId), so an id is never
// split on it: a reader goes from the row's `subjectId` (the Trupp) to the rest.

const NF = '-nf'

/** The row id of an alarm line's opening (`open`) or end (`end`) row. `run`: the how-manieth time the
 *  alarm of this turnus runs — it ended, and what ended it was taken back. */
export function alarmRowId(row: 'open' | 'end', trupp: string, turnus: string, notfall: boolean, run = 1): string {
  return `${row === 'open' ? 'azal' : 'azcl'}-${trupp}-${turnus}${run > 1 ? `~${run}` : ''}${notfall ? NF : ''}`
}

/** An alarm line the record opened and has not ended yet. */
export interface OpenAlarmLine { turnus: string; run: number; notfall: boolean; id: string }

/**
 * The alarm lines the record holds OPEN, per Trupp: an opening row without the end row of the
 * same turnus. What the engine recovers after a reload or a remount, when its own memory of the
 * lines it opened is gone (atemschutzAlarmLedger · recover).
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
    const [turnus, again] = (notfall ? rest.slice(0, -NF.length) : rest).split('~')
    const run = again ? Number(again) : 1
    if (ids.has(alarmRowId('end', trupp, turnus, notfall, run))) continue
    open.set(trupp, [...(open.get(trupp) ?? []), { turnus, run, notfall, id: r.id }])
  }
  return open
}

/**
 * The plain alarm rows the Verlauf and the Rapport show as their Notfall twin: ONE line for ONE
 * deadline. A device that learns of the Notfall only after the contact deadline writes the plain
 * «Überfällig» row, another device the Notfall row (atemschutzAlarmLedger) — the record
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
