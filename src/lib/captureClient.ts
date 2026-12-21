// Station-capture data layer: fetch wrappers for /api/capture/* (poster token) plus the
// PURE workspace mutations the capture view applies. The capture client is deliberately
// not WorkspaceSync — it holds no offline cache and no undo stack; each action re-applies
// onto the freshest server blob and retries a 409 against fresh data, so it composes with a
// live KP tablet exactly like a second (slow, narrow) editor.

import type { AttendanceEntry, AttendanceState, MittelEntry, TimelineEvent } from '../types'
import type { ReportMeta } from './workspace'
import type { ReportMetaLines } from './report'
import type { IncidentMeta, Workspace } from './incidents'
import type { DeploymentConfig } from './deploymentConfig'
import { closePresence, currentIntervalIndex, intervalsOf, isPresent, openPresence, setIntervalTime } from './attendanceIntervals'
import { ortOf } from './attendanceOrt'
import { setFahrzeugZeit, setGruppeZeit } from './alarmzeiten'
import { currentLineFor } from './mittel'
import { appConfig } from '../config/appConfig'
import { fillTemplate, hhmm, unitLabel } from './format'
import { newId } from './ids'
import { isIncidentRunning } from './incidentRunning'
import { jsonEqual } from './jsonEqual'
import { linkSessionHeaders } from './linkMode'
import { isFreshSampleSource, noteServerTime, serverNowIso } from './serverClock'

// --- pure mutations -------------------------------------------------------------------

/** What one of the poster's direct attendance buttons asks for (see `setAttendance`). */
export type AttendanceTarget = 'station' | 'scene' | 'left' | 'remove'

/**
 * ⚠️ `expected` on the attendance actions is the entry the page SHOWED when the button was
 * pressed. `saveAction` compares it with the freshly read entry and refuses to write when they
 * differ (`stale`): the tablet or a second poster changed this person meanwhile, and a button
 * pressed against an old picture must not overwrite that. It also makes a retry of the same tap
 * harmless — after the first one landed, the entry no longer matches and nothing moves again.
 */
export type CaptureAction =
  /** Magazin / Vor Ort / Abmelden / Entfernen — one explicit target per button, no cycle. */
  | { kind: 'setAttendance'; personId: string; name: string; target: AttendanceTarget; expected: AttendanceEntry | undefined; vonIso?: string }
  /** Undo of one `setAttendance`: `entry` is the entry before it (undefined = the tap created the
   *  entry, so undo removes it), `expected` the entry the tap produced. */
  | { kind: 'restoreAttendance'; personId: string; entry: AttendanceEntry | undefined; expected: AttendanceEntry | undefined }
  /** Somebody at the Einsatz who is not on the Mannschaftsliste — a Gast, a Nachbarwehr, an AdF
   *  whose roster row never synced. Exactly the app's own guest (lib/useAttendanceActions ·
   *  addGuest, lib/guests): an attendance entry under an id no Person row carries, nothing else.
   *  ⚠️ The `id` is minted by the CALLER, not in here: `saveAction` re-applies the same action
   *  after a 409, and an id invented per apply would file the same Gast twice. */
  | { kind: 'addGuest'; id: string; name: string; vonIso?: string }
  /** correct ONE presence block's von/bis (`index`, default the current one) — not the derived
   *  checkedInAt/leftAt summary, which is recomputed from the blocks. `expected` is checked
   *  like on `setAttendance`, but only when given. */
  | { kind: 'setTimes'; personId: string; index?: number; from?: string; to?: string; expected?: AttendanceEntry }
  /** Derived role remark. A handwritten note on the server always wins. */
  | { kind: 'setAttendanceNote'; personId: string; note?: string }
  | { kind: 'setMeta'; patch: Partial<ReportMeta> }
  /** One row of the Zeiten grid (a group's alarm time, a vehicle's Ausrückzeit; null clears it).
   *  Its own action, not a `setMeta` with the whole array: `saveAction` applies it to the list it
   *  has just re-read, so a row another device wrote since this page loaded stays. */
  | { kind: 'setZeit'; grid: 'gruppen' | 'fahrzeuge'; id: string; iso: string | null }
  /** `by` is what the tablet fills with the signed-in name. The poster has none — it stopped
   *  asking «Wer erfasst?» (2026-08-15) — so its lines carry no author and say «(QR)» instead. */
  | { kind: 'setMittel'; materialId?: string; label: string; unit: string; sourceId?: string; sourceLabel?: string; menge: number; by?: string }
  /** Rapport-Beilage: a photo that belongs to the report (an Ausweis, a damage close-up). The
   *  bytes are already on the server (captureApi.uploadPhoto) — this only records the row. */
  | { kind: 'addAttachment'; id: string; url: string; caption?: string }
  | { kind: 'removeAttachment'; id: string }

