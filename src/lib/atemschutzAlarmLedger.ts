import { appConfig } from '../config/appConfig'
import { alarmBarFor, pressureAlarm, truppInField, truppInNotfall, type TruppAlarm } from './atemschutz'
import { alarmRowId, openAlarmLines } from './atemschutzAlarmRows'
import { atemschutzDoctrine } from './deploymentConfig'
import { truppOut } from './truppPhase'
import type { TimelineEvent, Trupp, TruppReading } from '../types'

// WHICH ALARM LINES THE RECORD GETS: the memory of «Atemschutz-Alarm … Überfällig» and its end, per
// Trupp. The alarm engine (useAtemschutzAlarm) rings and notifies; this only decides what is
// written, and a session that writes nothing still rings. `follow` is called once per evaluation
// and Trupp. The rules in words: docs/atemschutz-board.md · «The alarm lines in the record».
//
// A Trupp has up to two lines, each an opening row and an end row of one `turnus` (the contact
// stamp the clock runs from; atemschutzAlarmRows has the ids):
//   · the PLAIN line – its deadline passed outside a Notfall. It ends when the tier leaves 2;
//   · the NOTFALL line – its deadline passed UNDER one, where `truppAlarm` answers `notfall` before
//     any clock, so the tier never crosses. It ends when the contact clock is reset.
// A line is open here (`plain`, `nf`), or OWED: seen while a replay holds the writers.

/** Whether a SETTING ended the alarm of `turnus`, not the crew: the Trupp is still inside and its
 *  clock still runs from that same contact, so no report reset it — a longer Funkkontakt-Intervall
 *  or Nachfrist moved the deadline past the clock. The end row then says «Einstellung geändert»
 *  rather than name a Funkkontakt nobody made (useTruppActions · logTruppAlarmCleared · `setting`). */
const endedBySetting = (t: Trupp, turnus: string) => truppInField(t) && (t.lastContactTime ?? t.entryTime ?? '') === turnus

/** The Trupp as it stood when the clock of `turnus` was reset, so a line ended late (recovered after
 *  a reload) is credited to what ended it, not to the latest reading: the reopen's restart if it
 *  replaced that very turnus (nothing came between them), else its readings up to the first report
 *  after the turnus, without the restart markers (the writer's reopen rule reads the turnus it is
 *  handed — useTruppActions · logTruppAlarmCleared, D5 / N4). */
function endedAfter(t: Trupp, turnus: string): Trupp {
  if (t.contactRestartedAt && t.contactBeforeRestart === turnus) return { ...t, lastContactTime: t.contactRestartedAt }
  const from = Date.parse(turnus || t.entryTime || '')
  const by = appConfig.copy.atemschutz.alarmClearedBy
  const readings = t.readings ?? []
  const i = readings.findIndex((r) => (r.kind in by || r.kind === 'alarm') && Date.parse(r.t) > from)
  const { contactRestartedAt: _at, contactBeforeRestart: _before, ...unrestarted } = t
  return i < 0 ? unrestarted : { ...unrestarted, readings: readings.slice(0, i + 1) }
}

/** The report that ended the line of `turnus` (Sol r4 S1). A Notfall line: the first report after
 *  its turnus – it ends on any report, a Druckmeldung at the Alarmdruck included. A plain line:
 *  the first report after which its tier leaves 2 – an Austritt, or a report while no Alarmdruck
 *  stands (a Druckmeldung at or under the line keeps tier 2, truppAlarm) and no Notfall is held
 *  (none ends it under one: undefined, and nothing is claimed late). A Funkkontakt and a
 *  Druckmeldung synced in together: the Funkkontakt ended it. A legacy `''` turnus counts from the
 *  entry. */
function endReport(t: Trupp, turnus: string, notfall: boolean): TruppReading | undefined {
  const from = Date.parse(turnus || t.entryTime || '')
  const by = appConfig.copy.atemschutz.alarmClearedBy
  const doctrine = atemschutzDoctrine()
  // the bar and the line AT each report: a Rückzug lowers the line from its own report on (Sol r5),
  // and a re-entry starts a new run with the active line; the cylinder read at a PA upgrade is
  // the bar from there on; a Notfall holds a plain line at tier 2 until it ends – no report under
  // it ended that line (CodeRabbit on #984)
  let bar = t.entryPressureBar
  let rueckzug = false
  let inNotfall = false
  for (const r of t.readings ?? []) {
    if (r.kind === 'entry' || r.kind === 'paOn' || r.kind === 'pressure' || r.kind === 'alarm') bar = r.bar
    if (r.kind === 'entry') rueckzug = false
    if (r.kind === 'rueckzug' || r.kind === 'resume') rueckzug = r.kind === 'rueckzug'
    if (r.kind === 'notfall' || r.kind === 'notfallEnde') inNotfall = r.kind === 'notfall'
    if (!(r.kind in by || r.kind === 'alarm') || Date.parse(r.t) <= from) continue
    if (!notfall && inNotfall) continue
    const line = alarmBarFor({ status: rueckzug ? 'rueckzug' : 'aktiv' }, doctrine)
    if (notfall || r.kind === 'exit' || !pressureAlarm(bar, line)) return r
  }
  return undefined
}

