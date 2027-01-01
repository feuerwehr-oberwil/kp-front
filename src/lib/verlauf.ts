import { appConfig } from '../config/appConfig'
import { formatDate, formatTime } from './format'
import { alarmTwinRows } from './atemschutzAlarmRows'
import { isOtherBuildingSheet, sheetSlot } from './sheetHome'
import type { BoardDoc, JournalEntryType, TimelineEvent } from '../types'

/**
 * Verlauf display helpers: localized row times, the Nachtrag boundary, and day grouping.
 *
 * An incident's journal can span days (Hochwasser) or carry corrections appended weeks
 * after the Einsatzende (archive → reopen, the correction path). Bare HH:MM rows made a
 * three-weeks-later Nachtrag look like it happened on incident day — these helpers give
 * the drawer date separators and let rows after `closed_at` carry a Nachtrag badge.
 */

/** Display time from the absolute timestamp when present (server rows ship t='' and the
 *  server clock is UTC — the client localises); legacy rows fall back to their baked t. */
export const rowTime = (e: TimelineEvent): string => (e.at ? formatTime(new Date(e.at)) : e.t)

/** How far past the Einsatzende a row written BY the Abschluss may be stamped and still count as
 *  part of the close — the backend's clock tolerance for a closed Einsatz (api/incidents ·
 *  CLOSED_CLOCK_TOLERANCE), so the flag can never carry a real Nachtrag off the paper. */
export const AT_CLOSE_TOLERANCE_MS = 120_000

/** What the Einsatz still holds – the second half of «is this row a way somewhere»
 *  (`rowTarget`). Built by `liveTargets` from the workspace's current state and handed to the
 *  Verlauf; the lookups build their sets on first use, so an unopened drawer costs nothing. */
export interface LiveTargets {
  /** a Karte object or drawing the jump can select (useJournalWriters · focusEvent looks in the
   *  same lists) */
  entity: (id: string) => boolean
  /** a plan document in this Einsatz's catalog (the Gebäude only while its stack exists) */
  plan: (planId: string) => boolean
  /** the sheet an object of that plan still stands on – another building's, when the plan's slot
   *  shows a new one since (lib/sheetHome) */
  anno: (planId: string, annoId: string) => string | undefined
}

/** The `LiveTargets` of a workspace: its Karte objects and drawings, its plan catalog and its
 *  plans' objects. */
export function liveTargets(mapObjects: readonly { id: string }[], plans: readonly { id: string }[], board: BoardDoc): LiveTargets {
  let ents: Set<string> | undefined, planIds: Set<string> | undefined
  let sheets: Map<string, string> | undefined
  return {
    entity: (id) => (ents ??= new Set(mapObjects.map((x) => x.id))).has(id),
    plan: (id) => (planIds ??= new Set(plans.map((p) => p.id))).has(id),
    anno: (planId, annoId) => {
      if (!sheets) {
        sheets = new Map()
        // the slot's own sheet last, so it wins over another building's
        for (const id of Object.keys(board).sort((a, b) => Number(isOtherBuildingSheet(b)) - Number(isOtherBuildingSheet(a)))) {
          for (const a of board[id]) sheets.set(`${sheetSlot(id)} ${a.id}`, id)
        }
      }
      return sheets.get(`${planId} ${annoId}`)
    },
  }
}

/** A row that took something away: «… gelöscht», «n Objekte vom Plan gelöscht», a storey removed.
 *  Every removal writer stamps the ✕ glyph (useMapActions, useMapDrawing, usePlanRemoval,
 *  useGebaeudeActions) – and so did the rows written before `subjectId` existed (03.09.). */
const isRemoval = (e: TimelineEvent) => e.icon === 'close'

