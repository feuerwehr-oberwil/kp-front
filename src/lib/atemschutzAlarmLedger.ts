import { appConfig } from '../config/appConfig'
import { alarmBarFor, pressureAlarm, stampAhead, truppInField, truppInNotfall, type TruppAlarm } from './atemschutz'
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
// A line is open here (`plain`, `nf`), or OWED: seen while a replay holds the writers. A line that
// ended and runs again, because what ended it was taken back (↶), is a new RUN of its turnus.

/** How long this session must see a crew overdue before it writes a line for a deadline it did not
 *  watch pass (`found`). A device that just started may still hold an old copy of the Trupps and the
 *  Verlauf; the first sync corrects both within it. */
const HOLD_MS = 60_000
/** …counted while the session really looks: the time between two looks counts at most this much, so a
 *  tablet that slept for an hour still waits for its first sync */
const FOUND_STEP_MS = 5_000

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
  logAlarm?: (id: string, status: Trupp['status'], turnus: string, notfall?: boolean, run?: number) => void
  /** …and the line that says the alarm is over. Same turnus, same idempotency.
   *  `seen` is the Trupp exactly as THIS evaluation saw it — restart markers included.
   *  `end`: 'setting' – a setting ended it, not the crew (endedBySetting); a reading – the report
   *  made before the alarm was raised that ended it, delivered late (lateReport).
   *  `run` (both writers): given from the second run of the turnus on (atemschutzAlarmRows). */
  logAlarmCleared?: (id: string, turnus: string, seen?: Trupp, notfall?: boolean, end?: 'setting' | TruppReading, run?: number) => void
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

/** A line of the record, by what its row ids are built from. */
interface Line { turnus: string; run: number }

