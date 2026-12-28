// Atemschutzüberwachung (SCBA breathing-apparatus monitoring) — the pure contact-timer math.
//
// Doctrine: Swiss FKS/CSSP. The Atemschutzüberwacher's job is to track the time since the
// Trupp's last contact (Funkkontakt) and raise the alarm when it runs past the interval —
// NOT to predict air consumption. Air is the wearer's own responsibility, so nothing here
// PREDICTS it: the expected-pressure Schätzung stays a Planungshilfe and never alarms.
// The one measured pressure that does is the Alarmdruck (10.08.): a Trupp at or below its
// turn-back line has to turn round NOW, exactly like one out of contact, so it is tier 2 —
// see `truppAlarm`, the one place the tier is decided for tone, chip, card, row and sort.
//
// This module is framework-free so the clock/threshold logic is unit-testable in isolation.
// The view layer (AtemschutzView) feeds it a Trupp + the current wall-clock time and renders
// the derived live numbers + the contact-clock alarm tier.

import type { Trupp, TruppFields, TruppKind, TruppReading } from '../types'
import { pad2 } from './format'
import { truppInside, truppOut, truppPhase } from './truppPhase'

/**
 * Is this Trupp under Atemschutz — i.e. does anything in this module apply to it at all?
 *
 * ⚠️ THE one place the discriminator is resolved. `Trupp.kind` is absent on every Trupp recorded
 * before 03.09. and absent means `atemschutz` (see types · TruppKind), so a raw `t.kind ===
 * 'atemschutz'` test would silently drop every historical crew out of the monitoring. Read it
 * through here and that mistake is unavailable.
 *
 * Fail-safe: only an explicit `einfach` is exempt. A word this build does not know (a typo an
 * older server stored, audit F01 25.10.2026) keeps the contact clock running — mirrored by the
 * push sweep (backend/app/push.py · due_trupps), which the server now also refuses on a write.
 */
export function isAtemschutzTrupp(t: { kind?: TruppKind }): boolean {
  return t.kind !== 'einfach'
}

export interface TruppLive {
  /** seconds under PA: entryTime → exitTime, or → now while still in. A Trupp that is out has
   *  FINISHED its Einsatzzeit — letting the number keep running past the exit made a crew that
   *  had been standing at the vehicle for half an hour read as a 40-minute deployment, both on
   *  the card and on anything that quotes it. */
  elapsedSec: number
  /** seconds since the Trupp came out (exitTime → now); null while it is still in. The break
   *  clock: how long this crew has been resting / re-equipping before it can go back in. */
  outSec: number | null
  /** seconds since the last contact; null while not in the field (angemeldet / raus) — and always
   *  null for a Trupp that is not under PA, which has no contact clock at all (see below) */
  sinceContactSec: number | null
  /** the current pressure to display (last logged, or entry pressure until the first reading) */
  currentBar: number
  /** lowest pressure seen so far (bar) — the record's worst case */
  lowestBar: number
  /** true once the contact clock has run past the interval */
  overdue: boolean
  /** derived status: raus / angemeldet are explicit; ueberfaellig overlays an overdue contact */
  status: Trupp['status']
}

const SEC = 1000

/** Parse an ISO timestamp to epoch ms; returns NaN-safe 0 on bad/empty input. */
function ms(iso?: string): number {
  if (!iso) return 0
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : 0
}

/** How far ahead of this clock a stamp may be and still count: two devices are never exactly alike */
const STAMP_AHEAD_MAX_MS = 120_000

/** Whether a stamp lies in the future of `now`, further than two clocks may differ */
export const stampAhead = (iso: string | undefined, now: number): boolean => ms(iso) > now + STAMP_AHEAD_MAX_MS

/**
 * The stamp the contact clock counts from at `now`: the last contact, else the entry.
 *
 * ⚠️ A stamp in the FUTURE is not believed. A device that never reached the server and whose clock
 * runs an hour ahead writes one, and every other device would count 0:00, silent, for that hour.
 * The clock then counts from the latest earlier report. Null: there is none, and the crew counts as
 * overdue. Both ring too early rather than too late, and the next Funkkontakt ends it.
 * ⚠️ `now` must be read AFTER the board it judges: a stale one makes a fresh entry a future stamp.
 * The server's push counts the same way (backend/app/push.py · _contact_ms).
 */
export function contactStamp(t: Pick<Trupp, 'entryTime' | 'lastContactTime' | 'contactRestartedAt' | 'readings'>, now: number): string | null {
  const last = ms(t.lastContactTime) ? t.lastContactTime : t.entryTime
  if (!stampAhead(last, now)) return last
  return [t.entryTime, t.contactRestartedAt, ...(t.readings ?? []).filter((r) => CONTACT_KINDS.has(r.kind)).map((r) => r.t)]
    .reduce<string | null>((best, iso) => (iso && !stampAhead(iso, now) && ms(iso) > ms(best ?? undefined) ? iso : best), null)
}

/**
 * Derive the live monitoring numbers for one Trupp at wall-clock time `now` (epoch ms).
 *
 * The contact clock runs only while the Trupp is in the field (aktiv / rueckzug). Contact is
 * *fällig* at `contactIntervalMin`; once the extra `contactGraceSec` passes too, the Trupp is
 * overdue and its status overlays to `ueberfaellig` (which beats a manual Rückzug, so the
 * louder state wins).
 */
export function deriveTruppLive(
  t: Trupp, now: number, contactIntervalMin: number, contactGraceSec: number,
): TruppLive {
  const entry = ms(t.entryTime)
  const exit = ms(t.exitTime)
  // the Einsatzzeit stops at the exit — a Trupp that is out is no longer accumulating time
  const elapsedSec = entry ? Math.max(0, Math.round(((exit || now) - entry) / SEC)) : 0
  const outSec = exit ? Math.max(0, Math.round((now - exit) / SEC)) : null
  const currentBar = t.lastPressureBar ?? t.entryPressureBar
  const lowestBar = t.lowestBar ?? currentBar

  // "in the field" = entered and not yet out — robust to any non-terminal status (incl. legacy
  // data), so the contact clock is never silently dead for a Trupp that is actually inside.
  //
  // ⚠️ …and only for a Trupp under PA. A plain work squad (types · TruppKind `einfach`) has no
  // cylinder and no Funkkontakt-Intervall, so it has no contact clock — and `sinceContactSec ===
  // null` is what the whole alarm path already reads as «nothing is being watched here»:
  // `truppAlarm` returns tier 0 outright, `peakAtemschutzAlarm` skips the Trupp, the board's card
  // tone, sort and header badge follow, and the status below can never overlay to `ueberfaellig`.
  // One line, and every downstream surface is right — rather than a `kind` check at each of them.
  const inField = isAtemschutzTrupp(t)
    && entry > 0 && truppInside(t)
  const stamp = contactStamp(t, now)
  const contactT = stamp === null ? now - (contactIntervalMin * 60 + contactGraceSec) * SEC : ms(stamp)
  const sinceContactSec = inField ? Math.max(0, Math.round((now - contactT) / SEC)) : null
  const overdue = sinceContactSec != null && sinceContactSec >= contactIntervalMin * 60 + contactGraceSec

  // `overdue` is only ever true for a crew inside, so the overlay hides neither of the others
  return { elapsedSec, outSec, sinceContactSec, currentBar, lowestBar, overdue, status: overdue ? 'ueberfaellig' : truppPhase(t) }
}

