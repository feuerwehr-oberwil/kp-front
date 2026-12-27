import { useEffect, useMemo, useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { alarmBarFor, anyTruppInField, type AlarmReason, type AtemschutzAlarmState, deriveTruppLive, peakAtemschutzAlarm, pressureAlarm, truppAlarm, truppInField, truppInNotfall } from './atemschutz'
import { Alarm, chime, notify } from './alarm'
import { fillTemplate, formatTime } from './format'
import { atemschutzDoctrine, isDemoMode } from './deploymentConfig'
import { serverNow } from './serverClock'
import { alarmRowId, openAlarmLines } from './atemschutzAlarmRows'
import { truppOut } from './truppPhase'
import type { TimelineEvent, Trupp, TruppReading } from '../types'

const SILENT: AtemschutzAlarmState = { peak: 0, urgent: null, severities: {} }

/** Content equality for the per-Trupp tier map (only non-zero tiers are in it, so it is tiny). */
function sameSeverities(a: Record<string, number>, b: Record<string, number>): boolean {
  const ka = Object.keys(a)
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k])
}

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

const cfg = appConfig.atemschutz
// while a Trupp stays überfällig, re-post the OS notification on this cadence so a
// backgrounded / look-away operator keeps getting pinged (the in-page tone alone is
// inaudible once the OS has suspended Web Audio).
const ALARM_RENOTIFY_MS = 30_000

/**
 * Atemschutz contact-clock monitoring, lifted OUT of the AtemschutzView so it runs for the
 * WHOLE session — not just while that surface is on screen. (Previously the alarm/notification
 * only fired once you opened the Atemschutzüberwachung page, because the driving effect lived in
 * the unmounted view.) Mirrors the always-on Wiedervorlagen reminders: mounted once in App.
 *
 * Drives the escalating tone (Alarm), records the überfällig crossing once, and posts an OS
 * notification (the reliable attention channel when the in-page tone is suspended) on the
 * crossing and on a cadence while still overdue. `active` is false in a closed Einsatz; a replay of
 * a RUNNING one keeps it on, and the caller hands in the live Trupps, not the replayed ones.
 *
 * `muted` covers BOTH channels — tone and notification. The bell is one button and it says it
 * silences the alarm, so it has to silence all of it (see useAtemschutzMute). The VISUAL state
 * is never muted: the board, the count badge and the NavRail dot stay as loud as they were.
 */