/** What this session remembers of one Trupp. */
interface Lines {
  /** evaluated before: only then is a change a crossing we watched, not a state we found */
  met?: true
  /** …and it was out: overdue on the same contact again, its Austritt was taken back */
  out?: boolean
  /** when it was last evaluated (ms) */
  at?: number
  /** the clock start (ms) at the last evaluation — a later value than now is a report taken back */
  since?: number
  /** how long this session has looked at it overdue from one clock start, in ms (`found`) */
  foundMs?: number
  /** how long this session has looked at an open line it must not end yet, in ms, by row id (`early`) */
  heldMs?: Map<string, number>
  /** the clock start (ms) it was last seen overdue from. A LATER one, overdue as well, is a crossing
   *  too: a device without network gets the Funkkontakt and the deadline after it in one sync, so
   *  the tier never leaves 2 in between. An earlier one is a ↶, not a crossing. */
  overdueSince?: number
  /** the plain line this session holds open */
  plain?: Line
  plainOwed?: string
  /** the turnus of an alarm a setting ended while the writer was held — the deferred end still names
   *  the setting, whatever report came after it */
  heldSetting?: string
  /** the Notfall line this session holds open */
  nf?: Line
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
    const looked = Math.min(Math.max(view.now - (m.at ?? view.now), 0), FOUND_STEP_MS)
    m.at = view.now
    this.recover(t, m, view, looked, record, w)
    // a Trupp in a Notfall is never «out» for the alarm, whatever its status says (F1)
    if (truppOut(t) && !truppInNotfall(t)) {
      // …the Austritt included: a crew standing outside is the strongest answer an alarm can get
      this.closePlain(t, m, record, w)
      this.settleNotfall(t, m, true, record, w)
      m.plainOwed = m.nfOwed = m.overdueSince = undefined
      m.met = m.out = true
      return
    }
    const turnus = turnusOf(t)
    const since = startOf(t, t.lastContactTime)
    const { clock } = view
    const overdue = clock.sev >= 2 && clock.reason === 'contact'
    // ⚠️ A crossing this session SAW: overdue by the contact now, and not at the last evaluation. An
    // Alarmdruck hides «Überfällig», so one that is taken back uncovers a deadline that passed under it.
    // Not a ↶ that goes back behind the contact of a line still open here: that alarm runs on. A line
    // of a contact in the future (contactStamp) stands behind every real one.
    const after = (line: Line) => startOf(t, line.turnus) < since || stampAhead(line.turnus, view.now)
    const undone = [m.plain, m.nf].some((line) => line && line.turnus !== turnus && !after(line))
    const crossed = overdue && !!m.met && (m.overdueSince === undefined || since > m.overdueSince)
    // …under a Notfall it is the Notfall's only if the Notfall stood AT the deadline: a deadline
    // passed before it is the plain line's
    const inNotfall = view.alarm.reason === 'notfall'
    const underNotfall = inNotfall && Date.parse(t.notfallAt ?? '') <= since + view.deadlineMs
    // ⚠️ …or a deadline nobody watched pass (the only tablet was off, or could not write): overdue for
    // a while in this session, and neither the record nor this session has a line of that turnus. A
    // line that ENDED counts: a device that hears the end before the report that made it is still
    // overdue on its old copy, and must not call that alarm running again.
    m.foundMs = !overdue ? undefined : m.overdueSince === since ? (m.foundMs ?? 0) + looked : 0
    const found = !undone && (m.foundMs ?? 0) >= HOLD_MS && !this.known(t.id, m, turnus, record)
    // what ended this turnus was taken back: this session ended the line, or knew a later report or
    // the Austritt
    const back = !!m.out || since < (m.since ?? -Infinity)
    // …held for this clock, or for this device's own reopen time (lib/useReopenBoundary) that the
    // server's reopen row has replaced since: still overdue, so the line goes to the clock that stands
    const owes = (held?: string) => overdue && held !== undefined && (held === turnus || t.contactRestartedAt === turnus)
    // Only the contact's: the pressure crossing is logged by recordPressure (logPressureAlarm), the
    // Notfall by triggerNotfall. An owed one also under a Notfall raised since: its deadline passed
    // before it. Open only what is WRITTEN: a session without a writer never ends a line nobody wrote.
    // One that runs again goes on as the plain line it was, also under a Notfall.
    const again = crossed && !underNotfall && this.nextRun(t.id, turnus, false, back, record) > 1
    if (((crossed && !inNotfall) || again || (found && !underNotfall) || owes(m.plainOwed)) && !this.openedHere(t.id, m.plain, turnus, false)) {
      if (w.logAlarm) {
        m.plainOwed = undefined
        if (w.logAlarmCleared && m.plain && m.plain.turnus !== turnus) this.supersede(t, m, m.plain, record, w)
        m.plain = { turnus, run: this.nextRun(t.id, turnus, false, back, record) }
        this.open(t, m.plain, false, view.now, w)
      } else if (w.logHeld) m.plainOwed = turnus
    }
    // AFTER the crossing, so a tier that goes 2 → 2 in one pass cannot open and close in the same
    // evaluation
    if (sev < 2) {
      if (!this.unreached(t, m.plain, false, record)) this.closePlain(t, m, record, w)
      m.plainOwed = undefined
    }
    // a setting end held by a replay is void once the contact deadline is overdue again
    if (overdue) m.heldSetting = undefined
    // the Notfall line ends when the clock leaves tier 2, or the clock now counts from a LATER
    // contact (an end held through a replay while that turnus ran overdue again, or a Druckmeldung
    // at the Alarmdruck that keeps tier 2); an earlier one is a ↶, not an end
    this.settleNotfall(t, m, (clock.sev < 2 && !this.unreached(t, m.nf, true, record)) || (m.nf !== undefined && m.nf.turnus !== turnus && after(m.nf)), record, w)
    if (clock.sev < 2) m.nfOwed = undefined
    if (((underNotfall && (crossed || found)) || owes(m.nfOwed))
      && !this.openedHere(t.id, m.nf, turnus, true) && !this.openedHere(t.id, m.plain, turnus, false)) {
      if (w.logAlarm) {
        m.nfOwed = undefined
        m.nf = { turnus, run: this.nextRun(t.id, turnus, true, back, record) }
        this.open(t, m.nf, true, view.now, w)
      } else if (w.logHeld) m.nfOwed = turnus
    }
    m.met = true
    m.out = false
    m.since = since
    m.overdueSince = overdue ? since : undefined
  }

  /** Is the line of `turnus` one THIS session opened — what the opening guards ask. A line taken over
   *  from the record is not: it never stops a row the session would write. */
  private openedHere(id: string, line: Line | undefined, turnus: string, notfall: boolean): boolean {
    return line?.turnus === turnus && !this.adopted.has(alarmRowId('open', id, turnus, notfall, line.run))
  }

  /** when the line was opened (ms): the record's word, else this session's own */
  private openedOn(id: string, { turnus, run }: Line, notfall: boolean, record: AlarmRecord): number | undefined {
    const row = alarmRowId('open', id, turnus, notfall, run)
    return record.openedAt.get(row) ?? this.openedAt.get(row)
  }

  /** A line opened BEFORE its own contact stamp: the crew had none to count from (contactStamp). The
   *  station's time reaching that stamp stops the alarm, but nobody reached the crew: the line stays
   *  open until a report or the Austritt. */
  private unreached(t: Trupp, line: Line | undefined, notfall: boolean, record: AlarmRecord): boolean {
    return !!line && truppInField(t) && line.turnus === turnusOf(t)
      && (this.openedOn(t.id, line, notfall, record) ?? Infinity) < startOf(t, line.turnus)
  }

  /** ⚠️ Must this session wait before it ends a line it finds in the record? The report that would end
   *  it was made BEFORE the line was opened. Either it was delivered late, or it was taken back (↶) on
   *  the device that wrote the line: a Verlauf row travels faster than the board, so this board still
   *  shows the report. A minute of looking tells the two apart. */
  private early(t: Trupp, m: Lines, line: Line & { id: string; notfall: boolean }, looked: number, record: AlarmRecord): boolean {
    const opened = this.openedOn(t.id, line, line.notfall, record)
    // out: the Austritt ends it, also one under a Notfall, which endReport passes over
    const before = truppInField(t) || truppInNotfall(t) ? lateReport(t, line.turnus, line.notfall, opened) : Date.parse(t.exitTime ?? '') < (opened ?? -Infinity)
    if (!before) return false
    m.heldMs ??= new Map()
    const held = m.heldMs.get(line.id)
    const ms = held === undefined ? 0 : held + looked
    m.heldMs.set(line.id, ms)
    return ms < HOLD_MS
  }

  /** Has the deadline of `turnus` a line, open or ended — in the record, or on its way there */
  private known(id: string, m: Lines, turnus: string, record: AlarmRecord): boolean {
    if (m.plain?.turnus === turnus || m.nf?.turnus === turnus) return true
    return [false, true].some((notfall) => {
      const row = alarmRowId('open', id, turnus, notfall)
      return record.ids.has(row) || this.openedAt.has(row)
    })
  }

  /** Which run of its turnus a line opened now is: the first that has not ended. An end this session
   *  did not write counts only when the report behind it was taken back here (`back`). */
  private nextRun(id: string, turnus: string, notfall: boolean, back: boolean, record: AlarmRecord): number {
    let run = 1
    while (this.ended.has(alarmRowId('open', id, turnus, notfall, run))
      || (back && record.ids.has(alarmRowId('end', id, turnus, notfall, run)))) run++
    return run
  }

  /** Write the opening row: this session's own, even when the record brought the same row this tick */
  private open(t: Trupp, { turnus, run }: Line, notfall: boolean, now: number, w: AlarmLineWriter): void {
    const row = alarmRowId('open', t.id, turnus, notfall, run)
    this.adopted.delete(row)
    this.openedAt.set(row, now)
    if (run > 1) w.logAlarm?.(t.id, 'ueberfaellig', turnus, notfall, run)
    else if (notfall) w.logAlarm?.(t.id, 'ueberfaellig', turnus, true)
    else w.logAlarm?.(t.id, 'ueberfaellig', turnus)
  }

  /** Write the end of the line of `turnus`, saying how it ended when that was not a fresh report: a
   *  setting (`bySetting`), or a report made before the alarm and delivered late (lateReport) */
  private endLine(t: Trupp, { turnus, run }: Line, seen: Trupp, notfall: boolean, record: AlarmRecord, w: AlarmLineWriter, bySetting = false): void {
    const id = alarmRowId('open', t.id, turnus, notfall, run)
    this.ended.add(id)
    const end = bySetting ? 'setting' : lateReport(t, turnus, notfall, this.openedOn(t.id, { turnus, run }, notfall, record))
    if (run > 1) w.logAlarmCleared?.(t.id, turnus, seen, notfall, end, run)
    else if (end) w.logAlarmCleared?.(t.id, turnus, seen, notfall, end)
    else if (notfall) w.logAlarmCleared?.(t.id, turnus, seen, true)
    else w.logAlarmCleared?.(t.id, turnus, seen)
  }

  /** ⚠️ THE ALARM IS ENDED BY ITS CAUSE GOING AWAY (Funkkontakt, Druckmeldung, Rückzug, Austritt), and
   *  the record says so. Nothing is quittiert by hand: an acknowledgement that is not the crew
   *  actually being reached would be a second, weaker kind of proof. While the writer is held the
   *  end stays owed, off the Trupp as it stands once the writer is back. A session that lost its
   *  writer for good lets the line go: the record still holds it open for one that writes. */
  private closePlain(t: Trupp, m: Lines, record: AlarmRecord, w: AlarmLineWriter): void {
    const line = m.plain
    if (!line) return
    const bySetting = m.heldSetting === line.turnus || endedBySetting(t, line.turnus)
    if (!w.logAlarmCleared && w.logHeld) { if (bySetting) m.heldSetting = line.turnus; return }
    m.heldSetting = m.plain = undefined
    if (w.logAlarmCleared) this.endLine(t, line, t, false, record, w, bySetting)
  }

  /** End the open Notfall line when `over` — or keep it while the writer is held (see nfEndSeen) */
  private settleNotfall(t: Trupp, m: Lines, over: boolean, record: AlarmRecord, w: AlarmLineWriter): void {
    if (!m.nf || !over) { m.nfEndSeen = undefined; return }
    m.nfEndSeen ??= t
    if (!w.logAlarmCleared && w.logHeld) return
    const line = m.nf
    const seen = m.nfEndSeen
    m.nf = m.nfEndSeen = undefined
    if (w.logAlarmCleared) this.endLine(seen, line, seen, true, record, w, endedBySetting(seen, line.turnus))
  }

  /** End the plain line held here, of an earlier turnus than the clock's: a later report reset the
   *  clock, and the line is credited to that one */
  private supersede(t: Trupp, m: Lines, line: Line, record: AlarmRecord, w: AlarmLineWriter): void {
    this.adopted.delete(alarmRowId('open', t.id, line.turnus, false, line.run))
    m.plain = m.heldSetting = undefined
    this.endLine(t, line, endedAfter(t, line.turnus), false, record, w)
  }

  /** ⚠️ THE OPEN LINES OUTLIVE THE SESSION: after a reload or a remount the record knows them — an
   *  opening row without its end row. Take over the Trupp's. One of the turnus its clock runs from
   *  now is this session's alarm from here on, and ends by the rules above. One of an EARLIER turnus
   *  is over — a later report reset the clock — and ends now, named by what ended it; but while the
   *  Trupp is still in alarm (a Notfall or an Alarmdruck that kept tier 2 through that report) the
   *  plain line stays open, as one this session opened would. One of a LATER turnus than this device
   *  knows waits for the Trupp to catch up; one in the future (contactStamp) is over as well. Only a
   *  session that writes the end (now, or after its replay); a Trupp taken off the board is not evaluated, so its line ends with the removal row
   *  and runs on if ↶ brings it back. */
  private recover(t: Trupp, m: Lines, view: AlarmView, looked: number, record: AlarmRecord, w: AlarmLineWriter): void {
    if (!w.logAlarmCleared && !w.logHeld) return
    const turnus = turnusOf(t)
    const from = (stamp: string) => startOf(t, stamp)
    const lines = record.open.get(t.id) ?? []
    // the Austritt ends every line from before it, also one of a contact taken back since
    const outAt = truppOut(t) && !truppInNotfall(t) ? Date.parse(t.exitTime ?? '') : NaN
    // a plain line of a turnus later than `stamp` in the record is a crossing since: the tier left 2
    // in between, so the plain alarm of `stamp` is over
    const crossedSince = (stamp: string) => lines.some((l) => !l.notfall && from(l.turnus) > from(stamp))
    // a line taken over here whose end another device has written meanwhile is over: let it go.
    // Otherwise it ends by the session's own rules — a Druckmeldung at the Alarmdruck that keeps
    // tier 2 leaves it open, as it leaves a line this session opened.
    for (const notfall of [false, true]) {
      const mine = notfall ? m.nf : m.plain
      const id = mine ? alarmRowId('open', t.id, mine.turnus, notfall, mine.run) : ''
      if (!mine || !this.adopted.has(id) || !record.ids.has(alarmRowId('end', t.id, mine.turnus, notfall, mine.run))) continue
      this.adopted.delete(id)
      this.ended.add(id)
      if (notfall) m.nf = m.nfEndSeen = undefined
      else m.plain = m.heldSetting = undefined
    }
    // …and an earlier plain line held here (see below) is over once a later plain line reaches the
    // record: ended now, before the scan, so it never stands in the later line's way
    if (w.logAlarmCleared && m.plain && this.adopted.has(alarmRowId('open', t.id, m.plain.turnus, false, m.plain.run))
      && from(m.plain.turnus) < from(turnus) && crossedSince(m.plain.turnus)) this.supersede(t, m, m.plain, record, w)
    for (const line of lines) {
      if (this.ended.has(line.id)) continue
      const mine = line.notfall ? m.nf : m.plain
      if (mine?.turnus === line.turnus && mine.run === line.run) continue
      if (line.turnus === turnus) {
        if (mine) continue
        // ⚠️ only on evidence that it is this clock's alarm: the deadline has passed here too, or the
        // crew is out. Before that it waits: a row from a device whose clock ran ahead, or one that
        // heard a SHORTER interval first, would end at once as «Einstellung geändert» while the alarm
        // still runs. A longer interval set while this device was away is not told from those: the
        // line runs on and ends by its next cause.
        if (truppInField(t) ? view.now < from(turnus) + view.deadlineMs : this.early(t, m, line, looked, record)) continue
        this.adopted.add(line.id)
        if (line.notfall) m.nf = { turnus, run: line.run }
        else m.plain = { turnus, run: line.run }
      } else if (from(line.turnus) < from(turnus) || stampAhead(line.turnus, view.now) || from(line.turnus) <= outAt) {
        if (this.early(t, m, line, looked, record)) continue
        // ⚠️ the plain alarm ends only when the tier leaves 2 (a Funkkontakt under a Notfall): held as
        // the session's alarm until then, unless `crossedSince` — during a replay too, so an end owed
        // by it is credited as the session's own (closePlain)
        if (!line.notfall && view.alarm.sev >= 2 && !mine && !crossedSince(line.turnus)) {
          this.adopted.add(line.id)
          m.plain = { turnus: line.turnus, run: line.run }
          continue
        }
        if (w.logAlarmCleared) this.endLine(t, line, endedAfter(t, line.turnus), line.notfall, record, w)
      }
    }
  }
}