/**
 * True while a Trupp's contact clock is running — entered the field and not yet out. This is the
 * same "in the field" condition `deriveTruppLive` uses, but time-independent, so it can gate the
 * app-wide per-second tick: when NO Trupp is in the field (the common case for much of a shift —
 * none deployed yet, or all already raus) there is nothing to count down, so the whole 1 Hz clock
 * (and the top-to-bottom re-render it drives) can stay off. Mirrors the `inField` local above,
 * the kind gate included — a plain work squad running its Einsatzzeit needs no app-wide 1 Hz tick,
 * because nothing outside the board is watching a clock for it. (The board's own tick is
 * unconditional, so its Einsatzzeit still counts up while it is on screen.)
 */
export function truppInField(t: Trupp): boolean {
  return isAtemschutzTrupp(t)
    && ms(t.entryTime) > 0 && truppInside(t)
}

/** Whether any Trupp needs the contact clock right now — the gate for the app-wide 1 Hz tick. */
export function anyTruppInField(trupps: Trupp[]): boolean {
  return trupps.some(truppInField)
}

/**
 * The name a Trupp's card head shows — the Gruppenführer (TruppCard · RowLine, on the phone
 * row, the opened card and the tablet card alike) — and so the name the Atemschutznotfall's banner
 * shows for the SAME crew (components/AtemschutzNotfall, 10.10.2026: «⚠ Trupp 1» above a card
 * headed «Binggeli Michael» did not read as one crew). One function, so the two cannot drift; the
 * full «Trupp 1 (…)» stays the Verlauf's and the screen reader's (`truppLogName`).
 */
export function truppHeadName(t: { name?: string }): string {
  return t.name ?? ''
}

/**
 * WHO a Verlauf row about this Trupp is about — «1 (Fabich Mischa / Dürring Jan)», the number and
 * the crew, which the templates put behind the word: «Trupp 1 (Fabich Mischa / Dürring Jan):
 * Eintritt» (docs/trupp-naming.md §4).
 *
 * ⚠️ The whole crew, not the leader alone (04.09., Rapport-Review). `Trupp.name` is the
 * Truppführer's name and is what every lifecycle and safety row used to print, so the record
 * said «Trupp Fabich Mischa überfällig» while two people were inside — and «wer genau ist
 * überfällig» is the one question that row is read for. It is also what made a one-man Trupp
 * indistinguishable from a pair whose second member was never entered: both printed one name.
 *
 * `who: 'leader'` is the housekeeping form — «1 (Fabich Mischa)» — for the rows that are about
 * the card and not about the people in the building (platziert, Farbe, Leitung, bearbeitet,
 * gelöscht): listing the crew there says nothing the safety rows have not said, and doubles the
 * length of a row that is read for what changed.
 *
 * The separator is « / », the way the Atemschutztafel and the Meldeleiste row already read a
 * crew, and NOT the comma the Anwesenheit's «Unter AS: …» uses — that row lists people who took
 * on a role, this one names one team. This is the ONE formatter for a crew, everywhere.
 *
 * Nothing is invented: a Trupp with no members recorded prints exactly its name, which for a
 * genuine one-man Trupp is the truth and for a half-entered one is the same gap it always was.
 * A Trupp with no number yet (a record merged in from an older device before the load
 * normaliser ran over it) prints the crew alone, exactly as every row before 12.09. did.
 *
 * ⚠️ PLAIN NAMES, and the Gruppenführer is not marked in here (reverted 04.09., same day). A
 * «GF » in front of the leader was one wording of the fact; the record now carries the other,
 * and the better one: the Anwesenheits-Funktion says «AS-GF», and the Verlauf appends each
 * person's Funktion to their first mention in a row (lib/journalLinks · linkRanges). So the row
 * reads «Trupp 1 (Brunner Thomas (AS-GF) / Müller Hans (AS))» without this module writing
 * anything about roles — and the same tag then also stands on the Anwesenheitsliste and on the
 * Personalblatt, which a word in one log line never would (lib/roleAssignment · truppRoleNote).
 */
export function truppLogName(
  t: { no?: number; name?: string; members?: readonly string[] },
  who: 'crew' | 'leader' = 'crew',
): string {
  const lead = (t.name ?? '').trim()
  const rest = who === 'crew' ? (t.members ?? []).map((m) => m.trim()).filter((m) => m && m !== lead) : []
  const crew = [lead, ...rest].filter(Boolean).join(' / ')
  if (typeof t.no !== 'number') return crew
  return crew ? `${t.no} (${crew})` : String(t.no)
}

/**
 * Still out there: eingerückt and never reported back — whatever kind of Trupp it is.
 *
 * ⚠️ NOT `truppInField`. That one gates the ALARM, so it asks the alarm's question — a cylinder
 * and a Funkkontakt-Intervall — and deliberately skips a work squad. The Abschluss asks a
 * different one: is anybody still on the record as being out there? A Trupp ohne Atemschutz whose
 * Einsatzzeit is still running is exactly that, and closing the Einsatz over it is how a Trupp
 * ends up on the paper with no Austritt.
 */
export function truppStillDeployed(t: Trupp): boolean {
  return ms(t.entryTime) > 0 && truppInside(t)
}

/** One named place in a Trupp's crew, leader first — as `lib/personnel · truppSlots` resolves it.
 *  `trusted`: the roster confirms this name carries that id. */
export interface CrewSlot { name: string; personId?: string; trusted?: boolean }

/**
 * The crew of `t` MINUS one person — the record the other Trupp is left with when somebody is
 * moved out of it (useTruppActions · transferOutOfTrupp / keepInOneTrupp). `who` is the name
 * that went.
 *
 * Leader first, as everywhere: `Trupp.name` IS the Gruppenführer (types · Trupp.name), so taking
 * the leader out promotes the next member into that slot — the same thing the Trupp form does
 * when somebody drags a name up. Both halves are rebuilt from the same filtered slot list rather
 * than spliced apart.
 *
 * ⚠️ Pass the ROSTER-RESOLVED slots (`truppSlots`) wherever a roster exists. `memberPersonIds` is
 * stored COMPACTED (a Gast has no id), so reading it positionally — the fallback here — pins a
 * Gast to the next member's id, and the wrong person leaves the crew (Codex review of audit F05,
 * 26.10.2026: [Gast, Nina] with ids [nina] removed the Gast).
 *
 * …and `null` when WHO is who cannot be told for certain: the member id list is not aligned (a
 * Gast among them) and the roster does not vouch for the name carrying `personId`, or for a
 * member id that would stay (and might be promoted to leader). Removing a guess from a
 * crew under air is worse than leaving the correction to the Trupp's own «Bearbeiten».
 *
 * ⚠️ `null` when nothing would be left. A Trupp with no name is not a Trupp — emptying one is
 * DELETING it, which is a different act with its own button, its own row and its own undo.
 */
