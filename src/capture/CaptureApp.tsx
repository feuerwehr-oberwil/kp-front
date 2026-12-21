// Station capture view (/e/<token>) — what the Erfassungs-Poster opens. Deliberately NOT
// the field app: no login, no map, no training surface. Two phone-first screens: pick the
// incident (the list carries the fresh ones plus the unreported backlog; a single fresh
// incident skips the picker — autoOpenTarget), then THREE clearly separated
// sections behind collapsed headers — Personen · Material · Allgemein — so nothing hides
// below a long scroll (feedback 2026-07-08). «Wer erfasst?» is GONE (2026-08-15): it asked
// whoever happened to be holding the phone for a name and printed the answer as a fact, and
// the rapport normally comes off the KP tablet anyway — which is what the modal fronting
// Rapport-PDF and Ausdrucken says instead. That modal stays, so every print is an explicit
// two-step and no stray tap reaches the station printer. Everything writes
// into the same incident workspace the KP tablet syncs (task-scoped merge, second-editor
// semantics). Untrained-operator rails (2026-07-10): the one destructive tap (gegangen →
// frei) gets confirm-with-undo, material lines get ± steppers so a fat-fingered amount is
// fixable in place, saves give toast feedback.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useScreenBack } from '../lib/useScreenBack'
import { appConfig } from '../config/appConfig'
import { applyCaptureConfig, getDeploymentConfig } from '../lib/deploymentConfig'
import { scrollBehavior } from '../lib/reducedMotion'
import { fillTemplate, stripUnprintable, compareText, fmtWhen, formatTime } from '../lib/format'
import { Icon, IconSprite } from '../lib/icons'
import { Button } from '../components/Button'
import { cx } from '../lib/cx'
import { matchesQuery, searchQuery } from '../lib/search'
import { Splash } from '../components/Splash'
import { ShellLoader } from '../components/ShellLoader'
import { currentLineFor, mittelLineCount, visibleMittel } from '../lib/mittel'
import { missingSteps, type AbschlussFacts, type AbschlussStep } from '../lib/abschluss'
import { addPartnerOrg } from '../lib/partnerOrgs'
import { Overlays, toast, undoToast } from '../lib/ui'
import { Overlay } from '../lib/overlays'
import { prepareUploadImage } from '../lib/imagePrep'
import { capturePrintTransport, enqueuePrint, fetchPrintStatus, type PrintRelayStatus } from '../lib/printRelay'
import { trackPrintJob } from '../lib/printJobToast'
import type { AttendanceEntry, MittelEntry } from '../types'
import type { PartnerContact, ReportMeta } from '../lib/workspace'
import { Combo } from '../components/Combo'
import { DateTimeField } from '../components/TimeField'
import { fahrzeugRows, gruppenRows } from '../lib/alarmzeiten'
import { serverNow } from '../lib/serverClock'
import { incidentDays } from '../lib/zeitplanFormat'
import type { IncidentMeta, Workspace } from '../lib/incidents'
import {
  CaptureError, attendanceForPickedName, attendanceForTypedName, autoOpenTarget, captureApi, isCurrentCapture,
  isNetworkFailure, nextGuestId, onServerTime, saveAction, withTimeout, type CaptureAction, type CapturePerson,
} from '../lib/captureClient'
import {
  makeDebouncedFlush, serverSkewMinutes, type DebouncedFlush,
} from '../lib/captureDraft'
import { PersonenSection } from './PersonenSection'
import { useResumingPoll } from '../lib/useResumingPoll'
import { MaterialSection, type MatProbe } from './MaterialSection'
import { ZeitenSection } from './ZeitenSection'
import { AngabenSection } from './AngabenSection'
import { PartnerSection } from './PartnerSection'
import { BeilagenSection } from './BeilagenSection'

const tokenFromPath = (): string | null => {
  const m = /^\/e\/([A-Za-z0-9_-]{8,})\/?$/.exec(window.location.pathname)
  return m ? m[1] : null
}

// cross-visibility poll cadence: only runs while the KP latch is still false (once true it's
// latched for good), and skips hidden tabs — the common case needs zero polls (initial list)
const KP_POLL_MS = 45_000
type Section = 'personen' | 'material' | 'zeiten' | 'angaben' | 'partner' | 'beilagen'

/** Which block of this page makes a Mindestangabe go away. The «noch offen» chips above the
 *  print buttons open that block and point at the field inside it (see jumpToStep) — the same
 *  seven steps the tablet's Rapport checks (lib/abschluss), so the poster and the KP can never
 *  disagree about what is still missing. 'abschluss' is the un-collapsed card at the bottom. */
