/*
 * *One red door per alarm on screen* (29.09.2026): the TopBar's Atemschutz chip hides while its
 * alarm already has a door on screen — on the Trupps page (the head's «⚠ n» badge) and wherever
 * the Meldeleiste shows a row naming the chip's Trupp for the chip's reason
 * (`AtemschutzAlarmMeldung · azChipRedundant`, fed by `onShown`). It comes back the moment «Zum
 * Trupp» takes that row down, and the amber «Kontakt fällig» chip never hides (it has no row and
 * no badge). The top bar's `useHeadFit` key counts the chip only while it is drawn. Never hide
 * it with CSS `:has(...)`.
 */

import { useEffect, useRef, useState } from 'react'
import { appConfig } from '../config/appConfig'
import { Alarm } from '../lib/alarm'
import type { ForeignDue } from '../lib/foreignAlarm'
import type { IncidentMeta } from '../lib/incidents'
import { atemschutzMutedFor } from '../lib/useAtemschutzMute'
import { atemschutzDoctrine } from '../lib/deploymentConfig'
import { alarmRowKey, deriveTruppLive, truppAlarm } from '../lib/atemschutz'
import { serverNow } from '../lib/serverClock'
import { fillTemplate } from '../lib/format'
import { useMeldung } from '../lib/useMeldung'
import type { Trupp } from '../types'

// The Atemschutz alarm's row in the Meldeleiste — the missing half of the loudest thing this
// app does.
//
// Until 23.08. an überfällig Trupp (or one at its Alarmdruck) drove a tone, a wake-lock and an
// OS notification, and on every surface except the Atemschutz board itself the only things on
// screen were a chip in the top bar and a dot on the nav rail. A noise whose cause is not named
// is a noise the operator has to INVESTIGATE — at 3am, in the dark, with the tone still going —
// instead of act on. So the alarm publishes a message like everything else that stays until it
// is handled, and the message says which Trupp and why.
//
// Three decisions, all deliberate:
//  · ONE ROW PER REASON, naming every Trupp in it (15.09.2026, field feedback – until then one
//    row per Trupp, and two überfällige Trupps stacked two full-height rows with two identical
//    buttons over the map). The two reasons stay apart: one out of contact, one out of air, and
//    one row can only carry one of those words. Within a reason the row lists the Trupps and its
//    «Zum Trupp» lands on the most urgent of them (longest without contact, lowest pressure) –
//    the board then shows the rest side by side, ranked the same way its header badge ranks.
//    ⚠️ The row still names what its button acts on: the leaders are in the title.
//  · LIVE DURING A REPLAY (full sweep 03.12.2026). The alarm runs on the live Trupps while the
//    device replays a running Einsatz, so its row stands over the replayed past. `live` puts
//    «Jetzt ·» before the title, so nobody reads it as part of that past, and the caller's
//    «Zum Trupp» ends the replay first (WorkspaceMeldungen · toLiveTrupp).
//  · THE INSTRUCTION WRAPS to a second line (`subLines`), not «…» – «Aucun contact radio –
//    établir le contact immédiatement.» is the sentence that says what to do. On a phone held
//    sideways the row goes compact instead: glyph, title and «Zum Trupp» on one line, no sub-line
//    (08-toasts · the compact alarm row), so it fits the strip's short cap.
//  · NO ✕. A Trupp that is überfällig cannot be waved away with nothing done. «Zum Trupp» is
//    the one dismissal (28.08., field feedback): it acknowledges, silences the device AND takes
//    the row down — the operator is now standing on the very board that shows the alarm in
//    full, and the strip was covering the controls they need next (the mute bell among them).
//    The row returns the moment a NEW emergency starts: the tier clearing and re-crossing, or
//    the reason changing (a Trupp out of contact whose air then also runs out).
//    ⚠️ One exception, for a device that CANNOT end the alarm (`canEdit` false: a viewer, the
//    Führungsansicht, a replay): «Zum Trupp» leads to a board it cannot write, so the row would
//    stand for ever. There it carries a second, secondary «Zur Kenntnis genommen» that hides
//    THAT row on THIS device only (the same `visited` bookkeeping the jump uses), and the
//    sub-line says «nur lesend» so nobody mistakes the acknowledgement for a Funkkontakt.
//  · Only tier 2 — the tier that sounds. The amber «Kontakt fällig» lead is silent and
//    board-only by doctrine, and a row for it would make the strip nag before anything is wrong.
//    That keeps the invariant this file exists for: tone ⇔ row — with ONE deliberate exception:
//    while the operator is STANDING on the Atemschutz board (`onBoard`), the rows are withheld.
//    The board shows the alarm in full and the strip only covered its controls (the same reason
//    «Zum Trupp» dismisses). The tone logic is untouched by this — the device still sounds until
//    acknowledged, and the withheld rows return the moment the operator leaves the board.
//  · The TopBar chip steps aside for a row that names ITS alarm (29.09.2026, sweep 3 T1): the chip
//    and the row were two red doors to the same card, one right above the other. `onShown`
//    reports which Trupps the strip names right now (lib/atemschutz · `alarmRowKey`), and
//    `azChipRedundant` there decides. The chip comes back the moment «Zum Trupp» takes the row down, and never hides for
//    the amber lead, which has no row.

