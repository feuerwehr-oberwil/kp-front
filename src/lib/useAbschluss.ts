import { useCallback, useEffect, useMemo, useRef } from 'react'
import { appConfig } from '../config/appConfig'
import type { AttendanceState, MittelEntry, Trupp } from '../types'
import { closeTimeOf, isIncidentRunning, type IncidentMeta } from './api/incidents'
import { useLatest } from './useLatest'
import type { ReportMeta } from './workspace'
import type { MediaQueueApi } from './useMediaQueue'
import { abschlussFacts, missingSteps, type AbschlussStep } from './abschluss'
import { abschlussEndeItem, abschlussOpenPoints, abschlussSheet, insideAbschlussSpec, registeredAbschlussMessage, type OpenPendenz } from './abschlussOpen'
import { serverNowIso } from './serverClock'
import { truppInNotfall, truppLogName, truppStillDeployed, truppStillRegistered } from './atemschutz'
import { fieldWhen, fillTemplate } from './format'
import { mittelLineCount } from './mittel'
import { paperMadeAt } from './reportPaper'
import { confirmDialog, dismissToast, toast } from './ui'
import { isDemoMode } from './deploymentConfig'
import { einsatzSubject } from './einsatzSubject'
import type { ConfirmSpec } from './overlays/ConfirmCard'
import type { ClosedReceipt } from '../components/ClosedReceiptMeldung'

/** What the confirm knew of the Rapport it closed – for the receipt on the launcher. */
export type CloseKnown = Pick<ClosedReceipt, 'endedAt' | 'reportMadeAt'>

interface Args {
  reportMeta: ReportMeta
  attendance: AttendanceState
  mittel: MittelEntry[]
  /** unsettled Anwesenheits-Abweichungen (attendanceConflict · openConflicts over the Verlauf) —
   *  the Rapport counts them as open (lib/abschluss · abschlussFacts), so every door to it does */
  openConflictCount: number
  /** the board's Trupps (removed ones already filtered out) */
  trupps: Trupp[]
  /** the Pendenzen and Erinnerungen still open in the Verlauf (lib/reminders · deriveReminders) –
   *  one more open point of the close (owner pick UX journeys B2·9, 25.11.2026) */
  openPendenzen: readonly OpenPendenz[]
  /** open the Verlauf on that row – where an open Pendenz is ticked off */
  showVerlaufRow: (rowId: string) => void
  /** the paper predates the Nachtrag of this reopened Einsatz (lib/reportNachtrag) – the close
   *  names it like a missing Rapport (owner pick UX journeys B3·18, 25.11.2026) */
  reportBeforeNachtrag: boolean
  /** …the Einsatzdaten for «is the paper still current» (lib/reportPaper), and of them `title` /
   *  `started_at` / `is_exercise` for the line that names the Einsatz above every close button
   *  (lib/einsatzSubject, LISTS.11) */
  incidentMeta: Pick<IncidentMeta, 'is_archived' | 'status' | 'closed_at' | 'last_closed_at'> & Partial<Pick<IncidentMeta, 'title' | 'type' | 'address' | 'started_at' | 'is_exercise'>>
  media: MediaQueueApi
  /** App's handover: stamp report_done_at + close. TRUE only when the close really happened. */
  onCompleteRapport: (known: CloseKnown) => Promise<boolean>
  /** the confirm's rows are links — to the Rapport step, the Trupps, the offline media sheet */
  setMode: (mode: 'rapport' | 'atemschutz') => void
  setPanel: (panel: null) => void
  setOfflineReadyOpen: (open: boolean) => void
  /** open the Rapport ON one Mindestangabe (IncidentWorkspace · requestReportStep, a stable
   *  module-level loader of the lazy ReportPreflight chunk) */
  requestReportStep: (step: AbschlussStep) => void
  /** Close these Trupps as «nicht eingesetzt» — the card's own stand-down (useTruppActions ·
   *  setTruppStatus(id, 'raus') on a Trupp that never went in), one undo step each. The caller
   *  re-checks every id against the Trupps as they stand THEN (a Sicherungstrupp sent in while the
   *  confirm stood open must never get an Austritt). Absent (a caller that may not write the
   *  Tafel) ⇒ the registered question is not asked. */
  standDownTrupps?: (ids: string[]) => void
  /** Write «Trupp N (…) beim Abschluss noch drin» for each of these (staging r3 F4) — a crew the
   *  Abschluss closes over is SAID in the Verlauf, without inventing an Austritt. Absent (a caller
   *  that may not write the record) ⇒ nothing is written. */
  noteInsideAtClose?: (trupps: Trupp[]) => void
  /** …and «Trupp N (…): Notfall beim Abschluss nicht beendet» for each Trupp still in an
   *  Atemschutznotfall when the Abschluss closes over it (F1, 08.10.2026). Same contract. */
  noteNotfallAtClose?: (trupps: Trupp[]) => void
  /** drain the Verlauf and audit outboxes — run after the media, before the handover, so what
   *  this device recorded before the close is not judged against the closed Einsatz */
  flushOutboxes?: () => Promise<void>
  /** on at the operator's confirm, off once the close has answered: rows written in between are
   *  the Abschluss's own (`TimelineEvent.atClose`, staging r6 F3) */
  markClosing?: (on: boolean) => void
  /** Write Rapport fields from the sheet (IncidentWorkspace · saveReportMeta over the live blob):
   *  the pre-filled Einsatzende. Absent (a caller that may not edit the Rapport) ⇒ nothing is
   *  pre-filled. */
  patchReportMeta?: (over: Partial<ReportMeta>) => void
  /** the Einsatzleiter the Kroki names (lib/report · einsatzleiterFromScene) – what the Rapport's
   *  field SHOWS while the Rapport has none of its own. Counted as given, and written with the
   *  close; opening the Rapport no longer stores it (owner, UX journeys sign-off, 25.11.2026). */
  shownEinsatzleiter?: string
  /** …and when the close stores that name, the same close puts the person on the Anwesenheit:
   *  a roster person with no row yet, for the whole Einsatz (IncidentWorkspace · lib/roleAssignment
   *  · einsatzleiterToFile; owner, sign-off of PR #750, 26.11.2026). Absent (a caller that may not
   *  write the record) ⇒ nobody is filed. Never at open. */
  fileEinsatzleiterAtClose?: (name: string) => void
}

