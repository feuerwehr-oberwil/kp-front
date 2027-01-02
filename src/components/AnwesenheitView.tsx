import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react'
import { useScreenBack } from '../lib/useScreenBack'
import { ONE_LINE } from '../lib/fieldKeys'
import { Icon } from '../lib/icons'
import { SearchField } from './SearchField'
import type { AttendanceEntry, AttendanceOrt, AttendanceState, LngLat, Person, PresenceInterval, ReactivateResult, Shift, ShiftBand } from '../types'
import { ageMinutes, type LivePerson } from '../lib/usePersonPositions'
import { fmtDistance, haversineM } from '../lib/geo'
import type { ZeitplanSheet } from '../lib/zeitplanPrint'
import { cx } from '../lib/cx'
import { useMovedRow } from '../lib/useMovedRow'
import { useSteadyFns } from '../lib/useSteadyFns'
import { useFieldDraft } from '../lib/useFieldDraft'
import { appConfig } from '../config/appConfig'
import { useIsPhone } from '../lib/useIsPhone'
import { usePageQuery, useWholeWidth } from '../lib/pageWidth'
import { WIDE_QUERY } from '../lib/breakpoints'
import { incidentSlot, useIncidentSlot } from '../lib/draftKeep'
import { usePageHeadFit } from '../lib/pageHeadFit'
import { fillTemplate, fmtSpanShort, hhmm, stripUnprintable } from '../lib/format'
import { getDeploymentConfig, personnelProviderName, subscribeDeploymentConfig } from '../lib/deploymentConfig'
import { useCrewPhotos } from '../lib/crewPhotos'
import { rankDisplay, rankOrder } from '../lib/rank'
import { RankBadge } from './RankBadge'
import { matchesQuery, searchQuery } from '../lib/search'
import { intervalsOf, isPresent } from '../lib/attendanceIntervals'
import { isOnlyPresentMatch, matchesAny, stateMatches, toggled, type StateKey } from '../lib/attendanceFilter'
import { ortCounts, ortOf } from '../lib/attendanceOrt'
import { fmtDayShort, fmtStartValue, incidentDays, isOtherDay } from '../lib/zeitplanFormat'
import { fitSpan, nextHorizon, timelineSpan } from '../lib/shifts'
import { CaptureUsageChip, type CaptureUsage } from './CaptureUsageChip'
import { Segmented } from './Segmented'
import { PhoneTabBar } from './PhoneTabBar'
import { Menu, Sheet } from '../lib/overlays'
import { TimeBlockSheet } from './TimeBlockSheet'
import { timeBlockLabels } from '../lib/timeBlockLabels'
import { EmptyState } from './EmptyState'
import { SyncGlyph } from './SyncGlyph'
import { Button, IconButton } from './Button'
import { LoadingStatus, ShellLoader } from './ShellLoader'
import { ZeitplanView } from './ZeitplanView'
import { BandGrid } from './BandGrid'
import { KpRueckAssigned } from './KpRueckAssigned'
import type { KpRueckDetails, KpRueckLink } from '../lib/incidents'
import { AnrueckendBlock } from './AnrueckendBlock'
import s from './Anwesenheit.module.css'
import { readsStrip } from '../lib/laneVars'
import c from './SurfaceControls.module.css'
import { FilterStrip } from './FilterStrip'
import { ClosedStrip } from './ClosedStrip'
import { useMinuteTick } from '../lib/minuteClock'
import { serverNow } from '../lib/serverClock'

/** Zeitraum stops for the Zeitplan axis, in hours — from one watch to a WEEK. The long tail
 *  (120 h, 168 h) is for the deployment that does not end on day four: an Elementarereignis
 *  with a Pikett rota runs into a second week, and a plan that cannot show it is planned
 *  somewhere else. */
/** The head's ladder (lib/pageHeadFit): the poster read-out steps aside first, then the tiles fold
 *  TOGETHER, each to its glyph OVER its word (owner pick 24a, 17.11.2026 – «Drucken» went bare
 *  beside a still-worded «Erneut laden»). */
const HEAD_FOLD = { qr: 1, tiles: 2 } as const

const HORIZONS = [3, 6, 9, 12, 18, 24, 36, 48, 72, 96, 120, 168]

/** the Zeitplan's and the Schichten grid's writers on a session that has none (see planAvailable) */
const noop = () => {}



/** The three readings of this surface. `bands` is the Schichten grid — shift-major over discrete
 *  time, the transpose of the Zeitplan (see BandGrid). It is a TAB and not an entry in the ⋯ menu
 *  on purpose: a whole way of working does not belong behind three dots. */
type AnwesenheitTab = 'list' | 'plan' | 'bands'

/** Which tab was open, remembered in `sessionStorage` and stamped with the incident
 *  (lib/draftKeep · incidentSlot).
 *
 *  Deliberately not the device cookie it used to be. Coming back to the tab you were working
 *  in matters across a RELOAD mid-incident — that is what the memory is for — but a choice
 *  made last week should not decide where a fresh launch lands, and it should certainly not
 *  follow you into a different Einsatz. sessionStorage dies with the app; the incident stamp
 *  covers switching. Anything else falls back to the crew list, which is what this surface is
 *  for and the only one of the three that is useful before anyone has planned anything. */
const keptTab = incidentSlot<AnwesenheitTab>('kp-front-anwesenheit-tab', 'session')

/** A Zeitraum length for the read-out: «12», or «2,5» for a fitted half-hour window. */
const fmtHours = (h: number): string =>
  h.toLocaleString(appConfig.locale, { maximumFractionDigits: 1 })

/** …and whether «Nur Anwesende» was on, remembered exactly the same way and for the same reason:
 *  a narrowing survives the reload you did mid-Einsatz, and dies with the app. Default OFF — a
 *  list that opens already hiding people is a list that lies about the Mannschaft. */
const keptOnlyPresent = incidentSlot<boolean>('kp-front-anwesenheit-present-only', 'session')


/** a block's duration for the card head — nothing (not «NaN min») when an end is unparseable. Whole
 *  minutes (fmtSpanShort cuts), like the Rapport's (attendanceIntervals · totalMinutes): 35:30 reads
 *  «35 min» on both */
const spanOrNothing = (ms: number) => (Number.isFinite(ms) ? fmtSpanShort(ms) : undefined)

/**
 * Every recorded block of one person, opened from the row's «+».
 *
 * A single chip on the row can only ever show the LATEST block, which reads as the whole story
 * when somebody has come and gone twice. This lists them all, corrects any of them, and is where
 * a return is opened. Built on the SAME sheet the Zeitplan's Schichten use, so the two stay
 * identical rather than drifting apart.
 */