const STEP_TARGET: Record<AbschlussStep, Section | 'abschluss'> = {
  // ⚠️ the EINSATZENDE in that card, not the «Zeiten» section of the same name above it —
  // that one holds the Alarmierungs- und Ausrückzeiten, which no Mindestangabe asks for
  zeiten: 'abschluss',
  anwesenheit: 'personen',
  mittel: 'material',
  einsatzleiter: 'angaben',
  kontaktperson: 'angaben',
  kurzbericht: 'angaben',
  rueckmeldung: 'abschluss',
  // ⚠️ The poster cannot settle a divergence and must not pretend to (04.09.). The two values
  // and the choice between them live on the Rapport, where the person closing the Einsatz is
  // sitting; a chip here would open the Personen list and point at nothing. It lands on the
  // list the divergence is ABOUT, which is the honest floor — and `openConflicts` is never
  // handed to this page's facts, so the chip does not appear here at all.
  abweichungen: 'personen',
}
/** …and the steps that land on a FIELD, which is where the cursor belongs. Anwesenheit and
 *  Material land on a list instead, and focusing their search box would raise the keyboard
 *  over the rows the chip just scrolled to. */
const STEP_FOCUS = new Set<AbschlussStep>(['zeiten', 'einsatzleiter', 'kontaktperson', 'kurzbericht', 'rueckmeldung'])

// «Übung» reaches the poster exactly like a real Einsatz — the badge is what keeps a drill
// (or a test run before a rollout) from being ticked off as the real thing. Same amber
// token as the tablet's switcher/history badge, so it reads the same on both surfaces.
const ExerciseBadge = () => <span className="cv-badge-exercise">{appConfig.copy.exerciseBadge}</span>

// a network hiccup, a real backend verdict, and a broken token read differently under
// stress — only the truly token-shaped failure falls back to the generic «Link ungültig»
const loadErrorMsg = (e: unknown): string => {
  const c = appConfig.copy.capture
  if (e instanceof CaptureError && e.message) return e.message
  if (!(e instanceof CaptureError) && (!navigator.onLine || isNetworkFailure(e))) return c.loadFailedOffline
  return c.invalid
}