export function truppCrewWithout(t: Trupp, personId: string, resolved?: readonly CrewSlot[]): {
  name: string; members: string[]; leaderPersonId?: string; memberPersonIds: string[]; who: string
} | null {
  const slots = (resolved ?? [
    { name: t.name ?? '', personId: t.leaderPersonId },
    ...(t.members ?? []).map((m, i) => ({ name: m ?? '', personId: (t.memberPersonIds ?? [])[i] })),
  ]).map((sl) => ({ ...sl, name: sl.name.trim() })).filter((sl) => !!sl.name)
  const kept = slots.filter((sl) => sl.personId !== personId)
  if (kept.length === slots.length || !kept.length) return null
  // only `memberPersonIds` is compacted — the leader's id has a field of its own
  const aligned = (t.memberPersonIds ?? []).length === (t.members ?? []).length
  const gone = slots.find((sl) => sl.personId === personId)
  const leader = gone === slots[0] && t.leaderPersonId === personId
  // …and on an unaligned list every MEMBER id that stays must be vouched for too: rebuilt, it is
  // re-attached to its name — promoted to `leaderPersonId` when the leader goes (Codex review r3)
  const unsure = (sl: CrewSlot) => !!sl.personId && !sl.trusted && sl !== slots[0]
  if (!aligned && ((!leader && !gone?.trusted) || kept.some(unsure))) return null
  return {
    name: kept[0].name,
    members: kept.slice(1).map((sl) => sl.name),
    leaderPersonId: kept[0].personId,
    memberPersonIds: kept.slice(1).map((sl) => sl.personId).filter(Boolean) as string[],
    who: gone?.name ?? '',
  }
}

/**
 * Can this person be taken out of the Trupp they are still recorded in, with one tap?
 *
 * · `ready` — yes: that Trupp is angemeldet / bereitgestellt / already out, so moving somebody
 *   out of it changes a registration, not a running deployment.
 * · `deployed` — NO, and this is the safety answer. The crew is out there (truppStillDeployed):
 *   its Eintritt is stamped, its Kontaktuhr is running and the Atemschutzüberwachung is watching
 *   exactly these people. Quietly rewriting who is in it would leave that watch — and the
 *   Austritt that ends it — standing for a crew that no longer matches the record, which is the
 *   one thing this board must never do. Such a correction belongs in that Trupp's own
 *   «Bearbeiten», where it is deliberate and says what it changed.
 * · `blocked` — nothing to move (they are not in it, or they are all that is left of it).
 */
export type TruppTransferState = 'ready' | 'deployed' | 'blocked'

export function truppTransferState(from: Trupp | undefined, personId: string, slots?: readonly CrewSlot[]): TruppTransferState {
  if (!from || !truppCrewWithout(from, personId, slots)) return 'blocked'
  return truppStillDeployed(from) ? 'deployed' : 'ready'
}

/**
 * `truppTransferState` for SEVERAL people leaving one Trupp together – the tag scan's
 * «Verschieben und übernehmen» (components/TagScan) and the move behind it (useTruppActions ·
 * transferOutOfTrupp), so the question promises exactly what the move will do (Sol review
 * 19.11.2026). Each is taken out of the crew the one before left: two who could each go alone
 * may not go together when they are all there is (`blocked`). The source must still be on the
 * board and not out – a Trupp that came out or was deleted while the question was open holds
 * nobody any more, and its finished crew is never rewritten. `crew`/`who` is the checked result.
 */
export function truppGroupTransfer(from: Trupp | undefined, personIds: readonly string[], slotsOf?: (t: Trupp) => readonly CrewSlot[] | undefined):
  { state: 'ready'; crew: Trupp; who: string[] } | { state: 'deployed' | 'blocked' } {
  if (!from || truppOut(from) || from.removedAt || !personIds.length) return { state: 'blocked' }
  if (truppStillDeployed(from)) return { state: 'deployed' }
  let crew = from
  const who: string[] = []
  for (const id of personIds) {
    const left = truppCrewWithout(crew, id, slotsOf?.(crew))
    if (!left) return { state: 'blocked' }
    who.push(left.who)
    crew = { ...crew, name: left.name, members: left.members, leaderPersonId: left.leaderPersonId, memberPersonIds: left.memberPersonIds }
  }
  return { state: 'ready', crew, who }
}

/**
 * Registered at the Tafel and still standing there — angemeldet, never eingerückt.
 *
 * The one state where putting the Trupp's symbol somewhere and its record disagree: the picture
 * says the crew is at that spot, the board says nobody went in and no contact clock is running.
 * So placing (or joining) a marker asks whether to einrücken now — see useTruppActions ·
 * askTruppEntry. Covers a re-deployed Sicherungstrupp too (reactivateTrupp · standby), which is
 * angemeldet again with an empty entryTime.
 */
export function truppAwaitsEntry(t: Trupp): boolean {
  return !t.removedAt && truppPhase(t) === 'angemeldet' && !t.entryTime
}

/**
 * An Atemschutz-Trupp still standing at the Tafel when the Einsatz is closed — registered, never
 * sent in, never stood down (24.09.2026, D1 ⑦). On 23.09. the Sicherungstrupp T6 stayed
 * «angemeldet» to the end, and the Abschluss asked only about the crews INSIDE. The Abschluss now
 * asks about these too (useAbschluss): the honest close-out is «nicht eingesetzt», the same one
 * the card offers, and the record then says a crew stood ready rather than leaving it pending.
 *
 * Under Atemschutz only, like the card's «Nicht eingesetzt»: a work squad waiting at the vehicle
 * has no such close-out, and nothing about it is being watched.
 */
export function truppStillRegistered(t: Trupp): boolean {
  return isAtemschutzTrupp(t) && !t.removedAt && truppPhase(t) === 'angemeldet'
    // ⚠️ …and never inside at all. A crew parked as Reserve after earlier sorties is angemeldet
    // with an EMPTY entryTime (useTruppActions · reactivateTrupp · standby clears it), so the
    // field cannot tell; its log can. «Nicht eingesetzt» on a crew that was in twice is false.
    && !(t.readings ?? []).some((r) => r.kind === 'entry')
}

/**
 * The form's fields AS the Trupp stands — what an edit that changes ONE thing sends, so
 * `editTrupp` writes exactly that one change (its Verlauf row, its undo) and nothing else.
 * Used by «Sicherungstrupp bestimmen» (AtemschutzView), which turns a waiting Trupp's Auftrag to
 * «Sichern». `color` stays undefined («no change»), and `kind` is passed as stored (absent =
 * Atemschutz), so neither can read as a change it is not.
 */
export function truppFieldsOf(t: Trupp, over: Partial<TruppFields> = {}): TruppFields {
  return {
    name: t.name, members: t.members, auftrag: t.auftrag, ziel: t.ziel, lineNo: t.lineNo,
    funkkanal: t.funkkanal, pressure: t.entryPressureBar, leaderPersonId: t.leaderPersonId,
    memberPersonIds: t.memberPersonIds, kind: t.kind, equipment: t.equipment,
    ...over,
  }
}

/**
 * The questions the Trupp form asks, as the groups a save can change — one group per thing the
 * operator can touch (the crew is ONE: its name, members and their ids move together).
 */
