// Station capture (/e/<token>). Pick an incident, or open the single current one.
// The four destinations share one workspace and the tablet's completion rules. The
// sidebar and phone dock share navigation, and each destination says what it still misses.
// Both outputs need explicit confirmation, even when the printer is one tap away.

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import { useScreenBack } from '../lib/useScreenBack'
import { appConfig } from '../config/appConfig'
import { applyCaptureConfig, getDeploymentConfig } from '../lib/deploymentConfig'
import { scrollBehavior } from '../lib/reducedMotion'
import { fillTemplate, stripUnprintable, compareText, fmtWhen, formatTime } from '../lib/format'
import { Icon, IconSprite } from '../lib/icons'
import { Button } from '../components/Button'
import { cx } from '../lib/cx'
import { matchesQuery, searchQuery } from '../lib/search'
import { EinsatzRow } from '../components/EinsatzRow'
import { ListCard, ListGroup } from '../components/ListRow'
import { NoticePage } from '../components/NoticePage'
import { Splash } from '../components/Splash'
import { ShellLoader } from '../components/ShellLoader'
import { currentLineFor, mittelLineCount, visibleMittel } from '../lib/mittel'
import { missingSteps, type AbschlussFacts, type AbschlussStep } from '../lib/abschluss'
import { isPresent } from '../lib/attendanceIntervals'
import { addPartnerOrg } from '../lib/partnerOrgs'
import { Overlays, toast, undoToast } from '../lib/ui'
import { Overlay } from '../lib/overlays'
import { capturePrintTransport, enqueuePrint, fetchPrintStatus, PrintUnclear, type PrintRelayStatus } from '../lib/printRelay'
import { trackPrintJob } from '../lib/printJobToast'
import type { AttendanceEntry, MittelEntry } from '../types'
import type { PartnerContact, ReportMeta } from '../lib/workspace'
import { Combo } from '../components/Combo'
import { DateTimeField } from '../components/TimeField'
import { fahrzeugRows, gruppenRows } from '../lib/alarmzeiten'
import { serverNow, serverNowIso } from '../lib/serverClock'
import { incidentDays } from '../lib/zeitplanFormat'
import type { IncidentMeta, Workspace } from '../lib/incidents'
import {
  CaptureError, UnconfirmedSave, attendanceForTypedName, autoOpenTarget, captureApi, isCurrentCapture,
  isBeyondPoster, isNetworkFailure, nextGuestId, onServerTime, saveAction, unsentLines, type AttendanceUndo, type CaptureAction, type CapturePerson,
} from '../lib/captureClient'
import { isRefusedStatus } from '../lib/api'
import { useAttempt } from '../lib/useAttempt'
import { withTimeout } from '../lib/withTimeout'
import {
  clearDraft, keptDrafts, loadDraft, loadLost, makeDebouncedFlush, noteTitle, saveDraft, saveLost, serverSkewMinutes, titleOf,
  type DebouncedFlush, type LostEntry,
} from '../lib/captureDraft'
import { afterOwnSave, failedIncidents, loadFailed, saveFailed, stillOpen, type FailedSave } from '../lib/captureFailed'
import { rebasedPatch } from '../lib/captureRetry'
import { serialQueue } from '../lib/serialQueue'
import { newId } from '../lib/ids'
import { PersonenSection } from './PersonenSection'
import { useKeyboardInset } from '../lib/useKeyboardInset'
import { useMediaQuery } from '../lib/useIsPhone'
import { useResumingPoll } from '../lib/useResumingPoll'
import { MaterialSection, type MatProbe } from './MaterialSection'
import { ZeitenSection } from './ZeitenSection'
import { AngabenSection, type TextField } from './AngabenSection'
import { GoneNotice, LostEntries } from './GoneNotice'
import { captureOpenDays, draftLine } from './goneEntries'
import { PartnerSection } from './PartnerSection'
import { FieldLabel, NoneAnswer } from './RapportPart'
import { BeilagenSection } from './BeilagenSection'
import { lostPhotoLine, useWaitingPhotos } from '../lib/useWaitingPhotos'

const tokenFromPath = (): string | null => {
  const m = /^\/e\/([A-Za-z0-9_-]{8,})\/?$/.exec(window.location.pathname)
  return m ? m[1] : null
}

// cross-visibility poll cadence: only runs while the KP latch is still false (once true it's
// latched for good), and skips hidden tabs — the common case needs zero polls (initial list)
const KP_POLL_MS = 45_000
type Page = 'personen' | 'material' | 'rapport' | 'abschluss'
const TEXT_FIELDS: TextField[] = ['kontaktperson', 'kontaktpersonTelefon', 'summary']
/** the draft of an Organisation that was typed but not added yet */
const PARTNER_FIELD = 'partner'

/** The tablet's «Zeiten» step asks for Einsatzende. Alarm and turnout times are separate. */
const STEP_TARGET = {
  zeiten: 'abschluss',
  anwesenheit: 'personen',
  mittel: 'material',
  einsatzleiter: 'rapport',
  kontaktperson: 'rapport',
  kurzbericht: 'rapport',
  rueckmeldung: 'abschluss',
  // ⚠️ The poster cannot settle a divergence and must not pretend to (04.09.). The two values
  // and the choice between them live on the Rapport, where the person closing the Einsatz is
  // sitting; a chip here would open the Personen list and point at nothing. It lands on the
  // list the divergence is ABOUT, which is the honest floor — and `openConflicts` is never
  // handed to this page's facts, so the chip does not appear here at all.
  abweichungen: 'personen',
} as const satisfies Record<AbschlussStep, Page>
/** …and the steps that land on a FIELD, which is where the cursor belongs. Anwesenheit and
 *  Material land on a list instead, and focusing their search box would raise the keyboard
 *  over the rows the chip just scrolled to. */
const STEP_FOCUS = new Set<AbschlussStep>(['zeiten', 'einsatzleiter', 'kontaktperson', 'kurzbericht', 'rueckmeldung'])

// «Übung» reaches the poster exactly like a real Einsatz — the badge is what keeps a drill
// (or a test run before a rollout) from being ticked off as the real thing. Same amber
// token as the tablet's switcher/history badge, so it reads the same on both surfaces.
const ExerciseBadge = () => <span className="cv-badge-exercise">{appConfig.copy.exerciseBadge}</span>

/** Why the page did not load. A poster the server does not know (any more) says so, and no second try
 *  helps. Another refusal keeps the server's own sentence; any other failure passes. */
interface LoadError {
  message: string
  hint?: string
  /** the server said no, so asking again by itself brings nothing */
  refused: boolean
  /** …and neither does «Erneut versuchen» */
  final?: boolean
}
const loadError = (e: unknown): LoadError => {
  const c = appConfig.copy.capture
  if (!(e instanceof CaptureError) || !isRefusedStatus(e.status)) return { message: c.loadFailedOffline, refused: false }
  return e.status === 401 || e.status === 403 || !e.message ? invalidPoster() : { message: e.message, refused: true }
}
const invalidPoster = (): LoadError => {
  const c = appConfig.copy.capture
  return { message: c.invalid, hint: c.invalidHint, refused: true, final: true }
}

/** Failed taps in words, for the crew to add at the tablet. */
const lostLines = async (taps: Pick<FailedSave, 'action' | 'seen' | 'answered'>[]): Promise<string[]> =>
  [...new Set((await Promise.all(taps.filter((f) => !f.answered).map((f) => unsentLines(f.seen, f.action)))).flat())]

/** The open Einsatz: the four pages and every save. One per Einsatz (`key` = its id), so what is
 *  typed, pending or not saved belongs to THIS Einsatz and ends with it. */