/**
 * The Verlaufszeilen for one capture action — the poster's half of the record.
 *
 * Everything the poster can change is incident RECORD (who was there, what was used, what the
 * rapport says), and all of it used to land in the workspace blob without a single journal row:
 * the same tap on the tablet logged, the same tap on the phone did not. `erfasser` is the one
 * exception — it is bookkeeping about the capture itself, not about the Einsatz.
 *
 * Pure, so the wording is testable without a server. One row per action, except a return («Wieder
 * da» plus its new Ort) and `setMeta`, which writes what the tablet writes for the same change
 * (several rows, or none).
 */
export interface CaptureLogContext {
  /** `setAttendance` only: the person's entry before and after the write — what the tap actually
   *  DID (a repeated «Vor Ort» changes nothing and logs nothing) */
  before?: AttendanceEntry
  after?: AttendanceEntry
  /** display name behind a personId, so a row reads «Meier Anna» and not a uuid */
  name?: string
  /** `setMeta` only: the tablet's own diff of the Rapportangaben (lib/report ·
   *  changedReportMetaLines). Handed in, because lib/report stays out of the poster's first chunk. */
  metaLines?: ReportMetaLines
}

export function captureJournalRows(
  action: CaptureAction, nowIso: string, ctx: CaptureLogContext = {},
): TimelineEvent[] {
  const C = appConfig.copy.capture
  const A = appConfig.copy.anwesenheit
  // `subjectId` names the person a row is about, so the Verlauf's repeat fold keeps two people's
  // identical lines apart (types · TimelineEvent.subjectId)
  const row = (icon: string, text: string, subjectId?: string): TimelineEvent => ({
    // two rows in the same millisecond must not share an id, or the server's idempotency skip
    // swallows the second one. ⚠️ A per-page counter kept one phone's rows apart but not two
    // posters' (each starts at 0 — post-mortem 23.09.2026), hence newId's random tail.
    id: newId('qr'),
    t: hhmm(new Date(nowIso)),
    at: nowIso,
    icon,
    text,
    surface: 'map',
    ...(subjectId ? { subjectId } : {}),
  })
  // the tablet's own Anwesenheit sentence, marked as coming from the poster
  const qr = (tpl: string, name: string) => fillTemplate(C.logMetaStatement, { statement: fillTemplate(tpl, { name }) })
  switch (action.kind) {
    case 'setAttendance': {
      const { before, after } = ctx
      if (jsonEqual(before, after)) return []
      const person = (text: string) => row('user', text, action.personId)
      if (!after) return [person(fillTemplate(C.logAttendanceCleared, { name: action.name }))]
      if (!isPresent(after)) return [person(fillTemplate(C.logAttendanceLeft, { name: action.name }))]
      // the real Ort, not «anwesend»: somebody at the Magazin has not left the building yet,
      // and that half-truth is what the Ort exists to end
      const ortRow = person(qr(ortOf(after) === 'station' ? A.logOrtStation : A.logOrtScene, action.name))
      if (before && !isPresent(before)) {
        // «Wieder da»: the return is its own line; the Ort only when it is not the old one
        return [person(qr(A.logPresentAgain, action.name)), ...(ortOf(before) !== ortOf(after) ? [ortRow] : [])]
      }
      return [ortRow]
    }
    case 'restoreAttendance': {
      const name = ctx.name ?? action.entry?.displayNameSnapshot ?? action.expected?.displayNameSnapshot ?? ''
      // undoing the first tick takes the person off the list again; anything else comes back
      return [row('user', fillTemplate(action.entry ? C.logAttendanceRestored : C.logAttendanceCleared, { name }), action.personId)]
    }
    // the same line the tablet writes for the same act, so a Gast reads identically in the
    // Verlauf whoever recorded them (lib/useAttendanceActions · addGuest)
    case 'addGuest':
      return [row('user', fillTemplate(A.logGuestAdded, { name: action.name }), action.id)]
    case 'setTimes':
      return [row('clock', fillTemplate(C.logTimes, { name: ctx.name ?? action.personId }), action.personId)]
    case 'setAttendanceNote':
      // same event and therefore the same wording as the tablet's Anwesenheit view — a
      // Bemerkung reads identically in the Verlauf no matter which surface wrote it
      return [row('user', fillTemplate(A.logNote, {
        name: ctx.name ?? action.personId, note: action.note ?? '–',
      }), action.personId)]
    case 'setMittel':
      return [row('box', fillTemplate(C.logMittel, {
        label: action.label, menge: String(action.menge), unit: unitLabel(action.unit),
      }))]
    // ⚠️ 'attach', not 'photo' (23.08.): a Beilage is a Rapport row, while #photo is also what a
    // composer photo entry wears, and that one is «Info». One glyph, two Bereiche — invisible
    // on paper (the print has a Bereich column) but fatal on the Verlauf, where the disc is now
    // the whole classification. Rows written before the change keep #photo and `journalArea`
    // keeps reading them as Rapport; the record is append-only.
    case 'addAttachment':
      return [row('attach', C.logAttachmentAdd)]
    case 'removeAttachment':
      return [row('attach', C.logAttachmentRemove)]
    case 'setMeta':
    case 'setZeit': {
      // the tablet's rule, word for word (IncidentWorkspace · saveReportMeta): the scalar fields
      // share one row, each structured statement («Partnerorganisation Polizei ergänzt») is a row
      // of its own. «Erfasser» is bookkeeping about the capture and yields nothing.
      const { fields, statements } = ctx.metaLines ?? { fields: [], statements: [] }
      return [
        ...(fields.length ? [row('clipboard', fillTemplate(C.logMeta, { fields: fields.join(', ') }))] : []),
        ...statements.map((statement) => row('clipboard', fillTemplate(C.logMetaStatement, { statement }))),
      ]
    }
    default:
      return []
  }
}