export type TruppFieldGroup = 'crew' | 'auftrag' | 'ziel' | 'lineNo' | 'funkkanal' | 'pressure' | 'kind' | 'equipment'
export const TRUPP_FIELD_GROUPS: readonly TruppFieldGroup[] = ['crew', 'auftrag', 'ziel', 'lineNo', 'funkkanal', 'pressure', 'kind', 'equipment']
const GROUP_KEYS: Record<TruppFieldGroup, (keyof TruppFields)[]> = {
  crew: ['name', 'members', 'leaderPersonId', 'memberPersonIds'],
  auftrag: ['auftrag'], ziel: ['ziel'], lineNo: ['lineNo'], funkkanal: ['funkkanal'],
  pressure: ['pressure'], kind: ['kind'], equipment: ['equipment'],
}
/** One group's value as something `===` can compare: absent, empty and whitespace are one thing;
 *  an absent Art is Atemschutz (types · TruppKind); ids do not decide whether the crew changed —
 *  the form re-links typed names to the roster on its own, and that is not an edit. */
function groupValue(f: TruppFields, g: TruppFieldGroup): string {
  const norm = (v: unknown): unknown => (typeof v === 'string' ? v.trim() || null
    : Array.isArray(v) ? (v.length ? v.map((x) => (typeof x === 'string' ? x.trim() : x)) : null)
    : v ?? null)
  if (g === 'crew') return JSON.stringify([norm(f.name), norm(f.members)])
  if (g === 'kind') return f.kind ?? 'atemschutz'
  return JSON.stringify(norm(f[GROUP_KEYS[g][0]]))
}

/** Which groups differ between two sets of form fields — «what did the operator touch» (form
 *  against its own untouched values) and «what changed elsewhere» (the Trupp now against the Trupp
 *  as the form opened it). */
export function truppFieldGroupsChanged(a: TruppFields, b: TruppFields): TruppFieldGroup[] {
  return TRUPP_FIELD_GROUPS.filter((g) => groupValue(a, g) !== groupValue(b, g))
}

/**
 * An edit as a PATCH (staging walk-through 25.09.2026, two phones on one Trupp): the Trupp as it
 * stands NOW, with only the groups this form touched taken from the form. A form opened before
 * somebody else's save used to write every field back and quietly undo that save.
 */
export function truppEditPatch(current: Trupp, form: TruppFields, touched: readonly TruppFieldGroup[]): TruppFields {
  const out: TruppFields = truppFieldsOf(current)
  for (const g of touched) for (const k of GROUP_KEYS[g]) (out as Record<string, unknown>)[k] = form[k]
  return out
}

/**
 * Does this Eingangsdruck earn the ONE plausibility question (24.09.2026, item 2)? Below the
 * station's minimum (`doctrine.entryPressureMin`), and never for the station's own default — a
 * doctrine that sets its minimum above its own fill pressure would otherwise ask on every
 * Anmeldung, which is how a question stops being read. `min` 0 switches it off; 0 bar is not an
 * entry at all (the form refuses it on its own). No upper bound, on purpose.
 */
export function entryPressureAsks(bar: number, d: { entryPressureMin: number; defaultPressureBar: number }): boolean {
  return d.entryPressureMin > 0 && bar > 0 && bar < d.entryPressureMin && bar !== d.defaultPressureBar
}

/**
 * Registered, then closed WITHOUT ever going under PA — the Sicherungstrupp that was never needed.
 *
 * It shares the `raus` state (2026-08-09): the crew is finished, off the active board, and can be
 * sent in later with a fresh cylinder — which is exactly what `raus` already means, and the break
 * clock beside it is the useful number for a crew that is standing at the vehicle. Only the WORD
 * differs, everywhere it is printed or shown: «draussen» claims the Trupp came out of something,
 * and on a legal record that is a statement about where people were.
 *
 * Derived from the absence of an `entryTime` rather than stored, so no old record has to be
 * migrated and no two fields can disagree about whether somebody went in.
 */
/**
 * Is the `exit` row at `index` a STAND-DOWN — the close of a run that never had an Eintritt
 * (staging walk-through 25.09.2026, N8)? «Nicht eingesetzt» writes an `exit` row like any Austritt
 * (useTruppActions · setTruppStatus), and every place that labels a row by its kind printed
 * «Austritt» for a crew that never went in: the card's «zuletzt», its log, the Rapport's sheet.
 * Read off the log: the last run-opening row before it is an Anmeldung, not an Eintritt.
 */
export function isStandDownExit(readings: readonly TruppReading[], index: number): boolean {
  if (readings[index]?.kind !== 'exit') return false
  for (let i = index - 1; i >= 0; i--) {
    const k = readings[i].kind
    if (k === 'entry') return false
    if (k === 'registered') return true
    if (k === 'exit') return false
  }
  return false
}

export function truppNeverDeployed(t: Trupp): boolean {
  return truppOut(t) && !t.entryTime
}

/**
 * When this Trupp was ANNOUNCED at the Tafel (epoch ms), or null on a record that carries no
 * `registered` row at all.
 *
 * The one honest «seit wann» for a Trupp that never went in (`truppNeverDeployed`): its card used
 * to run the break clock under «Draussen seit», which is a statement about a crew coming back out
 * of something — and a ticking number urging a recovery nobody has to take. What it has instead is
 * the moment somebody put it on the board, and that is a TIME, not a duration: it does not tick.
 *
 * The LAST such row, not the first: «Wieder einrücken» as Sicherungstrupp appends a fresh
 * `registered` (useTruppActions · reactivateTrupp · standby), and the card is about the run the
 * crew is in now — the same boundary `currentRunStart` draws for the pressure numbers.
 */
export function truppRegisteredAt(t: Trupp): number | null {
  const readings = t.readings ?? []
  for (let i = readings.length - 1; i >= 0; i--) {
    if (readings[i].kind === 'registered') return ms(readings[i].t) || null
  }
  return null
}

/**
 * Alarm tier from the contact clock alone: 0 silent · 1 fällig · 2 overdue.
 * Tier 1 is the amber "Kontakt fällig" from the interval mark (FKS-Standard: 5 min); tier 2 is
 * the hard überfällig alarm once the `contactGraceSec` on top has passed too (default: +1 min).
 */
/**
 * Where the CURRENT deployment starts in a Trupp's pressure log.
 *
 * ⚠️ The log spans every deployment a Trupp has had (17.08.): «Wieder einrücken» used to replace
 * `readings` wholesale, so the first Einsatz's entry pressure and every Kontakt/Druck taken during
 * it vanished from the Atemschutz page of the Rapport — a safety document losing exactly the half
 * that was under PA the longest. It appends now, and everything that is about the RUNNING
 * deployment (correcting the Eingangsdruck, the lowest pressure on the card) has to start here
 * rather than at index 0.
 *
 * The marker is the last `entry`/`registered` row: both open a deployment (going straight in vs.
 * being held as Sicherungstrupp). No such row ⇒ 0, which is the whole log.
 */
export function currentRunStart(readings: readonly TruppReading[] | undefined): number {
  if (!readings?.length) return 0
  for (let i = readings.length - 1; i >= 0; i--) {
    if (readings[i].kind === 'entry' || readings[i].kind === 'registered') return i
  }
  return 0
}