function PresenceSheet({ person, blocks, note, canEdit, startedAt, endedAt, onSetTimes, onRemoveBlock, onSetNote, onRemoveGuest, onBack, onClose }: {
  person: Person
  blocks: PresenceInterval[]
  /** free remark on this person for this incident («Fahrer TLF», «abgelöst 21:40») */
  note?: string
  onSetNote?: (personId: string, note: string) => void
  /** take a hand-added person off the sheet entirely — never offered for a roster row */
  onRemoveGuest?: (p: Person) => void
  canEdit: boolean
  /** incident alarm time — drives the day labels and the «ab Beginn» shortcut */
  startedAt?: string | null
  /** the Rapport's Einsatzende, once there is one (closed, or reopened for a Nachtrag) – an open
   *  stretch then reads as running to it, the way the Personalblatt prints it */
  endedAt?: string | null
  onSetTimes?: (personId: string, patch: { from?: string; to?: string }, index?: number) => void
  /** drop one recorded block — the sheet was the only place it was visible and the only place it
   *  could not be removed, so a mis-tapped «Weiterer Block» was permanent */
  onRemoveBlock?: (personId: string, index: number) => void
  onBack: () => void
  onClose: () => void
}) {
  const A = appConfig.copy.anwesenheit
  const open = blocks.length > 0 && !blocks[blocks.length - 1].to
  // One clock, read once when the sheet opens, for «seit 29 min» on a running stretch. A lazy
  // initialiser rather than a bare Date.now() in the body: reading the wall clock during render is
  // impure and re-runs on every keystroke in a time field. The number then stands still while the
  // sheet is open, which is the right trade — this surface is transient, and a ticking hook here
  // is exactly the shape that once cost the phone its battery.
  const [openedAt] = useState(() => serverNow())
  // ⚠️ Once the Einsatz HAS an Einsatzende, an open stretch does not run on: it ends there, on the
  // Personalblatt as for everybody else (lib/report · open blocks borrow `endedAt`). «noch da · läuft
  // 1 h 37» said otherwise, and both walkers set a «bis» by hand – one 6 minutes past the
  // Einsatzende (owner pick UX journeys B3·22, 25.11.2026). Wording only: the record is unchanged.
  const endMs = endedAt ? Date.parse(endedAt) : NaN
  const ended = Number.isFinite(endMs)
  const days = incidentDays(startedAt, openedAt)
  const labels = timeBlockLabels(A.blockRemove)
  // the Bemerkung writes when it is left – a blur, or the sheet swiped away under it – and only
  // after an edit here: untouched, it shows the synced note (lib/useFieldDraft; a focus + blur
  // wrote the opening value back over another device's change, UX pattern sweep 29.11.2026)
  const noteDraft = useFieldDraft(note ?? '', (v) => onSetNote?.(person.id, stripUnprintable(v)))
  return (
    <TimeBlockSheet
      title={fillTemplate(A.blocksTitle, { name: person.displayName })}
      subject={person.displayName}
      sectionTitle={A.blocksSection}
      emptyLabel={A.blocksNone}
      // no closing note (sweep 30.10.2026, owner: «a somewhat useless info field»): the rows are
      // plainly this person's times and plainly editable — the Zeitplan keeps its own hint
      // Always offered. While a block is still running, adding one closes it at this moment and
      // opens the next — that is a relief in place, and waiting for the row to be cycled to
      // «gegangen» first made the common case take two surfaces.
      addLabel={canEdit ? (open ? A.addBlock : A.backAgain) : undefined}
      onAdd={canEdit ? onBack : undefined}
      onClose={onClose}
      // the «bis» picker's named clear says what it sets: «Einsatzende» once there is one
      labels={ended ? { ...labels, reopen: A.incidentEnd } : labels}
      days={days}
      // The remark belongs to the person on THIS Einsatz, not to their roster entry: «Fahrer
      // TLF», «abgelöst 21:40». It sits with the times because that is the one surface that is
      // already about what this person did here, and it prints on the Personalblatt beside them.
      extra={canEdit && onSetNote ? (
        <label className="ip-field">
          <span>{A.noteLabel}</span>
          <input
            className="ip-input" value={noteDraft.value} placeholder={A.notePlaceholder}
            // a remark is one line beside the name on the Personalblatt; an essay pasted in
            // here used to make the whole Rapport fail to compose (app/report · _clip_note)
            maxLength={240}
            onChange={(e) => noteDraft.change(e.target.value)} onBlur={noteDraft.commit}
            {...ONE_LINE}
          />
        </label>
      ) : note ? (
        <div className="ip-field"><span>{A.noteLabel}</span><b>{note}</b></div>
      ) : null}
      // Only for somebody who is not on the Mannschaftsliste. A roster row cannot be «removed» —
      // it goes back to frei by tapping — but a hand-added person can be a mistake, and then there
      // has to be a way off the sheet. It lives HERE rather than on the row, because the row's tap
      // is the one gesture that must never delete anybody. In the footer, far left (the one
      // footer rule, UX sweep F5) — it used to trail the Bemerkung in the body.
      danger={canEdit && person.guest && onRemoveGuest ? (
        <Button variant="danger" icon={<Icon id="trash" />} onClick={() => onRemoveGuest(person)}>
          {A.removeGuest}
        </Button>
      ) : undefined}

      blocks={blocks.map((iv, i) => ({
        key: String(i),
        from: iv.from,
        to: iv.to,
        openLabel: ended ? A.incidentEnd : A.stillHere,
        openValue: ended && endedAt ? fmtStartValue(endedAt, days) : undefined,
        fromStartClock: ended && startedAt ? fmtStartValue(startedAt, days) : undefined,
        // Same card as the Zeitplan, but the head is a READ-OUT here: a stretch of presence has no
        // second state to flip into — it is running or it is finished, and that is decided by the
        // row in the list, not in this sheet. So no switch, and no «umschalten» on hover.
        head: iv.to
          ? { label: A.ended, tone: 'done' as const }
          : ended
            ? { label: startedAt && iv.from === startedAt ? A.wholeIncident : A.untilIncidentEnd, tone: 'open' as const }
            : { label: A.running, tone: 'open' as const },
        duration: spanOrNothing((iv.to ? Date.parse(iv.to) : ended ? endMs : openedAt) - Date.parse(iv.from)),
        // the instant as the picker showed it, date included (docs/rapport.md › Times): no day is
        // inferred from the other end any more, and a block that ends up reversed says so (warn)
        onFrom: canEdit && onSetTimes ? (iso) => onSetTimes(person.id, { from: iso }, i) : undefined,
        warn: !!iv.to && Date.parse(iv.to) <= Date.parse(iv.from),
        // FIRST block only, and never when it would swallow this block's own end: pulling a
        // LATER block back to the alarm time made it span every earlier block, and totalMinutes
        // simply sums — a 2 h return became 38 h on the Rapport, counting block 1 twice.
        // Offered even when the start ALREADY is the alarm time — the tab then shows as pressed
        // and says so, instead of disappearing at the one moment you might want to return to it.
        // Still the FIRST stretch only: pulling a later one back to the alarm time makes it span
        // every earlier one, and totalMinutes simply sums — a 2 h return once reached the Rapport
        // as 38 h that way.
        onFromStart: canEdit && onSetTimes && startedAt && i === 0
          && (!iv.to || Date.parse(startedAt) < Date.parse(iv.to))
          ? () => onSetTimes(person.id, { from: startedAt }, i) : undefined,
        fromStartValue: startedAt ? fmtStartValue(startedAt, days) : undefined,
        fromIsStart: !!startedAt && iv.from === startedAt,
        // «noch da» on EVERY end, as asked: emptying it says the person never left, and an open
        // stretch runs to the Einsatzende for the Rapport (attendanceIntervals.totalMinutes).
        // ⚠ It is deliberately NOT restricted to the last row any more — see the note in the
        // handover: opening an earlier stretch while a later one exists double-counts those hours.
        onReopen: canEdit && onSetTimes
          ? () => onSetTimes(person.id, { to: undefined }, i) : undefined,
        onRemove: canEdit && onRemoveBlock ? () => onRemoveBlock(person.id, i) : undefined,
        // also offered while the stretch is still OPEN — that is how it gets closed from here
        onTo: canEdit && onSetTimes ? (iso) => onSetTimes(person.id, { to: iso }, i) : undefined,
      }))}
    />
  )
}

/**
 * The chosen sheet, before it goes anywhere.
 *
 * Two menu entries and two ways out would be four entries; this is the fold. The sheet names what
 * it is about to produce — how many people, how many bands, as of when — which is both the
 * confirmation (paper is out of the machine before a toast has faded, and it does not undo) and
 * the sanity check on whether the search + rank filter above are set the way you meant.
 */
function PaperSheet({ sheet, people, bands, printOnline, onPrint, onDownload, onClose }: {
  sheet: ZeitplanSheet
  people: Person[]
  bands: number
  printOnline?: boolean
  onPrint?: () => Promise<void>
  onDownload?: () => Promise<void>
  onClose: () => void
}) {
  const Z = appConfig.copy.zeitplan
  const schicht = sheet === 'schichtplan'
  // read once, as the sheet opens: this is «Stand», the moment the sheet was asked for
  const [openedAt] = useState(() => new Date(serverNow()))
  // The sheet stays open with the loader in its button until the PDF is there (owner, 28.10.2026:
  // every print and download shows that it is working) – it used to close at once, and the
  // seconds the server takes looked like nothing had happened.
  const [busy, setBusy] = useState(false)
  // the PDF and the station printer both keep the sheet (and its loader) until they are done
  const run = async (act?: () => Promise<void>) => {
    if (!act) return
    setBusy(true)
    try { await act() } finally { setBusy(false) }
    onClose()
  }
  return (
    <Sheet open onClose={onClose} fit title={schicht ? Z.sheetSchichtplanTitle : Z.sheetVerfuegbarkeitenTitle}
      footer={
        <>
          {onDownload && (
            <Button disabled={busy} aria-busy={busy || undefined} icon={busy ? <ShellLoader /> : undefined}
              onClick={() => void run(onDownload)}>{busy ? Z.pdfBusy : Z.pdf}</Button>
          )}
          {onPrint && (
            <Button variant="primary" icon={<Icon id="printer" />} disabled={busy} onClick={() => void run(onPrint)}>
              {appConfig.copy.printRelay.send}
              <span className={`dot print-relay-dot${printOnline ? ' online' : ''}`} aria-hidden />
            </Button>
          )}
        </>
      }
    >
      <p className={s.paperContent}>
        {schicht
          ? fillTemplate(Z.sheetContentBands, { people: Z.peopleCount(people.length), bands: Z.bandsCount(bands), t: hhmm(openedAt) })
          : fillTemplate(Z.sheetContent, { people: Z.peopleCount(people.length), t: hhmm(openedAt) })}
      </p>
      <p className={s.paperHint}>{schicht ? Z.sheetSchichtplanHint : Z.sheetVerfuegbarkeitenHint}</p>
    </Sheet>
  )
}

// The Anwesenheit surface: one unified, compact grid of the whole Mannschaft. Each name is a
// button whose tap cycles its state — frei → anwesend → gegangen → frei — so a single view
// both shows and edits attendance with no mode switching (3am tenet: recognition over recall).
// A member in an active Atemschutz-Trupp is locked: tapping jumps to the Trupp instead of
/**
 * Where a person is, next to their name.
 *
 * This is the surface the whole live-position feature exists for: the FU is looking at the
 * crew list and wants to know that the two sent on the Wassertransport really are at the
 * Weiher — and how to reach them if not. So the chip is deliberately **neutral**: distance is
 * information, never a warning. Somebody 3 km out is doing what they were told, and colouring
 * that amber would turn a working picture into an accusation.
 *
 * The row renders none at all when that person is not sharing — an empty slot says "no data",
 * which is honest, where a dash or a «kein Standort» label would imply something is missing.
 */
function LivePositionChip({ text, atScene, onShow }: {
  text: string
  atScene: boolean
  onShow?: () => void
}) {
  const L = appConfig.copy.livePosition
  // Icon ONLY on the row. «63 m · jetzt» is the answer to a question you ask about ONE person,
  // and printed behind every name it became a second column of numbers competing with the name
  // — the thing the list is actually read for. The reading is not lost: it is the tooltip and
  // the accessible name, and tapping still puts the person on the map, which is the real answer.
  const label = `${text}${onShow ? ` – ${L.tapHint}` : ''}`
  return (
    <button
      type="button"
      className={cx(s.livePos, atScene && s.livePosHere)}
      onClick={onShow}
      disabled={!onShow}
      title={label}
      aria-label={label}
    >
      <Icon id="locate" />
    </button>
  )
}

/** The chip's reading for one shared position, as primitives (a row re-renders when they change,
 *  not when the position map is rebuilt): «63 m · vor 2 min», or «am Einsatzort» under the GPS
 *  noise floor. Read with the minute clock the list renders on. */
function livePositionReading(live: LivePerson, center: LngLat | undefined, nowMs: number): { text: string; atScene: boolean } {
  const L = appConfig.copy.livePosition
  const mins = ageMinutes(live.at, nowMs)
  const dist = center ? fmtDistance(haversineM(center, live.coord)) : ''
  // Under the GPS noise floor there is no meaningful distance to state — «12 m» would be a
  // precision the fix does not have. At the Einsatzort is the useful reading anyway.
  const atScene = center ? haversineM(center, live.coord) < 60 : false
  const text = atScene
    ? L.atScene
    : fillTemplate(mins === 0 ? L.chipNow : L.chip, { d: dist, n: String(mins) })
  return { text, atScene }
}

/** The row's writers, each by person id – steady for the list's life (useSteadyFns), so a tap
 *  on one row hands every other row the same props. */
type PersonRowActions = {
  cycle: (id: string) => void
  openBlocks: (id: string) => void
  setOrt?: (id: string) => void
  showOnMap?: (id: string) => void
}

/**
 * One person on the crew list: the name button whose tap cycles the presence, the Ort, the live
 * position and the clock to the Zeiten sheet.
 *
 * Memo'd, with only row-own primitives for props: one tap on a 40-name list renders the tapped
 * row and no other (perf sweep 26.11.2026 – every row rendered on every commit of the workspace).
 * `copy` is the catalogue's Anwesenheit block, so a locale that lands renders the rows too; the
 * station config (the rank list RankBadge reads) is subscribed, so a late answer renders them.
 */