/** One alarming Trupp, reduced to what the row has to say about it. */
export interface AtemschutzAlarmRow {
  id: string
  /** the Trupp's own name — empty for a marker whose name was never typed */
  name: string
  /** the rest of the crew (Trupp.members). The row prints them after the leader when they fit
   *  (28.08. field feedback): at 3am «who exactly is overdue» is the question, and the board is
   *  one tap away, not zero. `.ml-title` ellipsizes, so a narrow screen simply shows less. */
  members?: string[]
  /** WHY it is in alarm. `contact` is fixed by a radio check, `pressure` is not — the wording
   *  has to distinguish them (lib/atemschutz · TruppAlarm). */
  reason: 'contact' | 'pressure'
  /** the pressure it dropped to, and the line it is held to — a `pressure` alarm only */
  bar?: number
  line?: number
  /** how long without contact (s) — a `contact` alarm only; the merged row's «Zum Trupp» lands
   *  on the longest */
  sinceContactSec?: number
}

/** The Trupps in alarm for ONE reason — what a merged row is about, and which of them the
 *  button opens: the longest without contact, or the lowest pressure. */
export interface AtemschutzAlarmGroup { reason: AtemschutzAlarmRow['reason']; rows: AtemschutzAlarmRow[]; focusId: string }

/** Rows → one group per reason (contact first), most urgent Trupp first inside each. */
export function groupAlarmRows(rows: readonly AtemschutzAlarmRow[]): AtemschutzAlarmGroup[] {
  const groups: AtemschutzAlarmGroup[] = []
  for (const reason of ['contact', 'pressure'] as const) {
    const mine = rows.filter((r) => r.reason === reason)
    if (!mine.length) continue
    const sorted = [...mine].sort((a, b) => reason === 'contact'
      ? (b.sinceContactSec ?? 0) - (a.sinceContactSec ?? 0)
      : (a.bar ?? Infinity) - (b.bar ?? Infinity))
    groups.push({ reason, rows: sorted, focusId: sorted[0].id })
  }
  return groups
}

/**
 * Which Trupps get a row, and what each row is about.
 *
 * ⚠️ The TIER comes from `severities`, i.e. from the very fold that drives the tone
 * (peakAtemschutzAlarm → AtemschutzAlarmHost), never from a second evaluation here. That is what
 * makes «there is a row for every tone» true by construction rather than by two clocks agreeing.
 * The REASON is asked of `truppAlarm`, the one place it is decided, so the row can never name a
 * contact clock for a Trupp whose air is gone.
 */
export function atemschutzAlarmRows(
  trupps: readonly Trupp[],
  severities: Record<string, 1 | 2>,
  now: number,
  intervalMin: number,
  graceSec: number,
  doctrine: { alarmBar?: number; alarmBarRueckzug?: number },
): AtemschutzAlarmRow[] {
  const rows: AtemschutzAlarmRow[] = []
  for (const t of trupps) {
    if (severities[t.id] !== 2) continue
    const live = deriveTruppLive(t, now, intervalMin, graceSec)
    const { reason, line } = truppAlarm(t, live, intervalMin, graceSec, doctrine)
    // a Trupp in a NOTFALL has its own row, above this one (AtemschutzNotfall · F1) — the same
    // emergency must not stand twice on the strip under two different words
    if (reason === 'notfall') continue
    if (reason === 'pressure') rows.push({ id: t.id, name: t.name, members: t.members, reason, bar: live.currentBar, line: line ?? undefined })
    // …anything else that is loud enough to sound is the contact clock: `truppAlarm` only ever
    // answers `pressure`, `contact` or null, and null cannot happen for a Trupp the fold rated 2.
    else rows.push({ id: t.id, name: t.name, members: t.members, reason: 'contact', sinceContactSec: live.sinceContactSec ?? undefined })
  }
  return rows
}

