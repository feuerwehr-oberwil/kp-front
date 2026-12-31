import { useEffect, useMemo, useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { anyTruppInField, type AlarmReason, type AtemschutzAlarmState, contactStamp, deriveTruppLive, peakAtemschutzAlarm, truppAlarm, truppInNotfall } from './atemschutz'
import { Alarm, chime, notify } from './alarm'
import { fillTemplate, formatTime } from './format'
import { atemschutzDoctrine, isDemoMode } from './deploymentConfig'
import { serverNow } from './serverClock'
import { AlarmLedger, alarmRecord, type AlarmLineWriter } from './atemschutzAlarmLedger'
import { truppOut } from './truppPhase'
import type { TimelineEvent, Trupp } from '../types'

const SILENT: AtemschutzAlarmState = { peak: 0, urgent: null, severities: {} }

/** Content equality for the per-Trupp tier map (only non-zero tiers are in it, so it is tiny). */
function sameSeverities(a: Record<string, number>, b: Record<string, number>): boolean {
  const ka = Object.keys(a)
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k])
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
 * Drives the escalating tone (Alarm) and posts an OS notification (the reliable attention channel
 * when the in-page tone is suspended) on the crossing and on a cadence while still overdue. What
 * the Verlauf gets of it is the AlarmLedger's alone (atemschutzAlarmLedger). `active` is false in a
 * closed Einsatz; a replay of a RUNNING one keeps it on, and the caller hands in the live Trupps,
 * not the replayed ones.
 *
 * `muted` covers BOTH channels — tone and notification. The bell is one button and it says it
 * silences the alarm, so it has to silence all of it (see useAtemschutzMute). The VISUAL state
 * is never muted: the board, the count badge and the NavRail dot stay as loud as they were.
 */
export function useAtemschutzAlarm({
  trupps: board, muted, active, logAlarm, logAlarmCleared, logHeld = false, journal, incidentId,
  intervalMin = cfg.contactIntervalMin, graceSec = cfg.contactGraceSec,
}: AlarmLineWriter & {
  trupps: Trupp[]
  muted: boolean
  active: boolean
  /** the Einsatz a tap on the notification opens; absent on a link, which has only its own */
  incidentId?: string
  /** the Verlauf as this device holds it — the alarm lines it holds OPEN are what the engine
   *  recovers after a reload or a remount (AlarmLedger · recover). Absent: session memory alone. */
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
  // ⚠️ …and read again with every new board: the tick below rests while nobody is inside, and to a
  // `now` from before the entry a crew that just went in would be stamped in the future (contactStamp)
  const [judged, setJudged] = useState(board)
  if (judged !== board) {
    setJudged(board)
    setNow(serverNow())
  }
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
  const ledger = useRef<AlarmLedger | null>(null)
  const record = useMemo(() => alarmRecord(journal ?? []), [journal])
  // each Trupp with the contact its clock counts from (lib/atemschutz · contactStamp), so the record
  // names the same contact as the alarm. The same objects while no stamp lies in the future.
  const trupps = useMemo(() => {
    return board.map((t) => {
      const at = contactStamp(t, now)
      return at && at !== (t.lastContactTime || t.entryTime) ? { ...t, lastContactTime: at } : t
    })
  }, [board, now])

  // per-second tick — only while monitoring is active AND at least one Trupp is actually in the
  // field. With no Trupp inside there is no contact clock to advance, so we skip the tick entirely
  // rather than re-rendering the whole workspace once a second for nothing (the common idle case:
  // no SCBA deployed yet, or all Trupps already raus). A Trupp entering/leaving flips `monitoring`
  // and re-arms/clears the interval; the visibility handler below still forces a fresh eval on focus.
  // …and while a Notfall runs (F1): its clock ticks on the chip and the strip whether or not the
  // crew still counts as «in the field» (types · Trupp.notfallAt)
  // …and while the record holds a line open that this session may have to end (AlarmLedger · early)
  const monitoring = active && (anyTruppInField(trupps) || trupps.some(truppInNotfall)
    || (!!logAlarmCleared && trupps.some((t) => record.open.has(t.id))))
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
    const doctrine = { alarmBar, alarmBarRueckzug }
    const deadlineMs = (intervalMin * 60 + graceSec) * 1000
    ledger.current ??= new AlarmLedger()
    for (const t of trupps) {
      const l = deriveTruppLive(t, now, intervalMin, graceSec)
      // ⚠️ Two emergencies, one tier. A Trupp at or below the Alarmdruck has to turn round NOW,
      // exactly like one out of contact — and until 10.08. that fact lived on its card and
      // nowhere else, so it reached nobody who was not already looking at the Atemschutz board.
      // It is tier 2 outright: the Alarmdruck IS the deadline, it has no amber lead-up.
      // ONE computation, shared with the fold below and with the board itself (lib · truppAlarm).
      const { sev, reason, line } = truppAlarm(t, l, intervalMin, graceSec, doctrine)
      // the demo's shared journal gets no alarm line from its passive visitors
      if (!demo) {
        const clock = reason === 'notfall' ? truppAlarm({ status: t.status, exitTime: t.exitTime }, l, intervalMin, graceSec, doctrine) : { sev, reason }
        ledger.current.follow(t, { now, alarm: { sev, reason }, clock, deadlineMs }, record, { logAlarm, logAlarmCleared, logHeld })
      }
      // a Trupp in a Notfall is never «out» for the alarm, whatever its status says (F1)
      if (truppOut(t) && !truppInNotfall(t)) {
        prevSeverity.current.set(t.id, 0)
        prevReason.current.set(t.id, null)
        prevPressureAlert.current.delete(t.id)
        lastNotify.current.delete(t.id)
        continue
      }
      const lowPressure = reason === 'pressure'
      const notfall = reason === 'notfall'
      // ⚠️ A CROSSING THIS SESSION SAW — hence «have we met this Trupp before», not «is the tier below
      // 2»: `prevSeverity` starts empty on every mount, and per TRUPP, because the roster arrives
      // asynchronously and the first pass often runs over an empty list.
      const seen = prevSeverity.current.has(t.id)
      const was = prevSeverity.current.get(t.id) ?? 0
      const wasReason = prevReason.current.get(t.id) ?? null
      const justCrossed = seen && sev >= 2 && was < 2
      const reasonChangedAtAlarm = seen && sev >= 2 && reason !== wasReason
      // A second Druckmeldung below the line is still new safety information. Update the tray
      // immediately instead of leaving the previous bar value there until the 30 s cadence.
      const pressureAlert = lowPressure ? `${t.lastPressureTime ?? ''}:${l.currentBar}:${line ?? ''}` : ''
      const pressureReadingChanged = seen && lowPressure && pressureAlert !== prevPressureAlert.current.get(t.id)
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
              incidentId,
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
  }, [trupps, now, muted, active, logAlarm, logAlarmCleared, logHeld, record, intervalMin, graceSec, az, demo, alarmBar, alarmBarRueckzug, incidentId])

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