const PersonRow = memo(function PersonRow({
  id, name, rank, guest, inactive, state, ort, hasNote, hasBlocks, locked, canEdit,
  rosterProvider, liveText, liveAtScene, moved, photo, actions, copy: A,
}: {
  id: string
  name: string
  rank?: string
  guest: boolean
  /** not (any more) on the roster's source – the button's title says so */
  inactive: boolean
  state: 'frei' | 'present' | 'left'
  ort: AttendanceOrt
  hasNote: boolean
  hasBlocks: boolean
  /** present and in an active Trupp – the tap jumps to the Trupp */
  locked: boolean
  canEdit: boolean
  rosterProvider: string | null
  /** the live-position reading, absent while this person is not sharing */
  liveText?: string
  liveAtScene: boolean
  /** just came into this state's group (wide screens) – the row is ringed for a moment */
  moved: boolean
  /** the person's photo, a base64 JPEG (lib/crewPhotos); without one the row starts at the Grad */
  photo?: string
  actions: PersonRowActions
  copy: typeof appConfig.copy.anwesenheit
}) {
  useSyncExternalStore(subscribeDeploymentConfig, getDeploymentConfig)
  const present = state === 'present'
  const left = state === 'left'
  const ortLabel = ort === 'station' ? A.ortStation : A.ortScene
  return (
    <div data-person={id} className={cx(s.person, present && s.isPresent, left && s.isLeft, moved && s.moved)}>
      <button
        type="button"
        className={s.personMain}
        disabled={!canEdit}
        onClick={() => actions.cycle(id)}
        // «zuerst über Raus melden austreten» tells a writer how to get the row free
        title={locked && canEdit ? A.lockedTitle
          : inactive ? (rosterProvider ? fillTemplate(A.notInSource, { provider: rosterProvider }) : A.notInDivera)
            : undefined}
      >
        {/* no status dot (29.09.2026, owner: the tint alone says «anwesend»); the state
            word rides in the button's name for a screen reader instead */}
        <span className="sr-only">{present ? A.statusPresent : left ? A.statusLeft : A.statusFrei}: </span>
        {photo && <img className={s.photo} src={`data:image/jpeg;base64,${photo}`} alt="" draggable={false} />}
        {/* the app's one Dienstgrad chip — it renders nothing for a rank the station's
            list has no abbreviation for (an EMPTY badge in front of the name, once) */}
        <RankBadge rank={rank} />
        {/* somebody recorded for this Einsatz only — the badge sits where a Grad would,
            so the row still reads «who is this» before it reads the name */}
        {guest && <span className="ip-badge ip-badge-arch">{A.guestBadge}</span>}
        <span className={s.name}>{name}</span>
        {/* ⚠️ NO remark text in the row. It was shown here so it would not be
            forgotten — and it took the width away from the NAME («Anna Me…»), which is
            the one thing this list exists to show. The remark lives in the person's
            sheet; a dot on the clock button says there IS one. */}
        {/* «in a Trupp», with or without Atemschutz: the Trupps' own glyph, grey. The amber gauge is
            the Atemschutz alarm's */}
        {locked && <Icon id="stopwatch" />}
      </button>
      {/* NO time on the row. It carried a whole editor — and once a start sitting on the
          alarm time read «ab Beginn», that word alone took most of the width and crushed
          the name to «B…», which is the one thing this list must never do. The times
          belong to the sheet, where a person's several stretches are all visible at once
          instead of just the latest. The row answers «who is here», the sheet «since
          when, exactly». */}
      {/* Rückkehr — the tap cycle's third step CLEARS the row (frei), and it must keep
          doing that (it is the only way back from a mis-tick). So coming back gets its
          own control: it opens a NEW block instead of reopening the closed one. */}
      {/* THE one clock in the row, always there: it opens the sheet where several
          stretches — came, went, came back — are added and corrected. The chip beside it
          edits the single time shown; this is the way to all the others. */}
      {/* Am Einsatzort oder noch im Magazin – the place's GLYPH on the row (pin = vor Ort,
          Haus = Magazin), and a tap opens the two-row choice that says it in words (owner
          note 26.11.2026 – replaces M·8's «Vor Ort ▾» word on the chip, 25.11.2026: the
          word took the row's width). Still never the one-tap flip of 09.08.2026: a stray
          tap moved somebody to the Magazin without a word, two taps and a named choice
          cannot. The accessible name carries the place. Only on somebody who is HERE:
          «wo ist jemand, der gegangen ist» has no answer worth a control. */}
      {present && (
        canEdit && actions.setOrt ? (
          <Menu
            trigger={
              <button type="button" className={cx(s.ort, ort === 'station' ? s.ortStation : s.ortScene)}
                title={`${fillTemplate(A.ortPick, { name })}: ${ortLabel}`}
                aria-label={`${fillTemplate(A.ortPick, { name })}: ${ortLabel}`}>
                <span className={s.ortChip}>
                  <Icon id={ort === 'station' ? 'station' : 'pin'} />
                </span>
              </button>
            }
            items={[{
              kind: 'radio' as const,
              // the menu IS this one choice: a pick closes it (owner note 26.11.2026)
              closeOnPick: true,
              value: ort,
              // a pick of the place already set changes nothing – that is the point
              onChange: (v: string) => { if (v !== ort) actions.setOrt?.(id) },
              options: [
                { value: 'scene', label: <span className={cx(s.markRow, s.markOrt)}><Icon id="pin" />{A.ortScene}</span> },
                { value: 'station', label: <span className={cx(s.markRow, s.markOrt, s.markOrtStation)}><Icon id="station" />{ort === 'station' ? A.ortStation : A.ortToStationPick}</span> },
              ],
            }]}
          />
        ) : (
          <span className={cx(s.ort, ort === 'station' ? s.ortStation : s.ortScene)}
            role="img" aria-label={ortLabel} title={ortLabel}>
            <span className={s.ortChip}>
              <Icon id={ort === 'station' ? 'station' : 'pin'} />
            </span>
          </span>
        )
      )}
      {/* Renders nothing at all when that person is not sharing (see LivePositionChip) */}
      {liveText !== undefined && (
        <LivePositionChip text={liveText} atScene={liveAtScene}
          onShow={actions.showOnMap ? () => actions.showOnMap?.(id) : undefined} />
      )}
      {/* for a session that cannot write too (RBAC audit 22.10.2026): the sheet is the
          only place the Zeiten and the Bemerkung can be READ, and it has a read-only mode
          – the «mit Bemerkung» filter found people whose remark nobody could open */}
      {hasBlocks && (
        <button
          type="button"
          className={cx(s.backBtn, hasNote && s.hasNote)}
          /* ⚠️ The blue dot on this button means «da steht eine Bemerkung» and nothing
             on the row said so — a mark you have to be told about is a mark nobody
             reads. It is named in the filter menu now, and the button says it too. */
          title={fillTemplate(hasNote ? A.openBlocksNote : A.openBlocks, { name })}
          aria-label={fillTemplate(hasNote ? A.openBlocksNote : A.openBlocks, { name })}
          onClick={() => actions.openBlocks(id)}
        >
          <Icon id="clock" />
          {/* its word under the glyph (pick M·8, 25.11.2026): the clock opened a sheet
              nobody could name before tapping */}
          <span className={s.actWord} aria-hidden="true">{A.zeitenWord}</span>
        </button>
      )}
    </div>
  )
})

/** a row's presence state from its attendance entry */
const presenceState = (a: AttendanceEntry | undefined): 'frei' | 'present' | 'left' =>
  isPresent(a) ? 'present' : a ? 'left' : 'frei'

/** The crew list's groups on a wide screen, in reading order. */
const STATE_GROUPS = ['present', 'frei', 'left'] as const