export function useAtemschutzAlarm({
  trupps, muted, active, logAlarm, logAlarmCleared, logHeld = false, journal,
  intervalMin = cfg.contactIntervalMin, graceSec = cfg.contactGraceSec,
}: {
  trupps: Trupp[]
  muted: boolean
  active: boolean
  /** ⚠️ `turnus` is the contact stamp the alarm belongs to, and it is what makes the row
   *  idempotent ACROSS DEVICES (useTruppActions · logTruppAlarm). Every tablet watching the
   *  same Einsatz crosses into überfällig within a second or two of every other one, and each
   *  of them used to append its own «Überfällig» line — which is why the 03.09. Einsatz has
   *  the same alarm twice, four seconds apart, for a Trupp nothing had changed about. */
  /** Absent on a session that does not write the Trupps (IncidentWorkspace · alarmLog): it rings
   *  and notifies all the same, and records nothing.
   *  `notfall` marks the line of a deadline that passed UNDER a Notfall — an alarm of its own, under
   *  row ids of its own (useTruppActions · logTruppAlarm), so it never meets the lines above. */
  logAlarm?: (id: string, status: Trupp['status'], turnus: string, notfall?: boolean) => void
  /** …and the line that says the alarm is over. Same turnus, same idempotency. */
  /** `seen` is the Trupp exactly as THIS evaluation saw it — restart markers included (F1, 26.09.).
   *  `end`: 'setting' – a setting ended it, not the crew (endedBySetting); a reading – the report
   *  made before the alarm was raised that ended it, delivered late (lateReport). */
  logAlarmCleared?: (id: string, turnus: string, seen?: Trupp, notfall?: boolean, end?: 'setting' | TruppReading) => void
  /** the two writers are absent only FOR NOW — a replay of a running Einsatz on a device that
   *  writes the Trupps: the lines it would write are owed and written once they are back */
  logHeld?: boolean
  /** the Verlauf as this device holds it — the alarm lines it holds OPEN are what the engine
   *  recovers after a reload or a remount (see `recoverLines`). Absent: session memory alone. */
  journal?: readonly TimelineEvent[]
  /** per-incident Funkkontakt-Intervall (min) + Nachfrist (sec); default = appConfig doctrine */
  intervalMin?: number
  graceSec?: number
}): AtemschutzAlarmState {
  // read per-render (not module-load) so the resolved locale is applied — see config/copy
  const az = appConfig.copy.atemschutz
  // the station's Alarmdruck — read here so the tone, the chip and the card all use one number
  const alarmBar = atemschutzDoctrine().alarmBar
  // …and the lower line a Trupp in Rückzug is held to (lib/atemschutz · alarmBarFor)
  const alarmBarRueckzug = atemschutzDoctrine().alarmBarRueckzug
  // ⚠️ the DEPLOYMENT's clock, not the device's (lib/serverClock) — the tone, the TopBar chip and
  // the board must agree across devices, and until 02.09. each one counted in its own device's
  // time. Offline `serverNow()` is `Date.now()`, so nothing changes where nothing is known.
  const [now, setNow] = useState(() => serverNow())
  const alarm = useRef<Alarm | null>(null)
  /** last tier seen per Trupp. Its KEYS matter as much as its values: a Trupp that is not in it
   *  yet has never been evaluated by this session, so whatever tier it is on is a state we found,
   *  not a crossing we watched (see `justCrossed`). */
  const prevSeverity = useRef<Map<string, number>>(new Map())
  /** Last reason/signature behind a Trupp's tier. Severity alone is insufficient: an overdue
   *  contact can stay tier 2 while a confirmed pressure reading crosses the Alarmdruck. That
   *  reason change must update the TopBar and re-post the OS notification immediately. */
  const prevReason = useRef<Map<string, AlarmReason | null>>(new Map())
  const prevPressureAlert = useRef<Map<string, string>>(new Map())
  const lastNotify = useRef<Map<string, number>>(new Map())
  /** the contact stamp a Trupp's «Überfällig» line was written FOR. One line per TURNUS: the
   *  next one is owed only once a new Funkkontakt has reset the clock, so a tier that dips and
   *  recovers within the same turnus (a merge from another device, a re-evaluation after the
   *  tab woke up) cannot write the same alarm twice. `prevSeverity` alone could not promise
   *  that — it is session memory about a crossing, this is a fact about the record. */
  const alarmedFor = useRef<Map<string, string>>(new Map())
  /** a crossing this session saw while its writers were held (`logHeld`, a replay), by the
   *  turnus it belongs to. Its line is OWED: written once the writer is back, while the alarm still
   *  runs in that turnus — the same line, at the same moment, as when a paused engine used to see
   *  the crossing only after the replay. */
  const owedFor = useRef<Map<string, string>>(new Map())
  /* ⚠️ THE CONTACT DEADLINE UNDER A NOTFALL (full sweep 05.12.2026). `truppAlarm` answers `notfall`
   * before any clock, so the tier above never crosses while a Notfall stands, and no device wrote
   * «Überfällig» for a deadline that passed under one. That line is a second, SEPARATE alarm: its
   * own maps here and its own row ids (`…-nf`), so nothing in the lines above changes — the first
   * try shared both and lost or moved main's lines on undo, replay and Austritt. Only reads
   * `alarmedFor` (same deadline already open → no second line). Same rules as main otherwise:
   * a crossing this session watched, owed while the writer is held, recovered from the record
   * after a reload (`recoverLines`). */
  /** the contact clock's tier with the Notfall left out — main's own `sev` outside a Notfall */
  const prevClock = useRef<Map<string, number>>(new Map())
  /** the clock start (ms) of a Trupp last seen overdue. A LATER one, overdue as well, is a crossing
   *  too: a device without network gets the Funkkontakt and the deadline after it in one sync, so
   *  the tier never leaves 2 in between. An earlier one is a ↶, not a crossing. */
  const overdueSince = useRef<Map<string, number>>(new Map())
  /** the Notfall line this session WROTE: its turnus (the row id) and its clock start in ms
   *  (`lastContactTime || entryTime`, what the clock counts from — a legacy `''` contact included) */
  const nfOpen = useRef<Map<string, { turnus: string; since: number }>>(new Map())
  /** a Notfall-line crossing seen while the writer was held, by turnus */
  const nfOwed = useRef<Map<string, string>>(new Map())
  /** the Trupp at the first evaluation that found the open Notfall line ended while the writer was
   *  held — the deferred end is credited to THAT cause, not to a reading that came after it */
  const nfEndSeen = useRef<Map<string, Trupp>>(new Map())
  /* ⚠️ THE OPEN LINES OUTLIVE THE SESSION (full sweep 05.12.2026). `alarmedFor` and `nfOpen` are
   * session memory: after a reload or a remount the engine had forgotten the lines it opened, and
   * their end was never written. The record knows them — an opening row without its end row
   * (atemschutzAlarmRows · openAlarmLines) — so every evaluation of a Trupp takes over its open
   * lines (`recoverLines`). Ids are derived: every device that ends one writes the same row. */
  const record = useMemo(() => ({
    open: openAlarmLines(journal ?? []),
    ids: new Set(journal?.map((r) => r.id)),
    // when each opening row was written — a report made before it ended its alarm late (lateReport)
    openedAt: new Map((journal ?? []).flatMap((r) => {
      const at = Date.parse(r.at ?? '')
      return r.id.startsWith('azal-') && Number.isFinite(at) ? [[r.id, at] as const] : []
    })),
  }), [journal])
  /** the lines (by opening row id) this session ended — never taken over again while their end row
   *  is still on its way into `journal` */
  const endedLines = useRef<Set<string>>(new Set())
  /** when THIS session wrote an opening row (by its id) — its own row may not be in `journal` yet
   *  when the line ends; the record's copy wins once it is (lateReport) */
  const openedAtHere = useRef<Map<string, number>>(new Map())
  /** the lines (by opening row id) this session took over from the record — let go without a row
   *  once another device's end row for them arrives. A line the session then writes itself is its
   *  own again (`openedHere`). */
  const adopted = useRef<Set<string>>(new Set())
  /** the turnus of an alarm a setting ended while the writer was held — the deferred end still names
   *  the setting, whatever report came after it */
  const heldSetting = useRef<Map<string, string>>(new Map())

  // per-second tick — only while monitoring is active AND at least one Trupp is actually in the
  // field. With no Trupp inside there is no contact clock to advance, so we skip the tick entirely
  // rather than re-rendering the whole workspace once a second for nothing (the common idle case:
  // no SCBA deployed yet, or all Trupps already raus). A Trupp entering/leaving flips `monitoring`
  // and re-arms/clears the interval; the visibility handler below still forces a fresh eval on focus.
  // …and while a Notfall runs (F1): its clock ticks on the chip and the strip whether or not the
  // crew still counts as «in the field» (types · Trupp.notfallAt)
  const monitoring = active && (anyTruppInField(trupps) || trupps.some(truppInNotfall))
  useEffect(() => {
    if (!monitoring) return
    const t = setInterval(() => setNow(serverNow()), 1000)
    return () => clearInterval(t)
  }, [monitoring])

  // Background timers are throttled/frozen (screen off, app backgrounded), so a Trupp can cross
  // into überfällig while the tick is asleep. Force an immediate re-evaluation the moment the
  // page becomes visible/focused again so the alarm + notification fire at once.
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible') setNow(serverNow()) }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('focus', onVis)
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('focus', onVis) }
  }, [])

  // On the public demo the incident is frozen in a worked state, so its field Trupps drift
  // overdue as real time passes since the last reset — which would otherwise blare the tone and
  // re-post OS notifications at visitors forever. Keep the visual überfällig state, but silence
  // the audible alarm + notifications. Real stations (demoMode off) are unaffected.
  const demo = isDemoMode()
  useEffect(() => {
    if (!active) { alarm.current?.stop(); return }
    let peak = 0
    /* ⚠️ THE ALARM IS ENDED BY ITS CAUSE GOING AWAY, and the record has to say so (04.09.).
     * Until now only the crossing was written, so the 03.09. Rapport showed seven «Überfällig»
     * lines and not one ending — a reader could not tell a crew that had been reached from one
     * that walked out from one nobody ever answered for. Every alarm this session opened is
     * closed here the moment the Trupp stops being tier 2 (Funkkontakt, Druckmeldung, Rückzug)
     * or leaves the Gefahrenbereich, which is the same event the Verlauf already records one
     * line further up — this row names it AS the end of the alarm. Nothing is quittiert by
     * hand: an acknowledgement that is not the crew actually being reached would be a second,
     * weaker kind of proof on a document whose whole purpose is the first kind. */
    /** Write the end of `t`'s line of `turnus`, saying how it ended when that was not a fresh
     *  report: a setting (`bySetting`), or a report made before the alarm and delivered late
     *  (lateReport) */
    const endLine = (t: Trupp, turnus: string, seen: Trupp, notfall: boolean, bySetting = false) => {
      const id = alarmRowId('open', t.id, turnus, notfall)
      const end = bySetting ? 'setting'
        : lateReport(t, turnus, notfall, record.openedAt.get(id) ?? openedAtHere.current.get(id))
      if (end) logAlarmCleared?.(t.id, turnus, seen, notfall, end)
      else if (notfall) logAlarmCleared?.(t.id, turnus, seen, true)
      else logAlarmCleared?.(t.id, turnus, seen)
    }
    const closeAlarm = (t: Trupp) => {
      const turnus = alarmedFor.current.get(t.id)
      // …and while the writer is held (a replay) the end stays owed: the alarm is closed on the
      // first evaluation once the writer is back, off the Trupp as it stands then
      if (turnus === undefined) return
      const bySetting = heldSetting.current.get(t.id) === turnus || endedBySetting(t, turnus)
      if (!demo && !logAlarmCleared && logHeld) { if (bySetting) heldSetting.current.set(t.id, turnus); return }
      heldSetting.current.delete(t.id)
      alarmedFor.current.delete(t.id)
      endedLines.current.add(alarmRowId('open', t.id, turnus, false))
      if (demo) return
      endLine(t, turnus, t, false, bySetting)
    }
    /** End the open Notfall line when `ended` — or keep it while the writer is held (see nfEndSeen) */
    const settleNotfallLine = (t: Trupp, ended: boolean) => {
      const turnus = nfOpen.current.get(t.id)?.turnus
      if (turnus === undefined || !ended) { nfEndSeen.current.delete(t.id); return }
      if (!nfEndSeen.current.has(t.id)) nfEndSeen.current.set(t.id, t)
      if (!demo && !logAlarmCleared && logHeld) return
      const seen = nfEndSeen.current.get(t.id) ?? t
      nfOpen.current.delete(t.id)
      nfEndSeen.current.delete(t.id)
      endedLines.current.add(alarmRowId('open', t.id, turnus, true))
      if (demo) return
      endLine(seen, turnus, seen, true, endedBySetting(seen, turnus))
    }
    /** End the plain line held for `turnus`, an earlier one than the clock's: a later report reset
     *  the clock, and the line is credited to that one */
    const supersede = (t: Trupp, turnus: string) => {
      const id = alarmRowId('open', t.id, turnus, false)
      adopted.current.delete(id)
      alarmedFor.current.delete(t.id)
      heldSetting.current.delete(t.id)
      endedLines.current.add(id)
      endLine(t, turnus, endedAfter(t, turnus), false)
    }
    /** Take over the Trupp's lines the record holds open (`record`). One of the turnus its
     *  clock runs from now is this session's alarm from here on, and ends by the rules below (a
     *  Funkkontakt, a Druckmeldung, the Austritt, a setting). One of an EARLIER turnus is over — a
     *  later report reset the clock — and ends now, named by what ended it; but while the Trupp is
     *  still in alarm (`sev`, a Notfall or an Alarmdruck that kept tier 2 through that report) main
     *  keeps its own plain line open, so the session holds it as its alarm and ends it by the same
     *  rules. One of a LATER turnus than this device knows waits for the Trupp to catch up. Only a
     *  session that writes the end (now, or after its replay); a Trupp taken off the board is not
     *  evaluated, so its line ends with the removal row and runs on if ↶ brings it back. */
    const recoverLines = (t: Trupp, sev: number) => {
      if (demo || (!logAlarmCleared && !logHeld)) return
      const turnus = t.lastContactTime ?? t.entryTime ?? ''
      // what the clock counts from (a legacy `''` contact stamp: the entry)
      const from = (stamp: string) => Date.parse(stamp || t.entryTime || '')
      // a plain line of a turnus later than `stamp` in the record is a crossing since: the tier left
      // 2 in between, so main's plain alarm of `stamp` is over
      const crossedSince = (stamp: string) => (record.open.get(t.id) ?? []).some((l) => !l.notfall && from(l.turnus) > from(stamp))
      // a line taken over here whose end another device has written meanwhile is over: let it go.
      // Otherwise it ends by the session's own rules — a Druckmeldung at the Alarmdruck that keeps
      // tier 2 leaves it open, as it leaves a line this session opened.
      for (const notfall of [false, true]) {
        const mine = notfall ? nfOpen.current.get(t.id)?.turnus : alarmedFor.current.get(t.id)
        const id = mine === undefined ? '' : alarmRowId('open', t.id, mine, notfall)
        if (mine === undefined || !adopted.current.has(id) || !record.ids.has(alarmRowId('end', t.id, mine, notfall))) continue
        adopted.current.delete(id)
        endedLines.current.add(id)
        if (notfall) { nfOpen.current.delete(t.id); nfEndSeen.current.delete(t.id) } else { alarmedFor.current.delete(t.id); heldSetting.current.delete(t.id) }
      }
      // …and an earlier plain line held here (see below) is over once a later plain line reaches the
      // record: ended now, before the scan, so it never stands in the later line's way
      const held = alarmedFor.current.get(t.id)
      if (logAlarmCleared && held !== undefined && adopted.current.has(alarmRowId('open', t.id, held, false))
        && from(held) < from(turnus) && crossedSince(held)) supersede(t, held)
      for (const line of record.open.get(t.id) ?? []) {
        if (endedLines.current.has(line.id)) continue
        const mine = line.notfall ? nfOpen.current.get(t.id)?.turnus : alarmedFor.current.get(t.id)
        if (mine === line.turnus) continue
        if (line.turnus === turnus) {
          if (mine !== undefined) continue
          // ⚠️ only on evidence that it is this clock's alarm: the deadline has passed here too, or the
          // crew is out. Before that it waits: a row from a device whose clock ran ahead (Sol r1 S1),
          // or one that heard a SHORTER interval first, would end at once as «Einstellung geändert»
          // while the alarm still runs (wiring Sol r1 S1). A longer interval set while this device
          // was away is not told from those: the line runs on and ends by its next cause.
          const deadline = from(turnus) + (intervalMin * 60 + graceSec) * 1000
          if (truppInField(t) && now < deadline) continue
          adopted.current.add(line.id)
          if (line.notfall) nfOpen.current.set(t.id, { turnus, since: from(turnus) })
          else alarmedFor.current.set(t.id, turnus)
        } else if (from(line.turnus) < from(turnus)) {
          // ⚠️ main's plain alarm ends only when the tier leaves 2 (wiring Sol r2 S1: a Funkkontakt
          // under a Notfall): held as the session's alarm until then, unless `crossedSince` — during
          // a replay too, so an end owed by it is credited as main's own (closeAlarm)
          if (!line.notfall && sev >= 2 && mine === undefined && !crossedSince(line.turnus)) {
            adopted.current.add(line.id)
            alarmedFor.current.set(t.id, line.turnus)
            continue
          }
          if (!logAlarmCleared) continue
          endedLines.current.add(line.id)
          endLine(t, line.turnus, endedAfter(t, line.turnus), line.notfall)
        }
      }
    }
    /** An alarm line THIS session opened for `turnus` — what the opening guards ask. A line taken
     *  over from the record is not one: it never stops a row the session would write (Sol r2 S2). */
    const openedHere = (id: string, turnus: string, notfall: boolean) =>
      (notfall ? nfOpen.current.get(id)?.turnus : alarmedFor.current.get(id)) === turnus
        && !adopted.current.has(alarmRowId('open', id, turnus, notfall))
    for (const t of trupps) {
      const l = deriveTruppLive(t, now, intervalMin, graceSec)
      // ⚠️ Two emergencies, one tier. A Trupp at or below the Alarmdruck has to turn round NOW,
      // exactly like one out of contact — and until 10.08. that fact lived on its card and
      // nowhere else, so it reached nobody who was not already looking at the Atemschutz board.
      // It is tier 2 outright: the Alarmdruck IS the deadline, it has no amber lead-up.
      // ONE computation, shared with the fold below and with the board itself (lib · truppAlarm).
      const { sev, reason, line } = truppAlarm(t, l, intervalMin, graceSec, { alarmBar, alarmBarRueckzug })
      recoverLines(t, sev)
      // a Trupp in a Notfall is never «out» for the alarm, whatever its status says (F1)
      if (truppOut(t) && !truppInNotfall(t)) {
        // …the Austritt included: a crew standing outside is the strongest answer an alarm can
        // get, and it is the one the record used to swallow (Fabich, 03.09. 06:50).
        closeAlarm(t)
        owedFor.current.delete(t.id)
        settleNotfallLine(t, true)
        nfOwed.current.delete(t.id)
        prevClock.current.set(t.id, 0)
        overdueSince.current.delete(t.id)
        prevSeverity.current.set(t.id, 0)
        prevReason.current.set(t.id, null)
        prevPressureAlert.current.delete(t.id)
        lastNotify.current.delete(t.id)
        continue
      }
      const lowPressure = reason === 'pressure'
      // the Notfall writes its OWN row when it is held (useTruppActions · triggerNotfall) — the
      // engine records no crossing for it, and ends no contact alarm while it runs
      const notfall = reason === 'notfall'
      // ⚠️ A CROSSING THIS APP ACTUALLY SAW — hence «have we met this Trupp before», not «is the
      // tier below 2». `prevSeverity` starts empty on every mount, so a Trupp that was ALREADY
      // überfällig read as 0 → 2 on the first evaluation and wrote another «Überfällig» line: on
      // every reload, every resume from a killed PWA, every HMR update. The Verlauf filled with
      // the same alarm while nothing had happened, which is how an Überwacher learns to stop
      // reading it. The line for that crossing is already in the append-only record, written by
      // the session that watched it happen.
      // ⚠️ Per TRUPP, not one global «first pass» flag: the roster arrives asynchronously with the
      // workspace, so the first pass often runs over an EMPTY list — and every Trupp would then
      // land afterwards as a fresh 0 → 2 crossing, which is the same bug wearing a hat.
      const seen = prevSeverity.current.has(t.id)
      const was = prevSeverity.current.get(t.id) ?? 0
      const wasReason = prevReason.current.get(t.id) ?? null
      // …and a contact still resets the tier to 0, so going overdue again DOES log again — that
      // is the case actually worth a second line.
      const justCrossed = seen && sev >= 2 && was < 2
      const reasonChangedAtAlarm = seen && sev >= 2 && reason !== wasReason
      // A second Druckmeldung below the line is still new safety information. Update the tray
      // immediately instead of leaving the previous bar value there until the 30 s cadence.
      const pressureAlert = lowPressure ? `${t.lastPressureTime ?? ''}:${l.currentBar}:${line ?? ''}` : ''
      const pressureReadingChanged = seen && lowPressure && pressureAlert !== prevPressureAlert.current.get(t.id)
      // the Verlauf already carries the pressure crossing from recordPressure (logPressureAlarm),
      // so only the contact crossing is recorded here — otherwise one reading writes two lines
      const turnus = t.lastContactTime ?? t.entryTime ?? ''
      // the contact clock as it would stand without the Notfall (see prevClock) — an Alarmdruck still
      // answers first and hides «Überfällig», with or without one (owner, 05.12.)
      const clock = notfall ? truppAlarm({ status: t.status, exitTime: t.exitTime }, l, intervalMin, graceSec, { alarmBar, alarmBarRueckzug }) : { sev, reason }
      const overdue = clock.sev >= 2 && clock.reason === 'contact'
      const since = Date.parse(t.lastContactTime || t.entryTime || '')
      const crossedAgain = overdue && since > (overdueSince.current.get(t.id) ?? Infinity)
      // …held for this clock, or for this device's own reopen time (lib/useReopenBoundary) that the
      // server's reopen row has replaced since: still overdue, so the line goes to the clock that stands
      const owes = (held: Map<string, string>) => held.has(t.id) && (held.get(t.id) === turnus || t.contactRestartedAt === turnus)
      const owed = overdue && owes(owedFor.current)
      // …an owed one also under a Notfall raised since: its deadline passed before it
      if (!demo && (((justCrossed || crossedAgain) && !lowPressure && !notfall) || owed) && !openedHere(t.id, turnus, false)) {
        if (logAlarm || !logHeld) {
          owedFor.current.delete(t.id)
          const before = alarmedFor.current.get(t.id)
          if (logAlarmCleared && before !== undefined && Date.parse(before || t.entryTime || '') < since) supersede(t, before)
          alarmedFor.current.set(t.id, turnus)
          // …this session opens it, even when the record brought the same row this tick (Sol r3 S2)
          adopted.current.delete(alarmRowId('open', t.id, turnus, false))
          openedAtHere.current.set(alarmRowId('open', t.id, turnus, false), now)
          logAlarm?.(t.id, 'ueberfaellig', turnus) // crossed into overdue → record once PER TURNUS
        } else owedFor.current.set(t.id, turnus)
      }
      // …and once it is no longer tier 2, the alarm this session opened is over. Placed AFTER
      // the crossing so a tier that goes 2 → 2 in one pass cannot open and close in the same
      // evaluation; `alarmedFor` is the guard either way (closeAlarm no-ops without an entry).
      if (sev < 2) { closeAlarm(t); owedFor.current.delete(t.id) }
      // the Notfall line (see prevClock). A setting end held by a replay is void once the contact
      // deadline is overdue again
      if (overdue) heldSetting.current.delete(t.id)
      // it ends when the clock leaves tier 2, or the clock now counts from a LATER contact (an end
      // held through a replay while that turnus ran overdue again, or a Druckmeldung at the
      // Alarmdruck that keeps tier 2); an earlier one is a ↶, not an end
      const open = nfOpen.current.get(t.id)
      settleNotfallLine(t, clock.sev < 2 || (open !== undefined && since > open.since))
      if (clock.sev < 2) nfOwed.current.delete(t.id)
      // …and it is the Notfall's only if the Notfall stood AT the deadline: a device that slept
      // through a deadline passed before the Notfall (or a ↶ back to one) leaves it to the plain alarm
      const deadline = since + (intervalMin * 60 + graceSec) * 1000
      const clockCrossed = notfall && Date.parse(t.notfallAt ?? '') <= deadline
        && prevClock.current.has(t.id) && ((prevClock.current.get(t.id) ?? 0) < 2 || crossedAgain)
      if (!demo && overdue && (clockCrossed || owes(nfOwed.current))
        && !openedHere(t.id, turnus, true) && !openedHere(t.id, turnus, false)) {
        // open only what is WRITTEN: a session without a writer never ends a line nobody wrote
        if (logAlarm) {
          nfOwed.current.delete(t.id)
          nfOpen.current.set(t.id, { turnus, since })
          adopted.current.delete(alarmRowId('open', t.id, turnus, true))
          openedAtHere.current.set(alarmRowId('open', t.id, turnus, true), now)
          logAlarm(t.id, 'ueberfaellig', turnus, true)
        } else if (logHeld) nfOwed.current.set(t.id, turnus)
      }
      prevClock.current.set(t.id, clock.sev)
      if (overdue) overdueSince.current.set(t.id, since)
      else overdueSince.current.delete(t.id)
      // opt-in early nudge: a soft one-shot pip the moment a Trupp crosses into the amber
      // «Kontakt fällig» lead (sev 0→1). Off by default; muted/demo suppress it like the alarm.
      if (cfg.contactDueChime && !muted && !demo && sev >= 1 && was < 1) chime()
      if (sev >= 2) {
        // OS notification carries the OS's own sound + vibration, so it still alerts when the
        // in-page Web Audio tone has been suspended (screen off / app backgrounded). Fire on the
        // crossing, then re-fire on a cadence while still overdue (tag+renotify coalesce the tray
        // entry). NOTE: a fully KILLED app still can't fire this — that needs server Web Push.
        // ⚠️ `muted` GATES THIS TOO. Until 22.08. it only reached the tone, so the one button
        // labelled «Alarmton aus» left the tray posting «Atemschutz überfällig» every 30 s —
        // the OS's own sound and vibration included. A control that silences half of what it
        // claims to silence is worse than none: it is trusted, and it is wrong.
        const lastN = lastNotify.current.get(t.id) ?? 0
        // …counted both ways: the server's time can set a clock that ran ahead back by hours
        if (!demo && !muted && (justCrossed || reasonChangedAtAlarm || pressureReadingChanged || Math.abs(now - lastN) >= ALARM_RENOTIFY_MS)) {
          lastNotify.current.set(t.id, now)
          // ⚠️ TWO reasons reach tier 2, and until 23.08. the tray was told only one of them:
          // a Trupp at its Alarmdruck was announced as «überfällig – Kontakt herstellen», which
          // is the one instruction that does not help — air does not come back on the radio. The
          // wording now follows the reason, and it is the SAME wording the Meldeleiste row uses
          // (AtemschutzAlarmMeldung), so the tray and the screen never say different things.
          const name = t.name || az.truppFallbackName
          const nf = az.notfall
          void notify(
            notfall ? fillTemplate(nf.notifyTitle, { name })
              : lowPressure ? fillTemplate(az.alarmRowPressure, { name }) : az.alarmNotifyTitle,
            {
              body: notfall
                ? fillTemplate(nf.notifyBody, { time: formatTime(new Date(t.notfallAt!)) })
                : lowPressure
                ? fillTemplate(az.alarmRowPressureSub, { bar: l.currentBar, line: line ?? '' })
                : fillTemplate(az.alarmNotifyBody, { name }),
              tag: `atemschutz-${t.id}`,
              // the tap opens the board ON this Trupp's card: the target carries the id, and
              // the router (IncidentWorkspace · route) parses the suffix. sw-notify.js passes
              // the string through untouched; a plain 'atemschutz' from an older push keeps
              // routing to the board without a focus.
              target: `atemschutz:${t.id}`,
            },
          )
        }
      } else {
        lastNotify.current.delete(t.id)
      }
      prevSeverity.current.set(t.id, sev)
      prevReason.current.set(t.id, reason)
      if (lowPressure) prevPressureAlert.current.set(t.id, pressureAlert)
      else prevPressureAlert.current.delete(t.id)
      if (sev > peak) peak = sev
    }
    if (!alarm.current) alarm.current = new Alarm()
    alarm.current.setMuted(muted || demo)
    // Only ÜBERFÄLLIG (tier 2) makes a sound — the amber "Kontakt fällig" lead stays silent (and
    // board-only), so the tone/wake-lock don't nag before a Trupp is actually overdue.
    alarm.current.set(peak >= 2 ? 2 : 0)
  }, [trupps, now, muted, active, logAlarm, logAlarmCleared, logHeld, record, intervalMin, graceSec, az, demo, alarmBar, alarmBarRueckzug])

  useEffect(() => () => alarm.current?.stop(), [])

  // The same per-second `now` drives a pure fold of the fleet into {peak, urgent} — the single
  // source for the cross-surface surfaces (NavRail dot + TopBar chip), so they never disagree with
  // the tone. Silent while `active` is false (a closed Einsatz).
  return useMemo(
    () => (active ? peakAtemschutzAlarm(trupps, now, intervalMin, graceSec, alarmBar, alarmBarRueckzug) : SILENT),
    [active, trupps, now, intervalMin, graceSec, alarmBar, alarmBarRueckzug],
  )
}