// A row is clickable only when it carries a real jump target that STILL EXISTS: a map entity, a
// pinned map point, or something ON a plan. Plain log lines (undo/redo, surface-only journal
// notes) are read-only — the journal is a record, not a UI.
//
// ⚠️ A removal row is never a target (owner, sweep 28.10.2026 #6): the thing it names is gone.
// `logPlan` stamps every plan row `kind: 'symbol'` unless told otherwise, so a plan deletion used
// to pass the placement test below and offer a jump to a plan that no longer showed it.
//
// ⚠️ …and neither is a row whose object has since gone (same sweep): an `entityId` no longer on
// the Karte, a plan no longer in the catalog (a Gebäude whose stack was removed), an `annoId` no
// longer on its plan. A row whose object went but which also carries a map point (`coord`) still
// lands on the point – a place outlives the thing that stood on it.
//
// ⚠️ A plan row is a target when it is about a THING on the plan: it names the annotation
// (`annoId`) or its spot (`px`), or — for the rows written before either was recorded — it is one
// of the kinds only a placement writes (`symbol` · `team`; a Pendenz or a typed note on a plan is
// about neither, and an undo is `history`).
//
// How well it lands is the second question. A placement logged since 23.08. carries annoId · px/py
// · floor, and the jump selects the object and brings it into view, the way the Lage's `entityId`
// jump always has (IncidentWorkspace · focusEvent). One logged before that carries the plan
// document alone and lands on it — which is all any plan row ever did. The record is append-only,
// so those rows are never going to grow coordinates; landing them on the right plan with nothing
// selected is the graceful floor, not a bug to guard against.
//
// (During a Wiedergabe every row is a way into the picture regardless – JournalRow · seekable.)
export const rowTarget = (e: TimelineEvent, live: LiveTargets): 'map-entity' | 'map-pin' | 'plan' | null => {
  if (isRemoval(e)) return null
  if (e.entityId && live.entity(e.entityId)) return 'map-entity'
  if (e.coord) return 'map-pin'
  if (e.entityId) return null
  const placedOnPlan = e.annoId != null || e.px != null || e.kind === 'symbol' || e.kind === 'team'
  if (e.surface !== 'plan' || !e.planId || !placedOnPlan) return null
  const sheet = e.annoId == null ? e.planId : live.anno(e.planId, e.annoId)
  return sheet && live.plan(sheet) ? 'plan' : null
}

/** appended after the Einsatzende (closed_at) → renders as a Nachtrag — and so does a row the
 *  server received while the Einsatz was closed, whatever time it carries (`receivedAfterClose`).
 *  ⚠️ …except what the Abschluss wrote on its way to the close (staging r6, F3): «Trupp … beim
 *  Abschluss noch drin» was stamped 0.6 s after the server's `closed_at` and printed as a
 *  Nachtrag beside an «Einsatz abgeschlossen» of the same minute that did not. */
export const isNachtrag = (e: TimelineEvent, closedAt?: string | null): boolean => {
  const close = closedAt ? Date.parse(closedAt) : Number.NaN
  // when the row REACHED the record – a time correction (`atOriginal`, B2·6) moves the event, not that
  const written = e.atOriginal ?? e.at
  const at = written ? Date.parse(written) : Number.NaN
  if (e.atClose && Number.isFinite(close) && Number.isFinite(at) && at <= close + AT_CLOSE_TOLERANCE_MS) return false
  return !!e.receivedAfterClose || (Number.isFinite(close) && Number.isFinite(at) && at > close)
}