// marking them gone (the checkout rule). Order is stable alphabetical by name (A–Z, not by Grad –
// pick M·7, 25.11.2026) so chips don't reflow under your finger while you tap.
export function AnwesenheitView({
  people, attendance, canEdit, loading, error, blockedIds, truppOfPerson,
  onAddGuest, onZeitplan, onMarkPresent, onMarkLeft, onClear, onSetOrt, onJumpToTrupp, onReload, onUndo, onRedo, canUndo = false, canRedo = false, topBarUndoHidden = false, onSetTimes, onRemoveBlock, onSetNote, captureUsage,
  shifts, bands, onCreateBand, onSaveBand, onRemoveBand, onCycleCell, onSetCellState, onPutCellState,
  startedAt, onAddShift, onAddShiftSpan, onReplaceShift, onSetShiftTime, onRemoveShift,
  onPrintZeitplan, onDownloadZeitplan, zeitplanPrintOnline,
  livePositions, incidentCenter, onShowOnMap, incidentId, diveraResponsesFor, onBackToRapport, endedAt, closed = false, onReopen, plannedUnnamed = false, kpRueck,
}: {
  people: Person[]
  attendance: AttendanceState
  canEdit: boolean
  loading: boolean
  error: boolean
  /** person ids assigned to an active Trupp — locked against "Gegangen" until released */
  blockedIds: Set<string>
  /** record somebody who is not on the Mannschaftsliste — see useAttendanceActions · addGuest */
  onAddGuest?: (name: string, note?: string, from?: { kpRueck?: string }) => void
  /** who KP Rück assigned, while the Einsatz is connected to its card (lib/useKpRueckDetails) */
  kpRueck?: { details: KpRueckDetails; link: KpRueckLink }
  /** a link reader does not get the name of somebody who was only planned (docs/roles-and-access.md):
   *  their shift then has a row «Nur geplant» in the Zeitplan */
  plannedUnnamed?: boolean
  /** the Zeitplan is on screen, or no longer: it asks for the whole width (lib/useSplit) */
  onZeitplan?: (on: boolean) => void
  onMarkPresent: (p: Person) => void
  /** flip a present person between Einsatzort and Magazin — «wen könnte ich noch
   *  nachziehen» (see lib/attendanceOrt). Absent for a session that may not write. */
  onSetOrt?: (p: Person) => void
  onMarkLeft: (p: Person) => void
  onClear: (p: Person) => void
  /** the Trupp a locked row belongs to — the jump POINTS at that card, it does not merely
   *  open the Überwachung and leave the finding to whoever tapped */
  truppOfPerson: Map<string, string>
  onJumpToTrupp: (truppId?: string) => void
  onReload: () => void
  /** Take back the last tap on THIS list — the same step the ↶ in the top bar makes.
   *
   * ⚠️ It renders here ONLY while `topBarUndoHidden` says the top bar has dropped its history
   * pair — which since 15.09.2026 happens at exactly one width, below 360px, where the bar's
   * three gloved 44px actions leave the Einsatzname nothing (15-mobile.css). Any other time the
   * top bar's pair is the one door (06.09. — the always-on phone copy here duplicated it).
   * ⚠️ It used to be «while an Atemschutz-Alarmchip is in the bar», and that was the one moment
   * it must not have been: the pair vanished exactly while a Trupp was überfällig, and a Leitung
   * deleted by mistake was unreachable behind it. The Einsatzuhr yields to the chip now.
   * Absent for a session that may not write.
   *
   * ⚠️ Since 08.09.2026 it drives the ONE global timeline, not a stack of this list's own — so
   * «der letzte Tipp» here means the last tap anywhere, and it can perfectly well take back
   * something that happened on the Karte. It is handed the event so the confirmation caption
   * can be anchored at this button (lib/undoFlash), which is what keeps that honest. */
  onUndo?: (e: MouseEvent<HTMLButtonElement>) => void
  onRedo?: (e: MouseEvent<HTMLButtonElement>) => void
  canUndo?: boolean
  canRedo?: boolean
  /** the top bar has dropped its ↶ ↷ (below 360px) — only then does this head offer its own
   *  pair, see onUndo */
  topBarUndoHidden?: boolean
  /** correct a wrong auto-stamped time via the row's time chip (e.g. "gegangen" marked
   *  after the person already left) — same handler as the Rapport Stunden editor. Patches the
   *  CURRENT presence block; `index` targets an earlier one. */
  onSetTimes?: (personId: string, patch: { from?: string; to?: string }, index?: number) => void
  /** drop one recorded presence block (never the last one — that is what «frei» is for) */
  onRemoveBlock?: (personId: string, index: number) => void
  /** write the free remark on a person's attendance row */
  onSetNote?: (personId: string, note: string) => void
  /** QR self-reporting in use — «QR: N Einträge · zuletzt HH:MM» chip (informational) */
  captureUsage?: CaptureUsage | null
  /** Schichtenplanung — the second view of this same Mannschaft (see ZeitplanView) */
  shifts?: Shift[]
  /** …and the third: the named windows the Schichten grid puts up as columns (see BandGrid) */
  bands?: ShiftBand[]
  onCreateBand?: (label: string, from: string, to: string) => void
  /** rename + re-time in one commit; a re-time asks whether to drag the assigned people along */
  onSaveBand?: (id: string, label: string, from: string, to: string) => void
  onRemoveBand?: (id: string) => void
  /** one cell tap: leer → verfügbar → eingeteilt → leer */
  onCycleCell?: (band: ShiftBand, person: Person) => void
  /** settle a window that holds BOTH states for one person */
  onSetCellState?: (band: ShiftBand, person: Person, state: 'available' | 'confirmed') => void
  /** the right-click menu's explicit setter — like onSetCellState, but also fills an empty cell */
  onPutCellState?: (band: ShiftBand, person: Person, state: 'available' | 'confirmed') => void
  startedAt?: string | null
  onAddShift?: (p: Person) => void
  /** plan exactly the stretch swept out on the grid */
  onAddShiftSpan?: (p: Person, from: number, to: number) => void
  /** a whole shift replaced after a drag */
  onReplaceShift?: (sh: Shift) => void
  onSetShiftTime?: (id: string, patch: { from?: string; to?: string }) => void
  onRemoveShift?: (id: string) => void
  /** print / download one of the two Schichtenplanung sheets (rendered server-side) */
  /** resolves once the job is queued (or its failure was told) – the sheet waits for it */
  onPrintZeitplan?: (people: Person[], sheet: ZeitplanSheet) => Promise<void>
  /** resolves once the PDF is downloaded (or its failure was told) – the sheet waits for it */
  onDownloadZeitplan?: (people: Person[], sheet: ZeitplanSheet) => Promise<void>
  zeitplanPrintOnline?: boolean
  /** Self-reported live positions, keyed by person id (see lib/usePersonPositions). Absent for
   *  a session that may not read them — a link-scoped phone gets no crew picture at all. */
  livePositions?: Map<string, LivePerson>
  /** Einsatzort, to measure the distance from */
  incidentCenter?: LngLat
  /** jump to that person's dot on the Lage — the reason the chip is tappable */
  onShowOnMap?: (personId: string) => void
  /** stamps the remembered tab, so switching Einsatz starts on the crew list again */
  incidentId?: string
  /** The incident whose Divera Rückmeldungen the «Anrückend» block reads (AnrueckendBlock) —
   *  set only for a running Einsatz on a station with Divera, for the EL and the editors.
   *  Absent = no block, and no request: a station without Divera never sees it. */
  diveraResponsesFor?: string
  /** «‹ Rapport» in the page head – set only while this surface was opened from a Rapport row
   *  (owner pick UX journeys M·8, 25.11.2026: it replaces the floating «Zurück zum Rapport» pill
   *  here, which covered the list's last row – WorkspaceMeldungen keeps it for Material) */
  onBackToRapport?: () => void
  /** the Rapport's Einsatzende (`reportMeta.endedAt`) – the Zeiten sheet reads an open stretch as
   *  running to it once it is set (PresenceSheet, pick B3·22) */
  endedAt?: string | null
  /** the Einsatz is closed: the list is read-only, and the Rapport's amber strip says so above the
   *  search, with «Wieder öffnen» for a session that may (owner pick UX journeys B3·24, 25.11.2026 –
   *  a tap on a row did nothing, without a word) */
  closed?: boolean
  onReopen?: () => Promise<ReactivateResult>
}) {
  useScreenBack(onBackToRapport)
  // the chips' «vor 2 min»: the list renders once a minute while somebody shares (perf sweep 2,
  // 29.11.2026 – it rode the whole workspace's minute render before; lib/minuteClock)
  const minuteNow = useMinuteTick(!!livePositions?.size)
  const photos = useCrewPhotos()
  const [q, setQ] = useState('')
  const [rankSel, setRankSel] = useState<ReadonlySet<string>>(() => new Set())
  // Anwesenheit, Zeitplan and Schichten are three readings of the SAME filtered, ordered
  // Mannschaft — the search + rank filter above apply to all of them, so a name sits in the same
  // place whichever one is open.
  const [view, setView] = useIncidentSlot(keptTab, incidentId, 'list')
  const pickView = (v: AnwesenheitTab) => {
    setView(v)
    // the Zeitplan's zoom lasts only while the Zeitplan is on screen; the next visit opens fitted
    if (v !== 'plan') setHorizonH(null)
  }
  // one clock for the whole surface: it drives the «jetzt» line and the growing open bar. Only
  // ticks while the Zeitplan is on screen — the attendance list has nothing that moves.
  const [nowMs, setNowMs] = useState(() => serverNow())
  // how many hours of axis fit on screen. null = not zoomed, and the grid shows the Einsatz so
  // far + 1 h (lib/shifts · fitSpan, sweep B5 07.10.2026). Deliberately NOT stored: every open
  // starts fitted, and a picked Zeitraum lasts while the Zeitplan stays on screen (switching to
  // another tab resets it, see pickView). A stored 12 h (or
  // a 48 h from last month's Unwetter) opened tonight's Zimmerbrand on an empty grid, and
  // leaving the view is the way back to the fit, so no extra button is needed.
  const [horizonH, setHorizonH] = useState<number | null>(null)
  // the fitted window's length, for the read-out and as the zoom's starting stop
  const fitted = fitSpan(startedAt ?? null, nowMs)
  const fittedH = (fitted.to - fitted.from) / 3_600_000
  const shownH = horizonH ?? fittedH
  // finer steps than a doubling ladder: the difference between «tonight» and «the next two days»
  // is worth several stops, not two. From the fit, a step goes to the next stop past the fitted
  // length in that direction, so the first tap always visibly zooms.
  const stepHorizon = (dir: 1 | -1) => setHorizonH(nextHorizon(HORIZONS, shownH, dir))
  // person whose recorded presence blocks are open in a sheet
  const [blocksFor, setBlocksFor] = useState<string | null>(null)
  // which paper sheet was picked from the printer menu, and is now naming itself before it goes
  const [paper, setPaper] = useState<ZeitplanSheet | null>(null)
  useEffect(() => {
    if (view !== 'plan') return
    const t = setInterval(() => setNowMs(serverNow()), 30_000)
    return () => clearInterval(t)
  }, [view])
  // «Erneut versuchen» reports on itself, the same way «Jetzt synchronisieren» does
  // (IncidentSwitcher): Shell trail runs while the roster loads, and on success gives way to a
  // tick — which has to be shown HERE, because success also clears `error` and with it the
  // button's reason to exist. So the button stays for the tick's 2.5s, then leaves. `floorDone`
  // is the same 420ms floor as the sync button: a LAN round trip can settle in ~50ms, and a trail
  // that flicks past reads as a glitch rather than as work done.
  const [reloadPhase, setReloadPhase] = useState<'idle' | 'busy' | 'done'>('idle')
  const [reloadFloorDone, setReloadFloorDone] = useState(true)
  const reloadTimers = useRef<ReturnType<typeof setTimeout>[]>([])
  useEffect(() => () => { reloadTimers.current.forEach(clearTimeout) }, [])
  const runReload = () => {
    if (reloadPhase === 'busy' || loading) return
    setReloadPhase('busy')
    setReloadFloorDone(false)
    reloadTimers.current.push(setTimeout(() => setReloadFloorDone(true), 420))
    onReload()
  }
  useEffect(() => {
    if (reloadPhase !== 'busy' || loading || !reloadFloorDone) return
    // the fetch settled: still failing → back to the retry face; cleared → tick, then leave
    if (error) { setReloadPhase('idle'); return }
    setReloadPhase('done')
    reloadTimers.current.push(setTimeout(() => setReloadPhase('idle'), 2500))
  }, [reloadPhase, loading, reloadFloorDone, error])
  const A = appConfig.copy.anwesenheit
  // …and whether this is a phone, which is the only place the head carries a ↶ (see below)
  const isPhone = useIsPhone()
  // the roster's source, named only where this station has one (see deploymentConfig)
  const rosterProvider = personnelProviderName()
  /** From Full HD the crew list stands in its three states side by side (`STATE_GROUPS`): a tap
   *  moves the person to another group. Below, it is one list A–Z. */
  const wide = usePageQuery(WIDE_QUERY)

  // Distinct ranks present in the roster, most senior first — drives the quick-filter chips.
  // Only shown when at least one member carries a rank (else the row is noise).
  const ranksPresent = useMemo(() => {
    const keys = [...new Set(people.map((p) => p.rank).filter((r): r is string => !!r))]
    return keys.sort((a, b) => rankOrder(a) - rankOrder(b))
  }, [people])

  const counts = useMemo(() => {
    let present = 0
    let left = 0
    for (const a of Object.values(attendance)) {
      if (a.status === 'present') present++
      else if (a.status === 'left') left++
    }
    const { scene, station } = ortCounts(attendance)
    return { present, left, scene, station }
  }, [attendance])

  /* «NUR ANWESENDE» — one tap, all three tabs (18.09.2026).
   *
   * It used to be a planning-tab-only toggle that started ON, on the argument that the whole
   * Mannschaft on the Zeitplan axis buries the handful actually on scene. That default is gone
   * rather than left to fight this one: two ways to the same narrowing, one of them invisible and
   * pre-set, is exactly the surface that answers «wo ist die Hälfte meiner Leute» with silence.
   * ONE state now, one button, one remembered value, and it starts OFF everywhere — the crew list
   * is where people are marked present, and a list that opens already hiding the absent hides the
   * work still to be done. Somebody arriving in two hours stays plannable by default.
   *
   * ⚠️ «Anwesend» here means «Vor Ort» (attendanceFilter · PRESENT_STATE): the Magazin is not
   * here. It ANDs with the search and with both facets, like every other narrowing. */
  const [presentOnly, setPresentOnly] = useIncidentSlot(keptOnlyPresent, incidentId, false)
  const toggleOnlyPresent = () => setPresentOnly(!presentOnly)
  // …and the state narrowing, plus the one genuinely orthogonal flag. Both are SETS: several
  // picks inside a facet OR together («anwesend oder gegangen» = wer war überhaupt da), an empty
  // set means «alle». Every row carries the MARK the person row carries — the row's own look in
  // that state (plain · green tint · dimmed, 29.09.2026), the pin, the house, the Bemerkung dot —
  // so picking a filter and looking up what a glyph means stay the same gesture.
  const [stateSel, setStateSel] = useState<ReadonlySet<StateKey>>(() => new Set())
  // «hat eine Bemerkung» is the one flag that really is independent: anybody in any state can
  // carry one, so it rides ALONGSIDE the state rather than competing with it.
  const [noteOnly, setNoteOnly] = useState(false)
  const stateEntries = [
    // the three states carry NO mark (r35, 06.11.2026): a 14×10 swatch of the row's tint beside
    // the menu's checkbox read as a second, empty checkbox, and the list itself has no status mark
    // to echo. The word is the state; the two Ort glyphs below stand indented under it.
    { key: 'frei', cls: [], mark: null, label: A.statusFrei },
    { key: 'present', cls: [], mark: null, label: A.statusPresent },
    // only while somebody has gone – or while the pick is on, so that it can be taken back
    ...(counts.left > 0 || stateSel.has('left') ? [{ key: 'left' as const, cls: [], mark: null, label: A.statusLeft }] : []),
    // the two places, under the state they refine — both mean «anwesend, und zwar dort»
    { key: 'scene', cls: [s.markOrt], mark: <Icon id="pin" />, label: A.ortScene },
    { key: 'station', cls: [s.markOrt, s.markOrtStation], mark: <Icon id="station" />, label: A.ortStation },
  ] satisfies { key: StateKey; cls: string[]; mark: React.ReactNode; label: string }[]
  /** ⚠️ What is on is named in the strip under the search line (components/FilterStrip, button
   *  sweep HEADS.3, 17.11.2026) and in the button's tooltip — it is never printed on the button. A
   *  label that appears when a filter is set changes the button's width, which moves every control
   *  after it on the line AND re-anchors the dropdown: the menu jumped sideways the moment you
   *  picked something in it. */
  const stateOn = [
    ...stateEntries.filter((e) => stateSel.has(e.key)).map((e) => e.label),
    ...(noteOnly ? [A.statusNote] : []),
  ].join(' · ')
  const rankOn = ranksPresent.filter((r) => rankSel.has(r)).map(rankDisplay).join(' · ')
  /** everything narrowing the list, in the line's order (✓ · Grad · Status) – the strip's words,
   *  the ✓ by its button's word («Vor Ort»), the two groups of «Filter» by their picks' */
  const filterOn = [presentOnly ? A.onlyPresentWord : '', rankOn, stateOn].filter(Boolean).join(' · ')
  /** what the «Filter» menu has on – its tooltip; the ✓ beside it names itself */
  const facetsOn = [rankOn, stateOn].filter(Boolean).join(' · ')
  /** the Grad group only where there is a choice to make */
  const rankGroup = ranksPresent.length > 1
  const clearFilters = () => { setPresentOnly(false); setRankSel(new Set()); setStateSel(new Set()); setNoteOnly(false) }
  /** Attendance entries with no roster row: guests, mutual aid, an AdF who never synced. They
   *  are shaped like a Person so every row action below works on them unchanged — and the
   *  Rapport already prints them as guest lines. */
  const guests = useMemo((): Person[] => {
    const known = new Set(people.map((p) => p.id))
    return Object.entries(attendance)
      .filter(([id]) => !known.has(id))
      .map(([id, a]) => ({ id, displayName: a.displayNameSnapshot || id, active: true, updatedAt: '', guest: true }))
  }, [people, attendance])

  const rows = useMemo(() => {
    // umlaut-neutral, and one typo forgiven (lib/search) — «Mueller» finds Müller, «Widemr»
    // finds Widmer. A 66-name Mannschaft searched with gloves on cannot demand exact spelling.
    const needle = searchQuery(q)
    return [...people, ...guests]
      .filter((p) => !needle || matchesQuery(needle, p.displayName))
      // within a facet the picks OR; the facets AND with each other and with the search
      .filter((p) => matchesAny(rankSel, (r) => p.rank === r))
      // the quick ✓ — one tap, ANDing with everything else on this line
      .filter((p) => !presentOnly || isOnlyPresentMatch(attendance[p.id]))
      .filter((p) => matchesAny(stateSel, (k) => stateMatches(k, attendance[p.id])))
      .filter((p) => !noteOnly || !!attendance[p.id]?.note)
      // ONE list by name, A–Z («Nachname Vorname»), guests among them; the Grad stays a chip on
      // the row and the «Filter» menu still narrows to one (owner pick UX journeys M·7, 25.11.2026
      // – replaces «grouped by seniority, alpha within a rank», 19.07.2026: a roll call goes by
      // name, and the walker hunted for names jumping between rank blocks)
      .sort((a, b) => a.displayName.localeCompare(b.displayName, 'de'))
  }, [people, guests, q, rankSel, presentOnly, stateSel, noteOnly, attendance])

  /* A status set from a SEARCH hands the field straight back, empty and focused (owner,
   * 23.10.2026): people are found by typing one name after the other rather than by scrolling,
   * and having to delete «meier» before typing «studer» was a step on every single person. The
   * focus() runs inside the tap's own handler, so a phone keeps its keyboard up. Without a query
   * nothing moves – a scrolled list stays where it is. */
  const searchRef = useRef<HTMLInputElement>(null)
  const nextSearch = () => {
    if (!q) return
    setQ('')
    searchRef.current?.focus()
  }

  /* Wide screens: a person whose state changes moves to another group. ONE that moves is ringed in
   * the new place and named in that group's heading, which stays in view while the list scrolls. */
  const listRef = useRef<HTMLDivElement>(null)
  const byState = wide && view === 'list'
  /** «gegangen» has a group only once somebody has gone; a search that finds none of them keeps it */
  const stateGroups = STATE_GROUPS.filter((state) => state !== 'left' || counts.left > 0)
  const stateWord = { present: A.statusPresent, frei: A.statusFrei, left: A.statusLeft }
  const states = useMemo(() => new Map([...people, ...guests].map((p) => [p.id, presenceState(attendance[p.id])])),
    [people, guests, attendance])
  const { moved, keepFocus } = useMovedRow(states, rows, byState, listRef)

  // frei → anwesend → gegangen → frei. A present+locked member jumps to the Trupp instead.
  const cycle = (p: Person) => {
    const status = attendance[p.id]?.status
    // a locked row jumps to its Trupp instead – that leaves the list, so the search stays as it is
    if (status === 'present' && blockedIds.has(p.id)) { onJumpToTrupp(truppOfPerson.get(p.id)); return }
    keepFocus(p.id)
    nextSearch()
    if (status === 'present') {
      onMarkLeft(p)
    } else if (status === 'left') {
      // A roster row cycles back to «frei» — it is still on the Mannschaftsliste either way.
      // A guest's attendance entry IS the only record that they were ever here, so the same tap
      // would delete the person. They cycle back to «anwesend» instead, and removing one is an
      // explicit act in the Zeiten sheet — same rule as a hand-added Mittel, where 0 is a value
      // and «gelöscht» is a decision.
      if (p.guest) onMarkPresent(p)
      else onClear(p)
    } else {
      onMarkPresent(p)
    }
  }

  /** a row's person by id – the roster, then the guests (synthesised fresh on every write) */
  const personById = (id: string) => people.find((p) => p.id === id) ?? guests.find((p) => p.id === id)
  const rowActions = useSteadyFns<PersonRowActions>({
    cycle: (id) => { const p = personById(id); if (p) cycle(p) },
    openBlocks: setBlocksFor,
    setOrt: onSetOrt ? (id) => { const p = personById(id); if (p) onSetOrt(p) } : undefined,
    showOnMap: onShowOnMap,
  })

  // where the axis reaches, in words — the grid's own span, so the two can never disagree
  const horizonEndLabel = useMemo(() => {
    const sp = timelineSpan(startedAt ?? null, [], {}, nowMs, horizonH)
    const end = new Date(sp.to)
    return `${isOtherDay(end, new Date(sp.from)) ? `${fmtDayShort(end)} ` : ''}${hhmm(end)}`
  }, [startedAt, nowMs, horizonH])

  // ⚠️ Guests are NOT in `people` — they are synthesised from attendance entries that have no
  // roster row (see `guests` above). Looking the clock button's person up in `people` alone meant
  // the sheet simply never opened for one, and since a guest deliberately cannot be cycled back
  // to «frei» (that tap would delete the only record they were ever here), the sheet is their ONE
  // way out — «Gast entfernen» lives in it. So a guest could be added and then never removed.
  // Searched across both lists, not across `rows`: `rows` is filtered by the search box and the
  // rank/anwesend filters, and typing while the sheet is open would otherwise close it.
  const blocksPerson = people.find((p) => p.id === blocksFor) ?? guests.find((p) => p.id === blocksFor)
  // ⚠️ Empty means NOBODY: no roster AND nobody recorded. An empty Mannschaftsliste alone (a fresh
  // tablet offline, an import that has not run) used to hide the list of the 28 already recorded
  // and the search – the one way to enter a Gast (sweep F.1, 23.10.2026).
  const empty = !people.length && !guests.length
  /** Every name already on this surface — the roster and everybody recorded for this Einsatz. */
  const knownNames = useMemo(
    () => new Set([...people, ...guests].map((p) => p.displayName.trim())),
    [people, guests],
  )
  // ⚠️ Gated on the DATA, not on the handlers (RBAC audit 22.10.2026): a viewer reads the shift
  // slice (the server allows it, both views have a read-only mode) and may print it, but has no
  // writer wired – gating on those hid the two tabs and the paper menu from every driver.
  // The views take their writers unconditionally and call none of them while `canEdit` is off.
  const planAvailable = !!shifts
  /** …and on an empty list only for the plan of people a link reader does not get by name */
  const planTabs = planAvailable && (!empty || (plannedUnnamed && shifts.length > 0))
  const showPlan = planAvailable && view === 'plan'
  // the time axis takes the whole screen, whatever stands beside the page (lib/useSplit)
  useWholeWidth(showPlan, onZeitplan)
  // the Schichten grid is a reading of the same shift slice, so it rides the same gate – for a
  // session that cannot create a band only once there IS one: an empty grid offering nothing to
  // a viewer is worse than no third tab
  const bandsAvailable = planAvailable && !!bands && (canEdit || bands.length > 0)
  const showBands = bandsAvailable && view === 'bands'
  /** the shifts nobody on the list answers for, one row per person, last. The whole plan only: a
   *  search or a filter asks for somebody by name or state, and these have neither. */
  const planOnly = useMemo((): Person[] => {
    if (!plannedUnnamed || loading || !(showPlan || showBands) || q.trim() || filterOn) return []
    const listed = new Set([...people, ...guests].map((p) => p.id))
    return [...new Set((shifts ?? []).map((sh) => sh.personId))].filter((id) => !listed.has(id))
      .map((id) => ({ id, displayName: appConfig.copy.zeitplan.plannedOnly, active: true, updatedAt: '' }))
  }, [plannedUnnamed, loading, showPlan, showBands, q, filterOn, people, guests, shifts])

  /* the Zeitraum zoom, the first of the head's tiles on every device (Sol review, PR #702: zoom is no
     search and no filter, and the row under the head holds only those – pick 2A). The phone had it
     in the grid's clock-row corner since 30.09.2026; the head's ladder places it now, its words
     folding with the tiles («ZEITRAUM» goes) and, last, a second row (lib/pageHeadFit). */
  const horizonUntil = fillTemplate(appConfig.copy.zeitplan.horizonUntil, { t: horizonEndLabel })
  const horizonCtl = showPlan ? (
    <div className={s.horizon} data-fold={HEAD_FOLD.tiles}>
      <span className={cx(s.horizonLabel, 'fold-long')}>{appConfig.copy.zeitplan.horizon}</span>
      {/* A ZOOM, not a stepper. «−» shows MORE time (the axis zooms out), which is why
          the number beside it grows — magnifier glyphs rather than −/+ so nobody reads
          it as «make this number smaller». */}
      <IconButton variant="secondary" onClick={() => stepHorizon(1)}
        disabled={shownH >= HORIZONS[HORIZONS.length - 1]} label={appConfig.copy.zeitplan.zoomOut}><Icon id="zoom-out" /></IconButton>
      {/* At a constant px-per-hour the view is pixel-identical when you widen the window —
          only this number moved, and the scrollbar that would have hinted at more axis is
          ignored by iPadOS. Naming the end makes the control answer its own question, so the
          end STAYS when the tiles fold: under the hours, like a folded tile's word under its
          glyph (Sol review 2, PR #702 – folded, «2 h» changed and nothing said until when). */}
      <span className={s.horizonRead}>
        <b className={s.horizonValue}>{fmtHours(shownH)} h</b>
        <span className={s.horizonEnd}>
          <span className="fold-long">{horizonUntil}</span>
          {/* folded: the clock behind a range dash, the words for a screen reader */}
          <span className="fold-short"><span aria-hidden="true">–{horizonEndLabel}</span><span className="sr-only">{horizonUntil}</span></span>
        </span>
      </span>
      <IconButton variant="secondary" onClick={() => stepHorizon(-1)}
        disabled={shownH <= HORIZONS[0]} label={appConfig.copy.zeitplan.zoomIn}><Icon id="zoom-in" /></IconButton>
    </div>
  ) : null

  /* THE GAST DOOR — the same one the Trupp picker has had since 04.09.: the search field IS the
   * name entry. You look for somebody, the Mannschaftsliste cannot answer, and the last row of
   * the list offers to record them under exactly the name you typed. It replaced a «+» that
   * opened a dialog with a second name field (11.09.): the one case where the list has no answer
   * was the case that asked the same question («wer») twice, in two places.
   * It exists only while something is typed, only on the crew list (the two planning tabs are
   * about time), and never for a name that is already standing here — that offer could only
   * produce a second row reading exactly like the first. */
  const typedName = q.trim()
  /** anything typed or ticked that narrows the crew list (the «Anrückend» block steps aside) */
  const narrowed = !!typedName || presentOnly || stateSel.size > 0 || rankSel.size > 0 || noteOnly
  const guestOffer = !showPlan && !showBands && canEdit && onAddGuest && typedName && !knownNames.has(typedName)
    ? typedName : ''
  /* …and the query goes with it: the rows that answered «mus» are not the way to the next person,
   * and the freshly recorded one appears in the unfiltered list right where they belong. */
  const addGuest = () => { if (guestOffer && onAddGuest) { onAddGuest(guestOffer); nextSearch() } }

  /* the three readings — ONE list, rendered in the head on a tablet and in the docked strip on a
     phone, so the two can never offer a different set */
  const viewOptions: { value: AnwesenheitTab; label: string }[] = [
    { value: 'list', label: A.viewList },
    { value: 'plan', label: A.viewPlan },
    ...(bandsAvailable ? [{ value: 'bands' as const, label: A.viewBands }] : []),
  ]

  // ONE ROW (lib/pageHeadFit): refit when what the head carries changes
  const headRef = useRef<HTMLElement>(null)
  const searchInHead = usePageHeadFit(headRef, [
    counts.present, counts.station, counts.scene, counts.left, captureUsage?.writes, captureUsage?.lastAt,
    !!error, reloadPhase, loading, view, showPlan, showBands, shownH, horizonEndLabel, rankGroup,
  ].join('|'))

  /* the search and its filters, in the head or on a row of their own (`searchInHead`) – always,
     even on an empty surface: the search is also the Gast entry */
  const searchLine = (
    <>
      {/* ⚠️ This field is a search AND the entry for somebody who is not on the
            Mannschaftsliste (see `guestOffer`), so what is typed here can end up on the
            Personalblatt: `stripUnprintable` on the way in, and the NAME's length cap — there
            is no second field left to clean it. Enter takes the offer when the roster has no
            answer at all, which is the one case where the query can only have been a name. */}
      <SearchField
        ref={searchRef} className={c.search} value={q} onChange={(v) => setQ(stripUnprintable(v))} placeholder={A.searchPlaceholder}
        aria-label={A.searchPlaceholder} inputMode="search" maxLength={80}
        // a typed name nothing matches becomes the Gast (Enter adds it): capitalised as a name
        autoCapitalize={onAddGuest ? 'words' : 'none'}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!rows.length) addGuest() } }}
      />
      {/* THE QUICK FILTER — «Nur Anwesende», one tap, on all three tabs (see the note at
          `presentOnly`). It sits between the search and the funnel because that is the order
          the questions come in: who, then who right now, then which Grad / which Status. It
          is a plain pressed button rather than a row inside the funnel on purpose — the one
          narrowing asked for often enough to cost a tap and not a menu. */}
      <button
        type="button"
        className={cx(c.iconBtn, presentOnly && c.iconBtnOn)}
        aria-pressed={presentOnly}
        // The button NAMES the filter and lets `aria-pressed` carry the state, the way the
        // «Filter» tile beside it does. A label that flips to «tippen für …» on every press is an
        // instruction, and it made the accessible name of a control change under the finger.
        title={A.onlyPresent}
        aria-label={A.onlyPresent}
        onClick={toggleOnlyPresent}
      >
        {/* a TICK, the same glyph Mittel's «In Verwendung» carries: both mean «show only
            the ones that count right now». It used to be the people glyph, which read as a
            Grad filter. */}
        <Icon id="check" />
        {/* its WORD, on every device (SurfaceControls · `.word`, ELEM.13): under the glyph on a
            phone like the nav bar's tiles (EL phone sweep D2), beside it on a tablet */}
        <span className={c.word} aria-hidden="true">{A.onlyPresentWord}</span>
      </button>
      {/* ⚠️ ONE «Filter» tile, one menu with a group per QUESTION – «welcher Grad» and «wer ist
          wo» (owner pick 19, button round 17.11.2026; two tiles «Grad» + «Status» until then,
          which made the search line three tiles wide beside a phone's field). The groups narrow
          independently and AND together – «Of» + «anwesend» is one question; inside a group the
          picks OR. The tile never PRINTS what it has on (that changed its width and re-anchored
          the dropdown): the «Gefiltert:» strip under the line names both groups, the tooltip too.
          Modal like every menu (owner, 17.11.2026 – a tap beside a menu only closes it, it never
          cycles the presence of the name row under the finger). Grad only where the Mannschaft
          has more than one; Status only on the crew list – the two planning tabs are about time,
          and «wer ist im Magazin» is not a question you ask of a Zeitplan. */}
      {(rankGroup || view === 'list') && (
        <Menu
          trigger={
            <button className={cx(c.iconBtn, (rankSel.size > 0 || stateSel.size > 0 || noteOnly) && c.iconBtnOn)}
              aria-label={facetsOn ? `${A.filterLabel} – ${facetsOn}` : A.filterLabel}
              title={facetsOn ? `${A.filterLabel} – ${facetsOn}` : A.filterLabel}>
              <Icon id="filter" />
              <span className={c.word} aria-hidden="true">{A.filterWord}</span>
            </button>
          }
          // CHECKBOXES, not a one-of-N: «Of + Wm» is the Kader, and that is a real question.
          // Base UI keeps the menu open on a checkbox, which is what composing a set needs.
          // «Alle» leads each group – the readable «nothing is filtered» state of THAT group;
          // un-ticking your way back out is a gesture nobody would find at 3am.
          items={[
            ...(rankGroup ? [
              { kind: 'head' as const, label: A.rankFilterWord },
              { kind: 'check' as const, label: A.rankAll, checked: rankSel.size === 0, onChange: () => setRankSel(new Set()) },
              // rankDisplay, NOT rankLabel: a rank the station's list does not cover came out
              // as a blank row (see lib/rank)
              ...ranksPresent.map((r) => ({
                kind: 'check' as const,
                label: rankDisplay(r),
                checked: rankSel.has(r),
                onChange: () => setRankSel((sel) => toggled(sel, r)),
              })),
            ] : []),
            ...(view === 'list' ? [
              { kind: 'head' as const, label: A.statusFilterWord },
              // «Alle» clears the states but LEAVES the Bemerkung flag: they are separate
              // questions, and a row under «Status» that silently switched off a checkbox
              // below the rule would be the same trap the split Ort group was.
              { kind: 'check' as const, label: A.statusAll, checked: stateSel.size === 0, onChange: () => setStateSel(new Set()) },
              ...stateEntries.map((e) => ({
                kind: 'check' as const,
                label: <span className={cx(s.markRow, ...e.cls)}>{e.mark}{e.label}</span>,
                checked: stateSel.has(e.key),
                onChange: () => setStateSel((sel) => toggled(sel, e.key)),
              })),
              // a CHECKBOX, not one more state: «hat eine Bemerkung» is the one flag that
              // really is orthogonal — anybody in any state can carry one. A rule divides it
              // from the states inside the Status group (overlays/Menu: only a head ends one).
              { kind: 'sep' as const },
              {
                kind: 'check' as const,
                // ⚠️ `.markNote`, not `.statusNote` — the latter is the COPY key beside it
                // (`A.statusNote`), and there is no such CSS class. CSS Modules resolved it to
                // undefined and cx dropped it, so this was the one row of the menu whose mark
                // was an empty 9px hole while every other row carried its own.
                label: <span className={cx(s.markRow, s.markNote)}><i />{A.noteOnly}</span>,
                checked: noteOnly,
                onChange: setNoteOnly,
              },
            ] : []),
          ]}
        />
      )}
      {/* (no «+» beside the search any more: the search field itself takes a name that is not
          on the Mannschaftsliste — see `guestOffer` and the last row of the list.) */}
      {/* (the inline legend strip and its phone ⓘ popover are gone — both facets live in
          the «Filter» menu above, which is also where the marks are looked up now.) */}
    </>
  )
  /* «Anrückend» — the Divera answers, as the grid's first cell across all columns. Only
   * on the unfiltered list: a search or a narrowing asks about the Mannschaft, and a block
   * that ignored it would stand there answering a different question. */
  const anrueckend = diveraResponsesFor && !narrowed && (
    <AnrueckendBlock incidentId={diveraResponsesFor} people={people} attendance={attendance}
      canEdit={canEdit} onMarkPresent={onMarkPresent} />
  )

  const fromKpRueck = kpRueck && !narrowed && (
    <KpRueckAssigned {...kpRueck} people={people} attendance={attendance}
      canEdit={canEdit} onMarkPresent={onMarkPresent} onAddGuest={onAddGuest} />
  )

  const personRow = (p: Person) => {
    const a = attendance[p.id]
    const state = presenceState(a)
    const live = livePositions?.get(p.id)
    const reading = live ? livePositionReading(live, incidentCenter, minuteNow) : undefined
    return (
      <PersonRow key={p.id} id={p.id} name={p.displayName} rank={p.rank} guest={!!p.guest}
        inactive={!p.active} state={state} ort={ortOf(a)} hasNote={!!a?.note}
        hasBlocks={intervalsOf(a).length > 0}
        locked={state === 'present' && blockedIds.has(p.id)}
        canEdit={canEdit} rosterProvider={rosterProvider}
        liveText={reading?.text} liveAtScene={!!reading?.atScene}
        moved={moved === p.id} photo={photos[p.id]} actions={rowActions} copy={A} />
    )
  }

  /* THE GAST DOOR, LAST under the matches — the same place and the same shape the Trupp
   * picker gives it. It carries the typed name itself, so the row says what the tap will
   * do instead of opening a field to ask again; and it wears the «Gast» badge the row it
   * is about to create will wear, in the slot a Grad would take. */
  const guestRow = guestOffer ? (
    <div className={s.person}>
      <button type="button" className={s.personMain} onClick={addGuest}>
        <span className="ip-badge ip-badge-arch">{A.guestBadge}</span>
        <span className={s.name}>{fillTemplate(A.addGuest, { name: guestOffer })}</span>
      </button>
    </div>
  ) : null

  return (
    <div className={s.surface} ref={readsStrip}>
      <header ref={headRef} className={s.head}>
        {/* the way back where a page's way up stands – before the title, never over the list */}
        {onBackToRapport && (
          <button type="button" className={cx('head-tile', s.headBack)} onClick={onBackToRapport}
            aria-label={appConfig.copy.abschluss.backToRapport} title={appConfig.copy.abschluss.backToRapport}>
            <Icon id="chevron-left" />{A.backToRapportWord}
          </button>
        )}
        <div className={s.headTitles}>
          <h2>{A.title}</h2>
          {/* «12 anwesend · 3 gegangen» — and, once anybody is at the Magazin,
              where those twelve are. That second half IS the answer to «wen könnte ich noch
              nachziehen», so it belongs in the head and not behind a filter. Hidden while
              everybody is at the scene: on the ordinary Einsatz it would say «12 vor Ort · 0
              Magazin» forever, which is a line that teaches you to stop reading the head.
              ⚠️ UNDER THE TITLE, the way every other surface head carries its quiet line
              (tokens · --head-*). It used to be a full-width row of its own BELOW the tabs and
              the buttons — which fixed the real problem it had (squeezed into a 250px column it
              stacked five lines deep) at the cost of a head that was a different object from the
              three next to it. It is never cut (`data-fit-check`): where the one row runs out,
              the head's ladder folds the tiles' words and, last, gives the titles a row of their
              own where the counts may wrap (lib/pageHeadFit). */}
          <p className={s.headSummary} data-fit-check>
            {fillTemplate(A.summary, { present: counts.present })}
            {counts.station > 0 && (
              <> · {fillTemplate(A.summaryOrt, { scene: counts.scene, station: counts.station })}</>
            )}
            {/* «gegangen» closes the line. Between «anwesend» and the Ort split it sat in the
                middle of the two numbers that describe the crew ON HAND, which is not what it
                counts. Hidden at zero: a «0 gegangen» is not news on most Einsätze. */}
            {counts.left > 0 && <> · {fillTemplate(A.summaryLeft, { left: counts.left })}</>}
          </p>
        </div>
        <div className={s.headActions}>
          {/* The poster read-out, at the head of the tiles (28.09.2026 — it stood on a row of its
              own under the counts, and the page head is one row). Beside the title it was a pill
              competing with the panel's own heading; folded into the counts it muddled «wie steht
              es» with «womit wurde erfasst». A footnote nobody acts on, so it is the first thing
              the ladder takes away (it is still on the Rapport). */}
          <span className={s.headQr} data-fold={HEAD_FOLD.qr}>
            <span className="fold-long"><CaptureUsageChip usage={captureUsage} /></span>
          </span>
          {/* ⚠️ Phone only, and ONLY while the top bar has dropped its own pair (below 360px —
              see topBarUndoHidden): any other time the bar's ↶ ↷ are the one door,
              and this head showing a second pair was pure duplication (06.09.). The pair is
              whole — a ↶ without its ↷ makes the step back the one thing that cannot itself be
              taken back, and this cluster has the room at phone width (the overflow it hit
              between 601 and ~850px is above this breakpoint). */}
          {isPhone && topBarUndoHidden && onUndo && (
            // page-head tiles with their words, folding with the rest (pick 24a, 17.11.2026)
            <button type="button" className="head-tile" onClick={onUndo} disabled={!canUndo} data-fold={HEAD_FOLD.tiles}
              aria-label={A.undoTap} title={A.undoTap}>
              <Icon id="undo" /><span className="fold-long">{appConfig.copy.undo}</span>
            </button>
          )}
          {isPhone && topBarUndoHidden && onRedo && (
            <button type="button" className="head-tile" onClick={onRedo} disabled={!canRedo} data-fold={HEAD_FOLD.tiles}
              aria-label={A.redoTap} title={A.redoTap}>
              <Icon id="redo" /><span className="fold-long">{appConfig.copy.redo}</span>
            </button>
          )}
          {/* the Zeitplan's zoom, the first of the tiles (`horizonCtl`) */}
          {horizonCtl}
          {/* The Zeitplan's paper output. Kept MOUNTED in both views and merely hidden in the
              list — mounting it only for the Zeitplan made the view toggle jump sideways every
              time you switched tabs, because the actions row is right-aligned and one more button
              pushes everything along. Reserving the width keeps the toggle under your thumb. */}
          {/* Paper lives in a menu. Two more buttons on this line is what pushed the header past
              its own width between 601 and ~850px — where `.headActions` is flex:none, so nothing
              shrank and `overflow: hidden` simply cut the end off, taking «Aktualisieren» with it
              on an iPad held upright. One trigger instead of two also ends the old trick of
              keeping the pair mounted-but-invisible in the list view just to stop the toggle
              sliding sideways. */}
          {/* TWO sheets, chosen separately — they answer different questions, so the menu names
              both instead of guessing which was meant. «Schichtplan» only exists once there are
              bands to put across the top; «Verfügbarkeiten» is the one that exists regardless, and
              the only one on which a freihändige Zeit appears at all. Picking one opens a sheet
              that names its own contents and offers PDF and printer — which keeps the
              confirmation before paper starts moving, without four menu entries.
              Offered on the Zeitplan AND the Schichten tab: one surface, one way to paper. */}
          {/* A PAGE-HEAD TILE with its word, «Drucken» (button sweep HEADS.9, 17.11.2026): it was a bare
              list-head square in the page head, the one tile there that never said what it did. Its
              word folds with the head's ladder (`HEAD_FOLD.tiles`) – to glyph OVER word, with the other tiles. */}
          {(showPlan || showBands) && (onPrintZeitplan || onDownloadZeitplan) && (
            <Menu
              trigger={
                <button type="button" className="head-tile" data-fold={HEAD_FOLD.tiles}
                  aria-label={appConfig.copy.zeitplan.paperMenu} title={appConfig.copy.zeitplan.paperMenu}>
                  {/* icon + relay dot side by side, like the Rapport's print button – ONE child, so
                      a folded phone tile stacks the pair over the word */}
                  <span className="print-send-main">
                    <Icon id="printer" />
                    {onPrintZeitplan && (
                      <span className={`dot print-relay-dot${zeitplanPrintOnline ? ' online' : ''}`} aria-hidden />
                    )}
                  </span>
                  <span className="fold-long">{appConfig.copy.zeitplan.paperMenuWord}</span>
                </button>
              }
              items={[
                { kind: 'head' as const, label: appConfig.copy.zeitplan.paperMenu },
                ...(bands?.length ? [{
                  label: appConfig.copy.zeitplan.sheetSchichtplan,
                  onClick: () => setPaper('schichtplan'),
                }] : []),
                {
                  label: appConfig.copy.zeitplan.sheetVerfuegbarkeiten,
                  onClick: () => setPaper('verfuegbarkeiten'),
                },
              ]}
            />
          )}
          {/* Only when a fetch actually FAILED. It used to sit here permanently as
              «Aktualisieren», which said the wrong thing twice: the attendance never needed it
              (the workspace blob follows live), and the roster it really refreshed cannot change
              during an incident — only an admin's Divera sync moves it, and usePersonnel now picks
              that up in the background. What is left means what it says: that did not load, try
              again. */}
          {(error || reloadPhase === 'done') && (
            <Button className={cx('head-tile', error && 'amber')} onClick={runReload} data-fold={HEAD_FOLD.tiles}
              disabled={loading || reloadPhase !== 'idle'}
              aria-label={A.reload} title={error ? A.loadFailedHint : undefined}>
              {loading || reloadPhase !== 'idle'
                ? <SyncGlyph done={reloadPhase === 'done'}
                    label={reloadPhase === 'done' ? A.reloadDone : A.loading} />
                : <Icon id="warn" />}
              {reloadPhase !== 'done' && (
                <span className="fold-long">{loading || reloadPhase === 'busy' ? A.loading : A.retry}</span>
              )}
            </Button>
          )}
        </div>
        <div className={s.headSearch} data-search-slot data-search-line={searchInHead || undefined}>{searchInHead && searchLine}</div>
        {/* The three readings of this Mannschaft, in a slot of their OWN rather than inside the
            action cluster. Only offered where a Zeitplan can actually be edited/read — the surface
            is inert without the shift slice wired up.
            ⚠️ NOT on a phone (owner, 27.09.2026: «move the anwesenheit / zeitplan / schichten
            toggle also to the bottom → same as for the einsatzrapport»). There the same three go
            into the docked strip above the nav bar (PhoneTabBar, at the foot of this surface), so
            the head is the title and the counts and nothing else — the control that changes what
            you are looking at sits where the thumb already is, and the list starts ~60px sooner. */}
        {planTabs && !isPhone && (
          <div className={s.headTabs}>
            <Segmented<AnwesenheitTab> tabs ariaLabel={A.viewLabel} value={view} onChange={pickView}
              options={viewOptions} />
          </div>
        )}
      </header>

      {/* a closed Einsatz says so before the first tap, the Rapport's own strip (ClosedStrip) */}
      {closed && <ClosedStrip onReopen={onReopen} />}

      {!searchInHead && <div className={cx(c.controls, s.searchLine)} data-search-line>{searchLine}</div>}
      {/* WHAT narrows the list, on every tab (the three read the same filtered Mannschaft) – and
          the way back (button sweep HEADS.3, 17.11.2026). The count only while nothing is typed. */}
      {filterOn && (
        <FilterStrip className={c.strip} what={filterOn}
          count={q.trim() ? undefined : { n: rows.length, m: people.length + guests.length }}
          onClear={clearFilters} />
      )}

      {/* The ranks used to have a row of their own here. They are a group of the «Filter» menu on
          the search line now – on every width one tile, its ON fill and the strip above saying a
          filter is on, so a filtered list can never look like the whole Mannschaft. */}

      {/* not «Noch kein Personal erfasst» while the roster is still on its way (LISTS.1): the
          frames before the IndexedDB seed, and a cold cache's whole fetch */}
      {empty && !guestOffer && loading && !error ? (
        <div className="empty-state empty-fill"><LoadingStatus size="surface">{A.loading}</LoadingStatus></div>
      ) : empty && !planOnly.length && !guestOffer ? (
        <EmptyState className="empty-fill" icon={error ? 'warn' : 'people'}
          title={error ? A.loadFailedTitle : A.emptyTitle}
          // «Synchronisiere das Personal aus …» is an instruction for whoever keeps the roster;
          // a session that cannot keep anything gets the title alone
          sub={error ? A.loadFailedHint
            : !canEdit ? undefined
            : rosterProvider ? fillTemplate(A.emptyHintSync, { provider: rosterProvider }) : A.emptyHint}
          // a retry only for a fetch that FAILED – an empty roster that loaded fine has nothing to retry
          action={error ? <Button icon={<Icon id="rotate" />} onClick={onReload} disabled={loading}>{A.retry}</Button> : undefined} />
      ) : !rows.length && !planOnly.length && !guestOffer ? (
        // a query says what was searched; ONLY a filter (the quick ✓ while nobody is present yet)
        // gets the shared filter line – never «Keine Treffer für «».» (duck sweep LISTS.4,
        // 17.11.2026). Its way out is the strip right above, «Alle zeigen» (HEADS.3).
        <div className="no-hits">{q.trim() ? fillTemplate(appConfig.copy.noHits, { q: q.trim() }) : appConfig.copy.filterNoHits}</div>
      ) : showBands ? (
        <BandGrid
          people={planOnly.length ? [...rows, ...planOnly] : rows}
          shifts={shifts!}
          bands={bands!}
          canEdit={canEdit && !!onCreateBand}
          startedAt={startedAt ?? null}
          attendance={attendance}
          onAddShift={onAddShift ?? noop}
          onSetShiftTime={onSetShiftTime ?? noop}
          onReplaceShift={onReplaceShift ?? noop}
          onRemoveShift={onRemoveShift ?? noop}
          onCreateBand={onCreateBand ?? noop}
          onSaveBand={onSaveBand ?? noop}
          onRemoveBand={onRemoveBand ?? noop}
          onCycleCell={onCycleCell ?? noop}
          onSetCellState={onSetCellState ?? noop}
          onPutCellState={onPutCellState ?? onSetCellState ?? noop}
        />
      ) : showPlan ? (
        <ZeitplanView
          people={planOnly.length ? [...rows, ...planOnly] : rows}
          attendance={attendance}
          shifts={shifts!}
          canEdit={canEdit && !!onAddShift}
          startedAt={startedAt ?? null}
          nowMs={nowMs}
          onAdd={onAddShift ?? noop}
          onSetTime={onSetShiftTime ?? noop}
          onRemove={onRemoveShift ?? noop}
          onAddSpan={onAddShiftSpan ?? noop}
          onReplace={onReplaceShift ?? noop}
          horizonH={horizonH}
        />
      ) : byState ? (
        <div className={s.states} ref={listRef}>
          {fromKpRueck}
          {anrueckend}
          <div className={cx(s.stateCols, counts.left > 0 && s.withLeft)}>
            {stateGroups.map((state) => {
              const group = rows.filter((p) => presenceState(attendance[p.id]) === state)
              return (
                <section key={state} aria-labelledby={`anw-${state}`}>
                  <h3 className={s.stateHead}>
                    <span id={`anw-${state}`}>{stateWord[state]} <b>{group.length}</b></span>
                    <span className={s.stateMoved} role="status">{group.find((p) => p.id === moved)?.displayName}</span>
                  </h3>
                  <div className={s.stateList}>{group.map(personRow)}</div>
                </section>
              )
            })}
          </div>
          {guestRow}
        </div>
      ) : (
        <div className={s.grid}>
          {fromKpRueck}
          {anrueckend}
          {rows.map(personRow)}
          {guestRow}
        </div>
      )}

      {paper && (
        <PaperSheet
          sheet={paper}
          people={rows}
          bands={bands?.length ?? 0}
          printOnline={zeitplanPrintOnline}
          onPrint={onPrintZeitplan ? () => onPrintZeitplan(rows, paper) : undefined}
          onDownload={onDownloadZeitplan ? () => onDownloadZeitplan(rows, paper) : undefined}
          onClose={() => setPaper(null)}
        />
      )}

      {blocksPerson && (
        <PresenceSheet
          // one sheet per person: the Bemerkung's draft is this person's (useFieldDraft)
          key={blocksPerson.id}
          person={blocksPerson}
          blocks={intervalsOf(attendance[blocksPerson.id])}
          note={attendance[blocksPerson.id]?.note}
          canEdit={canEdit}
          startedAt={startedAt}
          endedAt={endedAt}
          onSetTimes={onSetTimes}
          onRemoveBlock={onRemoveBlock}
          onSetNote={onSetNote}
          onRemoveGuest={(p) => { setBlocksFor(null); onClear(p) }}
          /* stays open: the new block appears in the list you are looking at, so a mis-tap is
             seen and can be corrected on the spot */
          onBack={() => onMarkPresent(blocksPerson)}
          onClose={() => setBlocksFor(null)}
        />
      )}

      {/* PHONE: the three readings as the docked strip above the nav bar — the Rapport's own
          (PhoneTabBar · 15-mobile.css `.rp-tabs`). Rendering it is what reserves its lane:
          `--rp-tabs-safe` lifts this shell's bottom edge and the FAB. */}
      {planTabs && isPhone && (
        <PhoneTabBar<AnwesenheitTab> ariaLabel={A.viewLabel} value={view} onChange={pickView} options={viewOptions} />
      )}
    </div>
  )
}