/** ⚠️ The report that ended the alarm of `turnus` (endReport) was made BEFORE the alarm was raised
 *  (hunt 11.12.2026, kp-front-2): it predates the alarm's opening row (`openedAt`). The device
 *  that opened the alarm did not have it then – it, or the Überwacher's tablet, was offline, and
 *  its engine crossed the deadline on a stale copy. The tone on stale data stays (it fails safe);
 *  the end row then names that report at its own time, «verspätet übermittelt», so the record does
 *  not read as a crew out of contact until the reconnect (useTruppActions · logTruppAlarmCleared,
 *  handed the report itself, so it names what was judged). Both halves of that sentence are facts
 *  the record holds, so no deadline is weighed: a setting changed since, or the clock's rounding,
 *  cannot make it wrong (Sol r2). Without a known opening (the record's row, or this session's own
 *  crossing) nothing is claimed. A clock restarted by «Wieder öffnen» is never late: no report
 *  ended it. `t` carries all its readings – a recovered line's `seen` is cut at the first report. */
function lateReport(t: Trupp, turnus: string, notfall: boolean, openedAt: number | undefined): TruppReading | undefined {
  if (openedAt === undefined || (t.contactRestartedAt && t.contactBeforeRestart === turnus)) return undefined
  const report = endReport(t, turnus, notfall)
  return report && Date.parse(report.t) < openedAt ? report : undefined
}

/** What the record says about the alarm lines, read once per change of the Verlauf (`alarmRecord`). */
export interface AlarmRecord {
  open: ReturnType<typeof openAlarmLines>
  ids: ReadonlySet<string>
  /** when each opening row was written — a report made before it ended its alarm late (lateReport) */
  openedAt: ReadonlyMap<string, number>
}

export function alarmRecord(rows: readonly TimelineEvent[]): AlarmRecord {
  return {
    open: openAlarmLines(rows),
    ids: new Set(rows.map((r) => r.id)),
    openedAt: new Map(rows.flatMap((r) => {
      const at = Date.parse(r.at ?? '')
      return r.id.startsWith('azal-') && Number.isFinite(at) ? [[r.id, at] as const] : []
    })),
  }
}

/** Who writes the lines. Both writers are absent on a session that does not write the Trupps. */
export interface AlarmLineWriter {
  /** ⚠️ `turnus` is the contact stamp the alarm belongs to, and it makes the row idempotent ACROSS
   *  DEVICES (useTruppActions · logTruppAlarm): every tablet on the Einsatz crosses within a second
   *  or two of the others. `notfall` marks the Notfall line, under row ids of its own. */
  logAlarm?: (id: string, status: Trupp['status'], turnus: string, notfall?: boolean) => void
  /** …and the line that says the alarm is over. Same turnus, same idempotency.
   *  `seen` is the Trupp exactly as THIS evaluation saw it — restart markers included.
   *  `end`: 'setting' – a setting ended it, not the crew (endedBySetting); a reading – the report
   *  made before the alarm was raised that ended it, delivered late (lateReport). */
  logAlarmCleared?: (id: string, turnus: string, seen?: Trupp, notfall?: boolean, end?: 'setting' | TruppReading) => void
  /** the two writers are absent only FOR NOW — a replay of a running Einsatz on a device that
   *  writes the Trupps: the lines it would write are owed and written once they are back */
  logHeld?: boolean
}

/** One evaluation of a Trupp. */
export interface AlarmView {
  now: number
  alarm: Pick<TruppAlarm, 'sev' | 'reason'>
  /** the same with the Notfall left out – an Alarmdruck still answers first and hides «Überfällig»,
   *  with or without one */
  clock: Pick<TruppAlarm, 'sev' | 'reason'>
  /** the contact deadline after a contact: interval + Nachfrist, in ms */
  deadlineMs: number
}