/**
 * Publish one Meldeleiste row per alarm REASON, naming the Trupps in it. Renders nothing itself
 * (the strip paints) — mount it wherever the alarm state lives, beside the other publishers.
 */
export function AtemschutzAlarmMeldungen({ trupps, severities, intervalMin, graceSec, onAcknowledge, onGoToTrupp, onBoard = false, canEdit = true, onShown, live = false }: {
  trupps: readonly Trupp[]
  /** per-Trupp tier from the alarm fold; only `2` is published (see the header) */
  severities: Record<string, 1 | 2>
  /** per-incident Funkkontakt-Intervall (min) + Nachfrist (sec) */
  intervalMin: number
  graceSec: number
  /** silence this device's audible/OS alarm before navigating */
  onAcknowledge?: () => void
  /** open the Atemschutz board with this Trupp's card pointed at */
  onGoToTrupp: (id: string) => void
  /** the Atemschutz board is the active surface — withhold the rows while it is (see the
   *  header's tone ⇔ row exception). Withhold ONLY: `visited` keeps its bookkeeping so leaving
   *  the board mid-alarm brings the rows straight back, and nothing here acknowledges (that
   *  would mute the device behind the operator's back). */
  onBoard?: boolean
  /** this device can enter the Funkkontakt / Druckmeldung that ends the alarm. False for a
   *  viewer / the Führungsansicht: the row gains «Zur Kenntnis genommen» (see the header). */
  canEdit?: boolean
  /** which Trupps the strip names right now, as `alarmRowKey`s (empty while withheld) — the TopBar
   *  chip hides while its own alarm is among them (`azChipRedundant`) */
  onShown?: (keys: string[]) => void
  /** the device replays the Einsatz while this alarm runs on the LIVE Trupps — the title says
   *  «Jetzt» (see the header) */
  live?: boolean
}) {
  // No 1 Hz tick here, deliberately: the row carries no running clock (that is the TopBar chip's
  // job). The wall clock is only re-read when something about the Trupps changes, and every event
  // that can flip a reason — a Druckmeldung, a Funkkontakt, a tier crossing — rewrites `trupps`
  // or `severities` anyway. A stale reading cannot mis-word a row: the pressure half of
  // `truppAlarm` never looks at the clock, and the contact half is only ever consulted for a
  // Trupp the fold has already rated tier 2. So this render cannot disagree with the next one,
  // which is why the impure read is fine where it stands. (It reads the DEPLOYMENT's clock like
  // every other Atemschutz surface — lib/serverClock — so two devices can never word the same
  // alarm differently. The linter no longer sees the impurity through that call; the
  // justification above is why it would be allowed anyway.)
  const rows = atemschutzAlarmRows(trupps, severities, serverNow(), intervalMin, graceSec, atemschutzDoctrine())
  // «Zum Trupp» took the operator to the alarm — the row goes with it (see the header). Keyed by
  // id AND reason, so the same emergency stays acknowledged while a different one resurfaces.
  const [visited, setVisited] = useState<Record<string, AtemschutzAlarmRow['reason']>>({})
  const liveKey = rows.map((r) => `${r.id}:${r.reason}`).join('|')
  useEffect(() => {
    // an entry whose alarm ended is forgotten, so the NEXT crossing publishes a fresh row
    setVisited((v) => {
      const kept = Object.fromEntries(Object.entries(v).filter(([id, reason]) => rows.some((r) => r.id === id && r.reason === reason)))
      return Object.keys(kept).length === Object.keys(v).length ? v : kept
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rows is derived; liveKey IS its identity
  }, [liveKey])
  // the bookkeeping stays PER TRUPP: a group whose members were all jumped to is silent, and a
  // Trupp that crosses later brings the group's row back naming only what is new
  const open = rows.filter((r) => visited[r.id] !== r.reason)
  const shownKey = onBoard ? '' : open.map((r) => alarmRowKey(r.id, r.reason)).join('|')
  useEffect(() => {
    onShown?.(shownKey ? shownKey.split('|') : [])
    // eslint-disable-next-line react-hooks/exhaustive-deps -- report on a CHANGE of what is shown; the callback is rebuilt per render
  }, [shownKey])
  // …and nothing once unmounted (a replay, the Einsatz closing), or the chip would stay hidden
  // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount only
  useEffect(() => () => onShown?.([]), [])
  // on the board: withheld, not acknowledged – the rows stay published (`Meldung.withheld`), so they
  // stand unchanged when the operator leaves it, and one put aside stays aside
  const groups = groupAlarmRows(open)
  const markVisited = (g: AtemschutzAlarmGroup) =>
    setVisited((v) => ({ ...v, ...Object.fromEntries(g.rows.map((r) => [r.id, r.reason])) }))
  return <>{groups.map((g) => (
    <AtemschutzAlarmMeldung key={g.reason} group={g} withheld={onBoard} live={live} onAcknowledge={onAcknowledge}
      onGo={(id) => { markVisited(g); onGoToTrupp(id) }}
      // a device that cannot end the alarm may at least stop being shouted at by it — the SAME
      // per-Trupp, per-reason bookkeeping, so a new emergency on a Trupp brings the row back
      onAck={canEdit ? undefined : () => markVisited(g)} />
  ))}</>
}

function AtemschutzAlarmMeldung({ group, withheld, live, onAcknowledge, onGo, onAck }: {
  group: AtemschutzAlarmGroup
  withheld: boolean
  live: boolean
  onAcknowledge?: () => void
  onGo: (id: string) => void
  /** present only on a device that cannot edit Trupps — «Zur Kenntnis genommen» */
  onAck?: () => void
}) {
  // read per-render (not module-load) so the resolved locale is applied — see config/copy
  const az = appConfig.copy.atemschutz
  const pressure = group.reason === 'pressure'
  const [row] = group.rows
  const many = group.rows.length > 1
  // ONE Trupp: the whole crew, leader first, « / » between them like every crew line
  // (docs/trupp-naming.md §4). SEVERAL: the leaders only, « · » between them, most urgent first
  // — the title ellipsizes, so what does not fit falls away
  const leader = (r: AtemschutzAlarmRow) => r.name || az.truppFallbackName
  const name = many
    ? group.rows.map((r) => (pressure && r.bar != null ? `${leader(r)} ${r.bar} bar` : leader(r))).join(' · ')
    : [leader(row), ...(row.members ?? [])].filter(Boolean).join(' / ')
  const go = () => { onAcknowledge?.(); onGo(group.focusId) }
  const sub = pressure
    ? many ? az.alarmRowPressureManySub : fillTemplate(az.alarmRowPressureSub, { bar: row.bar ?? '', line: row.line ?? '' })
    : az.alarmRowOverdueSub
  const said = many
    ? fillTemplate(pressure ? az.alarmRowPressureMany : az.alarmRowOverdueMany, { count: group.rows.length, names: name })
    : fillTemplate(pressure ? az.alarmRowPressure : az.alarmRowOverdue, { name })
  const title = live ? `${az.alarmRowNow} · ${said}` : said
  useMeldung({
    id: `atemschutz:${group.reason}`,
    kind: 'atemschutz',
    tone: 'alarm',
    // the SAME two glyphs the TopBar chip uses for the same two reasons — the operator who
    // learned them on the chip does not have to learn them twice
    icon: pressure ? 'manometer' : 'gauge',
    title,
    // a read-only device says so on the row, so its acknowledgement is not mistaken for a contact
    sub: onAck ? `${sub} · ${az.alarmRowReadOnly}` : sub,
    // the instruction is what to do: two lines before the ellipsis (see the header). ⚠️ It is
    // also how 08-toasts finds THIS row for the compact phone-landscape layout.
    subLines: 2,
    facts: group.rows.map((r) => r.id),
    withheld,
    // ONE move, and it is forward: the board is where a Funkkontakt or a Druckmeldung is
    // entered, i.e. where this row is actually ended. The read-only device's second button is
    // secondary and hides the row here only.
    actions: [
      ...(onAck ? [{ label: az.alarmRowAck, onClick: () => { onAcknowledge?.(); onAck() } }] : []),
      // no glyph (29.09.2026, T13): the row already LEADS with the gauge / Manometer, and two
      // reasons stacked two identical «⌚ Zum Trupp» under two copies of it
      { label: az.alarmRowGo, primary: true, onClick: go },
    ],
    // …and the Trupp's name is the way there too, like every other row whose message has a place
    // (Meldeleiste · MeldungTitle). The filled button STAYS: this is the loudest row the app can
    // show, and it has to read as actionable at a glance, from across the Kommandoraum — the
    // tappable title is the shortcut for the hand that is already on the name, not a replacement.
    // Since the label is the button's, the strip draws the title WITHOUT its underline (T13,
    // 29.09.2026): a link look on the loudest words, beside a button saying the same, was a
    // second door drawn twice.
    onOpen: { label: az.alarmRowGo, onClick: go },
  })
  return null
}

/**
 * ANOTHER Einsatz's Atemschutz alarm, raised in full on a device that is not working a live
 * Ernstfall itself (FLOW.1, 13.11.2026 — which Einsätze qualify is lib/foreignAlarm ·
 * loudForeignAlarms). The rows are the known ones with the Einsatz's name in front, one per
 * Einsatz and reason, and the tone sounds while one stands that is not muted FOR THAT Einsatz (the
 * mute stays per Einsatz, useAtemschutzMute). «Zum Trupp» mutes that Einsatz and switches to it,
 * ON the Trupp (`onGo`). The tiers come from the incident list (`atemschutz_due`, the server's
 * push computation), so they are as fresh as its 30 s poll — and gone while offline.
 * No OS notification of its own: the server's push already carries the same alarm.
 */
export function ForeignAtemschutzMeldungen({ incidents, onGo }: {
  /** the Einsätze loudForeignAlarms picked — empty silences everything */
  incidents: readonly IncidentMeta[]
  /** mute that Einsatz, switch to it, focus this Trupp */
  onGo: (incident: IncidentMeta, truppId: string) => void
}) {
  const sounding = incidents.some((i) => !atemschutzMutedFor(i.id))
  const alarm = useRef<Alarm | null>(null)
  useEffect(() => {
    if (!sounding && !alarm.current) return
    alarm.current ??= new Alarm()
    alarm.current.set(sounding ? 2 : 0)
  }, [sounding])
  useEffect(() => () => alarm.current?.stop(), [])
  return <>{incidents.flatMap((i) => (['notfall', 'contact', 'pressure'] as const).map((reason) => {
    const due = (i.atemschutz_due ?? []).filter((t) => t.reason === reason)
    return due.length ? <ForeignAlarmMeldung key={`${i.id}:${reason}`} incident={i} reason={reason} due={due} onGo={onGo} /> : null
  }))}</>
}

function ForeignAlarmMeldung({ incident, reason, due, onGo }: {
  incident: IncidentMeta
  reason: ForeignDue['reason']
  due: ForeignDue[]
  onGo: (incident: IncidentMeta, truppId: string) => void
}) {
  const az = appConfig.copy.atemschutz
  const names = due.map((t) => t.name || az.truppFallbackName).join(' · ')
  const many = due.length > 1
  const title = reason === 'notfall'
    ? fillTemplate(az.notfall.rowTitle, { name: names })
    : reason === 'pressure'
      ? fillTemplate(many ? az.alarmRowPressureMany : az.alarmRowPressure, { count: due.length, names, name: names })
      : fillTemplate(many ? az.alarmRowOverdueMany : az.alarmRowOverdue, { count: due.length, names, name: names })
  const go = () => onGo(incident, due[0].id)
  useMeldung({
    id: `atemschutz:foreign:${incident.id}:${reason}`,
    kind: 'atemschutz',
    tone: 'alarm',
    icon: reason === 'pressure' ? 'manometer' : 'gauge',
    title: fillTemplate(az.foreign.rowTitle, { einsatz: incident.title, title }),
    sub: reason === 'notfall' ? az.foreign.notfallSub : reason === 'pressure' ? az.alarmRowPressureManySub : az.alarmRowOverdueSub,
    facts: due.map((t) => t.id),
    actions: [{ label: az.alarmRowGo, primary: true, onClick: go }],
    onOpen: { label: az.alarmRowGo, onClick: go },
  })
  return null
}