function CaptureForm({ token, incident, ws, setWs, roster, skewLine, lost, addLost, onGone, onBack }: {
  token: string
  incident: IncidentMeta
  ws: Workspace | null
  /** the saved state of THIS Einsatz – also from a save that outlives the form («Rückgängig» on a message) */
  setWs: (workspace: Workspace) => void
  roster: CapturePerson[]
  skewLine: ReactNode
  /** the entries of this Einsatz that did not arrive; the page keeps them, also after this form is gone */
  lost: string[]
  addLost: (lines: string[]) => void
  /** the poster no longer reaches this Einsatz, whatever the list read before says */
  onGone: () => void
  onBack: () => void
}) {
  const C = appConfig.copy.capture
  const [busy, setBusy] = useState(false)
  // Every tap that did not reach the server, oldest first, until «Erneut versuchen» sent it. This
  // phone holds the only copy, so the list survives a reload (lib/captureFailed); `kept` is the
  // same list for the async paths, which outlive a render.
  const [failures, setFailures] = useState(() => loadFailed(sessionStorage, incident.id))
  const kept = useRef(failures)
  const keep = (change: (old: FailedSave[]) => FailedSave[]) => {
    // a save that ends after the form was left adds to what is stored, not to its own old list
    const next = change(left.current ? loadFailed(sessionStorage, incident.id) : kept.current)
    kept.current = next
    saveFailed(sessionStorage, incident.id, next)
    setFailures(next)
  }
  const failed = failures[0]
  // …nor a text that did not reach the server: a tap that failed shows on its row, but the text
  // stands in its field as if it were saved. A Kurzbericht lost its banner to the next good tap
  // and printed empty (22.12.2026).
  const [textFailed, setTextFailed] = useState<FailedSave['reason'] | null>(null)
  const [page, setPage] = useState<Page>('personen')
  const [undo, setUndo] = useState<AttendanceUndo | null>(null)
  const [metaWrites, setMetaWrites] = useState(0)
  /** the server no longer reaches this Einsatz from the poster: the form gives way to a notice with
   *  every entry that did not arrive (`lost`), so none is lost without a word */
  const [gone, setGone] = useState(false)
  /** true when `e` says so – with the entry that hit it, and those that failed before it */
  const noteGone = (e: unknown, action?: CaptureAction): boolean => {
    const cause = e instanceof UnconfirmedSave ? e.cause : e
    if (!isBeyondPoster(cause)) return false
    setGone(true)
    onGone()
    const taps = [...kept.current, ...(action ? [{ action, seen: ws }] : [])]
    kept.current = []
    // the stored taps go only once their words are on the notice
    void lostLines(taps).then((lines) => { addLost(lines); saveFailed(sessionStorage, incident.id, []) })
    return true
  }
  // Keep the dock on short landscape screens and leave space for the form beside the rail.
  const wide = useMediaQuery('(min-width: 760px) and (min-height: 521px)')
  const keyboard = useKeyboardInset(true)
  const [search, setSearch] = useState('')
  // «Erfasste» — everybody who has come or gone, i.e. every name already ticked off. Half an
  // hour into an Einsatz the question stops being «who is on the Mannschaft» and becomes «who
  // have I got so far», and answering it meant scrolling a 60-name roster looking for tinted
  // rows. A checkmark toggle beside the search box, ANDed with it like the tablet's facets.
  const [onlyRecorded, setOnlyRecorded] = useState(false)
  const [matSearch, setMatSearch] = useState('')
  const [partnerDraft, setPartnerText] = useState(() => loadDraft(sessionStorage, incident.id, PARTNER_FIELD) ?? '')
  const setPartnerDraft = (text: string) => {
    setPartnerText(text)
    if (text) saveDraft(sessionStorage, incident.id, PARTNER_FIELD, text)
    else clearDraft(sessionStorage, incident.id, PARTNER_FIELD)
  }
  // Pin the search just below the variable-height incident header.
  useEffect(() => {
    const head = document.querySelector<HTMLElement>('.cv-head')
    if (!head) return
    const set = () => document.documentElement.style.setProperty('--cv-head-h', `${head.offsetHeight}px`)
    set()
    const ro = new ResizeObserver(set)
    ro.observe(head)
    return () => ro.disconnect()
  }, [])
  // cross-visibility: the KP tablet has opened this incident (editor_opened_at latch) — the
  // full rapport (incl. Lageskizze) will come from there, so printing here is optional
  // (seeded from the list row – the common case, KP already on it, needs zero polls)
  const [kpActive, setKpActive] = useState(incident.editor_opened_at != null)
  const showPage = (next: Page) => {
    setPage(next)
    window.scrollTo(0, 0)
  }

  /** Each missing step opens its page, then points to the actual field. */
  const jumpToStep = (step: AbschlussStep) => {
    const target = STEP_TARGET[step]
    if (target === 'personen') { setSearch(''); setOnlyRecorded(false) }
    if (target === 'material') setMatSearch('')
    showPage(target)
    // A list is its whole page, which now stands at its top: nothing to scroll to, and a ring
    // would frame all of it.
    if (!STEP_FOCUS.has(step)) return
    // Wait for the selected page to mount.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-step="${step}"]`)
      if (!el) return
      const head = document.querySelector<HTMLElement>('.cv-head')
      el.style.scrollMarginTop = `${(head?.offsetHeight ?? 0) + 8}px`
      el.scrollIntoView({ behavior: scrollBehavior(), block: wide ? 'nearest' : 'start' }) // beside the form a field in sight stays where it is; on the phone it goes above the keys
      el.classList.remove('cv-flash')
      void el.offsetWidth // restart the animation when the same chip is tapped twice
      el.classList.add('cv-flash')
      window.setTimeout(() => el.classList.remove('cv-flash'), 2000)
      el.querySelector<HTMLElement>('textarea, input, button')?.focus({ preventScroll: true })
    }))
  }

  const pollGone = useEffectEvent(noteGone) // the poll outlives renders
  // freshness poll for the KP latch — ONLY while it's still false (latched forever once
  // true), paused while the tab is hidden; a transient failure just waits for the next tick
  useEffect(() => {
    if (kpActive) return
    let alive = true
    const check = async () => {
      if (document.hidden) return
      try {
        const { kp_active } = await captureApi.status(token, incident.id)
        if (alive && kp_active) setKpActive(true)
      } catch (e) { if (alive) pollGone(e) /* else transient — the next tick retries */ }
    }
    const t = setInterval(() => void check(), KP_POLL_MS)
    return () => { alive = false; clearInterval(t) }
  }, [token, incident.id, kpActive])

  // every mutation: fresh-read + apply + PUT (409-safe) via saveAction, then mirror locally.
  // Returns the saved blob so callers can toast the ACTUAL saved state, or null on failure.
  /** Beilagen already on this incident (the poster sees them because `attachments` is one of
   *  the capture keys — the same list the KP tablet shows). */
  const attachments = (ws?.attachments as { id: string; url: string; caption?: string }[] | undefined) ?? []
  /** Photos stay on the phone until their Beilage is saved (lib/useWaitingPhotos). The row is written only
   *  after the upload – a Beilage without a file behind it would print as a gap. */
  const photos = useWaitingPhotos({
    token, incidentId: incident.id,
    // not a tap to repeat: the photo's own receipt asks again
    link: ({ id, url }) => lane(async () => took(await saveAction(token, incident.id, { kind: 'addAttachment', id, url, arrived: true }))),
    onGone: (e, files) => { if (noteGone(e)) addLost(files.map(lostPhotoLine)) },
  })
  const uploading = photos.sending
  const saveError = failed?.reason ?? textFailed ?? (uploading ? null : photos.failed)
  const addBeilagen = async (files: File[]) => {
    if (!uploading && files.length && !await photos.add(files)) toast(C.beilagenFailed, { icon: 'warn', tone: 'fail' })
  }

  /** «Entfällt» and a value are two answers to the same question — resolve the contradiction on
   *  every meta write, the same invariant the tablet's saveReportMeta applies (lib/report ·
   *  normalizeReportMeta). Dynamically imported like this file's other lib/report callers, so
   *  the poster bundle keeps its lazy split. */
  const normalizedMetaPatch = async (patch: Partial<ReportMeta>): Promise<Partial<ReportMeta>> => {
    const { normalizeReportMeta } = await import('../lib/report')
    const now = latest.current
    return normalizeReportMeta(patch, (now?.reportMeta as ReportMeta | undefined) ?? {},
      { mittelCount: mittelLineCount((now?.mittel as MittelEntry[] | undefined) ?? []) })
  }
  /** the record as last read – several retries run within one render */
  const latest = useRef(ws)
  const latestRev = useRef(0)
  /** Typed texts and material counts do not wait for a tap's save, so an older answer can come last:
   *  it does not replace the newer record. */
  const took = ({ workspace, rev }: { workspace: Workspace; rev: number }) => {
    if (rev < latestRev.current) return
    latestRev.current = rev
    latest.current = workspace
    setWs(workspace)
  }

  /** the form has been left – a save still running (a text field, an «Rückgängig» tapped on the list
   *  or in the next Einsatz) writes to its own Einsatz, but its banner is gone */
  const left = useRef(false)
  useEffect(() => { left.current = false; return () => { left.current = true } }, [])

  /** Why a save failed – said at once when the banner is gone with the form. */
  const failureReason = (cause: unknown): FailedSave['reason'] => {
    const reason = !navigator.onLine || isNetworkFailure(cause) ? 'offline' : 'error'
    if (left.current) toast(reason === 'offline' ? C.saveFailedOffline : C.saveFailed, { icon: 'warn', tone: 'fail', kind: 'capture-left' })
    return reason
  }
  /** Keep a failed tap for «Erneut versuchen». A newer tap on the same thing replaces an older one. */
  const rememberFailure = (action: CaptureAction, error: unknown, retry?: FailedSave, on = ws) => {
    const cause = error instanceof UnconfirmedSave ? error.cause : error
    const pending = error instanceof UnconfirmedSave ? error.write : retry?.pending
    const reason = failureReason(cause)
    if (retry) {
      keep((old) => old.map((f) => f.id === retry.id ? { ...f, pending, reason } : f))
      return
    }
    const at = pending?.at ?? serverNowIso()
    keep((old) => [...stillOpen(old, on, action, at), { id: newId('tap'), action, reason, seen: on, at, pending }])
  }
  /** `action` is on the server: it answers what it answers, and every other failed tap stays. */
  const acknowledge = (action: CaptureAction, undo?: AttendanceUndo, retry?: FailedSave, on = ws) => {
    if (!kept.current.length) return
    const at = serverNowIso()
    keep((old) => (retry ? old.filter((f) => f.id !== retry.id) : stillOpen(old, on, action, at)).map((f) => afterOwnSave(f, action, retry ? retry.seen : on, at, undo)))
  }

  /** One save after the other, in the order they were made: one made while another runs waits for it. */
  const [lane] = useState(serialQueue)
  const run = (action: CaptureAction, retry?: FailedSave): Promise<Workspace | null> => {
    const seen = latest.current // what `action` was made on: the saves before it move the record on
    return lane(() => save(action, seen, retry))
  }
  const save = async (made: CaptureAction, seen: Workspace | null, retry?: FailedSave): Promise<Workspace | null> => {
    setBusy(true)
    const on = latest.current
    const action = made.kind === 'setMeta' && !retry && on !== seen
      ? { ...made, patch: rebasedPatch((seen?.reportMeta as ReportMeta | undefined) ?? {}, made.patch, (on?.reportMeta as ReportMeta | undefined) ?? {}) } : made
    try {
      const send = action.kind === 'setMeta' ? { ...action, patch: await normalizedMetaPatch(action.patch) } : action
      const answer = await saveAction(token, incident.id, send, retry?.pending, retry)
      const { workspace, stale, skipped, undo: inverse } = answer
      took(answer)
      if (stale) {
        if (retry) keep((old) => old.filter((f) => f.id !== retry.id))
        if (action.kind === 'restoreAttendance') setUndo(null)
        const text = retry && !('personId' in action) && !('pick' in action)
          ? fillTemplate(C.entryChanged, { entry: (await unsentLines(retry.seen, action)).join(' · ') }) : C.attendanceChanged
        toast(text, { icon: 'warn', tone: 'fail' })
        return null
      }
      if (skipped) {
        keep((old) => old.filter((f) => f.id !== retry?.id))
        return workspace
      }
      acknowledge(send, inverse, retry, on)
      if (action.kind === 'restoreAttendance') setUndo(null)
      else if (inverse) setUndo(inverse)
      return workspace
    } catch (e) {
      // a timed-out/aborted request reads like no signal, not like a server fault
      if (e instanceof UnconfirmedSave && !retry?.pending) setUndo(null)
      if (!noteGone(e, retry ? undefined : action)) rememberFailure(action, e, retry, on)
      return null
    } finally { setBusy(false) }
  }
  /** «Erneut versuchen»: every failed tap in the order it was made, then the typed texts. Without
   *  a connection the first one is enough to know. */
  const retryAll = async () => {
    for (const { id } of kept.current) {
      const f = kept.current.find((k) => k.id === id) // as the retries before it left it
      if (f) await run(f.action, f)
      if (kept.current.find((k) => k.id === id)?.reason === 'offline') return
    }
    if (textFailed) await sendTyped()
    if (photos.failed) await photos.send()
  }

  // memoized because the roster filter below depends on it: the `?? {}` fallback mints a fresh
  // object on every render, which would make that useMemo recompute on every keystroke anywhere
  // on the page
  const attendance = useMemo(
    () => (ws?.attendance as Record<string, AttendanceEntry> | undefined) ?? {}, [ws],
  )
  const mittel = (ws?.mittel as MittelEntry[] | undefined) ?? []
  const rm = (ws?.reportMeta as ReportMeta | undefined)

  /** Partnerorganisationen on this incident, and the station's own list to pick from. Rides
   *  `reportMeta.partnerContacts` — the same field the tablet writes and the Rapport prints. */
  const partners: PartnerContact[] = rm?.partnerContacts ?? []
  const partnerOrgs = getDeploymentConfig().report?.partnerOrgs ?? []
  /** One row per organisation — the station's whole list, ticked or not, then anything recorded
   *  that is not on it. Same model as the Rapport sheet, so the poster asks the same question. */
  const partnerRows = useMemo(() => {
    const key = (o?: string) => (o ?? '').trim().toLowerCase()
    const rows: { org: string; i: number; custom: boolean }[] =
      partnerOrgs.map((org) => ({ org, i: partners.findIndex((p) => key(p.org) === key(org)), custom: false }))
    partners.forEach((p, i) => {
      if (!partnerOrgs.some((o) => key(o) === key(p.org))) rows.push({ org: p.org ?? '', i, custom: true })
    })
    return rows
  }, [partnerOrgs, partners])
  /** Type-to-create, the same motion and the same rule as on the Rapport sheet: the typed name
   *  IS the row, and one the station's list carries ticks THAT row instead of standing a second
   *  one beside it (lib/partnerOrgs · addPartnerOrg). */
  const addPartner = (typed: string) => {
    const next = addPartnerOrg(partners, stripUnprintable(typed))
    if (!next) return
    void run({ kind: 'setMeta', patch: { partnerContacts: next } })
  }
  const commitPartner = () => {
    if (!partnerDraft.trim()) return
    addPartner(partnerDraft)
    setPartnerDraft('')
  }
  const savePartner = (i: number, over: Partial<PartnerContact>) => {
    const next = partners.map((p, j) => (j === i ? { ...p, ...over } : p))
    if (JSON.stringify(next) === JSON.stringify(partners)) return
    void run({ kind: 'setMeta', patch: { partnerContacts: next } })
  }
  // a removal says so, with the way back (duck sweep FEEDBACK.3) – the field echoes are gone
  const removePartner = (i: number) => {
    const before = partners
    void run({ kind: 'setMeta', patch: { partnerContacts: partners.filter((_, j) => j !== i) } }).then((ok) => {
      if (ok) undoToast(fillTemplate(C.mittelRemoved, { label: before[i].org }), () => { void run({ kind: 'setMeta', patch: { partnerContacts: before } }) }, undefined, { glyph: 'trash' })
    })
  }
  const removeBeilage = (a: { id: string; url: string; caption?: string }) => {
    void run({ kind: 'removeAttachment', id: a.id }).then((ok) => {
      if (ok) undoToast(C.beilageRemoved, () => { void run({ kind: 'addAttachment', id: a.id, url: a.url, caption: a.caption }) }, undefined, { glyph: 'trash' })
    })
  }

  const endedAt = rm?.endedAt
  const kontaktperson = rm?.kontaktperson
  const kontaktTel = rm?.kontaktpersonTelefon
  const presentCount = Object.values(attendance).filter(isPresent).length

  // meta saves from the debounced fields bypass run()'s global busy gate: a flush
  // must neither drop text nor disable the field mid-typing (per-field ordering comes
  // from each field's chained flusher)
  const flushMeta = async (
    patch: Partial<ReportMeta>,
    failed = (e: unknown) => { if (!noteGone(e, { kind: 'setMeta', patch })) rememberFailure({ kind: 'setMeta', patch }, e) },
  ): Promise<boolean> => {
    setMetaWrites((n) => n + 1)
    try {
      // same «entfällt» normalization as run() — this is the second of the two meta funnels
      const action = { kind: 'setMeta' as const, patch: await normalizedMetaPatch(patch) }
      took(await saveAction(token, incident.id, action))
      acknowledge(action)
      return true
    } catch (e) {
      failed(e)
      return false
    } finally { setMetaWrites((n) => n - 1) }
  }
  /** What was typed and is not on the server yet, the newest text of each field. */
  const typed = useRef<Pick<ReportMeta, TextField>>({})
  const textLane = useRef(Promise.resolve(true))
  /** Send all of it, one save after the other, so an old text never lands after a newer one. */
  const sendTyped = (): Promise<boolean> => {
    textLane.current = textLane.current.then(async () => {
      const sent = { ...typed.current }
      if (!Object.keys(sent).length) return true
      // a refused text keeps its draft, and the notice reads it from there
      const ok = await flushMeta(sent, (e) => { if (!noteGone(e)) setTextFailed(failureReason(e)) })
      if (!ok) return false
      for (const field of TEXT_FIELDS) {
        if (!(field in sent) || typed.current[field] !== sent[field]) continue
        delete typed.current[field]
        // …unless a newer text is being typed: that draft is its only copy
        if (loadDraft(sessionStorage, incident.id, field)?.trim() === (sent[field] ?? '')) clearDraft(sessionStorage, incident.id, field)
      }
      setTextFailed(null)
      return true
    })
    return textLane.current
  }
  const saveText = (field: TextField, text: string | undefined): Promise<boolean> => {
    if (!(field in typed.current) && (text ?? '') === (rm?.[field] ?? '')) return Promise.resolve(true)
    typed.current[field] = text
    return sendTyped()
  }

  const flushMetaRef = useRef(flushMeta)
  useEffect(() => { flushMetaRef.current = flushMeta }) // flushers outlive renders — call the fresh closure
  // Gerettete counts drive the shared <Stepper>: optimistic locally, debounced to one meta save
  // (± taps must feel instant; the network write coalesces). null = cleared → undefined in meta.
  const [gerettetePending, setGerettetePending] = useState<{ personen?: number | null; tiere?: number | null }>({})
  const [geretteteFlush] = useState(() => makeDebouncedFlush<{ personen?: number; tiere?: number } | undefined>(600, async (g) => {
    await flushMetaRef.current({ gerettete: g })
    setGerettetePending((p) => (p.personen ?? undefined) === g?.personen && (p.tiere ?? undefined) === g?.tiere ? {} : p)
  }))
  const savedPersonen = gerettetePending.personen !== undefined ? gerettetePending.personen : (rm?.gerettete?.personen ?? null)
  const savedTiere = gerettetePending.tiere !== undefined ? gerettetePending.tiere : (rm?.gerettete?.tiere ?? null)
  const setGerettete = (personen: number | null, tiere: number | null) => {
    setGerettetePending({ personen, tiere })
    const g: { personen?: number; tiere?: number } = {}
    if (personen != null) g.personen = personen
    if (tiere != null) g.tiere = tiere
    geretteteFlush.push(Object.keys(g).length ? g : undefined)
  }

  const catalogue = getDeploymentConfig().mittel?.catalogue ?? appConfig.mittel.catalogue
  const lines = useMemo(() => visibleMittel(mittel), [mittel])
  // catalogue for the picker: grouped by category, alphabetical inside — config order is
  // load-out order, which reads as random in a dropdown
  const catalogueGroups = useMemo(() => {
    const sorted = [...catalogue].sort((a, b) => compareText(a.label, b.label))
    const by = new Map<string, typeof sorted>()
    for (const c of sorted) {
      const k = c.category ?? ''
      const arr = by.get(k) ?? []
      arr.push(c)
      by.set(k, arr)
    }
    return [...by.entries()].sort(([a], [b]) => compareText(a, b))
  }, [catalogue])
  // catalogue search mirrors the Personen filter — filters across groups by label
  const shownGroups = useMemo(() => {
    const q = searchQuery(matSearch)
    if (!q) return catalogueGroups
    return catalogueGroups
      .map(([cat, items]) => [cat, items.filter((i) => matchesQuery(q, i.label))] as const)
      .filter(([, items]) => items.length > 0)
  }, [catalogueGroups, matSearch])
  /** The Mannschaft PLUS whoever is on this Einsatz without a roster row — a Gast typed into the
   *  search below, a Nachbarwehr, an AdF whose row never synced. Derived exactly like the app's
   *  (lib/guests): an attendance key no Person carries IS the guest. Without this a Gast recorded
   *  here would vanish from the very list they were just added to — and the tablet's guests would
   *  stay invisible on the poster. Guests come LAST; the roster keeps the server's order. */
  const rosterIds = useMemo(() => new Set(roster.map((p) => p.id)), [roster])
  const people = useMemo<CapturePerson[]>(() => {
    const guests = Object.entries(attendance)
      .filter(([id]) => !rosterIds.has(id))
      .map(([id, a]) => ({ id, display_name: a.displayNameSnapshot || id }))
    return guests.length ? [...roster, ...guests] : roster
  }, [roster, rosterIds, attendance])
  /** everybody with an attendance entry — anwesend AND gegangen: what the toggle answers is
   *  «wen habe ich schon abgehakt», and somebody who has left is abgehakt. */
  const recordedCount = people.filter((p) => attendance[p.id]).length
  const filteredRoster = useMemo(
    () => {
      // the one search fold (lib/search): «Mueller» finds Müller here as on the tablet
      const q = searchQuery(search)
      return people.filter((p) => (!q || matchesQuery(q, p.display_name)) && (!onlyRecorded || !!attendance[p.id]))
    },
    [people, search, onlyRecorded, attendance],
  )

  /* THE GAST DOOR (11.09.) — the poster's half of «suchen heisst erfassen». The search row is
   * also the entry field: a name the Mannschaft cannot answer is offered as a Gast under the
   * typed name, the same motion (and the same words) the Trupp form uses. Before this, somebody
   * not on the Mannschaftsliste could not be recorded on the poster AT ALL — the one surface
   * standing in the Magazin, where a Nachbarwehr walks in.
   * ⚠️ The row is gone the moment the typed name IS somebody already on the list or already
   * recorded: that person is one tap away above, and a second row under their own name is the
   * one outcome nobody means. What happens on a tap is decided in lib/captureClient
   * (attendanceForTypedName), so the key and the finger can never take two different people. */
  const typedName = search.trim()
  const guestOffer = typedName
    && !people.some((p) => p.display_name.trim().toLowerCase() === typedName.toLowerCase())
    ? typedName : ''
  const addGuest = async (name: string) => {
    const actions = attendanceForTypedName(name, roster, attendance, { id: nextGuestId(), vonIso: incident.started_at })
    if (!actions.length) return
    setSearch('') // the hits that answered «Kel» are not the way to the next person
    for (const action of actions) if (!(await run(action))) return
  }

  // --- material: the WHOLE catalogue as a stepper list (no picker — recognition over
  // recall; a 0 next to every item is faster and safer than a dropdown for the untrained
  // operator). ± on any row; going back to 0 tombstones with undo. Non-catalogue lines
  // (custom/tablet-sourced) append below so nothing recorded is ever hidden.
  // Steppers are OPTIMISTIC (2026-07-18): the count moves with the tap, the network flush
  // debounces ~600ms per line (chained, never concurrent per line), and a failed flush
  // reconciles the display back to the server value via the retry banner.
  const [matPending, setMatPending] = useState<Record<string, number>>({})
  const matFlushers = useRef(new Map<string, DebouncedFlush<{ probe: MatProbe; menge: number }>>())
  /** `flushMittel` of the last render, set below; the first flush comes 600 ms after a tap */
  const flushMittelRef = useRef<(key: string, probe: MatProbe, menge: number) => Promise<boolean>>(async () => false)
  /** Take a line's count to `menge`: a tap on ± and the «Rückgängig» of a removal alike. The undo
   *  goes this way and not through `run`, which drops a press while another save is under way – and
   *  the toast kept the `busy` of the moment it was made, so its undo could stay dead. */
  const setMenge = (key: string, probe: MatProbe, menge: number) => {
    setMatPending((p) => ({ ...p, [key]: menge }))
    let f = matFlushers.current.get(key)
    if (!f) {
      f = makeDebouncedFlush(600, (v: { probe: MatProbe; menge: number }) => flushMittelRef.current(key, v.probe, v.menge))
      matFlushers.current.set(key, f)
    }
    f.push({ probe, menge })
  }
  const flushMittel = async (key: string, probe: MatProbe, menge: number): Promise<boolean> => {
    // no `by`: the poster stopped asking who is recording (2026-08-15), so there is no name to
    // attribute a line to — the Verlaufszeile says «(QR)» and that is the whole truth of it
    const base = { kind: 'setMittel' as const, ...probe }
    const prev = currentLineFor(mittel, { ...probe })?.menge ?? 0
    try {
      took(await saveAction(token, incident.id, { ...base, menge }))
      acknowledge({ ...base, menge })
      setMatPending((p) => {
        if (p[key] !== menge) return p // newer taps queued — keep the optimistic count
        const rest = { ...p }; delete rest[key]; return rest
      })
      // a count taken to 0 is a removal and offers the way back; any other count is on the
      // stepper itself, so it says nothing (toast diet, 17.11.2026: 1→8 stacked eight pills)
      if (menge === 0 && prev > 0) {
        undoToast(fillTemplate(C.mittelRemoved, { label: probe.label }), () => { setMenge(key, probe, prev) }, undefined, { glyph: 'trash' })
      }
      return true
    } catch (e) {
      if (!noteGone(e, { ...base, menge })) rememberFailure({ ...base, menge }, e)
      setMatPending((p) => { const rest = { ...p }; delete rest[key]; return rest }) // reconcile to server truth
      return false
    }
  }
  useEffect(() => { flushMittelRef.current = flushMittel }) // flushers outlive renders — call the fresh closure
  const stepMittel = (key: string, probe: MatProbe, displayed: number, delta: number) => {
    const next = Math.max(0, displayed + delta)
    if (next !== displayed) setMenge(key, probe, next)
  }
  // recorded lines that are NOT a plain catalogue row (sourced from the tablet, or free labels)
  const extraLines = useMemo(() => {
    const ids = new Set(catalogue.map((c) => c.id))
    return lines.filter((l) => l.sourceId || l.sourceLabel || !l.materialId || !ids.has(l.materialId))
  }, [lines, catalogue])

  // data-only Rapport-PDF straight from the capture view: with no power user there was no
  // Kroki/plan anyway, so the direct PDF (personal/material/journal/meta) IS the rapport.
  // The heavy composer chunk loads on demand.
  const [pdfBusy, setPdfBusy] = useState(false)
  // printing NEVER blocks (form model 2026-07-17): whatever is still empty prints as a
  // labeled write-in field. The list just says so, as a nudge, not a gate — and it is the
  // SAME derivation the tablet's Rapport uses (lib/abschluss · missingSteps), because a
  // poster that counted three fields while the KP counted seven let a station tick the sheet
  // off and still meet an incomplete rapport the next morning.
  const missing = missingSteps({
    reportMeta: rm ?? {},
    attendanceCount: Object.keys(attendance).length,
    mittelCount: lines.length,
  } satisfies AbschlussFacts)
  /** The poster's Rapport, as the composer takes it — shared by the PDF download and the station
   *  printer so both put the identical document on paper. No Kroki, no plans: this page draws
   *  neither, and the full rapport comes off the KP tablet. */
  const captureReportArgs = async () => {
    // as it stands at the tap: a text saved while this waits is in neither of the two any more
    // ⚠️ without the alarm text: this page never shows it, so its Rapport does not print it either
    const meta = { ...rm, ...typed.current, alarmText: undefined, alarmiertAt: rm?.alarmiertAt ?? incident.started_at }
    const { defaultReportOptions } = await import('../lib/report')
    let events: import('../types').TimelineEvent[] = []
    // newest first, as the Rapport's own Verlauf hands it over – the report reads the Pendenzen
    // walking it backwards (lib/report), and the API lists oldest first (Sol review, K8)
    try { events = (await captureApi.journal(token, incident.id)).entries.map((e) => e.row).reverse() } catch { toast(C.reportNoJournal, { icon: 'warn', tone: 'warn' }) } // a PDF without Verlauf beats no PDF
    return {
      incident,
      draft: {
        meta,
        generatedAt: new Date().toISOString(),
        proof: { intact: null, checkedAt: new Date().toISOString(), offline: true },
        options: { ...defaultReportOptions, kroki: false, annotatedPlans: false, allPlans: false, atemschutz: false, auswertung: false },
      },
      trupps: [], attendance, events, plans: [], mittel,
      roster: roster.map((p) => ({ id: p.id, name: p.display_name })),
    }
  }
  const printRapport = async () => {
    if (pdfBusy) return
    setPdfBusy(true)
    try {
      const args = await captureReportArgs() // first: it takes the text at the tap
      const { downloadDirectReportPdf } = await import('../lib/reportPdfDirect')
      // the render fetch lives in reportPdfDirect — race it so a stall clears pdfBusy
      // into the toast instead of freezing the button (server render may take a while: 30s)
      await withTimeout(downloadDirectReportPdf({
        ...args,
        // no kiosk cookie on this surface — the poster token authenticates the composer
        transport: { url: `/api/capture/incidents/${incident.id}/report/pdf`, headers: { 'X-Capture-Token': token } },
      }), 30_000)
    } catch { toast(C.pdfFailed, { icon: 'warn', tone: 'fail' }) } finally { setPdfBusy(false) }
  }

  // Station print relay: the same rapport straight onto the station printer — the phone
  // needs no printer setup. Hidden unless the deployment runs a relay (fail-closed).
  const R = appConfig.copy.printRelay
  // the closing-step names, shared with the tablet's Rapport so both surfaces call the same
  // missing field the same thing
  const AB = appConfig.copy.abschluss
  const [printStatus, setPrintStatus] = useState<PrintRelayStatus | null>(null)
  const [printBusy, setPrintBusy] = useState(false)
  const { attempt } = useAttempt(!printStatus)
  // re-asked per opened Einsatz so the dot is fresh; the button only exists on that screen
  useEffect(() => {
    let alive = true
    void fetchPrintStatus(capturePrintTransport(token)).then((s) => { if (alive) setPrintStatus(s) })
    return () => { alive = false }
  }, [token, attempt])
  // The modal in front of PDF + Ausdrucken. It used to ask «Wer erfasst?» and that question is
  // gone (2026-08-15) — it was put to whoever happened to be holding the phone, and the answer
  // printed on the rapport as a fact. What is worth saying at this moment is where the real
  // rapport comes from, so that is what the modal says. It stays a modal because it also makes
  // every print an explicit two-step: no stray tap reaches the station printer.
  // ⚠️ It goes through `src/lib/overlays` like every other modal in the app (docs/ui-conventions.md · Overlays), so the
  // focus trap, Esc, the backdrop dismissal, the ARIA and the scroll-lock are the ONE
  // implementation rather than this file's own. It used to be a hand-rolled `.cv-modal-ovl` with
  // a hand-rolled body-overflow freeze: no focus trap (Tab walked the page behind it), no Esc,
  // and a scrollbar-width compensation that only guessed at what the platform does. `modal` (not
  // the default 'trap-focus') because this page IS a scrolling document — unlike the kiosk, it
  // has no `body { overflow: hidden }` to make the lock redundant — and nothing inside the modal
  // portals a menu to <body> that full modality would mark inert.
  const [confirmOut, setConfirmOut] = useState<null | 'pdf' | 'print'>(null)
  const confirmOutput = () => {
    const what = confirmOut
    if (!what) return
    setConfirmOut(null)
    if (what === 'pdf') void printRapport()
    else void sendToPrinter()
  }

  const sendToPrinter = async () => {
    if (printBusy) return
    setPrintBusy(true)
    try {
      const args = await captureReportArgs() // first: it takes the text at the tap
      const { readyDirectReportPayload } = await import('../lib/reportPdfDirect')
      const payload = await readyDirectReportPayload(args)
      const t = capturePrintTransport(token)
      const { jobId } = await enqueuePrint(t, incident.id, payload) // bounded by itself (lib/printRelay)
      // the poster has no Rapport head to keep an outstanding job on — but the toast still says
      // «in der Warteschlange», and why, instead of «gesendet»
      trackPrintJob(t, jobId, undefined, { relayOffline: !printStatus?.online })
    } catch (e) { toast(e instanceof PrintUnclear ? R.unclear : R.failed, { icon: 'warn', tone: 'fail' }) } finally { setPrintBusy(false) }
  }

  // Zeiten grid (Gruppen/Fahrzeuge) — same rows as the EL's Rapport form, prefilled by
  // the milestone webhook; a capture edit stamps `manual` (human beats machine)
  const rankOf = (name: string) => roster.find((p) => p.display_name === name)?.rank ?? undefined

  const gruppenCfg = getDeploymentConfig().alarms?.groups ?? []
  const fahrzeugeCfg = getDeploymentConfig().fleet?.vehicles ?? []
  // Both grids take the instant the picker showed, date included — the same control and the same
  // rule as the EL's Rapport form (docs/rapport.md › Times); null clears the row.
  // One row per save (`setZeit`), not the whole list this page loaded: a time another device
  // wrote meanwhile stays.
  const onGruppeZeit = (id: string, iso: string | null) => {
    void run({ kind: 'setZeit', grid: 'gruppen', id, iso })
  }
  const onFahrzeugZeit = (id: string, iso: string | null) => {
    void run({ kind: 'setZeit', grid: 'fahrzeuge', id, iso })
  }

  // A search with no hits must never remove the page. Anwesenheit also admits guests
  // without a roster and holds Undo after the last guest has been removed.
  const hasMaterial = catalogueGroups.length > 0 || extraLines.length > 0
  const hasZeiten = gruppenRows(gruppenCfg, rm?.gruppen).length > 0 || fahrzeugRows(fahrzeugeCfg, rm?.fahrzeuge).length > 0
  const pages: { id: Page; label: string; icon: string }[] = [
    { id: 'personen', label: C.sectionPersonen, icon: 'people' },
  ]
  if (hasMaterial) pages.push({ id: 'material', label: C.sectionMaterial, icon: 'box' })
  pages.push({ id: 'rapport', label: appConfig.copy.modes.rapport, icon: 'clipboard' },
    { id: 'abschluss', label: C.abschlussHead, icon: 'flag' })
  const active = pages.some((p) => p.id === page) ? page : pages[0].id
  // Only offer steps this station's poster can answer. The tablet still checks all of them.
  const shownMissing = missing.filter((step) => pages.some((p) => p.id === STEP_TARGET[step]))
  /** What a destination says about itself: what it still misses, else what it holds. */
  const pageState = (id: Page): { open: number; text: string } => {
    const open = shownMissing.filter((step) => STEP_TARGET[step] === id).length
    if (id === 'rapport' || id === 'abschluss') return { open, text: open ? fillTemplate(C.missingHead, { n: open }) : C.stateComplete }
    if (open) return { open, text: C.stateNothing }
    if (id === 'material') return { open, text: lines.length ? C.mittelCount(lines.length) : AB.mittelNone }
    return { open, text: presentCount ? fillTemplate(C.presentCount, { n: presentCount }) : fillTemplate(C.stateRecorded, { n: recordedCount }) }
  }

  // --- screen 2: the capture sections – one component each (./PersonenSection … ./BeilagenSection) ---
  // The Einsatz' own days, for the clocks that may legitimately fall on another one. On an
  // Einsatz that finished the same evening this is a single day and no wheel appears at all.
  // ⚠️ Read on render, not once on mount. It bounds the pickers' day wheel at «today», and this
  // poster is opened in the Magazin and left standing: a `now` frozen at mount stops growing, so
  // an Einsatz that ran over midnight offered only the day it started and a clock entered
  // afterwards could not be put on the right day. A read is not a ticking clock — nothing here
  // schedules a re-render, so the per-second re-render that once cost the phone its battery
  // stays gone.
  const zeitDays = incidentDays(incident.started_at, serverNow())
  /** the Rückmeldung's name + time as ONE key, like the tablet's (reportForm · rueckMeta): both
   *  gone → no key at all */
  const saveRueck = (patch: { name?: string; at?: string }) => {
    const next = { ...rm?.rueckmeldungElz, ...patch }
    return run({ kind: 'setMeta', patch: { rueckmeldungElz: next.name || next.at ? next : undefined } })
  }
  const saving = busy || uploading || metaWrites > 0 || Object.keys(matPending).length > 0 || Object.keys(gerettetePending).length > 0
  // Android's back key does what «zurück» does, and nothing while a save is under way
  useScreenBack(useCallback(() => { if (!saving) onBack() }, [saving, onBack]))
  const countLabel = fillTemplate(C.missingHead, { n: shownMissing.length })
  const checklist = (
    <div className={cx('cv-missing', shownMissing.length > 0 && 'pending')}>
      <h3>{countLabel}</h3>
      {shownMissing.map((step) => (
        <Button key={step}
          aria-label={fillTemplate(C.missingGo, { step: AB.steps[step] })}
          onClick={() => jumpToStep(step)}>
          {AB.steps[step]}<Icon id="chevron" />
        </Button>
      ))}
    </div>
  )
  const output = (
    <div className="cv-output">
      {!wide && <h3>{C.outputTitle}</h3>}
      {!wide && shownMissing.length > 0 && <p className="cv-hint">{C.missingNote}</p>}
      <div className="cv-pdfbar">
        {/* KP active → the buttons step back to quiet secondary styling (never hidden or
            disabled — a phone print must stay possible, it's just no longer the main path) */}
        <Button variant={kpActive || (wide && shownMissing.length > 0) ? 'secondary' : 'primary'} className={cx('cv-pdf', kpActive && 'cv-quiet')}
          disabled={saving || pdfBusy} onClick={() => setConfirmOut('pdf')}
          icon={pdfBusy ? <ShellLoader /> : <Icon id="doc" />}>
          {pdfBusy ? R.sending : C.rapportPdf}
        </Button>
        {printStatus?.available && (
          <Button className={cx('print-send', kpActive && 'cv-quiet', !printStatus.online && 'offline')}
            disabled={saving || printBusy} onClick={() => setConfirmOut('print')}
            title={printStatus.online ? R.online : R.offline}>
            <span className="print-send-main">
              {printBusy ? <ShellLoader /> : <Icon id="printer" />}
              <span className={`dot print-relay-dot${printStatus.online ? ' online' : ''}`} aria-hidden />
              {printBusy ? R.sending : R.send}
            </span>
            {!printStatus.online && <span className="print-send-off">{R.offline}</span>}
          </Button>
        )}
      </div>
      {wide && shownMissing.length > 0 && <p className="cv-hint">{C.missingCount(shownMissing.length)}</p>}
    </div>
  )
  if (gone) {
    const texts = keptDrafts(sessionStorage, (id) => id === incident.id)
    return <><GoneNotice lines={[...lost, ...texts.map((d) => draftLine(d.field, d.text))]} onBack={onBack} /><Overlays /></>
  }
  return (
    <div className={cx('cv-shell cv-form', wide && 'cv-wide', keyboard > 0 && 'cv-typing')}
      style={keyboard ? { paddingBottom: keyboard } : undefined}>
      <IconSprite /><Overlays />
      <header className="cv-head">
        <button type="button" className="cv-back" disabled={saving} onClick={onBack}
          aria-label={C.back} title={C.back}><Icon id="chevron" /></button>
        <div className="cv-head-main">
          <h1>{incident.title}{incident.is_exercise && <ExerciseBadge />}</h1>
          <p>{incident.address && `${incident.address} · `}{fillTemplate(C.alarmedAt, { t: fmtWhen(incident.started_at, { todayShort: true }) })}</p>
        </div>
        <div className="cv-status">
          {kpActive && <span className="cv-kp-live"><span className="cv-kp-dot" aria-hidden />{C.kpActive}</span>}
          {!saveError && <span>{saving ? C.saving : C.autoSave}</span>}
        </div>
      </header>
      {skewLine}
      {saveError && (
        <div className="form-warn cv-error" role="alert">
          <Icon id="warn" />
          <span className="form-warn-text">{saveError === 'offline' ? C.saveFailedOffline : C.saveFailed}</span>
          <button type="button" className="form-warn-act" disabled={busy || (!failed && metaWrites > 0)} onClick={() => {
            void retryAll()
          }}>{C.retry}</button>
        </div>
      )}
      <div className="cv-layout">
        <aside className="cv-sidebar">
          <nav className="cv-nav" aria-label={C.navLabel}>
            {pages.map(({ id, label, icon }) => {
              const state = pageState(id)
              return (
                <button type="button" key={id} className={cx('cv-tab', !state.open && 'done')} data-page={id} aria-label={`${label}, ${state.text}`}
                  aria-current={active === id ? 'page' : undefined} onClick={() => showPage(id)}>
                  <Icon id={icon} />
                  <span className="cv-tab-text">{label}<small>{state.text}</small></span>
                  {/* the phone has no room for the words: the number, or the tick */}
                  {(!wide || !state.open) && <span className="cv-count" aria-hidden>{state.open || <Icon id="check" />}</span>}
                </button>
              )
            })}
          </nav>
          {wide && output}
        </aside>
        <main className="cv-main">
          {active === 'personen' && (
            <PersonenSection alarm={incident.started_at} zeitDays={zeitDays} busy={busy} attendance={attendance} rosterIds={rosterIds}
              filteredRoster={filteredRoster} presentCount={presentCount} recordedCount={recordedCount}
              search={search} setSearch={setSearch} onlyRecorded={onlyRecorded} setOnlyRecorded={setOnlyRecorded}
              guestOffer={guestOffer} addGuest={addGuest} run={run} undo={undo ? () => { void run(undo) } : undefined} />
          )}
          {active === 'material' && (
            <MaterialSection busy={busy} rm={rm} mittel={mittel} lines={lines} shownGroups={shownGroups} extraLines={extraLines}
              matSearch={matSearch} setMatSearch={setMatSearch} matPending={matPending} stepMittel={stepMittel} run={run} />
          )}
          {active === 'rapport' && (
            <section className="cv-page">
              <div className="cv-page-title"><h2>{appConfig.copy.modes.rapport}</h2></div>
              <AngabenSection missing={shownMissing}
                incident={incident} rm={rm} roster={roster} rankOf={rankOf} kontaktperson={kontaktperson} kontaktTel={kontaktTel}
                savedPersonen={savedPersonen} savedTiere={savedTiere} setGerettete={setGerettete}
                run={run} saveText={saveText} />
              {hasZeiten && (
                <ZeitenSection busy={busy} rm={rm} zeitDays={zeitDays} alarmIso={rm?.alarmiertAt ?? incident.started_at} gruppenCfg={gruppenCfg} fahrzeugeCfg={fahrzeugeCfg}
                  onGruppeZeit={onGruppeZeit} onFahrzeugZeit={onFahrzeugZeit} />
              )}
              <PartnerSection busy={busy} partners={partners} partnerRows={partnerRows} partnerDraft={partnerDraft} setPartnerDraft={setPartnerDraft}
                commitPartner={commitPartner} savePartner={savePartner} removePartner={removePartner} run={run} />
              <BeilagenSection token={token} incidentId={incident.id} busy={busy} attachments={attachments} uploading={uploading} waiting={photos.waiting} unkept={photos.unkept} addBeilagen={addBeilagen} removeBeilage={removeBeilage} run={run} />
            </section>
          )}
          {active === 'abschluss' && (
            <section className="cv-page cv-abschluss">
              <div className="cv-page-title"><h2>{C.abschlussHead}</h2></div>
              {checklist}
              <div className="cv-card cv-part">
              <div className="cv-row" data-step="zeiten">
                <FieldLabel open={shownMissing.includes('zeiten')}>{C.ende}</FieldLabel>
                {/* the tablet's control and rule: date + time, «Leeren» clears it (12.11.2026 — a
                    cleared field used to be ignored here, so a wrong Einsatzende stuck) */}
                <DateTimeField ariaLabel={C.ende} value={endedAt} disabled={busy} nowLabel={C.jetzt} days={zeitDays}
                  onCommit={(iso) => {
                    void run({ kind: 'setMeta', patch: { endedAt: iso ?? undefined } })
                  }} />
              </div>
              <div className="cv-row" data-step="rueckmeldung">
                <FieldLabel open={shownMissing.includes('rueckmeldung')}>{C.rueckmeldung}</FieldLabel>
                {rm?.rueckmeldungNone ? (
                  <NoneAnswer none label={appConfig.copy.preflight.entfaellt} busy={busy}
                    onChange={() => { void run({ kind: 'setMeta', patch: { rueckmeldungNone: undefined } }) }} />
                ) : (
                <div className="cv-row-controls">
                  <div className="cv-rueck-name">
                    <Combo
                      value={rm?.rueckmeldungElz?.name ?? ''}
                      options={roster.map((p) => p.display_name)}
                      placeholder={C.rueckName}
                      allowCustom
                      officerFilter
                      rankOf={rankOf}
                      onChange={(v) => {
                        void run({
                          kind: 'setMeta', patch: { rueckmeldungElz: { ...rm?.rueckmeldungElz, name: v || undefined } },
                          pick: { roster, vonIso: incident.started_at },
                        })
                      }}
                    />
                  </div>
                  <DateTimeField ariaLabel={C.rueckZeit} value={rm?.rueckmeldungElz?.at} disabled={busy} nowLabel={C.jetzt}
                    days={zeitDays}
                    onCommit={(iso) => { void saveRueck({ at: iso ?? undefined }) }} />
                  {!rm?.rueckmeldungElz?.name && !rm?.rueckmeldungElz?.at && (
                    <NoneAnswer none={false} label={appConfig.copy.preflight.entfaellt} busy={busy}
                      onChange={() => { void run({ kind: 'setMeta', patch: { rueckmeldungElz: undefined, rueckmeldungNone: true } }) }} />
                  )}
                </div>
                )}
              </div>
              </div>
              {!wide && <div className="cv-card cv-part">{output}</div>}
            </section>
          )}
        </main>
      </div>

      {/* The confirm in front of both outputs, so a stray tap on Ausdrucken can never reach the
          station printer. It carries the one thing worth reading at this moment: where the real
          rapport normally comes from — the KP tablet, with the Lageskizze this page cannot draw. */}
      {confirmOut && (
        <Overlay open modal onClose={() => setConfirmOut(null)}
          className="cv-card cv-modal ui-dialog"
          ariaLabel={confirmOut === 'print' ? R.confirmTitle : C.rapportPdf}>
          <h2>{confirmOut === 'print' ? R.confirmTitle : C.rapportPdf}</h2>
          {/* the KP-aktiv notice lives HERE, at the print/PDF decision — not in the bar. With
              the tablet actually on the incident it is a live fact (green dot); otherwise it is
              the standing one, that this is the exception and not the usual route to paper. */}
          {kpActive ? (
            <p className="cv-modal-kp"><span className="cv-kp-dot" aria-hidden /> {C.kpActiveHint}</p>
          ) : (
            <p className="cv-hint">{C.kpNormallyHint}</p>
          )}
          {/* an Übung produces a Rapport that looks exactly like a real one on paper — say
              so at the one moment it can still be stopped, right before it is printed */}
          {incident.is_exercise && (
            <p className="form-warn form-warn-amber form-warn-compact"><Icon id="warn" /><span className="form-warn-text">{C.exerciseHint}</span></p>
          )}
          {/* the title + Ausdrucken button ARE the confirmation — no filler sentence;
              only the offline store-and-forward warning earns a line */}
          {confirmOut === 'print' && !printStatus?.online && (
            /* just the fact. The sentence that used to stand here promised that the job «wird
               gedruckt, sobald das Relay wieder erreichbar ist» — a claim about the future that
               made queuing sound like printing. */
            <p className="form-warn form-warn-amber form-warn-compact"><Icon id="warn" /><span className="form-warn-text">{R.offline}</span></p>
          )}
          <div className="cv-modal-actions">
            <Button onClick={() => setConfirmOut(null)}>{C.cancel}</Button>
            <Button variant="primary" disabled={saving} onClick={confirmOutput}>
              {confirmOut === 'print'
                ? (printStatus?.online ? R.confirmBtn : R.offlineConfirmBtn)
                : C.rapportPdf}
            </Button>
          </div>
        </Overlay>
      )}

    </div>
  )
}