/**
 * How long after the Eintritt a Druckmeldung still CORRECTS the Eingangsdruck instead of being
 * measured against it (ms).
 *
 * Field reason (14.09.): the Trupp is registered on the default 300 bar because nobody asked the
 * crew before they went, and within a minute the Überwacher records the real gauge — 280 — through
 * the card's Druck. Read as a measurement, that is a 20-bar drop in one minute, and the Schätzung
 * extrapolates the cylinder empty in a quarter of an hour. Read as what it is — the Eingangsdruck,
 * finally asked for — it replaces the baseline and the trend starts from there. Three minutes is
 * long enough for the first radio check and short enough that no real consumption fits in it.
 */
export const EARLY_PRESSURE_CORRECTION_MS = 3 * 60_000

/**
 * Is a Druckmeldung recorded at `atMs` the Eingangsdruck being corrected (see
 * EARLY_PRESSURE_CORRECTION_MS) rather than a measurement? Only while the Trupp is under PA, is
 * in its window after the current deployment's Eintritt, and has NO confirmed reading in that
 * deployment yet — the first real reading closes the window whatever the clock says, and a
 * re-deployed Trupp is judged against its current run (currentRunStart), not its first.
 * The caller (useTruppActions · recordPressure) routes a true answer through the same correction
 * `editTrupp` writes; a reading at or below the Alarmdruck is never a correction.
 */
export function earlyEntryCorrection(t: Trupp, atMs: number): boolean {
  if (!isAtemschutzTrupp(t) || entryPressureConfirmed(t)) return false
  const entry = ms(t.entryTime)
  if (!entry || t.exitTime || atMs < entry || atMs - entry > EARLY_PRESSURE_CORRECTION_MS) return false
  const readings = t.readings ?? []
  const measuredSince = readings.slice(currentRunStart(readings)).some((r) => r.kind === 'pressure' || r.kind === 'alarm')
  return !measuredSince && t.lastPressureBar == null
}

/**
 * Was the RUNNING deployment's Eingangsdruck set on purpose — typed or dialled in the form, a
 * low value confirmed, a correction in «Bearbeiten», or the first Druckmeldung that already
 * replaced it? (staging walk-through 25.09.2026: a confirmed 250 was silently «corrected» to 280
 * by the first reading.) Only an Eingangsdruck nobody touched — the form's default — may be
 * replaced by the first reading (earlyEntryCorrection).
 *
 * Read off the log, never a Trupp field: the run-start row (`registered` / `entry`) carries
 * `measured: true`, and an Eintritt straight after a measured Anmeldung is the same cylinder —
 * the entry row copies the bar, so the flag is looked for on the registered row just before it.
 */
export function entryPressureConfirmed(t: Pick<Trupp, 'readings'>): boolean {
  const readings = t.readings ?? []
  const from = currentRunStart(readings)
  const start = readings[from]
  if (!start || (start.kind !== 'entry' && start.kind !== 'registered')) return false
  if (start.measured) return true
  if (start.kind !== 'entry') return false
  for (let i = from - 1; i >= 0; i--) {
    const r = readings[i]
    if (r.kind === 'crew') continue
    return r.kind === 'registered' && !!r.measured
  }
  return false
}

/** The log rows that reset the contact clock – what «the last Kontakt» is made of. `paOn` too: the
 *  upgrade to Atemschutz stamps the clock (truppActions/lifecycle · editTrupp · kindPatch). */
const CONTACT_KINDS: ReadonlySet<TruppReading['kind']> = new Set(['entry', 'contact', 'pressure', 'alarm', 'rueckzug', 'resume', 'paOn'])

/**
 * When the LAST Kontakt of a crew inside came from the handed-over Atemschutz board, its time –
 * else null (owner pick UX journeys M·12, 25.11.2026). The card's Kontakt tile says «🔗 22:10 ·
 * über Link» with it, so the tablet does not log a second Kontakt for a call the Eingang already
 * answered; the next Kontakt logged anywhere else is newer and ends it. Read off the log
 * (types · TruppReading.via), the newest clock-resetting row of the running deployment.
 */
export function contactViaLink(t: Trupp): string | null {
  if (!truppInField(t)) return null
  const readings = t.readings ?? []
  for (let i = readings.length - 1; i >= currentRunStart(readings); i--) {
    const r = readings[i]
    if (CONTACT_KINDS.has(r.kind)) return r.via === 'link' ? r.t : null
  }
  return null
}

/* ── Atemschutznotfall (F1, 08.10.2026) ───────────────────────────────────────────────────────
 * One Trupp in distress, said by a person (the held «Notfall»), not derived from a clock. These
 * helpers are the one place «is there a Notfall», «who can go in for them» and «what do we last
 * know about them» are answered — the board's banner, the Meldeleiste row, the Abschluss and the
 * Verlauf row all read them, so no two of them can describe the same emergency differently. */

/** Is this Trupp in an Atemschutznotfall right now? A removed card is not on the board, so it
 *  cannot be in one there (its record still prints the rows). */
export function truppInNotfall(t: Partial<Pick<Trupp, 'notfallAt' | 'removedAt'>>): boolean {
  return !!t.notfallAt && !t.removedAt
}

/** Can «Notfall» be held on this Trupp? An Atemschutz-Trupp that is INSIDE (in the field, by the
 *  same test the contact clock uses) and not already in one — a crew standing at the vehicle, or
 *  a work squad without a cylinder, has nobody inside to send a Sicherungstrupp for. */
export function notfallOffered(t: Trupp): boolean {
  return truppInField(t) && !truppInNotfall(t)
}

/**
 * The Sicherungstrupp(s) READY to go in: under Atemschutz, Auftrag «Sichern», angemeldet (not yet
 * in), on the board. That is the whole model of «ready» the app has (AtemschutzView · the phone
 * board's Sicherungstrupp section, useTruppActions · safetyEntry), so the Notfall offers exactly
 * these and the «kein Sicherungstrupp bereit» hint fires exactly when there are none.
 * Kept in the caller's order (pass the board's hand-set order); never a Trupp in a Notfall.
 */
export function safetyReady(trupps: readonly Trupp[]): Trupp[] {
  return trupps.filter((t) => !t.removedAt && isAtemschutzTrupp(t) && t.auftrag === 'sichern'
    && truppPhase(t) === 'angemeldet' && !t.entryTime && !truppInNotfall(t))
}

/**
 * The Atemschutz-Trupps inside with NOBODY ready to go in after them – what the standing
 * «Kein Sicherungstrupp» row names (FEEDBACK.1, 17.11.2026, components/SafetyMissingMeldung).
 * Empty as soon as one Sicherungstrupp is ready (`safetyReady`) or the last crew is out. A
 * Sicherungstrupp that went in itself is not «uncovered», and while a Notfall runs its own banner
 * is the one row about the Sicherungstrupp (one emergency, one row), so nothing is named then.
 */
export function safetyMissing(trupps: readonly Trupp[]): Trupp[] {
  if (safetyReady(trupps).length > 0 || trupps.some(truppInNotfall)) return []
  return trupps.filter((t) => !t.removedAt && isAtemschutzTrupp(t) && t.auftrag !== 'sichern' && truppInField(t))
}