/** What this session remembers of one Trupp. */
interface Lines {
  /** the tier and the contact clock's tier at the last evaluation; undefined = never evaluated, so
   *  whatever tier it is on is a state we found, not a crossing we watched */
  sev?: number
  clockSev?: number
  /** the clock start (ms) it was last seen overdue from. A LATER one, overdue as well, is a crossing
   *  too: a device without network gets the Funkkontakt and the deadline after it in one sync, so
   *  the tier never leaves 2 in between. An earlier one is a ↶, not a crossing. */
  overdueSince?: number
  /** the turnus the plain line was written for: ONE line per turnus, so a tier that dips and
   *  recovers in it cannot write the same alarm twice */
  plain?: string
  plainOwed?: string
  /** the turnus of an alarm a setting ended while the writer was held — the deferred end still names
   *  the setting, whatever report came after it */
  heldSetting?: string
  /** the Notfall line this session WROTE, with its clock start in ms (a legacy `''` contact included) */
  nf?: { turnus: string; since: number }
  nfOwed?: string
  /** the Trupp at the first evaluation that found the Notfall line ended while the writer was held —
   *  the deferred end is credited to THAT cause, not to a reading that came after it */
  nfEndSeen?: Trupp
}

const turnusOf = (t: Trupp) => t.lastContactTime ?? t.entryTime ?? ''
/** what the clock of `stamp` counts from, in ms (a legacy `''` contact stamp: the entry) */
const startOf = (t: Trupp, stamp: string) => Date.parse(stamp || t.entryTime || '')

export class AlarmLedger {
  private trupps = new Map<string, Lines>()
  /** by opening row id: the lines this session ended — never taken over again while their end row is
   *  still on its way into the record */
  private ended = new Set<string>()
  /** when THIS session wrote an opening row — it may not be in the record yet when the line ends;
   *  the record's copy wins once it is (lateReport) */
  private openedAt = new Map<string, number>()
  /** the lines this session took over from the record — let go without a row once another device's
   *  end row for them arrives. A line the session then writes itself is its own again. */
  private adopted = new Set<string>()

  follow(t: Trupp, view: AlarmView, record: AlarmRecord, w: AlarmLineWriter): void {
    const m = this.trupps.get(t.id) ?? {}
    this.trupps.set(t.id, m)
    const { sev } = view.alarm
    this.recover(t, m, view, record, w)
    // a Trupp in a Notfall is never «out» for the alarm, whatever its status says (F1)
    if (truppOut(t) && !truppInNotfall(t)) {
      // …the Austritt included: a crew standing outside is the strongest answer an alarm can get
      this.closePlain(t, m, record, w)
      this.settleNotfall(t, m, true, record, w)
      m.plainOwed = m.nfOwed = m.overdueSince = undefined
      m.sev = m.clockSev = 0
      return
    }
    const turnus = turnusOf(t)
    const since = startOf(t, t.lastContactTime)
    const { clock } = view
    const overdue = clock.sev >= 2 && clock.reason === 'contact'
    const crossedAgain = overdue && since > (m.overdueSince ?? Infinity)
    // …held for this clock, or for this device's own reopen time (lib/useReopenBoundary) that the
    // server's reopen row has replaced since: still overdue, so the line goes to the clock that stands
    const owes = (held?: string) => overdue && held !== undefined && (held === turnus || t.contactRestartedAt === turnus)
    // ⚠️ A crossing this session SAW (`m.sev`), and only the contact's: the pressure crossing is
    // logged by recordPressure (logPressureAlarm), the Notfall by triggerNotfall. An owed one also
    // under a Notfall raised since: its deadline passed before it.
    const crossed = view.alarm.reason === 'contact' && sev >= 2 && ((m.sev !== undefined && m.sev < 2) || crossedAgain)
    if ((crossed || owes(m.plainOwed)) && !this.openedHere(t.id, m.plain, turnus, false)) {
      if (w.logAlarm || !w.logHeld) {
        m.plainOwed = undefined
        if (w.logAlarmCleared && m.plain !== undefined && startOf(t, m.plain) < since) this.supersede(t, m, m.plain, record, w)
        m.plain = turnus
        this.noteOpened(t.id, turnus, false, view.now)
        w.logAlarm?.(t.id, 'ueberfaellig', turnus)
      } else m.plainOwed = turnus
    }
    // AFTER the crossing, so a tier that goes 2 → 2 in one pass cannot open and close in the same
    // evaluation
    if (sev < 2) { this.closePlain(t, m, record, w); m.plainOwed = undefined }
    // a setting end held by a replay is void once the contact deadline is overdue again
    if (overdue) m.heldSetting = undefined
    // the Notfall line ends when the clock leaves tier 2, or the clock now counts from a LATER
    // contact (an end held through a replay while that turnus ran overdue again, or a Druckmeldung
    // at the Alarmdruck that keeps tier 2); an earlier one is a ↶, not an end
    this.settleNotfall(t, m, clock.sev < 2 || (m.nf !== undefined && since > m.nf.since), record, w)
    if (clock.sev < 2) m.nfOwed = undefined
    // …and it is the Notfall's only if the Notfall stood AT the deadline: a device that slept
    // through a deadline passed before the Notfall (or a ↶ back to one) leaves it to the plain line
    const nfCrossed = overdue && view.alarm.reason === 'notfall' && Date.parse(t.notfallAt ?? '') <= since + view.deadlineMs
      && ((m.clockSev !== undefined && m.clockSev < 2) || crossedAgain)
    if ((nfCrossed || owes(m.nfOwed))
      && !this.openedHere(t.id, m.nf?.turnus, turnus, true) && !this.openedHere(t.id, m.plain, turnus, false)) {
      // open only what is WRITTEN: a session without a writer never ends a line nobody wrote
      if (w.logAlarm) {
        m.nfOwed = undefined
        m.nf = { turnus, since }
        this.noteOpened(t.id, turnus, true, view.now)
        w.logAlarm(t.id, 'ueberfaellig', turnus, true)
      } else if (w.logHeld) m.nfOwed = turnus
    }
    m.sev = sev
    m.clockSev = clock.sev
    m.overdueSince = overdue ? since : undefined
  }