/**
 * The ONE «Einsatz abschliessen» (IncidentWorkspace, lifted out 23.09.2026): what is still open
 * (the Mindestangaben, the Trupps nobody reported out, the media still on this device), the
 * moment the Atemschutz clocks freeze at, whether the Atemschutz alarm still runs — and the one
 * confirm both doors (the Rapport and the Einsatz-Menü row) go through before the handover.
 *
 * Moved verbatim, memo and callback deps included (the one addition is the stable
 * `requestReportStep`, which used to be read off module scope), and called where the block
 * used to stand, so the hook order and every identity downstream are unchanged.
 */
export function useAbschluss({
  reportMeta, attendance, mittel, openConflictCount, trupps, openPendenzen, showVerlaufRow, reportBeforeNachtrag, incidentMeta, media, onCompleteRapport,
  setMode, setPanel, setOfflineReadyOpen, requestReportStep, standDownTrupps, noteInsideAtClose, noteNotfallAtClose, flushOutboxes, markClosing,
  patchReportMeta, shownEinsatzleiter, fileEinsatzleiterAtClose,
}: Args) {
  // the Rapport's own «closed» (RapportSurface · `!running`), so its chip and every door count alike
  const closedNow = !isIncidentRunning(incidentMeta)
  const madeAt = paperMadeAt(reportMeta, incidentMeta)
  /** the Kroki's Einsatzleiter while the Rapport names none – the field shows it, so every door
   *  counts it as the Rapport's own form does (ReportPreflight · `meta`), and the close stores it */
  const pendingEl = (!reportMeta.einsatzleiter?.trim() && shownEinsatzleiter?.trim()) || undefined
  const abschlussMissing = useMemo(
    () => missingSteps(abschlussFacts(pendingEl ? { ...reportMeta, einsatzleiter: pendingEl } : reportMeta,
      Object.keys(attendance).length, mittelLineCount(mittel), openConflictCount, closedNow)),
    [reportMeta, pendingEl, attendance, mittel, openConflictCount, closedNow],
  )
  /** How many Trupps are still recorded as being out there (lib/atemschutz · truppStillDeployed).
   *  NOT an ABSCHLUSS_STEP: those are the Rapport's Mindestangaben, and this is a state of the
   *  Einsatz rather than an empty field — it rides beside them in the confirm, the way pending
   *  media does. */
  const truppsStillOut = useMemo(() => trupps.filter(truppStillDeployed).length, [trupps])
  // the Trupps as they stand NOW, for the one question asked at the moment of the Abschluss — a ref,
  // so the confirm is not re-created on every Kontakt somebody writes while the Rapport is open
  const truppsRef = useRef(trupps)
  useEffect(() => { truppsRef.current = trupps }, [trupps])
  // …and the open Pendenzen, for the same reason: the Verlauf grows while the Rapport is open
  const pendenzenRef = useRef(openPendenzen)
  useEffect(() => { pendenzenRef.current = openPendenzen }, [openPendenzen])
  // …and their tiers and clock, for the same reason
  /** The moment every Trupp clock is read against once the Einsatz is abgeschlossen — after that
   *  no more time passes on this Einsatz, and a board that kept counting was describing a
   *  situation that had ended (see AtemschutzView · `frozenAt`).
   *
   *  ⚠️ The EINSATZENDE, not `closed_at`: the record is often closed the morning after, and
   *  freezing on that would have counted the night as Einsatzzeit — the very number this fixes.
   *  `closed_at` is the fallback for an Einsatz archived without one ever being entered. */
  // ⚠️ «closed» is `isIncidentRunning`, the backend's `is_open` — and it flips LIVE when another
  // device closes the Einsatz (N3, 25.09.2026): the clocks freeze and the alarm stops on every
  // device, not only on the one that pressed «Abschliessen».
  const running = isIncidentRunning(incidentMeta)
  const closeAt = closeTimeOf(incidentMeta)
  const azFrozenAt = useMemo(() => {
    if (running) return undefined
    // the CURRENT close, not the first (D2)
    const at = Date.parse(reportMeta.endedAt ?? closeAt ?? '')
    return Number.isFinite(at) ? at : undefined
  }, [running, closeAt, reportMeta.endedAt])
  /* ⚠️ …and the ALARM stops with the clocks. It is not a display: it plays a tone and posts an OS
     notification, and it ran off the live clock regardless of the Einsatz's state — so opening a
     closed Akte with a Trupp that was never reported out started an überfällig alarm about a
     crew that went home hours ago. `active: false` stops the tone and reports a silent state, so
     the TopBar chip and the NavRail dot go quiet with it.
     ⚠️ A REPLAY of a running Einsatz does NOT stop it (full sweep 03.12.2026): the crews are
     still inside while this device looks at the past. The alarm reads the LIVE Trupps and the
     live clock (IncidentWorkspace · alarmTrupps), never the replayed ones, and its row says
     «Jetzt» (AtemschutzAlarmMeldung · live). A replay of a closed Einsatz stays silent – by
     `running`, as any closed view. */
  const azMonitoring = running
  /** Resolves TRUE when the Einsatz was actually handed over for closing — the Rapport uses that
   *  to decide whether to forget its scroll position, and a cancelled confirm must not. */
  const closing = useRef<number | null>(null)
  const confirmNow = useCallback(async (): Promise<boolean> => {
    const A = appConfig.copy.abschluss
    const P = appConfig.copy.preflight
    /* ⚠️ Crews still INSIDE are their own, FIRST question (staging walk-through 25.09.2026). They
       were the 7th grey row of the paperwork list under a filled, focused «Trotzdem abschliessen»,
       and an Enter closed the Einsatz over three crews under PA who never got an Austritt. Now the
       sentence names them, «Zur Tafel» is the filled, focused answer, and closing anyway is the
       quiet one — and still writes nothing: an Austritt nobody reported is never invented. */
    /* ⚠️ A running ATEMSCHUTZNOTFALL is asked about before anything else (F1, 08.10.2026): closing
       the Einsatz freezes the Tafel and silences every alarm, the Notfall's included. «Zur Tafel»
       is the filled, focused answer; closing anyway is the quiet one, and the record then says
       the Notfall was never ended (noteNotfallAtClose) — it is not ended for anybody. */
    /* ⚠️ «Zur Tafel» only for a closer who can WRITE the Tafel (sweep R2, 11.11.2026): the `el`
       role closes too, and for it the filled, focused answer led to a board where nothing could be
       reported out. It gets «Trotzdem abschliessen» / «Abbrechen» – «Abbrechen» focused – and a
       line saying who reports the crews out. */
    /* ⚠️ The crew questions say what the close does to the crews (FLOW.5, 13.11.2026): the Tafel
       freezes and every alarm stops, on every device — so the sheet says so, in a line of its own.
       ⚠️ It does NOT mark an overdue Trupp red (tried 13.11., owner: crews still «drin» at the
       close are nearly always crews nobody reported out while the Einsatz winds down — red made
       the ordinary close look like an emergency). Asked of every closer: the `el` may close too. */
    /* ⚠️ ONE ask, not two (FLOW.4, owner pick 13.11.2026): a crew question answered «Trotzdem
       abschliessen» IS the confirm — the Einsatz closes at once, and the toast «Einsatz
       abgeschlossen · Wieder öffnen» is the way back. The LAST question of the chain whose «yes»
       is that answer carries the confirm's own sentence (the Rapport closes, Nachträge by
       reopening). The FU's «Noch angemeldet» answers «#2 nicht eingesetzt – weiter» — a
       stand-down, not a «trotzdem» — so the normal confirm still follows it. */
    const notfall = truppsRef.current.filter(truppInNotfall)
    const inside = truppsRef.current.filter(truppStillDeployed)
    /* ⚠️ A Trupp still ANGEMELDET is asked about on its own (24.09.2026, D1 ⑦). On 23.09.
       the Sicherungstrupp T6 stood «angemeldet» to the end, and the confirm below counted only
       the crews inside, so the record closed with a crew neither sent in nor stood down. Three
       answers: «Zur Tafel» (the focused, safe one) goes there and closes nothing; «#2 nicht
       eingesetzt – weiter» (owner pick UX journeys B2·15, 25.11.2026; until then «Als «nicht
       eingesetzt» schliessen», which read as closing the Einsatz) is the SAME close-out the card
       offers (Trupp … nicht eingesetzt, undoable per Trupp); dismissing does nothing at all.
       ⚠️ The answer is only RECORDED here (review 25.09.2026). The stand-down runs after the
       final «Abschliessen» below — «schliessen» and then «Abbrechen» on the next question must
       leave every Trupp exactly as it was.
       ⚠️ Not while a crew is still recorded inside: that is the question that matters.
       Closing the waiting crews first would put «nicht eingesetzt» rows beside a Trupp nobody
       has reported out.
       ⚠️ Asked of EVERY closer (review of #581): the `el` role closes too and cannot write the
       Tafel (no `standDownTrupps`). It gets the same question with «Trotzdem abschliessen» in
       place of the stand-down – as with crews still inside, its close writes nothing for them. */
    const registered = truppsStillOut === 0 ? truppsRef.current.filter(truppStillRegistered) : []
    const crewConfirms = registered.length > 0 ? !standDownTrupps : notfall.length > 0 || inside.length > 0
    const lastAsked = registered.length > 0 ? 'registered' : inside.length > 0 ? 'inside' : notfall.length > 0 ? 'notfall' : null
    // ⚠️ Pending media belongs in this list. The Abschluss closes the incident, and a Foto or a
    // Sprachnotiz that never got a connection is still sitting on THIS device — the operator is
    // about to walk away, so that is part of what they are confirming.
    /* ⚠️ A Trupp that was never reported out belongs on this list (04.09.). It is not a missing
       Angabe — that is what `abschlussMissing` collects — but a fact about the Einsatz being
       closed over it: nobody said the crew came back, and from here on the board freezes at the
       Einsatzende, so this is the last moment anybody is asked. The Abschluss still goes through
       («Trotzdem abschliessen»), and it writes nothing by itself: closing an Einsatz must never
       put an Austritt on the record that nobody reported.
       ⚠️ …but only when the first question did not already ask it (sweep R2, 11.11.2026): an
       operator who just answered «Trupps noch drin» with «Trotzdem abschliessen» was asked the
       same thing again on the next sheet.
       ⚠️ Pending media belongs here too. The Abschluss closes the incident, and a Foto or a
       Sprachnotiz that never got a connection is still sitting on THIS device — the operator is
       about to walk away, so that is part of what they are confirming. */
    const go = {
      report: () => { setMode('rapport'); setPanel(null) },
      step: (st: AbschlussStep) => { setMode('rapport'); setPanel(null); requestReportStep(st) },
      trupps: () => { setMode('atemschutz'); setPanel(null) },
      pendenzen: showVerlaufRow,
      media: () => setOfflineReadyOpen(true),
    }
    /* ⚠️ The Einsatzende is PRE-FILLED with «jetzt» (owner's pick): «Zeiten» stood open on
       almost every close because nothing ever set it, and the answer is nearly always «now».
       Shown as already set in the step's own place on the list (a tap changes it); written with the
       close (below), on the server clock. Only for a caller that may write the Rapport.
       ⚠️ Closing-only: the print's «Angaben fehlen noch» does not pre-fill (printing sets no
       Einsatzende), its row is open like the others (ReportPreflight · startOutput). */
    const pendingEnde = patchReportMeta && !reportMeta.endedAt ? serverNowIso() : null
    /* ⚠️ An Einsatzende the Rapport already holds STAYS, and the sheet says so (owner pick UX
       journeys B3·20, 25.11.2026): «… und das Einsatzende festgehalten» on a re-close read as if
       the close moved it, and «Alle Einsätze» did move to the close then. «Das Einsatzende bleibt
       25.11. 14:27 – wie im Rapport.»; «wieder» when the Einsatz was closed before. */
    const keptEnde = reportMeta.endedAt ? fieldWhen(reportMeta.endedAt, new Date(incidentMeta.started_at ?? reportMeta.endedAt).getFullYear()) : ''
    const confirmMsg = keptEnde
      ? fillTemplate(incidentMeta.closed_at ? A.confirmMsgKeepAgain : A.confirmMsgKeep, { t: keptEnde })
      : A.confirmMsg
    /* The rows and their order are the ONE list both confirms read (lib/abschlussOpen ·
       abschlussSheet). ⚠️ Every row is a LINK, and only that (owner, 11.11.2026: no one-tap
       answers): naming a gap on the last screen before the Akte closes and leaving the operator
       to hunt for it is the failure the «noch offen» chips fixed on the sheet itself. Tapping one
       resolves the ask false — going there is not going ahead. */
    // a Trupp still out counts as open for the WORDING, the way a missing Angabe does: the
    // message and the button both have to say that something is being closed over
    const { items, anyOpen } = abschlussSheet(abschlussOpenPoints(abschlussMissing, inside.length > 0 ? 0 : truppsStillOut, media.pendingCount, {
      noReport: !madeAt,
      reportBeforeNachtrag: reportBeforeNachtrag ? madeAt : undefined,
      pendenzen: pendenzenRef.current,
    }), go,
      pendingEnde ? { zeiten: abschlussEndeItem(pendingEnde, () => go.step('zeiten')) } : undefined)
    const { title, started_at: startedAt } = incidentMeta
    const subject = title && startedAt ? einsatzSubject({ title, started_at: startedAt, is_exercise: !!incidentMeta.is_exercise }) : undefined
    const askCrew = (which: NonNullable<typeof lastAsked>, spec: Pick<ConfirmSpec, 'title' | 'message' | 'items' | 'confirmLabel'>) => {
      const isConfirm = crewConfirms && which === lastAsked
      /* the stand-down answer is not the close (owner pick UX journeys B2·15, 25.11.2026): the line
         over the buttons says the Einsatz closes only at the next question */
      const next = which === 'registered' && standDownTrupps ? A.registeredNext : ''
      const note = [standDownTrupps ? '' : A.boardNotYours, next, isConfirm ? confirmMsg : ''].filter(Boolean).join(' ')
      const ask = {
        ...spec,
        /* ⚠️ The question that IS the confirm shows what the confirm showed (lead review of FLOW.4,
           13.11.2026): the open Mindestangaben and the uploads still on this device, as the same
           link rows, under the crews. Dropping the second sheet must not drop the last look at them. */
        items: isConfirm ? [...(spec.items ?? []), ...items] : spec.items,
        // the one sentence that says what the close does to the crews stands alone, in ink
        noteLead: which !== 'registered' ? A.watchEnds : undefined,
        note: note || undefined,
        subject,
        cancelLabel: appConfig.copy.cancel,
      }
      return standDownTrupps
        ? confirmDialog({ ...ask, altLabel: A.registeredToBoard, safeAnswer: 'alt' })
        : confirmDialog({ ...ask, safeAnswer: 'cancel' })
    }
    const az = appConfig.copy.atemschutz
    if (notfall.length > 0) {
      const nf = az.notfall
      const answer = await askCrew('notfall', {
        title: nf.abschlussTitle,
        message: fillTemplate(nf.abschlussMsg, { list: notfall.map((t) => fillTemplate(nf.who, { name: truppLogName(t) })).join(', ') }),
        confirmLabel: nf.abschlussClose,
      })
      if (answer === 'alt') { setMode('atemschutz'); setPanel(null); return false }
      if (answer !== true) return false
    }
    if (inside.length > 0) {
      const answer = await askCrew('inside', {
        ...insideAbschlussSpec(inside),
        confirmLabel: A.insideClose,
      })
      if (answer === 'alt') { setMode('atemschutz'); setPanel(null); return false }
      if (answer !== true) return false
    }
    let standDown: string[] = []
    if (registered.length > 0) {
      const answer = await askCrew('registered', {
        // every question of the chain carries a title (owner review 26.09.2026)
        title: A.registeredTitle,
        message: registeredAbschlussMessage(registered),
        // the button names the Trupp and says «weiter» (B2·15): «#2 nicht eingesetzt – weiter»
        confirmLabel: !standDownTrupps ? A.insideClose
          : registered.length === 1 ? fillTemplate(A.registeredStandDown, { who: typeof registered[0].no === 'number' ? `#${registered[0].no}` : registered[0].name.trim() })
          : fillTemplate(A.registeredStandDownMany, { n: registered.length }),
      })
      if (answer === 'alt') { setMode('atemschutz'); setPanel(null); return false }
      if (answer !== true) return false
      if (standDownTrupps) standDown = registered.map((t) => t.id)
    }
    // …asked only when no crew question already was the confirm (FLOW.4, above)
    const ok = crewConfirms || await confirmDialog({
      title: A.confirmTitle,
      message: anyOpen ? P.exportIncompleteLead : confirmMsg,
      items,
      note: anyOpen ? confirmMsg : undefined,
      subject,
      // the button names what is actually about to happen — closing an Einsatz with open points
      // is allowed, and the label is where that is said out loud
      confirmLabel: anyOpen ? A.confirmAnyway : A.confirmBtn,
      /* ⚠️ …and with open points the SAFE answer is the focused, filled one (staging r2, N6,
         25.09.2026): after the crews question, an Enter on this list closed the Einsatz with
         people still missing. «Zurück» is the default, «Trotzdem abschliessen» the quiet
         choice. With nothing open, «Abschliessen» stays the primary — that is what the operator
         came here to do. (The Suche's own first question sits above this one, in its PR.) */
      cancelLabel: anyOpen ? A.confirmBack : appConfig.copy.confirm.cancel,
      safeAnswer: anyOpen ? ('cancel' as const) : undefined,
    })
    if (!ok) return false
    // ⚠️ The demo refuses the close (useIncidentLifecycle · completeRapport) – and refuses it HERE,
    // before anything below is written: the pre-filled Einsatzende and Einsatzleiter used to land
    // first, leaving an open Einsatz with an Ende and one «offen» fewer in its Rapport (show run, 23.11.2026)
    if (isDemoMode()) { toast(appConfig.copy.demo.actionBlocked, { icon: 'info' }); return false }
    // the pre-filled Einsatzende and the shown Einsatzleiter become the record's with the close —
    // one write, one task for React to commit it, so the handover's flush carries it
    // (useIncidentLifecycle · completeRapport flushes the sync). The Einsatzleiter also goes onto
    // the Anwesenheit in that task, as a pick in the field would have put them there.
    // said on every door: the uploads below can take a while on a weak link
    closing.current = toast(A.closing, { icon: 'archive', sticky: true })
    const fill: Partial<ReportMeta> = {
      ...(pendingEnde ? { endedAt: pendingEnde } : {}),
      ...(patchReportMeta && pendingEl ? { einsatzleiter: pendingEl } : {}),
    }
    if (patchReportMeta && Object.keys(fill).length) {
      patchReportMeta(fill)
      if (fill.einsatzleiter) fileEinsatzleiterAtClose?.(fill.einsatzleiter)
      await new Promise((r) => setTimeout(r, 0))
    }
    // From the confirm to the close's answer, every row this device writes is the Abschluss's
    // own (staging r6, F3): marked so, it prints as part of the close, not as a Nachtrag. (The
    // two drains below cannot throw; the close's own answer lifts the mark either way.)
    markClosing?.(true)
    if (standDown.length && standDownTrupps) {
      standDownTrupps(standDown)
      // one task for React to commit the Trupps, so the save queue holds the stand-down before
      // the handover flushes it (useIncidentLifecycle · completeRapport flushes the sync, then archives)
      await new Promise((r) => setTimeout(r, 0))
    }
    /* ⚠️ Closing over a crew still inside wrote NOTHING (staging r3 F4): the record ended with two
       open sorties and no word that the Abschluss had gone over them. One row per crew, read off
       the Trupps as they stand NOW — the Rapport ends each open sortie at the close with the same
       words (reportPdfDirect · cycleEndAtClose). Still no Austritt: nobody reported one. */
    const insideNow = truppsRef.current.filter(truppStillDeployed)
    if (insideNow.length && noteInsideAtClose) {
      noteInsideAtClose(insideNow)
      await new Promise((r) => setTimeout(r, 0)) // committed before the handover flushes
    }
    const notfallNow = truppsRef.current.filter(truppInNotfall)
    if (notfallNow.length && noteNotfallAtClose) {
      noteNotfallAtClose(notfallNow)
      await new Promise((r) => setTimeout(r, 0))
    }
    // ⚠️ Drain the media queue FIRST, from here. The Abschluss closes the incident and App then
    // drops what has already gone up (clearUploadedMedia) — and an upload also has to patch its
    // Verlauf row's blob: URL to the server one (useMediaQueue · onUploaded), which needs this
    // workspace and its journal store, both gone after the handover.
    await media.flush().catch(() => {})
    await flushOutboxes?.().catch(() => {})
    // …and the answer is the REAL outcome, not the firing of the request: App reports whether
    // the close went through, so the Rapport's kept scroll position survives a failed Abschluss
    // (offline, server error) instead of being forgotten for an Einsatz that is still open.
    // …with what the receipt on the launcher says (components/ClosedReceiptMeldung, UX pick B2·13):
    // the Einsatzende kept or just written, and the paper's time (none when it predates the Nachtrag)
    return onCompleteRapport({
      endedAt: reportMeta.endedAt ?? pendingEnde ?? undefined,
      reportMadeAt: reportBeforeNachtrag ? undefined : madeAt,
    }).finally(() => markClosing?.(false))
  // requestReportStep is a module-level loader of the caller's — stable, so naming it changes nothing
  }, [abschlussMissing, incidentMeta, reportMeta.endedAt, madeAt, reportBeforeNachtrag, truppsStillOut, showVerlaufRow, media, onCompleteRapport, setMode, setPanel, setOfflineReadyOpen, requestReportStep, standDownTrupps, noteInsideAtClose, noteNotfallAtClose, flushOutboxes, markClosing, patchReportMeta, pendingEl, fileEinsatzleiterAtClose])

  // ⚠️ One identity that always asks about the Einsatz as it stands NOW (23.12.2026): the print's
  // toast keeps the door of the press for minutes, and that one still knew a paper which a
  // correction had made old – its sheet did not list «Rapport noch nicht erstellt».
  const latest = useLatest(confirmNow)
  // One close at a time: a second press while the first runs gets that one's answer
  const underWay = useRef<Promise<boolean> | null>(null)
  const confirmAndComplete = useCallback(() => {
    underWay.current ??= latest.current().finally(() => {
      underWay.current = null
      if (closing.current !== null) dismissToast(closing.current)
      closing.current = null
    })
    return underWay.current
  }, [latest])

  return { abschlussMissing, truppsStillOut, azFrozenAt, azMonitoring, confirmAndComplete }
}