/** …and the Sicherungstrupp already sent IN (Auftrag «Sichern», in the field) — what the banner
 *  names instead of offering a second one. */
export function safetyInside(trupps: readonly Trupp[]): Trupp[] {
  return trupps.filter((t) => !t.removedAt && isAtemschutzTrupp(t) && t.auftrag === 'sichern' && truppInField(t) && !truppInNotfall(t))
}

/**
 * Who the Notfall banner's «Sicherungstrupp bestimmen» can name (owner, 30.10.2026: «as sicherung
 * we can't select an existing trupp that might go to help (i.e. one that is doing something else
 * in the building)»; picked «Becomes Sicherung»): every Atemschutz-Trupp on the board that is not
 * in a Notfall itself and not already the Sicherungstrupp, in three groups, the order the menu
 * offers them — standing ready first (no air spent), then the crews inside or on Rückzug (closest
 * to the casualty, their clock keeps running), then the ones out (a fresh bottle first: their pick
 * opens the re-entry form). Kept in the caller's order within each group.
 */
export function safetyCandidates(trupps: readonly Trupp[]): { ready: Trupp[]; inside: Trupp[]; out: Trupp[] } {
  const pool = trupps.filter((t) => !t.removedAt && isAtemschutzTrupp(t) && !truppInNotfall(t))
  return {
    ready: pool.filter((t) => truppPhase(t) === 'angemeldet' && t.auftrag !== 'sichern'),
    inside: pool.filter((t) => truppInField(t) && t.auftrag !== 'sichern'),
    out: pool.filter(truppOut),
  }
}

/** What the record last KNOWS about a Trupp in a Notfall — the facts the banner, the Meldeleiste
 *  row and the Verlauf row name. Pure; the PLACE is the caller's (it knows the plans and the map). */
export interface NotfallFacts {
  /** seconds since the Notfall was triggered */
  sinceSec: number
  /** the last pressure the record holds, and when it was reported (null = the Eingangsdruck,
   *  never reported since). Never a Schätzung: these are the facts somebody REPORTED. */
  bar: number
  barAt: string | null
  barAgeSec: number | null
  /** the last Funkkontakt (ISO) — the Eintritt until the crew was first reached */
  contactAt: string | null
  funkkanal: number | null
}

export function notfallFacts(t: Trupp, now: number): NotfallFacts {
  const at = ms(t.notfallAt) || now
  const barAt = t.lastPressureTime || null
  const barMs = ms(barAt ?? undefined)
  return {
    sinceSec: Math.max(0, Math.round((now - at) / SEC)),
    bar: t.lastPressureBar ?? t.entryPressureBar,
    barAt,
    barAgeSec: barMs ? Math.max(0, Math.round((now - barMs) / SEC)) : null,
    contactAt: contactStamp(t, now) || null,
    funkkanal: t.funkkanal ?? null,
  }
}

export function contactSeverity(sinceContactSec: number | null, contactIntervalMin: number, contactGraceSec: number): 0 | 1 | 2 {
  if (sinceContactSec == null) return 0
  const interval = contactIntervalMin * 60
  if (sinceContactSec >= interval + contactGraceSec) return 2
  if (sinceContactSec >= interval) return 1
  return 0
}

/**
 * Has the Trupp reached its Alarmdruck – the one pressure at which it turns back?
 *
 * ONE threshold on purpose. A second, lower «Mindestdruck» tier was tried and dropped
 * (2026-07-27, Atemschutz-Verantwortlicher): by the time a Trupp is below its turn-back
 * pressure it is already on the way out, so a second colour further down says nothing new
 * and only teaches the Überwacher that the first one was survivable.
 *
 * Applied to the logged Druck and to the expected-pressure Schätzung alike, but only the LOGGED
 * one raises the alarm — `truppAlarm` folds it in as tier 2, the Schätzung stays a Planungshilfe
 * that tints its own row and nothing else (air is the wearer's own responsibility, so a
 * projection must never be the thing that screams — see the module header).
 *
 * A configured 0 switches the threshold off without the caller needing a special case.
 */
export function pressureAlarm(bar: number | null, alarmBar: number): boolean {
  if (bar == null || !Number.isFinite(bar)) return false
  return alarmBar > 0 && bar <= alarmBar
}

/**
 * The threshold THIS Trupp is measured against.
 *
 * ⚠️ A second tier, and deliberately so — it reopens one half of the 27.07. decision above. That
 * decision was about a second line on the way IN («Mindestdruck» under the Alarmdruck), and it
 * stands: a crew still working has one turn-back pressure. This is the other side of it. Once a
 * Trupp is in **Rückzug** the order has been given and they are on their way out; holding them to
 * the same line means the card screams for the whole walk back, which is exactly how a warning
 * stops meaning anything. Below the Rückzug line it speaks up again — that is a crew that is late
 * getting out.
 *
 * Configurable per station (`atemschutzDoctrine().alarmBarRueckzug`); set it equal to `alarmBar`
 * and the app behaves exactly as it did before.
 */
export function alarmBarFor(
  t: Pick<Trupp, 'status' | 'exitTime'>,
  doctrine: { alarmBar: number; alarmBarRueckzug?: number },
): number {
  return truppPhase(t) === 'rueckzug' ? doctrine.alarmBarRueckzug ?? doctrine.alarmBar : doctrine.alarmBar
}

/** WHY a Trupp is in alarm. `notfall` (F1, 08.10.2026) is the Atemschutznotfall somebody HELD
 *  on the card — a person said a crew is in distress, which outranks both clocks. */
export type AlarmReason = 'contact' | 'pressure' | 'notfall'

/** One Trupp's alarm state — the tier plus WHY, because the emergencies read differently. */
export interface TruppAlarm {
  /** 0 silent · 1 «Kontakt fällig» · 2 alarm (überfällig, at the Alarmdruck, or Notfall) */
  sev: 0 | 1 | 2
  /** what the tier is ABOUT — null while silent. The card shows a clock for `contact` and the
   *  bar it dropped to for `pressure`; the word must never say «überfällig» for a pressure
   *  alarm, because the Verlauf and the Rapport record two different events. */
  reason: AlarmReason | null
  /** the Alarmdruck line THIS Trupp is held to (see alarmBarFor); null when none is configured */
  line: number | null
}

/**
 * THE tier — the single computation behind the tone, the NavRail dot, the TopBar chip, the
 * Atemschutz card, its compact row, the header badge and the «Dringlichkeit» sort.
 *
 * ⚠️ It exists because they disagreed. From 10.08. the app alarmed on the Alarmdruck while the
 * board itself still read the contact clock alone, so a Trupp at 40 bar with a fresh Funkkontakt
 * had the whole app screaming beside a green, unbadged, unsorted card — the one failure this
 * surface exists to prevent. Everything that draws a tier calls this now.
 *
 * Low pressure is tier 2 outright: there is no «fällig» half-step for it, because the Alarmdruck
 * IS the deadline rather than a lead-up to one. It also OUTRANKS the contact clock as the reason,
 * so a Trupp that is both overdue and out of air is shown as the emergency you cannot fix with a
 * radio check. Silent (`sev 0`) whenever the Trupp is not in the field — `sinceContactSec` is
 * null there, so no clock and no cylinder are being watched.
 */