  /** Is the line of `turnus` one THIS session opened — what the opening guards ask. A line taken over
   *  from the record is not: it never stops a row the session would write. */
  private openedHere(id: string, line: string | undefined, turnus: string, notfall: boolean): boolean {
    return line === turnus && !this.adopted.has(alarmRowId('open', id, turnus, notfall))
  }

  /** this session opens the line, even when the record brought the same row this tick */
  private noteOpened(id: string, turnus: string, notfall: boolean, now: number): void {
    const row = alarmRowId('open', id, turnus, notfall)
    this.adopted.delete(row)
    this.openedAt.set(row, now)
  }

  /** Write the end of the line of `turnus`, saying how it ended when that was not a fresh report: a
   *  setting (`bySetting`), or a report made before the alarm and delivered late (lateReport) */
  private endLine(t: Trupp, turnus: string, seen: Trupp, notfall: boolean, record: AlarmRecord, w: AlarmLineWriter, bySetting = false): void {
    const id = alarmRowId('open', t.id, turnus, notfall)
    this.ended.add(id)
    const end = bySetting ? 'setting' : lateReport(t, turnus, notfall, record.openedAt.get(id) ?? this.openedAt.get(id))
    if (end) w.logAlarmCleared?.(t.id, turnus, seen, notfall, end)
    else if (notfall) w.logAlarmCleared?.(t.id, turnus, seen, true)
    else w.logAlarmCleared?.(t.id, turnus, seen)
  }

  /** ⚠️ THE ALARM IS ENDED BY ITS CAUSE GOING AWAY (Funkkontakt, Druckmeldung, Rückzug, Austritt), and
   *  the record says so. Nothing is quittiert by hand: an acknowledgement that is not the crew
   *  actually being reached would be a second, weaker kind of proof. While the writer is held the
   *  end stays owed, off the Trupp as it stands once the writer is back. */
  private closePlain(t: Trupp, m: Lines, record: AlarmRecord, w: AlarmLineWriter): void {
    const turnus = m.plain
    if (turnus === undefined) return
    const bySetting = m.heldSetting === turnus || endedBySetting(t, turnus)
    if (!w.logAlarmCleared && w.logHeld) { if (bySetting) m.heldSetting = turnus; return }
    m.heldSetting = m.plain = undefined
    this.endLine(t, turnus, t, false, record, w, bySetting)
  }

  /** End the open Notfall line when `over` — or keep it while the writer is held (see nfEndSeen) */
  private settleNotfall(t: Trupp, m: Lines, over: boolean, record: AlarmRecord, w: AlarmLineWriter): void {
    if (!m.nf || !over) { m.nfEndSeen = undefined; return }
    m.nfEndSeen ??= t
    if (!w.logAlarmCleared && w.logHeld) return
    const { turnus } = m.nf
    const seen = m.nfEndSeen
    m.nf = m.nfEndSeen = undefined
    this.endLine(seen, turnus, seen, true, record, w, endedBySetting(seen, turnus))
  }