/** The poster page (/e/<token>): the list of Einsätze, then the form of the one picked. */
export default function CaptureApp() {
  const C = appConfig.copy.capture
  // the shared stylesheet locks body scroll for the map app; this page is a plain
  // scrolling document (long roster/material lists) — unlock for the capture route and
  // pin the bg gradient to the viewport (scrolling past 100vh showed a color seam).
  // `scroll`, not `auto`: the bar always stands, so a short page does not shift the column
  useEffect(() => {
    document.body.style.overflowY = 'scroll'
    document.body.style.backgroundAttachment = 'fixed'
    document.documentElement.style.backgroundAttachment = 'fixed'
  }, [])
  const token = tokenFromPath()
  const [incidents, setIncidents] = useState<IncidentMeta[] | null>(null)
  const [error, setError] = useState<LoadError | null>(null)
  const [opened, setOpened] = useState<{ incident: IncidentMeta; workspace: Workspace | null } | null>(null)
  const [roster, setRoster] = useState<CapturePerson[]>([])
  // workspace fetch after picking an Einsatz — splash instead of a frozen picker
  const [opening, setOpening] = useState(false)
  // device-vs-server clock skew in minutes (from X-Server-Time), only when > 3min
  /** entries the server did not take because their Einsatz left the poster – shown until «Erledigt» */
  const [lost, setLostState] = useState(() => loadLost(sessionStorage))
  const setLost = useCallback((change: (old: LostEntry[]) => LostEntry[]) => setLostState((old) => {
    const next = change(old)
    saveLost(sessionStorage, next)
    return next
  }), [])
  /** Einsätze that left the poster since the list was read: their kept texts show under the list */
  const [goneIds, setGoneIds] = useState<ReadonlySet<string>>(new Set())
  const [skewMin, setSkewMin] = useState<number | null>(null)

  /** the list on screen was read while the tab was visible – only such a list may auto-open */
  const listReadVisible = useRef(false)
  /** when the list was last read – the empty poster says it (mock pick kpf-04 C, 13.12.2026) */
  const [checkedAt, setCheckedAt] = useState<Date | null>(null)
  /** The failed taps of an Einsatz that left the poster can no longer be sent: name them under the list. */
  const nameStranded = useCallback(async (list: IncidentMeta[]) => {
    for (const id of failedIncidents(sessionStorage).filter((f) => !list.some((i) => i.id === f))) {
      const title = titleOf(sessionStorage, id) ?? ''
      const lines = await lostLines(loadFailed(sessionStorage, id))
      setLost((old) => [...old, ...lines.filter((text) => !old.some((l) => l.incidentId === id && l.text === text)).map((text) => ({ incidentId: id, title, text }))])
      saveFailed(sessionStorage, id, [])
    }
  }, [setLost])
  const load = useCallback(async () => {
    if (!token) { setError(invalidPoster()); return }
    try {
      const visible = !document.hidden
      let listAt = new Date()
      const [list, people, parts] = await Promise.all([
        captureApi.incidents(token).then((l) => { listAt = new Date(); return l }),
        captureApi.roster(token), captureApi.config(token),
      ])
      // Before the state below re-renders the form: its pickers (Fahrzeuge, Alarmgruppen,
      // Material, Partner, rank order) and the Rapport-PDF read these parts off the config, and
      // this page has no session — `/api/config` gave it the branding only.
      applyCaptureConfig(parts)
      listReadVisible.current = visible
      setIncidents(list)
      setCheckedAt(listAt)
      setRoster(people)
      setError(null)
      void nameStranded(list)
    } catch (e) {
      setError(loadError(e))
    }
  }, [token, nameStranded])
  useEffect(() => { void load() }, [load])

  // ⚠️ The picker re-reads the list while it is on screen (Astra hunt kp-front-16, 12.12.2026):
  // a crew that scanned a minute before the KP opened the Einsatz stood on «Zurzeit kein
  // erfassbarer Einsatz» until somebody reloaded. Every KP_POLL_MS and on every return to the
  // tab (no gap: the crew comes back to see whether it opened); never under an open Einsatz, nor
  // while one is opening – the form's target never changes by itself. A failed read keeps the
  // list it has (useResumingPoll).
  const picking = !!token && !opened && !opening && incidents !== null && !error
  /** the list read in flight, if any – «Jetzt prüfen» waits for it rather than for nothing */
  const listRead = useRef<Promise<void> | null>(null)
  /** list reads that came back – a tap that adds none failed, and says so */
  const goodReads = useRef(0)
  const refreshList = useCallback(() => {
    const read = (async () => {
      if (!token) return
      const visible = !document.hidden
      const list = await captureApi.incidents(token)
      listReadVisible.current = visible
      setIncidents(list)
      setCheckedAt(new Date())
      goodReads.current++
      void nameStranded(list)
    })()
    listRead.current = read
    read.finally(() => { if (listRead.current === read) listRead.current = null }).catch(() => {})
    return read
  }, [token, nameStranded])
  const checkList = useResumingPoll(picking, refreshList, { pollMs: KP_POLL_MS, resumeGapMs: 0 })
  // «Jetzt prüfen» on the empty poster: the same guarded round as the poll, by hand. A tap while
  // a poll reads (the guard drops the tap's own round) stays busy until that read is back.
  const [checking, setChecking] = useState(false)
  // A failed tap says so (the poll's own failures stay quiet: it keeps the list it has).
  const checkNow = () => {
    setChecking(true)
    const before = goodReads.current
    void (listRead.current ?? checkList()).catch(() => {}).finally(() => {
      setChecking(false)
      if (goodReads.current === before) toast(C.listCheckFailed, { icon: 'warn', tone: 'fail', kind: 'list-check' }) // one at a time
    })
  }

  // clock-skew watch: any /api/capture/* response may carry X-Server-Time — a device clock
  // minutes off silently corrupts every erfasste Zeit, so say it (non-blocking, header
  // absent → silent, graceful before the backend ships it)
  useEffect(() => {
    onServerTime((iso) => {
      const m = serverSkewMinutes(iso, Date.now())
      setSkewMin(m !== null && Math.abs(m) > 3 ? m : null)
    })
    return () => onServerTime(null)
  }, [])

  /** the one-time auto-open below has run, or a row was tapped first */
  const autoOpened = useRef(false)
  const openIncident = useCallback(async (i: IncidentMeta) => {
    if (!token) return
    autoOpened.current = true // a tapped row is the pick: no later auto-open races it
    setOpening(true) // splash while the workspace fetches — a tapped row must react at once
    try {
      const { workspace } = await captureApi.workspace(token, i.id)
      noteTitle(sessionStorage, i.id, i.title)
      setGoneIds((old) => new Set([...old].filter((id) => id !== i.id)))
      setOpened({ incident: i, workspace })
      window.scrollTo(0, 0)
    } catch (e) { setError(loadError(e)) }
    finally { setOpening(false) }
  }, [token])

  // the overwhelmingly common case is "we just came back from THE incident" — skip the
  // picker screen entirely (one less decision); Zurück still reaches the list. The list
  // may carry stale unreported backlog rows, so the pick is autoOpenTarget's: the single
  // running Einsatz, else the single fresh one. Never from a hidden tab, nor from a list read
  // while it was hidden (Sol r2 S1, r3 S1): such a read could pick an Übung a real Einsatz joins
  // before the crew looks. A read started after the return re-runs this with the list as it is.
  useEffect(() => {
    if (autoOpened.current || opened || !incidents || document.hidden || !listReadVisible.current) return
    const target = autoOpenTarget(incidents, Date.now())
    if (target) void openIncident(target)
  }, [incidents, opened, openIncident])

  // shown on both screens right under the header — wrong device time corrupts every
  // erfasste Zeit, so warn (non-blocking) while everything keeps working
  const skewLine = skewMin !== null ? (
    <p className="cv-skew" role="status">
      <Icon id="warn" /> {fillTemplate(C.clockSkew, { n: Math.abs(skewMin) })}
    </p>
  ) : null

  // <Overlays/> rides along on EVERY branch, not just the capture screen: a print job keeps
  // running when the Erfasser taps «zurück» to the incident list, and a toast host that
  // unmounts takes the live «wird gedruckt → gedruckt» status with it while the job prints on.
  if (error) {
    return (
      <>
        <NoticePage title={error.message} hint={error.hint} onRetry={error.final ? undefined : () => { setError(null); void load() }} recovers={!error.refused} />
        <Overlays />
      </>
    )
  }
  // data still loading (incidents + roster): keep the SAME branded splash the chunk load
  // shows, so scan → chunk → data reads as one continuous boot, never an empty shell
  if (incidents === null || opening) return <><Splash /><Overlays /></>

  // --- screen 1: incident picker ---
  if (!opened || !token) {
    const listHint = fillTemplate(C.noIncidentsHint, { days: captureOpenDays() })
    const stranded = keptDrafts(sessionStorage, (id) => goneIds.has(id) || !incidents.some((i) => i.id === id))
    return (
      <div className="cv-shell"><IconSprite /><Overlays />
        <header className="cv-head"><h1>{C.title}</h1></header>
        {skewLine}
        {incidents.length === 0 && (
          <div className="cv-card cv-center">
            <p>{C.noIncidents}</p>
            <p className="cv-hint">{listHint}</p>
            {/* the list re-reads by itself (useResumingPoll above) – say so, with the time of the
                last good read, so the crew does not reload or fall back to paper too early */}
            <div className="cv-live-check">
              <p className="cv-kp-live"><span className="cv-kp-dot" aria-hidden="true" />{C.listLive}</p>
              {checkedAt && <p className="cv-hint">{fillTemplate(C.listCheckedAt, { time: formatTime(checkedAt) })}</p>}
              <Button onClick={checkNow} disabled={checking}>{checking ? C.listChecking : C.listCheckNow}</Button>
            </div>
          </div>
        )}
        {/* Two groups, not one flat list: the list carries the fresh Einsatz AND the whole
            unreported backlog, so without a divider a three-week-old row sits directly under
            tonight's — one mis-tap and the attendance lands on the wrong Einsatz. The header
            only appears when a group actually has rows (the common case is one row, no
            headers at all). */}
        {([
          [C.groupCurrent, incidents.filter((i) => isCurrentCapture(i, Date.now()))],
          [C.groupBacklog, incidents.filter((i) => !isCurrentCapture(i, Date.now()))],
        ] as const).map(([label, group]) => {
          if (group.length === 0) return null
          const rows = group.map((i) => (
            <EinsatzRow key={i.id} incident={i} when={fmtWhen(i.started_at, { todayShort: true })} onClick={() => void openIncident(i)} />
          ))
          return incidents.length > 1 ? <ListGroup key={label} label={label}>{rows}</ListGroup> : <ListCard key={label}>{rows}</ListCard>
        })}
        {incidents.length > 0 && <p className="cv-hint cv-list-hint">{listHint}</p>}
        {stranded.length + lost.length > 0 && (
          <div className="cv-card">
            <LostEntries lines={[...lost, ...stranded.map((d) => ({ title: titleOf(sessionStorage, d.incidentId), text: draftLine(d.field, d.text) }))]
              .map((l) => (l.title ? `${l.title}: ${l.text}` : l.text))} />
            <Button onClick={() => {
              for (const d of stranded) clearDraft(sessionStorage, d.incidentId, d.field)
              setLost(() => []) // …which also reads the drafts again
            }}>{C.lostDone}</Button>
          </div>
        )}
      </div>
    )
  }

  // --- screen 2: the open Einsatz ---
  return (
    <CaptureForm key={opened.incident.id} token={token} incident={opened.incident} ws={opened.workspace}
      setWs={(workspace) => setOpened((now) => now?.incident.id === opened.incident.id ? { ...now, workspace } : now)}
      roster={roster} skewLine={skewLine}
      lost={lost.flatMap((l) => l.incidentId === opened.incident.id ? [l.text] : [])}
      addLost={(lines) => setLost((old) => [
        ...old,
        ...lines.filter((text) => !old.some((l) => l.incidentId === opened.incident.id && l.text === text))
          .map((text) => ({ incidentId: opened.incident.id, title: opened.incident.title, text })),
      ])}
      onGone={() => setGoneIds((old) => new Set(old).add(opened.incident.id))}
      onBack={() => setOpened(null)} />
  )
}