export function truppAlarm(
  t: Pick<Trupp, 'status' | 'exitTime'> & Partial<Pick<Trupp, 'notfallAt' | 'removedAt'>>,
  live: Pick<TruppLive, 'sinceContactSec' | 'currentBar'>,
  contactIntervalMin: number, contactGraceSec: number,
  doctrine: { alarmBar?: number; alarmBarRueckzug?: number },
): TruppAlarm {
  const line = doctrine.alarmBar == null ? null
    : alarmBarFor(t, { alarmBar: doctrine.alarmBar, alarmBarRueckzug: doctrine.alarmBarRueckzug })
  // ⚠️ The Notfall FIRST, and whatever the clock says (F1): a person held «Notfall» on this crew,
  // and nothing a gauge or a radio check reports can outrank that — nor can a status the crew
  // reached on another device (see types · Trupp.notfallAt). It ends only by «Notfall beendet».
  if (truppInNotfall(t)) return { sev: 2, reason: 'notfall', line }
  if (live.sinceContactSec == null) return { sev: 0, reason: null, line: null }
  if (line != null && pressureAlarm(live.currentBar, line)) return { sev: 2, reason: 'pressure', line }
  const sev = contactSeverity(live.sinceContactSec, contactIntervalMin, contactGraceSec)
  return { sev, reason: sev > 0 ? 'contact' : null, line }
}

/** The most-urgent Trupp for the cross-surface badge/chip, plus the loudest tier overall. */
export interface AtemschutzAlarmState {
  /** loudest tier across all in-field Trupps (truppAlarm): 0 silent · 1 fällig · 2 alarm —
   *  which since 10.08. is überfällig OR at the Alarmdruck, not the contact clock alone */
  peak: 0 | 1 | 2
  /** the Trupp driving the alarm (highest tier, then longest since contact) — null when silent.
   *  `contactAt` (ms epoch of the last contact) lets the chip tick its own clock, so this state
   *  object can stay REFERENCE-STABLE between transitions (the 1 Hz tick must not re-render App). */
  urgent: {
    id: string; name: string; sinceContactSec: number; contactAt: number; severity: 1 | 2
    /** WHY this Trupp is the loudest — they are different emergencies and the chip has to
     *  say which one. `contact` ticks a clock; `pressure` shows the bar it dropped to; `notfall`
     *  ticks the Notfall clock (`contactAt` is then the trigger's ms). */
    reason: AlarmReason
    /** the cylinder pressure, on a `pressure` alarm */
    bar?: number
  } | null
  /** per-Trupp tier for the surfaces that draw a Trupp somewhere else — today the hose line its
   *  Trupp works on (lib/truppLines). Only Trupps ABOVE 0 appear, so the object stays small and
   *  changes rarely: the alarm host compares it by content and pushes to App only when a tier
   *  actually flips, which is what keeps the 1 Hz tick out of the map (see AtemschutzAlarmHost). */
  severities: Record<string, 1 | 2>
}

/**
 * Fold every Trupp's contact clock into the single state that drives the app-wide alarm surfaces
 * (NavRail dot + TopBar chip): the peak tier and the most-urgent Trupp. Pure — one place computes
 * "is any Trupp due, and which is worst" so the badge, the chip and the tone never disagree.
 */
export function peakAtemschutzAlarm(
  trupps: Trupp[], now: number, contactIntervalMin: number, contactGraceSec: number,
  /** the Alarmdruck (bar). A Trupp at or below it is the same order of emergency as one out of
   *  contact — it has to turn round NOW — and until 10.08. it was visible on its card and
   *  nowhere else: the operator had to be looking at the Atemschutz board to learn about it. */
  alarmBar?: number,
  /** the lower line a Trupp in Rückzug is held to — see alarmBarFor. Omitted ⇒ same as alarmBar. */
  alarmBarRueckzug?: number,
): AtemschutzAlarmState {
  let peak: 0 | 1 | 2 = 0
  let urgent: AtemschutzAlarmState['urgent'] = null
  const severities: Record<string, 1 | 2> = {}
  let bestRank = -1
  for (const t of trupps) {
    // ⚠️ A Notfall outranks everything, in the field or not (F1): its own rank band above every
    // clock, the longest-running Notfall first, and the chip ticks from the trigger
    if (truppInNotfall(t)) {
      peak = 2
      severities[t.id] = 2
      const at = Date.parse(t.notfallAt!) || now
      const since = Math.max(0, Math.round((now - at) / 1000))
      const rank = 3_000_000_000 + since
      if (rank > bestRank) {
        bestRank = rank
        urgent = { id: t.id, name: t.name, sinceContactSec: since, contactAt: at, severity: 2, reason: 'notfall' }
      }
      continue
    }
    const { sinceContactSec, currentBar } = deriveTruppLive(t, now, contactIntervalMin, contactGraceSec)
    if (sinceContactSec == null) continue // not in the field → no contact clock, no PA
    // the shared tier — the same one the board's cards, rows, badge and sort read (truppAlarm)
    const { sev, reason, line } = truppAlarm(t, { sinceContactSec, currentBar }, contactIntervalMin, contactGraceSec, { alarmBar, alarmBarRueckzug })
    if (sev > peak) peak = sev
    if (sev === 0) continue // narrows sev to 1 | 2 for the urgent record below
    severities[t.id] = sev
    // Rank by tier, then reason, then how far past the line. The TopBar has ONE slot: a confirmed
    // Alarmdruck must occupy it ahead of a missed contact, otherwise the app can be sounding for
    // low air while its only app-wide words still talk about radio. Among pressure alarms, the
    // one with the least air left wins; among contact alarms, the longest-overdue one wins.
    const lowPressure = reason === 'pressure'
    const overBy = lowPressure ? (line! - currentBar) * 60 : sinceContactSec
    const rank = sev * 1_000_000_000 + (lowPressure ? 100_000_000 : 0) + overBy
    if (rank > bestRank) {
      bestRank = rank
      urgent = {
        id: t.id, name: t.name, sinceContactSec, contactAt: now - sinceContactSec * 1000, severity: sev,
        reason: lowPressure ? 'pressure' : 'contact',
        bar: lowPressure ? currentBar : undefined,
      }
    }
  }
  return { peak, urgent, severities }
}

/** «Trupp a is on the strip for reason r» — the unit the Meldeleiste's
 *  `onShown` reports (AtemschutzAlarmMeldungen) and the TopBar chip reads. */
export const alarmRowKey = (id: string, reason: AlarmReason) => `${id}:${reason}`

/**
 * Is the TopBar's Atemschutz chip saying what another door on screen already says (T1)? Only a
 * RED chip can be: on the Trupps board the head's «⚠ n» badge points at the same card (the board
 * holds its rows back), and elsewhere a Meldeleiste row that names the chip's Trupp for the
 * chip's reason. The amber «Kontakt fällig» has neither, so it always stands.
 */
export function azChipRedundant(
  alarm: { peak: 0 | 1 | 2; urgent: { id: string; reason: AlarmReason } | null },
  onBoard: boolean,
  shownKeys: readonly string[],
): boolean {
  if (alarm.peak < 2 || !alarm.urgent) return false
  return onBoard || shownKeys.includes(alarmRowKey(alarm.urgent.id, alarm.urgent.reason))
}