/** The time wheel picks whole minutes. If a corrected arrival overlaps the previous
 *  block, give the first minute the operator can select without losing time away. */
export function returnTimeConflict(entry: AttendanceEntry, index: number, from: string): number | null {
  const prev = intervalsOf(entry)[index - 1]?.to
  if (!prev) return null
  const end = Date.parse(prev)
  return Date.parse(from) < end ? Math.ceil(end / 60_000) * 60_000 : null
}

/** A return cannot overlap a previous block. A departure needs an actual start.
 *  Use the same clock and rule for the row's hint and for the final write. */
export function attendanceTimeIssue(entry: AttendanceEntry, now: number): 'arrivalFirst' | 'departureFirst' | null {
  const blocks = intervalsOf(entry)
  const last = blocks[blocks.length - 1]
  if (isPresent(entry)) return last && Date.parse(last.from) <= now ? null : 'arrivalFirst'
  // A legacy record can carry a departure without its arrival, or neither time.
  if (!last && !entry.leftAt) return null
  const end = last?.to ?? entry.leftAt
  return end && Date.parse(end) <= now ? null : 'departureFirst'
}

/**
 * One poster button applied to one person's entry. Writes presence BLOCKS like the tablet does.
 *
 *  · Magazin / Vor Ort, nobody recorded yet → the first block opens at the ALARM time (`vonIso`,
 *    «Vorschlag ab Alarmzeit») — retro capture at the magazine would otherwise stamp everyone's
 *    arrival near the incident END.
 *  · Magazin / Vor Ort while present → only the Ort changes; the times stay.
 *  · Magazin / Vor Ort after a departure («Wieder da») → a NEW block opens at `nowIso`, the real
 *    return; earlier blocks, the Bemerkung and every other field stay.
 *  · Abmelden → closes the open block at `nowIso`; a no-op for somebody not present.
 *  · Entfernen → the entry goes, times and all (the UI offers the undo).
 */
export function setAttendance(
  cur: AttendanceEntry | undefined, name: string, target: AttendanceTarget, nowIso: string, vonIso?: string,
): AttendanceEntry | undefined {
  if (target === 'remove') return undefined
  if (target === 'left') {
    if (!cur || !isPresent(cur) || attendanceTimeIssue(cur, Date.parse(nowIso))) return cur
    return closePresence(cur, nowIso, name)
  }
  if (!cur) return { ...openPresence(undefined, vonIso ?? nowIso, name), ort: target }
  if (isPresent(cur)) return ortOf(cur) === target ? cur : { ...cur, ort: target }
  if (attendanceTimeIssue(cur, Date.parse(nowIso))) return cur
  return { ...openPresence(cur, nowIso, name), ort: target }
}

/** The freshly read entry this action was pressed against — or nothing to check. */
const expectedOf = (action: CaptureAction): { personId: string; entry: AttendanceEntry | undefined } | null =>
  action.kind === 'setAttendance' || action.kind === 'restoreAttendance' ? { personId: action.personId, entry: action.expected }
    : action.kind === 'setTimes' && action.expected ? { personId: action.personId, entry: action.expected }
      : null