/**
 * Null-rendering host for the alarm engine. The hook's 1 Hz tick is component state, so whoever
 * calls the hook re-renders every second a Trupp is in the field — mounted directly in App that
 * was the WHOLE tree (map included), a measured battery drain on phones. Hosted here, the tick
 * re-renders only this empty component, and `onState` (a setState in App) fires only when the
 * alarm actually TRANSITIONS (tier / Trupp / name) — the fold's object churns every tick because
 * sinceContactSec advances, but the chip ticks its own clock off `contactAt`, so ticks without a
 * transition never reach App.
 */
export function AtemschutzAlarmHost({ onState, ...opts }: Parameters<typeof useAtemschutzAlarm>[0] & {
  onState: (s: AtemschutzAlarmState) => void
}): null {
  const state = useAtemschutzAlarm(opts)
  const last = useRef<AtemschutzAlarmState>(SILENT)
  useEffect(() => {
    const prev = last.current
    if (state.peak !== prev.peak || state.urgent?.id !== prev.urgent?.id
      || state.urgent?.severity !== prev.urgent?.severity || state.urgent?.name !== prev.urgent?.name
      // tier 2 can change from «Kontakt überfällig» to «Alarmdruck» without changing its
      // severity or Trupp. The TopBar must swap gauge/clock for drop/bar on that same transition.
      || state.urgent?.reason !== prev.urgent?.reason || state.urgent?.bar !== prev.urgent?.bar
      // per-Trupp tiers drive the hose-line tone on the map/plan. Compared BY CONTENT: the fold
      // builds a fresh object every tick, so a reference check would push a state update (and a
      // full re-render, map included) once a second — exactly what this host exists to prevent.
      || !sameSeverities(state.severities, prev.severities)) {
      last.current = state
      onState(state)
    }
  }, [state, onState])
  return null
}