export default function CaptureApp() {
  const C = appConfig.copy.capture
  // the shared stylesheet locks body scroll for the map app; this page is a plain
  // scrolling document (long roster/material lists) — unlock for the capture route and
  // pin the bg gradient to the viewport (scrolling past 100vh showed a color seam)
  useEffect(() => {
    document.body.style.overflowY = 'auto'
    document.body.style.backgroundAttachment = 'fixed'
    document.documentElement.style.backgroundAttachment = 'fixed'
  }, [])
  const token = tokenFromPath()
  const [incidents, setIncidents] = useState<IncidentMeta[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [incident, setIncident] = useState<IncidentMeta | null>(null)
  const [roster, setRoster] = useState<CapturePerson[]>([])
  const [ws, setWs] = useState<Workspace | null>(null)
  const [busy, setBusy] = useState(false)
  // offline vs. server error read differently under stress ("wait for signal" vs "try again");
  // the failed action is kept so the banner's retry button re-runs exactly what was lost
  const [saveError, setSaveError] = useState<null | 'offline' | 'error'>(null)
  const [lastFailed, setLastFailed] = useState<CaptureAction | null>(null)
  // Anwesenheit starts OPEN — the first action on this page is ticking people off, so the
  // page should already show it instead of asking for a decision (first-action cue)
  const [open, setOpen] = useState<Section | null>('personen')
  const [search, setSearch] = useState('')
  // «Erfasste» — everybody who has come or gone, i.e. every name already ticked off. Half an
  // hour into an Einsatz the question stops being «who is on the Mannschaft» and becomes «who
  // have I got so far», and answering it meant scrolling a 60-name roster looking for tinted
  // rows. A checkmark toggle beside the search box, ANDed with it like the tablet's facets.
  const [onlyRecorded, setOnlyRecorded] = useState(false)
  const [matSearch, setMatSearch] = useState('')
  // the tap-cycle explanation lives behind an ⓘ toggle — inline it crowded the section
  const [showTapHelp, setShowTapHelp] = useState(false)
  // workspace fetch after picking an Einsatz — splash instead of a frozen picker
  const [opening, setOpening] = useState(false)
  // --cv-head-h mirrors the sticky page header's real height (varies with the KP-aktiv
  // line + safe area) so the open section's own sticky header pins directly underneath
  useEffect(() => {
    if (!incident) return
    const head = document.querySelector<HTMLElement>('.cv-head')
    if (!head) return
    const set = () => document.documentElement.style.setProperty('--cv-head-h', `${head.offsetHeight}px`)
    set()
    const ro = new ResizeObserver(set)
    ro.observe(head)
    return () => ro.disconnect()
  }, [incident])
  // device-vs-server clock skew in minutes (from X-Server-Time), only when > 3min
  const [skewMin, setSkewMin] = useState<number | null>(null)
  // cross-visibility: the KP tablet has opened this incident (editor_opened_at latch) — the
  // full rapport (incl. Lageskizze) will come from there, so printing here is optional
  const [kpActive, setKpActive] = useState(false)
  // opening a section while another (taller) one collapses above can land the new content
  // offscreen — after the layout settles, bring the opened card's top into view
  const sectionRefs = useRef<Partial<Record<Section, HTMLElement | null>>>({})
  const toggleSection = (s: Section) => {
    setOpen((o) => {
      const next = o === s ? null : s
      if (next) {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const el = sectionRefs.current[s]
          if (!el) return
          // the sticky header covers the top of the scroll viewport — without a matching
          // scroll margin the opened card's title lands hidden underneath it
          const head = document.querySelector<HTMLElement>('.cv-head')
          el.style.scrollMarginTop = `${(head?.offsetHeight ?? 0) + 8}px`
          el.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
        }))
      }
      return next
    })
  }

  /**
   * A «noch offen» chip points at the block that answers it: open that section, bring the field
   * under the sticky header, flash it, and put the cursor in it where the step IS a field.
   * Naming what is missing without pointing at it leaves the reader hunting down a page that is
   * six sections long — the same gesture (and the same ink ring) the tablet's Rapport uses.
   *
   * Anchored on `data-step`, not on refs: the seven steps live in four different shapes (a whole
   * section, a labelled row, a person picker, a time field) and one attribute is the only thing
   * they can all carry without being restructured around it.
   */
  const jumpToStep = (step: AbschlussStep) => {
    const target = STEP_TARGET[step]
    if (target !== 'abschluss') setOpen(target)
    // two frames: the accordion body mounts on the first, the layout settles on the second
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-step="${step}"]`)
      if (!el) return
      const head = document.querySelector<HTMLElement>('.cv-head')
      el.style.scrollMarginTop = `${(head?.offsetHeight ?? 0) + 8}px`
      el.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
      el.classList.remove('cv-flash')
      void el.offsetWidth // restart the animation when the same chip is tapped twice
      el.classList.add('cv-flash')
      window.setTimeout(() => el.classList.remove('cv-flash'), 2000)
      if (STEP_FOCUS.has(step)) el.querySelector<HTMLElement>('textarea, input, button')?.focus({ preventScroll: true })
    }))
  }

  /** the list on screen was read while the tab was visible – only such a list may auto-open */
  const listReadVisible = useRef(false)
  /** when the list was last read – the empty poster says it (mock pick kpf-04 C, 13.12.2026) */
  const [checkedAt, setCheckedAt] = useState<Date | null>(null)
  const load = useCallback(async () => {
    if (!token) { setError(appConfig.copy.capture.invalid); return }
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
    } catch (e) {
      setError(loadErrorMsg(e))
    }
  }, [token])
  useEffect(() => { void load() }, [load])

  // ⚠️ The picker re-reads the list while it is on screen (Astra hunt kp-front-16, 12.12.2026):
  // a crew that scanned a minute before the KP opened the Einsatz stood on «Zurzeit kein
  // erfassbarer Einsatz» until somebody reloaded. Every KP_POLL_MS and on every return to the
  // tab (no gap: the crew comes back to see whether it opened); never under an open Einsatz, nor
  // while one is opening – the form's target never changes by itself. A failed read keeps the
  // list it has (useResumingPoll).
  const picking = !!token && !incident && !opening && incidents !== null && !error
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
    })()
    listRead.current = read
    read.finally(() => { if (listRead.current === read) listRead.current = null }).catch(() => {})
    return read
  }, [token])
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
      setWs(workspace)
      setIncident(i)
      // seed from the list response — the common case (KP already on it) needs zero polls
      setKpActive(i.editor_opened_at != null)
      setOpen('personen') // first action on an Einsatz is ticking people off — show it
    } catch (e) { setError(loadErrorMsg(e)) }
    finally { setOpening(false) }
  }, [token])

  // the overwhelmingly common case is "we just came back from THE incident" — skip the
  // picker screen entirely (one less decision); Zurück still reaches the list. The list
  // may carry stale unreported backlog rows, so the pick is autoOpenTarget's: the single
  // running Einsatz, else the single fresh one. Never from a hidden tab, nor from a list read
  // while it was hidden (Sol r2 S1, r3 S1): such a read could pick an Übung a real Einsatz joins
  // before the crew looks. A read started after the return re-runs this with the list as it is.
  useEffect(() => {
    if (autoOpened.current || incident || !incidents || document.hidden || !listReadVisible.current) return
    const target = autoOpenTarget(incidents, Date.now())
    if (target) void openIncident(target)
  }, [incidents, incident, openIncident])

  // freshness poll for the KP latch — ONLY while it's still false (latched forever once
  // true), paused while the tab is hidden; a transient failure just waits for the next tick
  const kpIncidentId = incident?.id
  useEffect(() => {
    if (!token || !kpIncidentId || kpActive) return
    let alive = true
    const check = async () => {
      if (document.hidden) return
      try {
        const { kp_active } = await captureApi.status(token, kpIncidentId)
        if (alive && kp_active) setKpActive(true)
      } catch { /* transient — the next tick retries */ }
    }
    const t = setInterval(() => void check(), KP_POLL_MS)
    return () => { alive = false; clearInterval(t) }
  }, [token, kpIncidentId, kpActive])

  // every mutation: fresh-read + apply + PUT (409-safe) via saveAction, then mirror locally.
  // Returns the saved blob so callers can toast the ACTUAL saved state, or null on failure.
  /** Beilagen already on this incident (the poster sees them because `attachments` is one of
   *  the capture keys — the same list the KP tablet shows). */
  const attachments = (ws?.attachments as { id: string; url: string; caption?: string }[] | undefined) ?? []
  const [uploading, setUploading] = useState(false)
  /**
   * Add one Beilage: re-encode (a phone hands over a 4–12 MB HEIC the server will not take),
   * upload the bytes, then record the row on the workspace. The row is written only after the
   * upload succeeded — a Beilage that exists but has no file behind it would print as a gap.
   * Doesn't touch `uploading` itself — the caller (addBeilagen, below) owns that busy state so
   * a multi-file pick holds ONE flag across the whole batch instead of flickering it per file.
   */
  const addBeilage = async (file: File) => {
    if (!token || !incident) return
    try {
      const blob = await prepareUploadImage(file)
      const up = await captureApi.uploadPhoto(token, incident.id, blob, file.name || 'beilage.jpg')
      await run({ kind: 'addAttachment', id: up.id, url: up.url })
    } catch {
      toast(C.beilagenFailed, { icon: 'warn', tone: 'fail' })
    }
  }

  /**
   * Upload every file from one picker pick, one at a time — this runs on a phone on a bad
   * connection, so N parallel uploads is the wrong trade. `uploading` is set once for the whole
   * batch (not per file) so the control stays disabled until the last photo has landed. A file
   * that fails is toasted by addBeilage above and the loop moves on — one bad photo doesn't cost
   * the operator the rest of the pick.
   */
  const addBeilagen = async (files: File[]) => {
    if (!token || !incident || uploading || files.length === 0) return
    setUploading(true)
    try {
      for (const file of files) await addBeilage(file)
    } finally {
      setUploading(false)
    }
  }

  /** «Entfällt» and a value are two answers to the same question — resolve the contradiction on
   *  every meta write, the same invariant the tablet's saveReportMeta applies (lib/report ·
   *  normalizeReportMeta). Dynamically imported like this file's other lib/report callers, so
   *  the poster bundle keeps its lazy split. */
  const normalizedMetaPatch = async (patch: Partial<ReportMeta>): Promise<Partial<ReportMeta>> => {
    const { normalizeReportMeta } = await import('../lib/report')
    return normalizeReportMeta(patch, rm ?? {}, { mittelCount: mittelLineCount(mittel) })
  }

  const run = async (action: CaptureAction): Promise<Workspace | null> => {
    if (!token || !incident || busy) return null
    setBusy(true)
    setSaveError(null)
    try {
      const send = action.kind === 'setMeta' ? { ...action, patch: await normalizedMetaPatch(action.patch) } : action
      const { workspace } = await saveAction(token, incident.id, send)
      setWs(workspace)
      setLastFailed(null)
      return workspace
    } catch (e) {
      // a timed-out/aborted request reads like no signal, not like a server fault
      setSaveError(!navigator.onLine || isNetworkFailure(e) ? 'offline' : 'error')
      setLastFailed(action)
      return null
    } finally { setBusy(false) }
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
  const [partnerDraft, setPartnerDraft] = useState('')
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
  const presentCount = Object.values(attendance).filter((a) => a.status === 'present').length

  const retryLast = async () => {
    if (!lastFailed) return
    await run(lastFailed)
  }

  // meta saves from the debounced text fields bypass run()'s global busy gate: a flush
  // must neither drop text nor disable the field mid-typing (per-field ordering comes
  // from each DraftField's chained flusher)
  const flushMeta = async (patch: Partial<ReportMeta>): Promise<boolean> => {
    if (!token || !incident) return false
    try {
      // same «entfällt» normalization as run() — this is the second of the two meta funnels
      const { workspace } = await saveAction(token, incident.id, { kind: 'setMeta', patch: await normalizedMetaPatch(patch) })
      setWs(workspace)
      setSaveError(null)
      return true
    } catch (e) {
      setSaveError(!navigator.onLine || isNetworkFailure(e) ? 'offline' : 'error')
      setLastFailed({ kind: 'setMeta', patch })
      return false
    }
  }

  const flushMetaRef = useRef(flushMeta)
  useEffect(() => { flushMetaRef.current = flushMeta }) // flushers outlive renders — call the fresh closure
  // Gerettete counts drive the shared <Stepper>: optimistic locally, debounced to one meta save
  // (± taps must feel instant; the network write coalesces). null = cleared → undefined in meta.
  const [gerettetePending, setGerettetePending] = useState<{ personen?: number | null; tiere?: number | null }>({})
  const [geretteteFlush] = useState(() => makeDebouncedFlush<{ personen?: number; tiere?: number } | undefined>(600, async (g) => {
    await flushMetaRef.current({ gerettete: g })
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

  // attendance tap: frei → MAGAZIN → vor Ort → gegangen → frei, all on the row itself. Four
  // states, one gesture and no dialog — the modal that used to ask «wo bist du?» was one
  // decision too many on a phone held at a door with a glove on (09.08.).
  //
  // ⚠️ The last tap of the cycle DELETES the entry incl. its recorded times, and until
  // 16.09.2026 it announced that with an undo toast. Dropped on Bastian's call: the pill sat
  // over the roster for every fifth tap while somebody was working down a list, and the way back
  // is the cycle itself — one more tap re-ticks the person. `restoreAttendance` STAYS in
  // lib/captureClient: a device that queued one offline before this deploy still has to be able
  // to replay it.
  const tapPerson = async (p: CapturePerson) => {
    if (!incident) return
    // «von» = Alarmzeit (Vorschlag ab Alarmzeit) — retro ticking at the magazine must
    // not stamp everyone's arrival with the tap moment near the incident's end
    await run({ kind: 'cycleAttendance', personId: p.id, name: p.display_name, vonIso: incident.started_at })
  }

  /**
   * Picking a person in a picker marks them present — the rule the Trupp form already follows
   * in the app: whoever takes on a function was at the Einsatz. The decision (who the name
   * means, what that implies) lives in attendanceForPickedName; here it is only run, in order,
   * stopping at the first save that did not land so the retry banner keeps ONE pending action.
   *
   * Deliberately quiet: a name that matches nobody and a person already ticked off produce no
   * action at all, and neither gets a toast — the pick itself already confirmed with «gespeichert».
   */
  const markPickedPresent = async (name: string, saved: Workspace, note?: string) => {
    if (!incident) return
    // the blob the picker's own save just came back with, NOT the render closure: a tablet that
    // ticked this person present a second ago would otherwise read as «not here yet», and the
    // cycle would close the block it was supposed to open
    const att = (saved.attendance as Record<string, AttendanceEntry> | undefined) ?? {}
    for (const action of attendanceForPickedName(name, roster, att, { vonIso: incident.started_at, note })) {
      if (!(await run(action))) return
    }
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
    if (!incident) return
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
  const flushMittel = async (key: string, probe: MatProbe, menge: number): Promise<boolean> => {
    if (!token || !incident) return false
    // no `by`: the poster stopped asking who is recording (2026-08-15), so there is no name to
    // attribute a line to — the Verlaufszeile says «(QR)» and that is the whole truth of it
    const base = { kind: 'setMittel' as const, ...probe }
    const prev = currentLineFor(mittel, { ...probe })?.menge ?? 0
    try {
      const { workspace } = await saveAction(token, incident.id, { ...base, menge })
      setWs(workspace)
      setSaveError(null)
      setMatPending((p) => {
        if (p[key] !== menge) return p // newer taps queued — keep the optimistic count
        const rest = { ...p }; delete rest[key]; return rest
      })
      // a count taken to 0 is a removal and offers the way back; any other count is on the
      // stepper itself, so it says nothing (toast diet, 17.11.2026: 1→8 stacked eight pills)
      if (menge === 0 && prev > 0) {
        undoToast(fillTemplate(C.mittelRemoved, { label: probe.label }), () => { void run({ ...base, menge: prev }) }, undefined, { glyph: 'trash' })
      }
      return true
    } catch (e) {
      setSaveError(!navigator.onLine || isNetworkFailure(e) ? 'offline' : 'error')
      setLastFailed({ ...base, menge })
      setMatPending((p) => { const rest = { ...p }; delete rest[key]; return rest }) // reconcile to server truth
      return false
    }
  }
  const flushMittelRef = useRef(flushMittel)
  useEffect(() => { flushMittelRef.current = flushMittel }) // flushers outlive renders — call the fresh closure
  const stepMittel = (key: string, probe: MatProbe, displayed: number, delta: number) => {
    const next = Math.max(0, displayed + delta)
    if (next === displayed) return
    setMatPending((p) => ({ ...p, [key]: next }))
    let f = matFlushers.current.get(key)
    if (!f) {
      f = makeDebouncedFlush(600, (v: { probe: MatProbe; menge: number }) => flushMittelRef.current(key, v.probe, v.menge))
      matFlushers.current.set(key, f)
    }
    f.push({ probe, menge: next })
  }
  // a different incident starts from ITS server counts — drop optimistic leftovers
  // (cancel, not flush: a late flush would write into the NEWLY opened incident)
  const incidentId = incident?.id
  useEffect(() => {
    const flushers = matFlushers.current
    return () => {
      flushers.forEach((f) => f.cancel())
      flushers.clear()
      geretteteFlush.cancel()
      setGerettetePending({})
      setMatPending({})
      setMatSearch('')
      setOnlyRecorded(false) // a filtered roster carried into another Einsatz reads as an empty one
    }
  }, [incidentId])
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
  const captureReportArgs = async (token: string, incident: IncidentMeta) => {
    const { defaultReportOptions } = await import('../lib/report')
    let events: import('../types').TimelineEvent[] = []
    // newest first, as the Rapport's own Verlauf hands it over – the report reads the Pendenzen
    // walking it backwards (lib/report), and the API lists oldest first (Sol review, K8)
    try { events = (await captureApi.journal(token, incident.id)).entries.map((e) => e.row).reverse() } catch { /* PDF without Verlauf beats no PDF */ }
    return {
      incident,
      draft: {
        meta: { ...rm, alarmiertAt: rm?.alarmiertAt ?? incident.started_at },
        generatedAt: new Date().toISOString(),
        proof: { intact: null, checkedAt: new Date().toISOString(), offline: true },
        options: { ...defaultReportOptions, kroki: false, annotatedPlans: false, allPlans: false, atemschutz: false, auswertung: false },
      },
      trupps: [], attendance, events, plans: [], mittel,
      roster: roster.map((p) => ({ id: p.id, name: p.display_name })),
    }
  }
  const printRapport = async () => {
    if (!token || !incident || pdfBusy) return
    setPdfBusy(true)
    try {
      const { downloadDirectReportPdf } = await import('../lib/reportPdfDirect')
      // the render fetch lives in reportPdfDirect — race it so a stall clears pdfBusy
      // into the toast instead of freezing the button (server render may take a while: 30s)
      const args = await captureReportArgs(token, incident)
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
  // re-asked per opened Einsatz so the dot is fresh; the button only exists on that screen
  useEffect(() => {
    if (!token || !incident) return
    let alive = true
    void fetchPrintStatus(capturePrintTransport(token)).then((s) => { if (alive) setPrintStatus(s) })
    return () => { alive = false }
  }, [token, incident])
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
    if (!token || !incident || printBusy) return
    setPrintBusy(true)
    try {
      const { readyDirectReportPayload } = await import('../lib/reportPdfDirect')
      const payload = await readyDirectReportPayload(await captureReportArgs(token, incident))
      const t = capturePrintTransport(token)
      // stalled enqueue must clear printBusy into the failed-toast, never freeze the button
      const jobId = await withTimeout(enqueuePrint(t, incident.id, payload), 15_000)
      // the poster has no Rapport head to keep an outstanding job on — but the toast still says
      // «in der Warteschlange», and why, instead of «gesendet»
      trackPrintJob(t, jobId, undefined, { relayOffline: !printStatus?.online })
    } catch { toast(R.failed, { icon: 'warn', tone: 'fail' }) } finally { setPrintBusy(false) }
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
    if (!incident) return
    void run({ kind: 'setZeit', grid: 'gruppen', id, iso })
  }
  const onFahrzeugZeit = (id: string, iso: string | null) => {
    if (!incident) return
    void run({ kind: 'setZeit', grid: 'fahrzeuge', id, iso })
  }

  // A section with nothing in it is a dead end: the header promises content and the body
  // opens onto a bare strip. A station that configures no alarms.groups and no fleet.vehicles
  // saw exactly that under «Zeiten». Availability comes from the DATA, never from the search
  // filter — typing a name that matches nothing must not make the section vanish mid-tap.
  const hasPersonen = roster.length > 0
  const hasMaterial = catalogueGroups.length > 0 || extraLines.length > 0
  const hasZeiten = gruppenRows(gruppenCfg, rm?.gruppen).length > 0 || fahrzeugRows(fahrzeugeCfg, rm?.fahrzeuge).length > 0
  // «Angaben» is unconditional — its fields are the rapport's own, not station config — so
  // the list is never empty and there is always something for the default to land on.
  const sections: Section[] = [
    ...(hasPersonen ? (['personen'] as const) : []),
    ...(hasMaterial ? (['material'] as const) : []),
    ...(hasZeiten ? (['zeiten'] as const) : []),
    'angaben',
    'partner',
    'beilagen',
  ]
  // the first-action cue is Anwesenheit; where that section does not exist, fall through to
  // the first one that does rather than opening the page onto nothing
  const openSection = open === null || sections.includes(open) ? open : sections[0]
  // …and a chip must LAND somewhere. A station that configures no Mittel-Katalog renders no
  // Material section, so «Mittel» would have nothing to open, nothing to scroll to and no
  // «Nichts verwendet» to tick — an amber chip that does nothing when pressed and can never be
  // cleared. The step stays open on the tablet, which is where such a station answers it.
  const shownMissing = missing.filter((s) => {
    const target = STEP_TARGET[s]
    return target === 'abschluss' || sections.includes(target)
  })

  // shown on both screens right under the header — wrong device time corrupts every
  // erfasste Zeit, so warn (non-blocking) while everything keeps working
  const skewLine = skewMin !== null ? (
    <p className="cv-skew" role="status">
      <Icon id="warn" /> {fillTemplate(C.clockSkew, { n: Math.abs(skewMin) })}
    </p>
  ) : null

  const backToList = () => setIncident(null)
  useScreenBack(incident && incidents && !opening && !error ? backToList : undefined)

  // <Overlays/> rides along on EVERY branch, not just the capture screen: a print job keeps
  // running when the Erfasser taps «zurück» to the incident list, and a toast host that
  // unmounts takes the live «wird gedruckt → gedruckt» status with it while the job prints on.
  if (error) {
    return (
      <div className="cv-shell"><IconSprite /><Overlays /><div className="cv-card cv-center">
        <Icon id="warn" /><p>{error}</p>
        <Button onClick={() => { setError(null); void load() }}>{C.retry}</Button>
      </div></div>
    )
  }
  // data still loading (incidents + roster): keep the SAME branded splash the chunk load
  // shows, so scan → chunk → data reads as one continuous boot, never an empty shell
  if (incidents === null || opening) return <><Splash /><Overlays /></>

  // --- screen 1: incident picker ---
  if (!incident) {
    return (
      <div className="cv-shell"><IconSprite /><Overlays />
        <header className="cv-head"><h1>{C.title}</h1></header>
        {skewLine}
        {incidents.length === 0 && (
          <div className="cv-card cv-center">
            <p>{C.noIncidents}</p>
            <p className="cv-hint">{C.noIncidentsHint}</p>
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
        ] as const).map(([label, rows]) => rows.length === 0 ? null : (
          <div key={label} className="cv-list">
            {incidents.length > 1 && <div className="cv-list-head">{label}</div>}
            {rows.map((i) => (
              <button key={i.id} className="cv-item" onClick={() => void openIncident(i)}>
                <span className="cv-item-main">
                  <span className="cv-item-title">{i.title}{i.is_exercise && <ExerciseBadge />}</span>
                  <span className="cv-item-sub">{i.address ?? ''} · {fmtWhen(i.started_at, { todayShort: true })}</span>
                </span>
                <Icon id="chevron" />
              </button>
            ))}
          </div>
        ))}
      </div>
    )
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
  return (
    <div className="cv-shell"><IconSprite /><Overlays />
      <header className="cv-head">
        <button className="cv-back" onClick={backToList} aria-label={C.back}><Icon id="chevron" /></button>
        <div className="cv-head-main">
          <h1>{incident.title}{incident.is_exercise && <ExerciseBadge />}</h1>
          <p>{incident.address ?? ''} · {fillTemplate(C.alarmedAt, { t: fmtWhen(incident.started_at, { todayShort: true }) })}</p>
          {/* reassurance, not an alarm: the KP tablet has this incident — the full rapport
              (incl. Lageskizze) comes from there */}
          {kpActive && (
            <p className="cv-kp-live" role="status"><span className="cv-kp-dot" aria-hidden /> {C.kpActive}</p>
          )}
        </div>
      </header>

      {skewLine}
      {/* the autosave reassurance sits at the TOP (moved from the footer 2026-07-18):
          first-time operators looked for a save button before daring to tap anything */}
      <p className="cv-hint">{C.footNote}</p>

      {saveError && (
        <div className="form-warn cv-error" role="alert">
          <Icon id="warn" />
          <span className="form-warn-text">{saveError === 'offline' ? C.saveFailedOffline : C.saveFailed}</span>
          {lastFailed && <button type="button" className="form-warn-act" disabled={busy} onClick={() => void retryLast()}>{C.retry}</button>}
        </div>
      )}

      <div className="cv-acc">
        {hasPersonen && (
          <PersonenSection open={openSection === 'personen'} onToggle={() => toggleSection('personen')} sectionRef={(el) => { sectionRefs.current.personen = el }}
            zeitDays={zeitDays} busy={busy} attendance={attendance} rosterIds={rosterIds}
            filteredRoster={filteredRoster} presentCount={presentCount} recordedCount={recordedCount}
            search={search} setSearch={setSearch} onlyRecorded={onlyRecorded} setOnlyRecorded={setOnlyRecorded}
            showTapHelp={showTapHelp} setShowTapHelp={setShowTapHelp} guestOffer={guestOffer}
            tapPerson={tapPerson} addGuest={addGuest} run={run} />
        )}

        {hasMaterial && (
          <MaterialSection open={openSection === 'material'} onToggle={() => toggleSection('material')} sectionRef={(el) => { sectionRefs.current.material = el }}
            busy={busy} rm={rm} mittel={mittel} lines={lines} shownGroups={shownGroups} extraLines={extraLines}
            matSearch={matSearch} setMatSearch={setMatSearch} matPending={matPending} stepMittel={stepMittel}
            run={run} />
        )}

        {hasZeiten && (
          <ZeitenSection open={openSection === 'zeiten'} onToggle={() => toggleSection('zeiten')} sectionRef={(el) => { sectionRefs.current.zeiten = el }}
            busy={busy} rm={rm} zeitDays={zeitDays} alarmIso={rm?.alarmiertAt ?? incident.started_at} gruppenCfg={gruppenCfg} fahrzeugeCfg={fahrzeugeCfg}
            onGruppeZeit={onGruppeZeit} onFahrzeugZeit={onFahrzeugZeit} />
        )}

        <AngabenSection open={openSection === 'angaben'} onToggle={() => toggleSection('angaben')} sectionRef={(el) => { sectionRefs.current.angaben = el }}
          incident={incident} rm={rm} roster={roster} rankOf={rankOf} kontaktperson={kontaktperson} kontaktTel={kontaktTel}
          savedPersonen={savedPersonen} savedTiere={savedTiere} setGerettete={setGerettete}
          run={run} flushMeta={flushMeta} markPickedPresent={markPickedPresent} />

        <PartnerSection open={openSection === 'partner'} onToggle={() => toggleSection('partner')} sectionRef={(el) => { sectionRefs.current.partner = el }}
          busy={busy} partners={partners} partnerRows={partnerRows} partnerDraft={partnerDraft} setPartnerDraft={setPartnerDraft}
          commitPartner={commitPartner} savePartner={savePartner} removePartner={removePartner} run={run} />
        <BeilagenSection open={openSection === 'beilagen'} onToggle={() => toggleSection('beilagen')} sectionRef={(el) => { sectionRefs.current.beilagen = el }}
          busy={busy} attachments={attachments} uploading={uploading} addBeilagen={addBeilagen} removeBeilage={removeBeilage} run={run} />
      </div>

      {/* Abschluss: Einsatzende + Rückmeldung ELZ live right before the PDF — they are
          the LAST actions of an Einsatz, not something to hunt for inside a section */}
      <section className="cv-card cv-abschluss">
        <div className="cv-matgroup-head">{C.abschlussHead}</div>
              {/* «Jetzt» on both: the ordinary case is that the Einsatz has just ended and the
                  ELZ has just been phoned, and hunting the current time down a wheel to record
                  the moment you are standing in is work the tablet's Rapport does not ask for
                  either. The wheel stays for everything filled in the morning after. */}
              <div className="cv-row" data-step="zeiten">
                <span>{C.ende}</span>
                {/* the tablet's control and rule: date + time, «Leeren» clears it (12.11.2026 — a
                    cleared field used to be ignored here, so a wrong Einsatzende stuck) */}
                <DateTimeField ariaLabel={C.ende} value={endedAt} disabled={busy} nowLabel={C.jetzt} days={zeitDays}
                  onCommit={(iso) => {
                    void run({ kind: 'setMeta', patch: { endedAt: iso ?? undefined } })
                  }} />
              </div>
              <div className="cv-row" data-step="rueckmeldung">
                <span>{C.rueckmeldung}</span>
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
                        void run({ kind: 'setMeta', patch: { rueckmeldungElz: { ...rm?.rueckmeldungElz, name: v || undefined } } }).then(async (saved) => {
                          if (!saved) return
                          // presence only: who called the ELZ was on the Einsatz, but no derived
                          // Bemerkung — the Rückmeldung is already its own line on the Rapport
                          await markPickedPresent(v, saved)
                        })
                      }}
                    />
                  </div>
                  <DateTimeField ariaLabel={C.rueckZeit} value={rm?.rueckmeldungElz?.at} disabled={busy} nowLabel={C.jetzt}
                    days={zeitDays}
                    onCommit={(iso) => { void saveRueck({ at: iso ?? undefined }) }} />
                </div>
              </div>
      </section>

      {/* What is still missing, BEFORE the buttons that make the paper — the same seven
          Mindestangaben the tablet checks, each one a chip that opens its section and points at
          the field (jumpToStep). It used to be a comma-separated sentence UNDER the buttons: you
          read «Noch leer: Einsatzende, Kurzbericht», then hunted for them yourself down a page
          six sections long, after having already pressed print. */}
      {shownMissing.length > 0 && (
        <div className="form-warn form-warn-amber cv-missing" role="status">
          <Icon id="warn" />
          <span>{C.missingHead}</span>
          {shownMissing.map((s) => (
            <button key={s} type="button" className="form-warn-act"
              title={fillTemplate(C.missingGo, { step: AB.steps[s] })}
              aria-label={fillTemplate(C.missingGo, { step: AB.steps[s] })}
              onClick={() => jumpToStep(s)}
            >{AB.steps[s]}</button>
          ))}
          {/* printing is never blocked by this (form model 2026-07-17) — say so, so nobody
              waits for a complete sheet before taking one to the Magazin */}
          <span className="cv-missing-note">{C.missingNote}</span>
        </div>
      )}

      <div className="cv-pdfbar">
        {/* KP active → the buttons step back to quiet secondary styling (never hidden or
            disabled — a phone print must stay possible, it's just no longer the main path) */}
        <Button variant={kpActive ? 'secondary' : 'primary'} className={cx('cv-pdf', kpActive && 'cv-quiet')}
          disabled={busy || pdfBusy} onClick={() => setConfirmOut('pdf')}
          icon={pdfBusy ? <ShellLoader /> : <Icon id="doc" />}>
          {pdfBusy ? R.sending : C.rapportPdf}
        </Button>
        {printStatus?.available && (
          <Button className={cx('print-send', kpActive && 'cv-quiet', !printStatus.online && 'offline')}
            disabled={busy || printBusy} onClick={() => setConfirmOut('print')}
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
            <Button variant="primary" onClick={confirmOutput}>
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