/** True when the person's entry in `ws` is no longer the one the page showed (see CaptureAction). */
export function isStaleAction(ws: Workspace | null, action: CaptureAction): boolean {
  const exp = expectedOf(action)
  if (!exp) return false
  const cur = ((ws ?? {}) as { attendance?: Record<string, AttendanceEntry> }).attendance?.[exp.personId]
  return !jsonEqual(cur, exp.entry)
}

/**
 * The attendance writes that picking a NAME in one of the poster's person pickers implies.
 *
 * Whoever takes on a function was there — the same rule the Trupp form follows in the app, so
 * nobody ends up leading an Einsatz they are not on the Personalblatt of. The pickers are
 * free-text Combos handing back a string, so the only safe resolution is an EXACT, unambiguous
 * match on the display name (trimmed, case-insensitive): a typed-in guest (Nachbarwehr,
 * Zivilist) or a name two members share resolves to nobody, and doing NOTHING is the right
 * outcome there, not a failure.
 *
 * Two deliberate silences, because the poster is a phone at the magazine door with no room to
 * argue: somebody already anwesend is not ticked again (their Ort stays as it was), and
 * somebody recorded as «gegangen» is left exactly as they are — that departure was a decision,
 * and only an explicit return can change that. `note` lands only on an EMPTY Bemerkung; a
 * hand-written one always outranks a derived one.
 *
 * Pure, so the whole rule is testable without a server. Returns the actions in the order they
 * must run — an empty list means there is nothing to do.
 */
export function attendanceForPickedName(
  name: string,
  roster: CapturePerson[],
  attendance: Record<string, AttendanceEntry>,
  opts: { vonIso?: string; note?: string } = {},
): CaptureAction[] {
  const key = name.trim().toLowerCase()
  if (!key) return []
  const hits = roster.filter((p) => p.display_name.trim().toLowerCase() === key)
  if (hits.length !== 1) return []
  const p = hits[0]
  const cur = attendance[p.id]
  if (cur && !isPresent(cur)) return []
  const actions: CaptureAction[] = []
  // the Magazin, where the poster hangs; `expected: undefined` so a tick from elsewhere in the
  // meantime wins over this derived one
  if (!cur) actions.push({ kind: 'setAttendance', personId: p.id, name: p.display_name, target: 'station', expected: undefined, vonIso: opts.vonIso })
  // the entry the tick just opened carries no Bemerkung either, so «empty» reads the same in
  // both branches: there is nothing hand-written here that a derived remark could overwrite
  if (opts.note && !cur?.note) actions.push({ kind: 'setAttendanceNote', personId: p.id, note: opts.note })
  return actions
}

/** The id a new Gast is filed under — the app's own shape (lib/useAttendanceActions · addGuest):
 *  an attendance key that matches no Person row IS the guest. Minted once per commit, by the
 *  caller, because `saveAction` re-applies its action after a 409. `newId`, so two posters at
 *  the door typing a Gast in the same millisecond do not file both under one key (24.09.2026). */
export const nextGuestId = (): string => newId('g')

/**
 * What a NAME typed into the poster's Anwesenheit means — resolve first, invent second.
 *
 * The roster search could only ever find somebody the Mannschaftsliste carries, so a Gast, a
 * Nachbarwehr or an AdF whose row never synced could not be recorded on the poster at all. Now
 * the search IS the entry field, exactly as it is on the Trupp form (TruppTeam · the Gast door):
 * whatever the list cannot answer is offered as a Gast under the typed name.
 *
 * The order matters and is the whole point:
 *   · a name the roster (or an already recorded Gast) carries resolves to THAT person —
 *     `attendanceForPickedName` decides what ticking them implies, so a typed name and a tapped
 *     row do the same thing, and nobody gets a twin row with the same name on the Personalblatt;
 *   · a name that resolves to somebody already anwesend (or gegangen) yields NO action at all,
 *     which is the same deliberate silence the pickers keep — not a reason to invent a Gast;
 *   · only a name nothing on this Einsatz answers becomes one.
 *
 * Pure, so the rule is testable without a server. `id` is the caller's (see the action).
 */
export function attendanceForTypedName(
  name: string,
  roster: CapturePerson[],
  attendance: Record<string, AttendanceEntry>,
  opts: { id: string; vonIso?: string },
): CaptureAction[] {
  const display = name.trim()
  if (!display) return []
  const resolved = attendanceForPickedName(display, roster, attendance, { vonIso: opts.vonIso })
  if (resolved.length) return resolved
  // …and `attendanceForPickedName` is silent BOTH for a name it could not resolve and for one it
  // resolved to somebody there is nothing left to do about, so the known names are asked here.
  // A name two members share lands here too: doing nothing beats filing a third person under it.
  const key = display.toLowerCase()
  const known = roster.some((p) => p.display_name.trim().toLowerCase() === key)
    || Object.values(attendance).some((a) => (a.displayNameSnapshot ?? '').trim().toLowerCase() === key)
  if (known) return []
  return [{ kind: 'addGuest', id: opts.id, name: display, vonIso: opts.vonIso }]
}