export interface PressureEstimate {
  bar: number
  /** measured pressure loss, or the configured assumed-rate fallback before enough history exists */
  source: 'history' | 'assumption'
  rateBarPerMin: number
  /** latest real pressure value anchoring the projection */
  basedAt: string
  /** entry baseline + every confirmed pressure reading since (the rate itself is measured from
   *  the FIRST of them to the latest — see estimatePressure) */
  sampleCount: number
}

/**
 * Planungshilfe only — expected pressure projected from the Trupp's confirmed pressure history.
 * Entry + actual `pressure` readings form timestamped samples; ordinary contact rows are ignored
 * because they merely repeat the last pressure and are not new measurements. The rate is the
 * EINGANGSDRUCK against the latest reading over the whole time under PA — see the note at the
 * calculation for why a rise no longer restarts it.
 *
 * Until a segment contains a measured pressure drop, the configured L/min assumption remains as
 * an explicitly labelled fallback. Deliberately OUT of `deriveTruppLive` and the alarm path: this
 * estimate never replaces a logged reading or drives an alarm.
 */
export function estimatePressure(
  t: Trupp, now: number, cylinderLiters: number, consumptionLPerMin: number,
): PressureEstimate | null {
  const entry = ms(t.entryTime)
  if (!entry || !Number.isFinite(now) || !Number.isFinite(t.entryPressureBar) || t.entryPressureBar < 0) return null

  type Sample = { at: number; bar: number }
  const validSample = (at: number, bar: number): boolean =>
    at >= entry && at <= now && Number.isFinite(bar) && bar >= 0
  const samples: Sample[] = [{ at: entry, bar: t.entryPressureBar }]

  for (const reading of t.readings ?? []) {
    // ⚠️ `alarm` IS a Druckmeldung — it is the reading that happened to cross the Alarmdruck, and
    // it is filed under its own kind only so the printed Journal can name that moment. Excluding
    // it would drop a real measurement out of the projection.
    if (reading.kind !== 'pressure' && reading.kind !== 'alarm') continue
    const at = ms(reading.t)
    if (validSample(at, reading.bar)) samples.push({ at, bar: reading.bar })
  }
  const lastAt = ms(t.lastPressureTime)
  if (t.lastPressureBar != null && validSample(lastAt, t.lastPressureBar)) {
    samples.push({ at: lastAt, bar: t.lastPressureBar })
  }

  samples.sort((a, b) => a.at - b.at)
  const unique = samples.filter((sample, i) =>
    i === 0 || sample.at !== samples[i - 1].at || sample.bar !== samples[i - 1].bar)

  // ⚠️ EINGANGSDRUCK vs. the latest reading, over the whole time under PA (revised 11.08.).
  //
  // It used to restart on any rise — a higher value was read as a new pressure basis, so
  // everything before it was thrown away. That is not what a rise means here: a Trupp does not
  // change cylinders inside a burning building, so a value going up is a correction of what was
  // typed, and the Eingangsdruck itself is now the field that gets corrected (useTruppActions ·
  // editTrupp — and, for a Druck recorded in the first minutes after the Eintritt before any
  // other reading, recordPressure itself: see EARLY_PRESSURE_CORRECTION_MS). Meanwhile the reset had a real cost: one fat-fingered high reading left the
  // Schätzung computing consumption from two minutes of history for the rest of the Einsatz,
  // which is the least reliable window there is.
  //
  // Two points, the whole span, at any time. Nothing in between changes the answer, and a
  // «current» that is somehow ABOVE the Eingangsdruck yields no positive rate and falls back to
  // the configured assumption — which is the honest answer to a record that contradicts itself.
  const first = unique[0]
  const latest = unique[unique.length - 1]
  // ⚠️ Time the Einsatz spent CLOSED is not time under PA (staging r4): a crew still recorded as
  // inside across a close and a reopen breathed nothing on the record meanwhile — counted, the
  // projection ran through the whole closed hour and raised «Alarmdruck … laut Schätzung» at the
  // reopen. The pause is the interval the reopen restart stamped (lib/reopenClocks).
  const pausedFrom = ms(t.pausedFrom)
  const pausedTo = ms(t.contactRestartedAt)
  const paused = pausedFrom > 0 && pausedTo > pausedFrom
  const activeMs = (from: number, to: number) =>
    Math.max(0, to - from - (paused ? Math.max(0, Math.min(to, pausedTo) - Math.max(from, pausedFrom)) : 0))
  const elapsedMin = activeMs(first.at, latest.at) / 60000
  const measuredRate = elapsedMin > 0 ? (first.bar - latest.bar) / elapsedMin : 0
  const hasMeasuredConsumption = unique.length >= 2 && measuredRate > 0
  const fallbackRate = cylinderLiters > 0 && consumptionLPerMin > 0
    ? consumptionLPerMin / cylinderLiters
    : 0
  const rateBarPerMin = hasMeasuredConsumption ? measuredRate : fallbackRate
  if (!(rateBarPerMin > 0)) return null

  const projectedMin = Math.max(0, activeMs(latest.at, now) / 60000)
  return {
    bar: Math.max(0, Math.min(latest.bar, Math.round(latest.bar - rateBarPerMin * projectedMin))),
    source: hasMeasuredConsumption ? 'history' : 'assumption',
    rateBarPerMin,
    basedAt: new Date(latest.at).toISOString(),
    sampleCount: unique.length,
  }
}

/** mm:ss for a non-negative second count; an em-dash for null/unknown. */
export function fmtClock(sec: number | null): string {
  if (sec == null) return '–:––'
  const s = Math.max(0, sec)
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${pad2(r)}`
}

/** A LONG duration read as one («Einsatzzeit», «Draussen seit») — NOT the safety clock.
 *  fmtClock counts raw minutes on purpose: a contact gap must read 90:12, never 1:30:12. But
 *  the plinth's Einsatzzeit on a record that ran across shifts printed «7936:27» (field shot
 *  08.09.), a number nobody can read as time — so past the hour it rolls to h:mm:ss, and past
 *  a day it stops pretending to tick and says «5 d 12 h». */
export function fmtElapsedFull(sec: number | null): string {
  if (sec == null) return '–:––'
  const s = Math.max(0, sec)
  if (s < 3600) return fmtClock(s)
  if (s < 86_400) return `${Math.floor(s / 3600)}:${pad2(Math.floor(s / 60) % 60)}:${pad2(s % 60)}`
  return `${Math.floor(s / 86_400)} d ${Math.floor(s / 3600) % 24} h`
}

/** A DURATION that says it is one (staging r4): «Einsatzzeit 23:39» on the Link, read at 23:58, was
 *  taken for a clock time. Under an hour the value carries «min», under a day «h»; beyond that
 *  fmtElapsedFull already names its units. The safety clock stays the bare fmtClock. */
export function fmtElapsedWithUnit(sec: number | null): string {
  const v = fmtElapsedFull(sec)
  if (sec == null) return v
  const s = Math.max(0, sec)
  return s < 3600 ? `${v} min` : s < 86_400 ? `${v} h` : v
}