export interface DayGroup {
  /** localized date label for the separator — null for today's rows of a one-day Verlauf
   *  (no separator) */
  label: string | null
  events: TimelineEvent[]
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`

const DAY_LABEL: Intl.DateTimeFormatOptions = { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' }
const DAY_MONTH: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit' }

/** Group a newest-first Verlauf into calendar-day runs. Rows without `at` (old data)
 *  stick to the running group rather than fragmenting the list.
 *  ⚠️ Once the Verlauf spans MORE THAN ONE calendar day, every run carries its date — today's
 *  too (staging review 06.11.2026, S5). Today's run used to be bare, so on an Einsatz that had
 *  crossed midnight the rows on screen read «00:40» with no date anywhere, and the first separator
 *  stood a page further down. A one-day Verlauf keeps today's run bare: there the date is the one
 *  thing everybody knows. */
export function groupByDay(events: readonly TimelineEvent[], now: Date = new Date()): DayGroup[] {
  const todayKey = dayKey(now)
  const days = new Set<string>()
  for (const e of events) {
    const d = e.at ? new Date(e.at) : null
    if (d && !Number.isNaN(d.getTime())) days.add(dayKey(d))
  }
  const multiDay = days.size > 1
  const groups: DayGroup[] = []
  let currentKey: string | undefined
  for (const e of events) {
    const d = e.at ? new Date(e.at) : null
    const k = d && !Number.isNaN(d.getTime()) ? dayKey(d) : (currentKey ?? todayKey)
    if (k !== currentKey || groups.length === 0) {
      currentKey = k
      groups.push({
        label:
          k === todayKey && !multiDay
            ? null
            : formatDate(d ?? now, DAY_LABEL),
        events: [],
      })
    }
    groups[groups.length - 1].events.push(e)
  }
  return groups
}

/** «20.09.» when `at` fell on another calendar day than `now`, else null — the date a bare clock
 *  needs beside it once an Einsatz has crossed midnight (the Verlauf's Pendenzen column and its
 *  detail sheet, staging review 06.11.2026 S5). */
export function otherDay(at: Date, now: Date): string | null {
  if (Number.isNaN(at.getTime()) || dayKey(at) === dayKey(now)) return null
  return formatDate(at, DAY_MONTH)
}

/** HH:MM of an ISO instant — the Pendenzen block's time column and its Meldung lines. */
export function rowClock(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '–' : formatTime(d)
}

/** …and the day it fell on, when that is not today (`otherDay`): an Einsatz that
 *  crossed midnight raised half its Pendenzen «yesterday», and a bare «23:43» above «00:40»
 *  read as the newer one (staging review 06.11.2026, S5). */
export const rowDay = (iso: string, nowMs: number) => otherDay(new Date(iso), new Date(nowMs))

/** Every picture on a row, old shape and new: rows written before 2026-08-06 carry a single
 *  `photoUrl`, newer ones a `photoUrls` list. Readers use THIS, never the fields. */
export function rowPhotos(e: { photoUrl?: string; photoUrls?: string[] }): string[] {
  return e.photoUrls?.length ? e.photoUrls : e.photoUrl ? [e.photoUrl] : []
}

/**
 * The text a photo row should SHOW — its own caption, else the bare word «Foto».
 *
 * ⚠️ REVERSED 31.08. This used to blank the caption on a wordless picture, on the argument that
 * «Foto» over a photo says the one thing the reader can already see. In the field it read as a
 * broken row instead: a run of pictures came out as a column of timestamps with nothing beside
 * them, and neither the Verlauf nor the printed Rapport said what those rows even were. The
 * duplication is the cheaper mistake — a Rapport is read by people who were not there.
 *
 * Render-only, in both directions — the same rule (and the same reason) as `withoutAreaPrefix`
 * in lib/report: the Verlauf is append-only and hash-chained, so nothing here writes to the
 * record. Rows written before 06.08. carry the word themselves and simply keep it; newer ones
 * carry no text at all (IncidentWorkspace · addJournal) and borrow it from the live copy, so
 * the placeholder answers in the deployment's own locale.
 *
 * A row whose photo never arrived is NOT a photo row here — it keeps whatever it was written
 * with, which is the only thing left saying a picture was meant.
 */
export function rowText(e: { text: string; photoUrl?: string; photoUrls?: string[] }): string {
  if (!rowPhotos(e).length) return e.text
  return e.text.trim() || appConfig.copy.journal.photoNote
}

/** Where a picture goes back into its row once its old URL is gone (mediaQueue · slot): its index
 *  as captured, and the server URLs of the row's lower-slot pictures whose upload receipts are not
 *  linked yet — they come before it in the captured order but the list does not hold them. */
export interface PhotoSlot { slot: number; ahead?: readonly string[] }

/** Replace one URL in a row's photo list, keeping the others and the order. Used when one of
 *  several attached pictures finishes uploading: the row's other photos (still local blob:
 *  URLs, or already uploaded) must survive that patch untouched. A `from` the list does not hold
 *  (a reload dropped its session URL) goes to its captured place (`place`) — exact as long as the
 *  row's lower slots come back first (useMediaQueue works a row in slot order) — else to the end. */
export function swapUrl(list: string[] | undefined, from: string, to: string, place?: PhotoSlot): string[] {
  const arr = list ?? []
  if (arr.includes(from)) return arr.map((u) => (u === from ? to : u))
  if (!place) return [...arr, to]
  const notYet = (place.ahead ?? []).filter((u) => !arr.includes(u)).length
  const at = Math.max(0, place.slot - notYet)
  return [...arr.slice(0, at), to, ...arr.slice(at)]
}

/**
 * Did a HUMAN write this line, in their own words?
 *
 * Only those rows may be corrected (see Journal · the pen). Everything else in the Verlauf is
 * the app reporting what happened — «Symbol gesetzt», «Trupp 2 eingerückt», «Haken bei
 * Bereitstellung» — and a sentence the app wrote about an action is not a sentence anybody may
 * rewrite: it would say the action went differently than it did, in a record whose whole point
 * is that it does not.
 *
 * ⚠️ The kind alone is not enough. A Checklisten-Haken is written as `kind: 'journal'` too (it
 * IS a documented decision, see report · journalArea), but its text is composed from the item —
 * so the icon has to agree as well. The three icons here are exactly what the composer stamps:
 * `type` for text, `mic` for a Sprachnotiz, `photo` for pictures.
 */
export function isHandWritten(e: TimelineEvent): boolean {
  if (e.kind !== 'journal' && e.kind !== 'audio' && e.kind !== 'photo') return false
  return e.icon === 'type' || e.icon === 'mic' || e.icon === 'photo'
}

/** The disc of a typed hand-written row — its Art (owner pick B, UI sweep 07.10.2026). */
export type ArtTone = 'auftrag' | 'sofort'
export const ART_DISC: Record<Exclude<JournalEntryType, 'info'>, { icon: string; tone: ArtTone }> = {
  auftrag: { icon: 'arrow', tone: 'auftrag' },
  sofort: { icon: 'warn', tone: 'sofort' },
}

/**
 * The glyph a Verlauf row's disc shows. Every row carries its own STORED icon (`e.icon`), and the
 * composer stamps `type` on every text entry — so seven rows of Info, Auftrag and Sofortmassnahme
 * read as seven identical «T» (UI sweep 07.10.2026, A11). A TEXT row that was given an Art now
 * shows it: Auftrag the arrow on a blue tint, Sofortmassnahme the warning on amber; Info keeps
 * the «T». Derived HERE, at render, from `entryType` — never written back — so every row ever
 * recorded, and every other device's, reads the same. A Sprachnotiz or a Foto keeps its mic/photo
 * (the medium is the more useful thing to see there), and every automatic row its own glyph.
 */
export function rowGlyph(e: TimelineEvent): { icon?: string; tone?: ArtTone } {
  if (e.kind === 'journal' && e.icon === 'type' && e.entryType && e.entryType !== 'info') {
    const art = ART_DISC[e.entryType]
    if (art) return art
  }
  return { icon: e.icon }
}

/** The rows of a run that name their device («auf Tablet 2»): a row whose device differs from the
 *  last device named above it. Rows without a device (server rows) are skipped, as on the printed
 *  Einsatzjournal (lib/report · deviceWhereItChanges) – «like the print» (owner pick, morning round
 *  26.11.2026): Tablet 2 · server row · Tablet 2 names Tablet 2 once. `rows` is the order the
 *  Verlauf SHOWS – after the search, the «Art» filter and the repeat fold – so a row compares with
 *  what a reader sees above it, not with a row a filter hid. */
export function deviceRunStarts(rows: Iterable<TimelineEvent>): Set<string> {
  const starts = new Set<string>()
  let lastNamed: string | undefined
  for (const e of rows) {
    if (!e.device) continue
    if (e.device !== lastNamed) starts.add(e.id)
    lastNamed = e.device
  }
  return starts
}

/** How close two identical lines have to be for the second to read as a REPEAT rather than as
 *  news. Deliberately short: the ping that spams is a state the app re-states every few seconds
 *  (an überfällige Kontaktuhr) or a button tapped six times in two seconds, while a genuinely
 *  new Überfällig is at least one Funkkontakt-Intervall away. Nothing is ever collapsed across
 *  a gap longer than this, so a second turnus keeps its own line. */
const REPEAT_WINDOW_MS = 2 * 60_000

/**
 * Runs of the SAME line about the SAME object repeated within {@link REPEAT_WINDOW_MS} — the
 * Verlauf and the printed journal show the first of them and say how often it repeated, instead
 * of the same sentence twenty times.
 *
 * The run key is **text + object** (`entityId ?? annoId ?? subjectId`), never text alone. Two
 * different Notizen dropped seconds apart both write «Notiz gesetzt», and two shapes drawn in one
 * burst both write the same line — on text alone those collapsed to «Notiz gesetzt 2×», which
 * claims one thing happened twice where two things happened once. Rows about no object at all (an
 * überfällige Kontaktuhr) share the empty object key and collapse exactly as before.
 *
 * ⚠️ `subjectId` is the half that was missing (04.09.). A DELETION names its object and then
 * cannot point at it, and a drawing edit has no jump target at all, so both wrote rows with no
 * object key — and the 03.09. Rapport printed «Feuerwehr gelöscht 2×», «Polizei gelöscht 2×»,
 * «Lüfter gelöscht 2×» where each pair was two different symbols removed a few seconds apart.
 * See types · TimelineEvent.subjectId for why it is not simply `entityId`.
 *
 * ⚠️ A run ENDS when something else happens to the same object (04.09., Manuel's Rapport).
 * Brunner's card read «Austritt 16:19 · Eingerückt 16:20 · Austritt 16:20» and the sheet printed
 * one row, «Austritt 2×» — a second, real deployment cycle folded into the first, because the two
 * Austritte matched each other across the Eintritt standing between them. A repeat is a line the
 * app could not stop saying; a line that comes back AFTER the object has done something else is
 * news. So an object holds at most ONE open run: anything else about it closes what was open.
 *
 * ⚠️ Rows about no object at all keep the old, purely text+time rule. There the run key is all
 * that is known, and rows that share it are the app re-stating a state (an überfällige
 * Kontaktuhr); closing those runs against each other would collapse nothing at all.
 *
 * ⚠️ Display only. Every row stays in the append-only record and in the hash chain; this decides
 * what is worth READING. The count is shown («6×») rather than silently swallowed — a reader has
 * to be able to tell «this happened once» from «this happened and would not stop».
 *
 * ⚠️ Hand-written rows are never collapsed. Somebody who types the same sentence twice meant it
 * both times, and the journal is their record, not the app's.
 *
 * ⚠️ …and ONE deadline is ONE alarm line: a plain Atemschutz-Alarm row beside the Notfall row of
 * the same Trupp and turnus (two devices, one of which had not heard of the Notfall yet) is hidden
 * behind the Notfall one, its end row too (atemschutzAlarmRows · alarmTwinRows). Every reader of
 * the Verlauf goes through here, so the screen and the paper fold it alike.
 */
export function repeatRuns(events: TimelineEvent[], closedAt?: string | null): {
  counts: Map<string, number>
  hidden: Set<string>
  /** ISO instant of the LAST repeat in each run — the detail sheet says «6× bis 14:34», because
   *  «6×» alone leaves a reader unable to tell a burst from something that ran for two minutes. */
  lastAt: Map<string, string>
} {
  const counts = new Map<string, number>()
  const twins = alarmTwinRows(events)
  const hidden = new Set(twins)
  const lastAt = new Map<string, string>()
  const open = new Map<string, { id: string; lastMs: number }>()
  /** the ONE run each object currently has open — see the note above. Objectless rows are absent
   *  from here and fall back to the text+time rule alone. */
  const openOf = new Map<string, string>()
  const chrono = events
    .filter((e) => e.at && !isHandWritten(e) && !twins.has(e.id))
    .sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!))
  for (const e of chrono) {
    const text = e.text.trim()
    if (!text) continue
    const obj = e.entityId ?? e.annoId ?? e.subjectId ?? ''
    // NUL joins the two halves so an object id can never run into the text and fake a match.
    // ⚠️ …and a Nachtrag never folds into a row that was on the record in time (hunt 24.11.2026,
    // records-rapport F9): «Kontakt 2×» hid that the second one reached the record after the close.
    const late = isNachtrag(e, closedAt)
    const key = `${obj}\u0000${text}\u0000${late ? 'n' : ''}`
    const ms = Date.parse(e.at!)
    if (!Number.isFinite(ms)) continue
    // ⚠️ A ↶ / ↷ row ends EVERY open run (staging walk-through 25.09.2026, F2c). It names no
    // object, yet it takes an act back — so the same line after it is a new act, not the app
    // repeating itself: «Gefahrentafel angedockt», ↶, «… angedockt» again printed as ONE row
    // «2×», and the paper then said the placard was docked twice with nothing in between.
    if (e.kind === 'history') { open.clear(); openOf.clear(); continue }
    const run = open.get(key)
    // …and, for a row that names its object, only while nothing else has happened to it since
    if (run && ms - run.lastMs <= REPEAT_WINDOW_MS && (!obj || openOf.get(obj) === key)) {
      counts.set(run.id, (counts.get(run.id) ?? 1) + 1)
      hidden.add(e.id)
      lastAt.set(run.id, e.at!)
      run.lastMs = ms
      continue
    }
    // a fresh run under the same key REPLACES the closed one, so the second Austritt keeps its own
    // row rather than joining a run the Eintritt between them had already ended
    open.set(key, { id: e.id, lastMs: ms })
    // …and it ENDS the same line's run of the other kind: in time, Nachtrag, in time is three rows
    open.delete(`${obj}\u0000${text}\u0000${late ? '' : 'n'}`)
    if (obj) openOf.set(obj, key)
  }
  return { counts, hidden, lastAt }
}

/** One clock mark on the Verlauf strip's time scale: where it stands (0–1 along the track) and
 *  the clock it prints, centred under it, if there is room for it. */
export interface StripMark { frac: number; label?: string }
/** One unlabelled division between the clock marks: `mid` the taller (e.g. the half hour), the
 *  rest the quiet fine marks (e.g. every ten minutes). */
export interface StripMinor { frac: number; mid?: true }

/** The scale steps the strip may use, in minutes — the first one whose marks stand far enough
 *  apart wins, so a 40-minute Einsatz gets quarter hours and a Hochwasser six-hour marks. The
 *  divisions between them come from the same list. */
const STRIP_STEPS = [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440]
/** …and the finer ones only a division may use */
const STRIP_DIVS = [1, 5, 10, 15, 30, 60, 120, 180, 360, 720]
/** A «HH:MM» clock at 12.5px mono is 40px wide (measured)… */
const STRIP_CLOCK_PX = 40
/** …a label's slot is that plus its breathing room… */
const STRIP_LABEL_PX = STRIP_CLOCK_PX + 6
/** …and an end stamp keeps this much air from its neighbouring hour's clock: closer, the two
 *  read as one run of digits («14:08 15:00», hill climb r31, Opus 5). */
const STRIP_STAMP_AIR_PX = 32
/** The closest a `mid` division / a fine division may stand to the next one, px. */
const STRIP_MID_PX = 24
const STRIP_FINE_PX = 8

/** Room, in px, at each end of the strip before its track begins: half a clock label and 8px of
 *  air to the strip's edge, so a clock on the very first or last moment still centres on its own mark (hill
 *  climb r28 – a last hour clamped flush with the end stood 11–14px off its tick). THE source of
 *  truth for it: Journal insets the track by this and its tap→time maths subtracts it, so the two
 *  cannot drift apart and leave a tap landing a few minutes off what the ticks show. */
export const STRIP_INSET = STRIP_LABEL_PX / 2 + 4

/** On `m`'s grid: a round m minutes on the local wall clock (whole hours for m ≥ 60). */
const onGrid = (d: Date, m: number) => (m < 60 ? d.getMinutes() % m === 0 : d.getMinutes() === 0 && d.getHours() % (m / 60) === 0)

/**
 * The time scale under the Verlauf strip's ticks (Journal · `.jr-strip`): marks on round local
 * times (full hours for an afternoon's Einsatz), their unlabelled divisions, and the Einsatz's
 * first and last moment as the two end stamps. `trackPx` is the track's measured width; the
 * strip leaves `STRIP_INSET` beyond each end of it, so every clock – a stamp on the very end as
 * well – is centred on its own moment.
 * ⚠️ A mark's clock is never dropped for a stamp – the STAMP gives way (`start` / `end` undefined):
 * «14:08 · 16:00 · 17:00» with 15:00 swallowed read as one hour from the start to 16:00 (hill
 * climb r27, Opus 3) – and it gives way not only on a collision but whenever less than
 * `STRIP_STAMP_AIR_PX` of air would stand between it and the nearest clock (r31, Opus 5). A mark
 * only goes unlabelled when it would print over the previous mark's clock, which the step's
 * spacing rules out except on a track too narrow for any step.
 * The divisions (r28, Sol 2): `mid` the step's widest division ≥ `STRIP_MID_PX` apart, the fine
 * ones the widest of ITS divisions ≥ `STRIP_FINE_PX` apart – a 5-hour Einsatz on a phone gets
 * half hours and ten minutes, on a tablet quarter hours and five minutes; none where they would
 * crowd into a comb.
 * Unmeasured (`trackPx` 0, e.g. jsdom) it draws at most six unlabelled marks, no divisions and
 * both stamps.
 */
export function stripScale(from: number, to: number, trackPx: number): { start?: string; end?: string; marks: StripMark[]; minor: StripMinor[] } {
  const span = to - from
  const minPx = trackPx > 0 ? STRIP_LABEL_PX + 12 : 0
  const step = STRIP_STEPS.find((m) => (trackPx > 0 ? (m * 60_000 / span) * trackPx >= minPx : span / (m * 60_000) <= 6))
    ?? STRIP_STEPS[STRIP_STEPS.length - 1]
  const marks: StripMark[] = []
  const half = STRIP_LABEL_PX / 2
  // the first labelled clock's centre and the last one's right edge along the track, px: the
  // stamps test against these (and each clock against the previous one's right edge)
  let firstAt = Infinity
  let lastRight = -Infinity
  // walk local wall-clock time from the hour before `from`, so DST and odd offsets stay on the clock
  const d = new Date(from)
  d.setMinutes(0, 0, 0)
  while (d.getTime() < to) {
    const t = d.getTime()
    if (t > from && onGrid(d, step)) {
      const frac = (t - from) / span
      const left = frac * trackPx - half
      if (trackPx > 0 && left >= lastRight) {
        firstAt = Math.min(firstAt, left + half)
        lastRight = left + STRIP_LABEL_PX
        marks.push({ frac, label: formatTime(d) })
      } else marks.push({ frac })
    }
    d.setMinutes(d.getMinutes() + Math.min(step, 60))
  }
  // an end stamp's centre to the neighbouring clock's centre: one clock wide, plus the air
  const stampRoom = STRIP_CLOCK_PX + STRIP_STAMP_AIR_PX
  const minor: StripMinor[] = []
  const pxPerMin = trackPx > 0 ? trackPx / (span / 60_000) : 0
  const divOf = (whole: number, px: number) => STRIP_DIVS.find((m) => m < whole && whole % m === 0 && m * pxPerMin >= px)
  const mid = pxPerMin ? divOf(step, STRIP_MID_PX) : undefined
  const fine = pxPerMin ? divOf(mid ?? step, STRIP_FINE_PX) ?? mid : undefined
  if (fine) {
    const m = new Date(from)
    m.setMinutes(0, 0, 0)
    while (m.getTime() < to) {
      if (m.getTime() > from && !onGrid(m, step)) {
        const frac = (m.getTime() - from) / span
        minor.push(mid && onGrid(m, mid) ? { frac, mid: true } : { frac })
      }
      m.setMinutes(m.getMinutes() + Math.min(fine, 60))
    }
  }
  return {
    // a stamp is centred on its end of the track: it stays only with STRIP_STAMP_AIR_PX of air
    // between its printed clock and the nearest hour's
    start: firstAt >= stampRoom ? formatTime(new Date(from)) : undefined,
    end: lastRight - half <= trackPx - stampRoom ? formatTime(new Date(to)) : undefined,
    marks,
    minor,
  }
}

/** One stretch of the Verlauf strip's events band, 0–1 along the track. */
export interface StripRun { from: number; to: number }

/** The strip's density column, px: rows closer than this land in ONE column. */
const STRIP_COL_PX = 3
/** A column holding this many rows or more is busy: it draws a step darker. */
const STRIP_BUSY = 3
/** Empty columns the band bridges: a lull up to this long is not a gap in the bar (it would
 *  break the band into dashes), a longer one is the Einsatz going quiet. Busy stretches bridge one. */
const STRIP_BRIDGE = 2

/**
 * The Verlauf strip's events band (Journal · `.jr-strip-run`): the rows' moments (`ticks`,
 * ascending ms) dropped into `STRIP_COL_PX` columns of the measured track, and every stretch of
 * columns holding a row (lulls of up to `STRIP_BRIDGE` empty columns bridged) drawn as ONE run
 * in the band above the ruler's spine – `busy` the stretches of columns with `STRIP_BUSY`+ rows, drawn
 * over them a step darker. So the rows read as where the Einsatz was active and where it was
 * quiet (a gap in the band), never as a comb of per-row hairlines beside the scale's own marks
 * (hill climb r28, Sol 2: at phone width the 3px-apart row ticks read as a stippled band of minute
 * marks). Look only: the tap still jumps by time (Journal · jumpTo). A run covers its columns: a lone row is one column wide.
 * Unmeasured (`trackPx` 0, e.g. jsdom) every row is its own zero-width run.
 */
export function stripRuns(ticks: readonly number[], from: number, to: number, trackPx: number): { runs: StripRun[]; busy: StripRun[] } {
  const span = to - from
  if (span <= 0) return { runs: [], busy: [] }
  const fracs = ticks.map((t) => (t - from) / span)
  if (trackPx <= 0) return { runs: fracs.map((f) => ({ from: f, to: f })), busy: [] }
  const lastCol = Math.max(0, Math.ceil(trackPx / STRIP_COL_PX) - 1)
  const counts = new Map<number, number>()
  for (const f of fracs) {
    const col = Math.min(lastCol, Math.max(0, Math.floor((f * trackPx) / STRIP_COL_PX)))
    counts.set(col, (counts.get(col) ?? 0) + 1)
  }
  /** the stretches of the columns that pass `keep`, as track fractions – a gap of up to `bridge`
   *  empty columns does not break one */
  const stretches = (keep: (n: number) => boolean, bridge: number): StripRun[] => {
    const cols = [...counts].filter(([, n]) => keep(n)).map(([c]) => c).sort((a, b) => a - b)
    const spans: [number, number][] = []
    for (const c of cols) {
      const last = spans[spans.length - 1]
      if (last && c - last[1] <= bridge + 1) last[1] = c
      else spans.push([c, c])
    }
    return spans.map(([a, b]) => ({ from: (a * STRIP_COL_PX) / trackPx, to: Math.min(1, ((b + 1) * STRIP_COL_PX) / trackPx) }))
  }
  return { runs: stretches(() => true, STRIP_BRIDGE), busy: stretches((n) => n >= STRIP_BUSY, 1) }
}

/**
 * Where the Pendenzen box (Journal · `.jr-pinned`) ends at rest so it never shows a partly
 * visible row: the box's height when it is cut at the top of the first row that does not fit
 * whole, so its «more below» foot band lands where that row's separator rule stands and the row
 * above ends with its own padding (+ the flex gap) as clearance. Only asked while the box
 * overflows its CSS max-height. `rowTops` are the rows' top edges in the box's border-box
 * coordinates at scroll 0, ascending; `capPx` the box's height under that max-height; `footPx`
 * what the box needs below the cut (the foot band + its bottom border). `null` = keep the CSS cap:
 * not even the second row's top fits, so the first row is taller than the box and scrolls as it is.
 */
export function pendenzenCut(rowTops: readonly number[], capPx: number, footPx: number): number | null {
  let cut: number | null = null
  for (const top of rowTops.slice(1)) if (top + footPx <= capPx) cut = top + footPx
  return cut
}

/**
 * How many Pendenzen the box's foot strip announces («3 weitere»): the rows wholly or partly
 * below the fold at the current scroll. `rowBottoms` are the rows' bottom edges and `foldPx` the
 * foot strip's top edge, both in one coordinate space (Journal reads them as viewport rects); a
 * row ending within half a pixel of the fold is whole – subpixel layout, not a hidden row.
 */
export function pendenzenBelow(rowBottoms: readonly number[], foldPx: number): number {
  return rowBottoms.filter((bottom) => bottom > foldPx + 0.5).length
}