/**
 * Apply one capture action onto a server workspace blob, touching ONLY the capture
 * domains (attendance / mittel / reportMeta.endedAt) — every other key is passed through
 * untouched, so a concurrent KP tablet's map work survives the PUT.
 */
export function applyAction(ws: Workspace | null, action: CaptureAction, nowIso: string): Workspace {
  const after = _applyAction(ws, action, nowIso)
  // ⚠️ An UNDO re-asserts a value, it does not author one. `restoreAttendance` is the way back
  // from a button tap, and it puts the entry back verbatim — stamping it here would
  // have the undo quietly rewrite a field, and would claim the Bogen wrote times the
  // Kommandoposten had recorded. Same rule every other undo in the app follows.
  return action.kind === 'restoreAttendance' ? after : stampCaptureSource(ws, after)
}

/**
 * Every attendance entry this surface changed is stamped «am Erfassungsbogen» (04.09.).
 *
 * ⚠️ At the boundary, not inside the six branches that build an entry — the one failure that
 * must be impossible is a writer forgetting the stamp, because an unstamped entry is
 * indistinguishable from one the Kommandoposten wrote, and the whole reason `source` exists is
 * that a divergence row has to be able to name its two sides («Angabe vom Erfassungsbogen»).
 * The tablet's side does the same thing in the same shape (lib/useAttendanceActions).
 *
 * Only entries that actually CHANGED — re-stamping a row this action never touched would claim
 * the poster wrote it. An entry rebuilt with the same values (a time confirmed as it stood) is
 * put back as it was, so it keeps its author and the save stays a no-op.
 */
function stampCaptureSource(before: Workspace | null, after: Workspace): Workspace {
  const next = (after as { attendance?: Record<string, AttendanceEntry> }).attendance
  if (!next) return after
  const prev = ((before ?? {}) as { attendance?: Record<string, AttendanceEntry> }).attendance ?? {}
  let out: Record<string, AttendanceEntry> | undefined
  for (const [id, e] of Object.entries(next)) {
    if (e === prev[id]) continue
    const unchanged = jsonEqual(e, prev[id])
    if (!unchanged && e.source === 'capture') continue
    out ??= { ...next }
    out[id] = unchanged ? prev[id] : { ...e, source: 'capture' }
  }
  return out ? { ...(after as Record<string, unknown>), attendance: out } : after
}