  /** End the plain line held for `turnus`, an earlier one than the clock's: a later report reset the
   *  clock, and the line is credited to that one */
  private supersede(t: Trupp, m: Lines, turnus: string, record: AlarmRecord, w: AlarmLineWriter): void {
    this.adopted.delete(alarmRowId('open', t.id, turnus, false))
    m.plain = m.heldSetting = undefined
    this.endLine(t, turnus, endedAfter(t, turnus), false, record, w)
  }

  /** ⚠️ THE OPEN LINES OUTLIVE THE SESSION: after a reload or a remount the record knows them — an
   *  opening row without its end row. Take over the Trupp's. One of the turnus its clock runs from
   *  now is this session's alarm from here on, and ends by the rules above. One of an EARLIER turnus
   *  is over — a later report reset the clock — and ends now, named by what ended it; but while the
   *  Trupp is still in alarm (a Notfall or an Alarmdruck that kept tier 2 through that report) the
   *  plain line stays open, as one this session opened would. One of a LATER turnus than this device
   *  knows waits for the Trupp to catch up. Only a session that writes the end (now, or after its
   *  replay); a Trupp taken off the board is not evaluated, so its line ends with the removal row
   *  and runs on if ↶ brings it back. */
  private recover(t: Trupp, m: Lines, view: AlarmView, record: AlarmRecord, w: AlarmLineWriter): void {
    if (!w.logAlarmCleared && !w.logHeld) return
    const turnus = turnusOf(t)
    const from = (stamp: string) => startOf(t, stamp)
    const lines = record.open.get(t.id) ?? []
    // a plain line of a turnus later than `stamp` in the record is a crossing since: the tier left 2
    // in between, so the plain alarm of `stamp` is over
    const crossedSince = (stamp: string) => lines.some((l) => !l.notfall && from(l.turnus) > from(stamp))
    // a line taken over here whose end another device has written meanwhile is over: let it go.
    // Otherwise it ends by the session's own rules — a Druckmeldung at the Alarmdruck that keeps
    // tier 2 leaves it open, as it leaves a line this session opened.
    for (const notfall of [false, true]) {
      const mine = notfall ? m.nf?.turnus : m.plain
      const id = mine === undefined ? '' : alarmRowId('open', t.id, mine, notfall)
      if (mine === undefined || !this.adopted.has(id) || !record.ids.has(alarmRowId('end', t.id, mine, notfall))) continue
      this.adopted.delete(id)
      this.ended.add(id)
      if (notfall) m.nf = m.nfEndSeen = undefined
      else m.plain = m.heldSetting = undefined
    }
    // …and an earlier plain line held here (see below) is over once a later plain line reaches the
    // record: ended now, before the scan, so it never stands in the later line's way
    if (w.logAlarmCleared && m.plain !== undefined && this.adopted.has(alarmRowId('open', t.id, m.plain, false))
      && from(m.plain) < from(turnus) && crossedSince(m.plain)) this.supersede(t, m, m.plain, record, w)
    for (const line of lines) {
      if (this.ended.has(line.id)) continue
      const mine = line.notfall ? m.nf?.turnus : m.plain
      if (mine === line.turnus) continue
      if (line.turnus === turnus) {
        if (mine !== undefined) continue
        // ⚠️ only on evidence that it is this clock's alarm: the deadline has passed here too, or the
        // crew is out. Before that it waits: a row from a device whose clock ran ahead, or one that
        // heard a SHORTER interval first, would end at once as «Einstellung geändert» while the alarm
        // still runs. A longer interval set while this device was away is not told from those: the
        // line runs on and ends by its next cause.
        if (truppInField(t) && view.now < from(turnus) + view.deadlineMs) continue
        this.adopted.add(line.id)
        if (line.notfall) m.nf = { turnus, since: from(turnus) }
        else m.plain = turnus
      } else if (from(line.turnus) < from(turnus)) {
        // ⚠️ the plain alarm ends only when the tier leaves 2 (a Funkkontakt under a Notfall): held as
        // the session's alarm until then, unless `crossedSince` — during a replay too, so an end owed
        // by it is credited as the session's own (closePlain)
        if (!line.notfall && view.alarm.sev >= 2 && mine === undefined && !crossedSince(line.turnus)) {
          this.adopted.add(line.id)
          m.plain = line.turnus
          continue
        }
        if (w.logAlarmCleared) this.endLine(t, line.turnus, endedAfter(t, line.turnus), line.notfall, record, w)
      }
    }
  }
}