function _applyAction(ws: Workspace | null, action: CaptureAction, nowIso: string): Workspace {
  const base: Record<string, unknown> = { ...(ws ?? {}) }
  if (action.kind === 'addAttachment' || action.kind === 'removeAttachment') {
    const list = [...((base.attachments as { id: string }[] | undefined) ?? [])]
    // a stale page removing a photo that is already gone changes nothing
    if (action.kind === 'removeAttachment' && !list.some((a) => a.id === action.id)) return base
    base.attachments = action.kind === 'removeAttachment'
      ? list.filter((a) => a.id !== action.id)
      // append-then-dedupe by id: a retried save (409 → re-read → re-apply) must not add twice
      : [...list.filter((a) => a.id !== action.id), { id: action.id, url: action.url, caption: action.caption, at: nowIso }]
    return base
  }
  if (action.kind === 'setAttendance' || action.kind === 'restoreAttendance') {
    const attendance = { ...((base.attendance as Record<string, AttendanceEntry> | undefined) ?? {}) }
    // restore: the entry before the tap, verbatim (incl. its times); none = the tap created it
    const next = action.kind === 'restoreAttendance' ? action.entry
      : setAttendance(attendance[action.personId], action.name, action.target, nowIso, action.vonIso)
    if (next) attendance[action.personId] = next
    else delete attendance[action.personId]
    base.attendance = attendance
    return base
  }
  if (action.kind === 'addGuest') {
    const attendance = { ...((base.attendance as Record<string, AttendanceEntry> | undefined) ?? {}) }
    // idempotent by id — a 409 retry re-applies this very action, and the Gast must not appear
    // twice (nor lose an `ort` the operator has since tapped)
    if (!attendance[action.id]) {
      // «von» = Alarmzeit, and the Magazin as the Ort, for the same reason the tick does
      // (setAttendance): this poster hangs in the Magazin, and the «Vor Ort» button moves them
      // «vor Ort». Nothing else — a Gast IS an attendance entry with no roster row.
      attendance[action.id] = { ...openPresence(undefined, action.vonIso ?? nowIso, action.name), ort: 'station' }
    }
    base.attendance = attendance
    return base
  }
  if (action.kind === 'setAttendanceNote') {
    const attendance = { ...((base.attendance as Record<string, AttendanceEntry> | undefined) ?? {}) }
    const cur = attendance[action.personId]
    // The role picker can be a save or a 409 retry behind the tablet.
    if (!cur || cur.note || !isPresent(cur)) return base
    attendance[action.personId] = { ...cur, note: action.note?.trim() || undefined }
    base.attendance = attendance
    return base
  }
  if (action.kind === 'setTimes') {
    const attendance = { ...((base.attendance as Record<string, AttendanceEntry> | undefined) ?? {}) }
    const cur = attendance[action.personId]
    if (!cur) return base // times only refine an existing entry, never create one
    // A legacy present row can lack its arrival and therefore have no block to edit.
    if (action.from && isPresent(cur) && !intervalsOf(cur).length) {
      attendance[action.personId] = openPresence(cur, action.from, cur.displayNameSnapshot)
      base.attendance = attendance
      return base
    }
    const index = action.index ?? currentIntervalIndex(cur)
    if (action.from && returnTimeConflict(cur, index, action.from) !== null) return base
    attendance[action.personId] = setIntervalTime(cur, index, {
      ...(action.from !== undefined ? { from: action.from } : {}),
      ...(action.to !== undefined ? { to: action.to } : {}),
    })
    base.attendance = attendance
    return base
  }
  if (action.kind === 'setMeta') {
    base.reportMeta = { ...((base.reportMeta as Record<string, unknown> | undefined) ?? {}), ...action.patch }
    return base
  }
  if (action.kind === 'setZeit') {
    const rm = (base.reportMeta as ReportMeta | undefined) ?? {}
    const rows = action.grid === 'gruppen'
      ? setGruppeZeit(rm.gruppen, action.id, action.iso)
      : setFahrzeugZeit(rm.fahrzeuge, action.id, 'ausgerueckt', action.iso)
    base.reportMeta = { ...rm, [action.grid]: rows.length ? rows : undefined }
    return base
  }
  // setMittel: append-only running total, no-op when unchanged (mirrors App.saveMittel)
  const mittel = [...((base.mittel as MittelEntry[] | undefined) ?? [])]
  const menge = Math.max(0, Math.round(action.menge))
  const probe = { materialId: action.materialId, label: action.label, unit: action.unit, sourceId: action.sourceId, sourceLabel: action.sourceLabel }
  const cur = currentLineFor(mittel, probe)
  if ((cur?.menge ?? 0) === menge) return base
  mittel.push({ id: `m${Date.parse(nowIso)}-${mittel.length}`, ...probe, menge, status: cur?.status, at: nowIso, by: action.by })
  base.mittel = mittel
  return base
}

// --- fetch layer (poster token in a header; the URL path carries it only for entry) -----

/**
 * Which incident the capture view opens without asking. The list now carries the whole
 * unreported backlog (any age), so "exactly one listed" is no longer the same as "the one
 * we just came back from". A lone incident opens directly — with one row the picker adds
 * nothing. Else the single RUNNING one; with none running, the single FRESH one (started within
 * the default capture window) above stale backlog rows. Ties/ambiguity → show the list.
 *
 * ⚠️ Running before age (Astra hunt kp-front-10, 12.12.2026): a relief crew scanned for an
 * Einsatz 13 h in, and a one-hour-old Übung was the single «fresh» row – they landed in the
 * drill. Two running (real and Übung, or two calls) ask «Welcher Einsatz?».
 */
export const CAPTURE_FRESH_MS = 12 * 60 * 60 * 1000 // mirrors alarms.captureWindowHours default
export function autoOpenTarget(incidents: IncidentMeta[], nowMs: number): IncidentMeta | null {
  if (incidents.length === 1) return incidents[0]
  const running = incidents.filter(isIncidentRunning)
  if (running.length) return running.length === 1 ? running[0] : null
  const fresh = incidents.filter((i) => isCurrentCapture(i, nowMs))
  return fresh.length === 1 ? fresh[0] : null
}

/** The picker's «current» group: running, or started within the capture window – a long
 *  Einsatz still running is no backlog row (kp-front-10). */
export const isCurrentCapture = (i: IncidentMeta, nowMs: number): boolean =>
  isIncidentRunning(i) || nowMs - Date.parse(i.started_at) < CAPTURE_FRESH_MS

export class CaptureError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

/** true when the failure is transport-shaped (no connection / aborted / stalled request)
 *  rather than a server verdict — those route into the offline banner, not the generic error */
export function isNetworkFailure(e: unknown): boolean {
  if (e instanceof CaptureError) return false
  if (e instanceof DOMException && (e.name === 'AbortError' || e.name === 'TimeoutError')) return true
  return e instanceof TypeError // fetch's network-error shape
}

/** race a promise against a timeout — for the PDF/print paths whose fetch lives in shared
 *  libs; a stalled request must never leave the capture form permanently disabled */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new DOMException('timeout', 'TimeoutError')), ms)
    p.then(
      (v) => { clearTimeout(t); resolve(v) },
      (e) => { clearTimeout(t); reject(e as Error) },
    )
  })
}

// clock-skew watch: /api/capture/* responses may carry X-Server-Time (ISO-8601 UTC) — the
// view registers a listener and warns when the device clock drifts. Absent header → silent.
let serverTimeListener: ((iso: string) => void) | null = null
export function onServerTime(fn: ((iso: string) => void) | null): void { serverTimeListener = fn }

const REQ_TIMEOUT_MS = 15_000

async function req<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  // hard abort after ~15s: a stalled request fails into the retry banner instead of
  // hanging the form on a phone with one bar of signal
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), REQ_TIMEOUT_MS)
  try {
    // Not the api client: the poster token is this surface's whole identity and a 15 s abort
    // clock its own. It is still an /api call, so the session-mode header rides first — the
    // poster page is never a link page, and must not be read as one (api · rawFetch).
    const sentAt = Date.now()
    const r = await fetch(`/api/capture${path}`, {
      ...init,
      signal: ctl.signal,
      headers: {
        ...linkSessionHeaders(),
        'Content-Type': 'application/json',
        'X-Capture-Token': token,
        ...(init?.headers ?? {}),
      },
    })
    const serverTime = r.headers.get('X-Server-Time')
    if (serverTime) serverTimeListener?.(serverTime)
    // …and the same header teaches the shared clock (lib/serverClock), so every «Jetzt» on the
    // poster – the buttons and the pickers' – stamps the deployment's time like the Rapport's
    // (docs/rapport.md › Times). Same freshness rule as api · rawFetch.
    if (isFreshSampleSource(`/api/capture${path}`, init?.cache)) noteServerTime(serverTime, Date.now(), sentAt)
    if (!r.ok) {
      let detail = ''
      try { detail = (await r.json())?.detail ?? '' } catch { /* non-JSON error body */ }
      throw new CaptureError(r.status, typeof detail === 'string' ? detail : '')
    }
    return (await r.json()) as T
  } finally { clearTimeout(timer) }
}

export interface CapturePerson { id: string; display_name: string; rank?: string | null }

export const captureApi = {
  incidents: (token: string) => req<IncidentMeta[]>(token, '/incidents'),
  roster: (token: string) => req<CapturePerson[]>(token, '/roster'),
  /** the parts of the deployment config this page reads (backend api/config · CAPTURE_PARTS) */
  config: (token: string) => req<DeploymentConfig>(token, '/config'),
  /** cross-visibility poll: has the KP tablet opened this incident (latched — once true,
   *  stays true, so the caller stops polling) */
  status: (token: string, id: string) => req<{ kp_active: boolean }>(token, `/incidents/${id}/status`),
  workspace: (token: string, id: string) =>
    req<{ workspace: Workspace | null; workspace_rev: number }>(token, `/incidents/${id}/workspace`),
  putWorkspace: (token: string, id: string, workspace: Workspace, base_rev: number) =>
    req<{ workspace: Workspace | null; workspace_rev: number }>(token, `/incidents/${id}/workspace`, {
      method: 'PUT', body: JSON.stringify({ workspace, base_rev }),
    }),
  verify: (token: string, id: string) =>
    req<{ intact: boolean; broken_at_seq: number | null; count: number; head?: string }>(token, `/incidents/${id}/verify`),
  journal: (token: string, id: string) =>
    req<{ entries: { seq: number; row: TimelineEvent }[]; latest_seq: number }>(token, `/incidents/${id}/journal`),
  /** Upload one Beilage photo. Multipart, so it bypasses `req`'s JSON envelope; the capture
   *  token still rides the same header, and the server keeps it to photos of ONE incident. */
  uploadPhoto: async (token: string, id: string, blob: Blob, filename: string) => {
    const form = new FormData()
    form.append('file', blob, filename)
    const res = await withTimeout(fetch(`/api/capture/incidents/${id}/media`, {
      method: 'POST', headers: { ...linkSessionHeaders(), 'X-Capture-Token': token }, body: form,
    }), 60_000)
    if (!res.ok) throw new CaptureError(res.status, `HTTP ${res.status}`)
    return (await res.json()) as { id: string; url: string }
  },
  appendJournal: (token: string, id: string, rows: TimelineEvent[]) =>
    req<{ latest_seq: number }>(token, `/incidents/${id}/journal`, {
      method: 'POST', body: JSON.stringify({ entries: rows }),
    }),
}

export type AttendanceUndo = Extract<CaptureAction, { kind: 'restoreAttendance' }>

/** Build an inverse from the actual write, including fresh role remarks. A no-op
 *  must keep the operator's previous undo available. */
function attendanceUndo(action: CaptureAction, before: Workspace | null, after: Workspace): AttendanceUndo | undefined {
  if (action.kind === 'restoreAttendance') return
  const personId = action.kind === 'addGuest' ? action.id : 'personId' in action ? action.personId : undefined
  if (!personId) return
  const entry = (before?.attendance as AttendanceState | undefined)?.[personId]
  const expected = (after.attendance as AttendanceState | undefined)?.[personId]
  if (!jsonEqual(entry, expected)) return { kind: 'restoreAttendance', personId, entry, expected }
}

/**
 * Apply the action to a fresh read. On a 409, recheck the operator's intent on the next read.
 *
 * `stale: true` when the action's `expected` entry no longer matches the fresh one (also on the
 * 409 re-read): nothing is written or logged, and the fresh blob comes back for the page to show.
 */
export async function saveAction(
  token: string, incidentId: string, action: CaptureAction,
): Promise<{ workspace: Workspace; rev: number; stale?: boolean; undo?: AttendanceUndo }> {
  let attempt = 0
  for (;;) {
    const { workspace, workspace_rev } = await captureApi.workspace(token, incidentId)
    if (isStaleAction(workspace, action)) return { workspace: workspace ?? {}, rev: workspace_rev, stale: true }
    // the deployment's clock, like every other «Jetzt» (docs/rapport.md › Times): a phone that
    // runs 7 min fast must not stamp a departure 7 min late. Typed times ride in the action.
    const nowIso = serverNowIso()
    const next = applyAction(workspace, action, nowIso)
    try {
      const saved = await captureApi.putWorkspace(token, incidentId, next, workspace_rev)
      const ws = saved.workspace ?? next
      // a save that changed nothing (the tablet removed the person whose times this edits) has
      // nothing for the Verlauf to say
      if (!jsonEqual(workspace ?? {}, next)) void logCaptureAction(token, incidentId, action, nowIso, workspace, ws)
      return { workspace: ws, rev: saved.workspace_rev, undo: attendanceUndo(action, workspace, ws) }
    } catch (e) {
      if (e instanceof CaptureError && e.status === 409 && attempt < 2) { attempt += 1; continue }
      throw e
    }
  }
}

/**
 * Write the Verlaufszeile for a capture action — AFTER the workspace write has been accepted.
 *
 * Best-effort on purpose: the state change has already landed, and the poster is a phone at
 * the magazine door with the connectivity that implies. Failing the operator's tap because the
 * journal row could not be sent would be the worse trade — but a dropped row is a hole in the
 * record, so it is logged loudly enough to be noticed in the console.
 */
async function logCaptureAction(
  token: string, incidentId: string, action: CaptureAction,
  nowIso: string, before: Workspace | null, after: Workspace,
): Promise<void> {
  const att = (ws: Workspace | null, id: string) =>
    ((ws as { attendance?: Record<string, AttendanceEntry> } | null)?.attendance ?? {})[id]
  const ctx: CaptureLogContext = {}
  if (action.kind === 'setAttendance') {
    ctx.before = att(before, action.personId)
    ctx.after = att(after, action.personId)
  }
  if (action.kind === 'setTimes' || action.kind === 'restoreAttendance' || action.kind === 'setAttendanceNote') {
    ctx.name = att(after, action.personId)?.displayNameSnapshot ?? att(before, action.personId)?.displayNameSnapshot
  }
  const meta = (ws: Workspace | null) => (ws as { reportMeta?: ReportMeta } | null)?.reportMeta ?? {}
  let rows: TimelineEvent[] = []
  try {
    if (action.kind === 'setMeta' || action.kind === 'setZeit') {
      const { changedReportMetaLines } = await import('./report')
      ctx.metaLines = changedReportMetaLines(meta(before), meta(after))
    }
    rows = captureJournalRows(action, nowIso, ctx)
    if (rows.length) await captureApi.appendJournal(token, incidentId, rows)
  } catch (e) {
    console.error('Verlaufszeile der Erfassung konnte nicht gespeichert werden:', rows.map((r) => r.text), e)
  }
}
