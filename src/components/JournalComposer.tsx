import { ShellLoader } from './ShellLoader'
import { Button } from './Button'
import { Chip } from './Chip'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { pointAtField } from '../lib/pointAtField'
import { scrollBehavior } from '../lib/reducedMotion'
import { useIsPhone } from '../lib/useIsPhone'
import { Icon } from '../lib/icons'
import { Menu, Overlay } from '../lib/overlays'
import { appConfig } from '../config/appConfig'
import { getDeploymentConfig } from '../lib/deploymentConfig'
import { fillTemplate, fmtFileSize, formatTime, hhmm, pad2, stripUnprintable, formatLocale } from '../lib/format'
import { confirmDialog, toast } from '../lib/ui'
import type { MicClip, MicTake } from '../lib/micTake'
import { useMicTake } from '../lib/useMicTake'
import { ApiError } from '../lib/api'
import { forgetLocalThumb, mintLocalThumb, thumbUrl } from '../lib/mediaUrl'
import { forgetPhotoGeo, photoGeoSettled, rememberPhotoGeo } from '../lib/photoGeo'
import {
  MAX_AUDIO_UPLOAD_MB,
  MAX_FILE_UPLOAD_MB,
  MEDIA_IMPORT_ACCEPT,
  classifyPick,
  formatAudioDuration,
  probeAudioDuration,
  resolveRecordingStart,
  validateAudioImport,
  validateFileImport,
} from '../lib/audioImport'
import type { JournalEntryType, TimelineEvent } from '../types'
import { linkParts, type JournalLink } from '../lib/journalLinks'
import { acceptJournalSuggestion, journalSuggestions, type JournalSuggestion, type TextSelection } from '../lib/journalSuggestions'
import { suggestPendenzen, type OpenReminder } from '../lib/reminders'
import { startChips } from '../lib/startChips'
import { clearDraft, keepDraft, readDraft, useKeptState } from '../lib/draftKeep'
import { TimeField } from './TimeField'
import { WheelPopover, type WheelValue } from './WheelPicker'
import { dayRange } from '../lib/zeitplanFormat'
import { keyboardMargin, useKeyboardInset } from '../lib/useKeyboardInset'
import { useStableHandlers } from '../lib/useStableHandlers'

// `C` (appConfig.copy.journal) is read at the top of each component below rather than captured
// here at module-load, so the locale resolved at boot (config/copy) applies.
/** How many days the «Uhrzeit …» day wheel offers, today included. A Wiedervorlage lands today or
 *  tomorrow in nearly every case; a week covers the «nach dem Wochenende» one without turning the
 *  column into a calendar. Never earlier than today — a past day can only hold a past instant. */
const REMIND_DAYS = 7
/** ⚠️ U+2192 / U+2190, never «->» and «<-». The same character has to survive into the Verlauf,
 *  the Rapport and the PDF, and an ASCII pair renders as two characters that a search will never
 *  find as one. Both directions, because a Funkprotokoll has both: «EL → Sanität» is an order
 *  going out, «EL ← Sanität» is a message coming in, and rewriting the second as the first means
 *  reversing the sentence you just heard. */
const ARROW = '→'
/** the tap area every control keeps (docs/ui-conventions.md · touch targets) */
const HIT_PX = 44

export interface JournalDraft {
  text: string
  audioUrl?: string
  secs?: number
  /** structured audio metadata; for an imported memo audioUrl is already the SERVER url
   *  (upload happened during save) and startedAt is the operator-confirmed recording start */
  audioMeta?: TimelineEvent['audioMeta']
  /** several: one damage is rarely one picture (see the composer's photos state) */
  photoUrls?: string[]
  /** Beilagen that are neither picture nor recording (PDF, Dokument …). ALREADY server urls —
   *  like the imported memo, a generic file is uploaded during save and never queued offline. */
  files?: { url: string; name: string }[]
  /** ISO time this entry becomes due — a reminder row of the «Pendenz» menu. ANY entry can carry one: an
   *  Erinnerung is not a second kind of row, it is an open item that additionally says when it
   *  should come back (see lib/reminders · the dueAt distinction). */
  dueAt?: string
  /** Info · Auftrag · Sofortmassnahme; absent = an ordinary entry */
  entryType?: JournalEntryType
  /** the «Pendenz» button: this entry stays open until it is ticked off. `urgent` sorts it to the top.
   *  Absent = an ordinary entry that nothing tracks. */
  pendenz?: { urgent: boolean }
  /** this entry is a Meldung ON an existing Pendenz (the composer was opened from its row) */
  noteFor?: { id: string }
  /** «Wer», read off the sentence (first vocabulary name) — never typed into a field */
  assignee?: string
}

// Wiedervorlage due selection: a relative "+N min" chip, or an exact date + wall-clock time.
// ⚠️ The exact one carries its DAY. It used to be «HH:MM, and if that is already past, tomorrow»
// — a rule that is right nine times out of ten and silent the tenth, on the one surface where a
// Wiedervorlage set for the wrong day is a check nobody makes. An Einsatz also runs over midnight
// and over a second day often enough that «morgen» is a real answer, not an edge case.
type DueSel = { kind: 'in'; mins: number } | { kind: 'at'; day: string; hhmm: string } | null

/** Everything the sheet holds that is NOT the sentence, kept across an unmount beside it — see
 *  the `restKey` note in the composer for why each of these is safe to hand back as it stands,
 *  and why the imported memo is the one thing that is not in here. */
type KeptRest = {
  dueSel: DueSel
  openState: 0 | 1 | 2
  entryType: JournalEntryType | null
  clip: { url: string; secs: number; startedAt: string } | null
  photos: string[]
}
/** A recording that still runs (memory only, under `take:<draftKey>`). A sheet that closes over it
 *  gets the clip a moment later, in the kept draft, and may be open again by then: `show` puts it on
 *  that sheet too, and a save of it waits for `ended`. `clearAllDrafts` drops the record, so the
 *  clip never reaches another Einsatz. */
type RunningTake = { show?: (c: MicClip) => void } & Pick<MicTake, 'ended'>
/** The pictures of this session that came from the camera button: nobody else has them, so their ✕
 *  asks first. A picked picture is still where it was picked from. */
const takenPhotos = new Set<string>()
const EMPTY_REST: KeptRest = { dueSel: null, openState: 0, entryType: null, clip: null, photos: [] }
/** the default of every list prop: ONE array, so a render without the prop hands the memo'd menus
 *  and the useMemo deps the same one, not a new `[]` each time */
const NONE: never[] = []

/** local YYYY-MM-DD — never `toISOString().slice(0,10)`, which is UTC and jumps a day every
 *  evening west of Greenwich (and every morning east of it). */
function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function resolveDueAt(sel: DueSel): string | null {
  if (!sel) return null
  if (sel.kind === 'in') return new Date(Date.now() + sel.mins * 60_000).toISOString()
  const [y, mo, da] = sel.day.split('-').map(Number)
  const [h, m] = sel.hhmm.split(':').map(Number)
  if ([y, mo, da, h, m].some(Number.isNaN)) return null
  return new Date(y, mo - 1, da, h, m, 0, 0).toISOString()
}

// default exact due when «Uhrzeit …» is first chosen: ~5 min out — which rolls the DAY too, so
// the picker opens on tomorrow when it is a few minutes before midnight.
function defaultExact(): { day: string; hhmm: string } {
  const d = new Date(Date.now() + 5 * 60_000)
  return { day: dayKey(d), hhmm: hhmm(d) }
}

/** the days the «Uhrzeit …» wheel offers: today and the REMIND_DAYS − 1 after it, plus the day
 *  already chosen (a kept draft can hold one outside that span — the wheel must open on it rather
 *  than show one day while OK commits another). WheelPopover de-duplicates and sorts. */
function remindDays(chosen: string): Date[] {
  const now = new Date()
  const [y, m, d] = chosen.split('-').map(Number)
  return [...dayRange(now, new Date(now.getFullYear(), now.getMonth(), now.getDate() + REMIND_DAYS - 1)), new Date(y, m - 1, d)]
}

/** «Heute · Di 18.08.» — the day the picker is set to, named the way a person would say it. */
function dayLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  const today = new Date()
  const C = appConfig.copy.journal
  const diff = Math.round((date.getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000)
  const rel = diff === 0 ? C.dayToday : diff === 1 ? C.dayTomorrow : null
  const stamp = date.toLocaleDateString(formatLocale(), { weekday: 'short', day: '2-digit', month: '2-digit' })
  return rel ? `${rel} · ${stamp}` : stamp
}

// Quick-add for the unified journal: a free-text note and/or a voice memo. Reachable from both
// surfaces (mounted at app level), it records its own clip so the audio is attached to the entry
// rather than auto-logged.
// ⚠️ It no longer knows WHICH surface it was opened over, and does not need to: the «anheften»
// toggle is gone (14.08.). Its whole payoff was that the row could later fly the map to a
// coordinate, which is the weak version of what the Wiedergabe does — scrub to the moment and
// the entire picture is the one from back then. The row still records its surface; that is
// addJournal's business, not this sheet's.
export function JournalComposer({ onSubmit, onClose, incidentStartAt, uploadAudio, uploadFile, vocab = NONE, timeline = NONE, noteOn, onClearNote, openPendenzen = NONE, onLinkPendenz, quietTerms }: {
  onSubmit: (d: JournalDraft) => void
  onClose: () => void
  /** opened from a Pendenz row: everything written here becomes a Meldung ON that item rather
   *  than a free-standing entry. Deliberately the ORDINARY composer — a Meldung then gets
   *  Textbausteine, marked names, Sprachnotiz and Foto without a line of extra code. */
  noteOn?: { id: string; text: string }
  /** unlink — the entry goes back to being an ordinary one */
  onClearNote?: () => void
  /** every still-open Pendenz, so an entry being written can be attached to one without leaving
   *  this sheet. Absent/empty ⇒ nothing is offered and the row behaves exactly as before. */
  /** `createdAt` breaks a tie between two items the sentence names equally well (lib/reminders ·
   *  suggestPendenzen) — without it the composer threw mid-sentence (05.10.2026) */
  openPendenzen?: Pick<OpenReminder, 'id' | 'text' | 'urgent' | 'createdAt'>[]
  /** attach the entry being written to one of them (the workspace owns `noteOn`) */
  onLinkPendenz?: (p: { id: string; text: string }) => void
  /** the Trupps in Notfall, as a sentence names them (lib/notfall · notfallTerms): a sentence
   *  naming one is offered no open Pendenz (lib/reminders · suggestPendenzen) */
  quietTerms?: readonly string[]
  /** this incident's own rows, for the chips offered while the field is still empty (see
   *  lib/startChips). Absent ⇒ the station's list is offered as it stands. */
  timeline?: TimelineEvent[]
  /** everything this Einsatz has words for — Mannschaft, Mittel, Partnerorganisationen,
   *  Fahrzeuge, Alarmgruppen (see lib/journalLinks · journalVocabulary). Typing three letters
   *  of any of them completes it; whatever ends up in the text is marked. */
  vocab?: JournalLink[]
  /** alarm/start time of the incident — prefill for the imported memo's «Aufnahme begann» */
  incidentStartAt?: string
  /** uploads an imported memo during save (large files never enter the offline queue) */
  uploadAudio?: (blob: Blob, filename: string) => Promise<{ url: string }>
  /** uploads a generic Beilage (PDF, Dokument …) during save — same rule as the memo above */
  uploadFile?: (blob: Blob, filename: string) => Promise<{ url: string }>
}) {
  const C = appConfig.copy.journal // read per-render so the resolved locale applies
  // station Textbausteine over the national defaults (deployment config wins when set)
  const quickPhrases = getDeploymentConfig().journal?.quickPhrases?.length
    ? getDeploymentConfig().journal!.quickPhrases!
    : appConfig.journal.quickPhrases
  // ⚠️ The draft outlives the sheet. This overlay closes on a backdrop press, and a sheet this
  // size on a tablet is mostly backdrop — one stray touch beside it threw away a half-written
  // entry with nothing said. The draft is per-session and per-incident (draftKeep clears on
  // incident change) and is cleared when the row is FILED, and at no other moment.
  // ⚠️ The ✕ used to clear it as well, so «✕» meant «discard this»: the one ✕ in this app that
  // destroyed what had just been typed, with no confirm, no undo, and wearing the same glyph as
  // every other ✕ on every other surface. Against «nothing that can't be undone», and not
  // tellable apart from a plain close at 3am — so it closes now, like all of them. Nothing is
  // lost by that: every attachment already carries its own ✕ (discardClip / discardImport /
  // discardPhoto), and the sentence is right there with the caret at its end when the sheet
  // reopens, so «I don't want this after all» is select-all and delete.
  // A Meldung keeps its OWN draft per item, or two items would hand each other's half-typed
  // text back.
  // ⚠️ Captured ONCE, from how the sheet opened. It cannot follow `noteOn`, because attaching a
  // Pendenz from inside the composer changes that — and the key changing mid-composition would
  // swap the kept draft under the operator and blank the sentence they were half-way through.
  const [draftKey] = useState(() => (noteOn ? `journal-note:${noteOn.id}` : 'journal-entry'))
  const [text, setText] = useKeptState(draftKey, '')
  // ⚠️ …and the REST of the sheet, under its own key. Only `text` was kept until 23.08., so
  // setting «Dringende Pendenz», picking «in 15 min» and attaching two photos and then brushing
  // the backdrop handed the sentence back and dropped all of it — silently, and the sheet came
  // back looking like an ordinary entry. Everything in here is either plain data or a `blob:`
  // URL this app already lets outlive the composer (they are the very URLs `submit` hands to the
  // journal row), so nothing has to be re-derived.
  // ⚠️ The IMPORTED memo is deliberately NOT in here. Its preview URL is revoked on unmount and
  // its File is up to 100 MB, which a module-level store would pin for the whole session. So it
  // is dropped — and said out loud on the way out (see the unmount effect below), because a
  // silent drop is precisely the failure this guard exists to end.
  const restKey = `${draftKey}:rest`
  const [rest0] = useState(() => readDraft<KeptRest>(restKey, EMPTY_REST))
  const phone = useIsPhone()
  const textRef = useRef<HTMLTextAreaElement>(null)
  const marksRef = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState<TextSelection>(() => ({ start: text.length, end: text.length }))
  const parts = useMemo(() => linkParts(text, vocab), [text, vocab])
  // Starters remain available until typing begins; observed continuations take priority after a tap.
  const [typed, setTyped] = useState(() => text.trim().length > 0)
  const starters = useMemo(() => {
    if (typed) return []
    // The default opener is the EL role, independent of vocabulary loading or ordering.
    const el = appConfig.copy.anwesenheit.roleEinsatzleiterShort
    return startChips(timeline, quickPhrases, `${el} ${ARROW}`)
  }, [typed, timeline, quickPhrases])
  const suggestions = useMemo(() => journalSuggestions(text, selection, {
    vocab, phrases: quickPhrases, timeline, starters,
  }), [text, selection, vocab, quickPhrases, timeline, starters])
  const readSelection = (el: HTMLTextAreaElement) => {
    setSelection((prev) => prev.start === el.selectionStart && prev.end === el.selectionEnd
      ? prev : { start: el.selectionStart, end: el.selectionEnd })
  }
  const accept = (suggestion: JournalSuggestion) => {
    const edit = acceptJournalSuggestion(text, suggestion)
    setText(edit.text)
    setSelection({ start: edit.caret, end: edit.caret })
    requestAnimationFrame(() => {
      const el = textRef.current
      if (!el || el.value !== edit.text) return
      el.focus()
      el.setSelectionRange(edit.caret, edit.caret)
    })
  }
  // ── the reminder: any entry may say when it has to come back (the «Pendenz» menu) ─────────
  // ⚠️ There is no «Eintrag · Erinnerung» switch any more. Asking for the KIND of row first cost
  // the Erinnerung everything the ordinary sheet has — Art, Foto, Sprachnotiz, the ring — and made
  // «Auftrag erteilt» and «um 22:10 nachfassen» two rows about one thing. The clock is now a
  // property of the entry, exactly as the open ring already is.
  // ⚠️ Resolved PER RENDER, not when the chip is picked: «+10 min» means ten minutes from the moment
  // it is saved, and the sheet can stand open for a while (unchanged behaviour).
  const [dueSel, setDueSel] = useState<DueSel>(rest0.dueSel)
  const dueAt = resolveDueAt(dueSel) ?? undefined
  // the exact due picker (day + time), opened from the «Pendenz» menu's «Uhrzeit …» row — what it
  // opens on; null = closed. Anchored to the «Pendenz» button, which `dueWrapRef` holds.
  const [exact, setExact] = useState<{ day: string; hhmm: string; anchor: DOMRect } | null>(null)
  const dueWrapRef = useRef<HTMLSpanElement>(null)
  const dueBtnRef = useRef<HTMLButtonElement>(null)
  /** the imported memo's «Startzeit» row – what a blocked «Erfassen» points at */
  const importStartRef = useRef<HTMLDivElement>(null)
  // ── whether it stays open: aus → offen → dringend (the «Pendenz» button, B2·40) ──────────
  // ⚠️ THREE states on ONE control, not a second chip appearing beside it. A chip that shows up
  // on tap pushes the row onto a second line — the sheet grows under the thumb on the one surface
  // already fighting the keyboard for every row it has. The switch reserves the width of its
  // longest state instead, so tapping changes colour and word and moves nothing.
  // ⚠️ And it is a NEW control, which is why a second tap may mean something here: on the Art
  // chips the second tap has always meant «off» (`cur === t ? null : t`), and redefining a
  // learned gesture is exactly what shipped as a bug once already.
  // ⚠️ NOT shown while writing a Meldung. It was, as a two-state «normal / dringend» that edited
  // the PENDENZ — so a control sitting on one Meldung silently re-ranked the whole item, and the
  // switch beside it said «offen» about something that was open before this sheet existed. A
  // Meldung reports on an item; it does not re-decide it.
  const [openState, setOpenState] = useState<0 | 1 | 2>(rest0.openState)
  // ⚠️ A due time and an open ring are ONE fact, so the two controls keep each other honest: a
  // Fälligkeit on a line nobody can tick off would fire a banner with no way to answer it, and a
  // line taken off the Pendenzen would keep an alarm nothing owns. Setting a time therefore opens
  // the ring, and closing the ring drops the time.
  const setDue = (sel: DueSel) => { setDueSel(sel); if (sel && openState === 0) setOpenState(1) }
  const setOpen = (s: 0 | 1 | 2) => { setOpenState(s); setRingByKind(false); if (s === 0) setDueSel(null) }
  // ⚠️ …and «Auftrag» is the third: an Auftrag is something somebody has to do, so picking the kind
  // opens the ring the same way (13.11.2026, owner pick FLOW.7) – it used to file as a label only,
  // in no Pendenzen and with nobody reminded. The ring is still the operator's: the menu takes it
  // off («Keine Pendenz»). `ringByKind` remembers that only the kind opened it, so switching the
  // kind away closes it again – never a ring opened by hand (`setOpen` clears the mark), and never
  // one a reminder time needs. A Meldung on an open Pendenz (`noteOn`) has no ring to open.
  const [ringByKind, setRingByKind] = useState(false)
  // …and the open Pendenzen this sentence already names. Offered only while writing an ordinary
  // entry: once it IS a Meldung the question is answered.
  const pendenzHits = useMemo(
    () => (noteOn ? [] : suggestPendenzen(text, openPendenzen, 2, quietTerms)),
    [text, openPendenzen, noteOn, quietTerms],
  )
  const canLink = openPendenzen.length > 0 && !!onLinkPendenz
  // ── the ○ opens a menu; it no longer cycles ───────────────────────────────────────────────
  // ⚠️ Three states reached by tapping the same ring in turn were a guessing game, and the way to
  // «hang this on something already open» was a long press — a gesture that cannot announce
  // itself. One menu says the whole model out loud instead: this line is a new open item, or it
  // is urgent, or it reports on one of these. Nothing to discover, nothing to cycle past.
  // ⚠️ It costs the common case a second tap («offen halten» was one). Worth it: «Neue Pendenz»
  // is the first row every time, so it is two taps in the same two places rather than one tap
  // whose result depends on how many times you pressed before.
  /** the «Pendenz» button's name: the word, and what it is set to (B2·40 – a name that carries the
   *  visible word, so a voice and a finger find the same control) */
  const pendenzName = fillTemplate(C.pendenzButtonTitle, {
    state: noteOn ? `${C.linkPendenzTitle} ${noteOn.text}`
      : dueAt ? fillTemplate(C.dueSetTitle, { t: formatTime(new Date(dueAt)) })
      : openState === 2 ? C.pendenzStateUrgent : openState === 1 ? C.pendenzStateOpen : C.pendenzStateNone,
  })
  // what the «Pendenz» menu's rows do – stable, so the menu renders for what it shows and not on
  // every keystroke (PendenzMenu)
  const pendenzActs = useStableHandlers({
    due: (sel: DueSel) => setDue(sel),
    exact: () => {
      const anchor = dueWrapRef.current?.getBoundingClientRect()
      if (anchor) setExact({ ...(dueSel?.kind === 'at' ? { day: dueSel.day, hhmm: dueSel.hhmm } : defaultExact()), anchor })
      // the wheels need no keyboard, and on a phone it would cover them
      if (phone) textRef.current?.blur()
    },
    noRemind: () => { if (noteOn) onClearNote?.(); setDueSel(null); setOpen(openState === 2 ? 2 : 1) },
    urgent: () => { if (noteOn) onClearNote?.(); setOpenState(2); setRingByKind(false) },
    notOpen: () => { if (noteOn) onClearNote?.(); setOpen(0) },
    link: (r: { id: string; text: string }) => onLinkPendenz?.(r),
  })
  // What kind of statement it is: ONE of three, «Info» picked from the start (29.09.2026, owner
  // pick A). Nothing picked and «Info» picked said the same thing two ways, and three unlit chips
  // read as a question still waiting for its answer. The sentence is still all the sheet needs —
  // the default IS the ordinary case. `null` in a kept draft (from before) reads as «Info».
  const [entryType, setEntryType] = useState<JournalEntryType>(rest0.entryType ?? 'info')
  /** …and what gets WRITTEN is unchanged: «Info» files as an ordinary row with no `entryType`
   *  at all, exactly what an untouched composer wrote before the preselect (lib/journalEntry
   *  prints no marker for it either way). */
  const writtenType = entryType === 'info' ? undefined : entryType
  /** pick the kind – and the ring with it for an «Auftrag» (see `ringByKind` above) */
  const pickEntryType = (t: JournalEntryType) => {
    setEntryType(t)
    if (t === 'auftrag') {
      if (openState === 0 && !noteOn) { setOpenState(1); setRingByKind(true) }
    } else if (ringByKind) {
      if (!dueSel) setOpenState(0)
      setRingByKind(false)
    }
  }
  const [clip, setClip] = useState<MicClip | null>(rest0.clip)
  // SEVERAL photos per entry: one damage is rarely one picture, and the picker used to REPLACE
  // what was already attached — the second pick silently threw the first away.
  const [photos, setPhotos] = useState<string[]>(rest0.photos)
  // the strip below shows each picture's session THUMBNAIL (lib/mediaUrl), never the camera
  // file — ten full-size previews was a tab-killing amount of decode on a phone. A thumbnail
  // lands a moment after its pick; this nonce re-renders the strip when it does.
  const [, setThumbNonce] = useState(0)
  const addPhotos = (picked: File[]) => {
    const urls = picked.map((f) => URL.createObjectURL(f))
    setPhotos((ps) => [...ps, ...urls])
    picked.forEach((f, i) => void mintLocalThumb(urls[i], f).then(() => { if (alive.current) setThumbNonce((n) => n + 1) }))
    // where each was taken, read off the ORIGINAL file now — the upload re-encodes it through a
    // canvas, which keeps no metadata (lib/photoGeo). The row picks it up when it is saved.
    picked.forEach((f, i) => void rememberPhotoGeo(urls[i], f))
    return urls
  }
  // …and one write per change. Cheap enough (draftKeep), and it is the only thing that has to
  // stay in step with the five states above.
  // whether the row was filed: from then on nothing here is a draft any more. (Not after a failed
  // upload: there the sheet stays open with everything on it.)
  const filedRef = useRef(false)
  useEffect(() => {
    if (filedRef.current) return // the clip of a recording «Erfassen» ended lands with the filing
    keepDraft<KeptRest>(restKey, { dueSel, openState, entryType, clip, photos })
  }, [restKey, dueSel, openState, entryType, clip, photos])
  // Generic Beilagen picked with the upload button — anything that is neither picture nor
  // recording (PDF vom Eigentümer, Stoffdatenblatt, Liste). ⚠️ Deliberately NOT in `KeptRest`,
  // for the same reason the imported memo is not: these hold a File, which no draft store can
  // hand back across an unmount. Uploaded during save, never queued offline.
  const [files, setFiles] = useState<{ file: File; name: string; contentType: string }[]>([])
  // imported external voice memo (Voice Memos → Files → picker); mutually exclusive with `clip`
  const [imported, setImported] = useState<{
    file: File; url: string; name: string; durationSec: number | null; contentType: string
  } | null>(null)
  const [startHHMM, setStartHHMM] = useState(() => {
    const d = incidentStartAt ? new Date(incidentStartAt) : new Date()
    return hhmm(Number.isNaN(d.getTime()) ? new Date() : d)
  })
  // hard gate (2026-07-15 decision): save stays disabled until the operator edits the
  // stepper or explicitly confirms — the row lands at this time in the Verlauf
  const [startConfirmed, setStartConfirmed] = useState(false)
  const [uploading, setUploading] = useState(false)
  // a picture picked a moment ago is still having its position read (lib/photoGeo): «Erfassen»
  // waits for it, BUSY – it used to stay pressable for those up to 1.5 s and file the row twice
  const [locating, setLocating] = useState(false)
  // «Erfassen» while the recording runs ends it first and waits for its clip (`withClip`)
  const [ending, setEnding] = useState(false)
  const saving = uploading || locating || ending
  const [clipPlaying, setClipPlaying] = useState(false)
  const clipAudio = useRef<HTMLAudioElement | null>(null)
  // recorded clip and imported memo are exclusive, so one preview player serves both
  const previewUrl = clip?.url ?? imported?.url ?? null
  const toggleClip = () => {
    if (!previewUrl) return
    if (clipPlaying && clipAudio.current) { clipAudio.current.pause(); setClipPlaying(false); return }
    const a = new Audio(previewUrl)
    clipAudio.current = a
    a.onended = () => setClipPlaying(false)
    a.onpause = () => setClipPlaying(false)
    void a.play().then(() => setClipPlaying(true)).catch(() => setClipPlaying(false))
  }
  const fileRef = useRef<HTMLInputElement>(null)
  const focusedOnAttach = useRef(false)
  // ⚠️ STABLE (useCallback): an inline ref is detached and re-attached on every render, which
  // nulls `textRef.current` for a moment mid-commit – and the Tab arrow reads it right there.
  const attachText = useCallback((el: HTMLTextAreaElement | null) => {
    textRef.current = el
    if (el && !focusedOnAttach.current) { focusedOnAttach.current = true; el.focus({ preventScroll: true }) }
  }, [])
  /** the ONE upload picker: pictures, recordings and documents in a single dialog (the camera
   *  button beside it stays, because «take a picture now» is a different gesture) */
  const attachRef = useRef<HTMLInputElement>(null)
  /** Why the last pick / upload did not attach – ONE line at the attach row, not a toast over the
   *  open sheet (toast diet, 17.11.2026, call 3: a refusal inside an open form is said at the
   *  field). `skip`: the offline refusal's «Ohne Beilage erfassen» stands beside it. Cleared by the
   *  next pick, a removal, or the next save attempt. */
  const [attachWarn, setAttachWarn] = useState<{ text: string; skip?: boolean } | null>(null)
  const sayAttach = (text: string, skip?: boolean) => setAttachWarn({ text, skip })
  // ⚠️ …and the line has to be SEEN. It sits under the row, and on a phone with the keyboard up
  // that is below the visible part of `.jc-body`: a refused «Erfassen» (offline, a Beilage
  // staged) then looked like a save that did nothing, with «Ohne Datei erfassen» out of sight
  // (Sol review, PR #704). Each new warning scrolls the scroller just far enough to show it –
  // the scroller alone, never `scrollIntoView`, which on iOS pans the page under a fixed sheet.
  // Taller than the room (95px in 71 at 390×250), the action wins: as much of the reason from its
  // top as still leaves «Ohne Datei erfassen» whole.
  const attachWarnRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    const el = attachWarnRef.current
    const box = el?.closest<HTMLElement>('.jc-body')
    if (!el || !box) return
    const r = el.getBoundingClientRect(), b = box.getBoundingClientRect()
    if (!r.height || !b.height) return // not laid out (hidden, or a test DOM): nothing to show
    // the action's TAP area, not its face: `.form-warn-act` is 36px with a 44px hit centred on it
    // (13-incident.css), and a face flush with the scroller's edge left 4px of the hit clipped
    // (Sol review round 2, PR #704)
    const act = el.querySelector('.form-warn-act')?.getBoundingClientRect()
    const actEnd = act ? act.bottom + Math.max(0, (HIT_PX - act.height) / 2) : r.bottom
    const end = Math.max(r.bottom, actEnd)
    const by = end - r.top > b.height ? Math.max(r.top - b.top, actEnd - b.bottom)
      : end > b.bottom ? end - b.bottom : r.top < b.top ? r.top - b.top : 0
    if (by) box.scrollBy({ top: by, behavior: scrollBehavior() })
  }, [attachWarn])
  // closing the composer mid-upload means "cancel": the upload may finish server-side (the
  // orphaned blob is harmless) but no journal row is created after unmount. The unmount also
  // revokes the imported preview URL — saves/closes must not pin up to 100 MB per import.
  // ⚠️ The mount sets `alive` again: StrictMode (`pnpm dev`) mounts, unmounts and mounts once
  // more, and a ref that only the cleanup wrote stayed false – every picked memo was dropped.
  const alive = useRef(true)
  // ⚠️ The url AND the name, on one ref: the cleanup below needs both, and this is the only
  // assignment the component makes during render — one is a documented exception, two is a habit.
  const importedRef = useRef<{ url: string; name: string } | null>(null)
  importedRef.current = imported ? { url: imported.url, name: imported.name } : null
  // the staged Beilagen, for the same cleanup — they hold a File, so they cannot be kept either
  const filesRef = useRef<{ name: string }[]>([])
  useEffect(() => { filesRef.current = files.map((f) => ({ name: f.name })) }, [files])
  // The memo is the one piece of the draft that cannot be kept (see restKey), so closing with one
  // staged loses it — and a loss nobody is told about is exactly the failure the draft guard exists
  // to end. Not after a save (`filedRef`).
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      const pending = importedRef.current
      if (pending) URL.revokeObjectURL(pending.url)
      if (filedRef.current) return
      // ONE toast for everything the close dropped (toast diet, 17.11.2026 – it was one per file).
      // Read here rather than off the render closure, so the resolved locale applies (config/copy).
      const J = appConfig.copy.journal
      const names = [...(pending ? [pending.name] : []), ...filesRef.current.map((f) => f.name)]
      const said = names.length > 1 ? fillTemplate(J.attachDroppedMany, { n: names.length, names: names.map((n) => `«${n}»`).join(', ') })
        : pending ? fillTemplate(J.audioImportDropped, { name: pending.name })
          : names.length ? fillTemplate(J.attachDropped, { name: names[0] }) : null
      if (said) toast(said, { icon: 'warn', tone: 'warn' })
    }
  }, [])

  // In-app voice-to-text dictation was removed — use the native OS keyboard dictation
  // (e.g. iPadOS mic key) to fill the text field instead.

  /** the newest picked memo – an older one still being read does not come back */
  const pickSeq = useRef(0)
  const discardImport = () => {
    clipAudio.current?.pause(); setClipPlaying(false)
    setImported((cur) => { if (cur) URL.revokeObjectURL(cur.url); return null })
    setStartConfirmed(false)
  }

  // the recording (lib/useMicTake). One that ends because the sheet CLOSED lands a moment after
  // the unmount: it joins the kept draft, like the sentence and the photos beside it – or the sheet,
  // when that is open again already (RunningTake). Dropped only with the draft itself, on a change
  // of Einsatz.
  const takeKey = `take:${draftKey}`
  const ownTake = useRef<RunningTake | null>(null)
  const landClip = (c: MicClip) => {
    const take = ownTake.current
    ownTake.current = null
    const kept = take != null && readDraft<RunningTake | null>(takeKey, null) === take
    if (kept) {
      // the draft first: a sheet that closes before it has rendered the clip loses nothing
      keepDraft<KeptRest>(restKey, { ...readDraft(restKey, EMPTY_REST), clip: c })
      clearDraft(takeKey)
    }
    // one audio per entry: an attached memo, or a pick still being read, goes only now
    if (alive.current) { pickSeq.current++; discardImport(); setClip(c) }
    else if (kept) take.show?.(c)
    else URL.revokeObjectURL(c.url)
  }
  const mic = useMicTake(landClip)
  // …and one the sheet BEFORE this one closed over comes here
  useEffect(() => {
    const take = readDraft<RunningTake | null>(takeKey, null)
    if (!take) return
    take.show = (c) => { if (!filedRef.current) setClip(c) }
    return () => { take.show = undefined }
  }, [takeKey])
  const { recording } = mic

  // ⚠️ «Anhang» and the stop control REPLACE each other (see the row below), and a focused
  // control that leaves takes the focus with it: started from the menu by keyboard, the focus
  // fell to the field (WebKit); stopped with Enter, to the page (Sol review, PR #704). When the
  // focus is ON the control being replaced, it moves to the one taking its place. `handFocus` is
  // state for the «Aufnehmen» row (`keepsFocus`: the menu must not take it back to a trigger that
  // is about to go) and a ref for the effect. A tap on a phone leaves the caret in the field
  // (neither control takes the focus there), so nothing moves for it.
  const [handFocus, setHandFocus] = useState(false)
  const handFocusRef = useRef(false)
  const attachBtnRef = useRef<HTMLButtonElement>(null)
  const stopBtnRef = useRef<HTMLButtonElement>(null)
  const markHandFocus = (on: boolean) => { handFocusRef.current = on; setHandFocus(on) }
  /** The focus has nowhere of its own: the page, the closing «Anhang» menu (only that one – focus in
   *  the clock menu is the user's, CodeRabbit on #704), or one of the two controls. A
   *  caret the user put elsewhere while the microphone prompt was open stays where it is (Sol
   *  review round 2, PR #704: Stop took the focus back from the field when access resolved). */
  const focusIsAdrift = () => {
    const a = document.activeElement
    return !a || a === document.body || a === attachBtnRef.current || a === stopBtnRef.current || !!a.closest('.jc-attach-menu')
  }
  useEffect(() => {
    if (!handFocusRef.current) return
    handFocusRef.current = false; setHandFocus(false)
    if (!focusIsAdrift()) return
    ;(recording ? stopBtnRef : attachBtnRef).current?.focus()
  }, [recording])

  // ⚠️ Caret at the END of a restored draft — driven by the FOCUS EVENT, not by a frame counted
  // from mount. A focused textarea puts the caret at position 0, so re-opening a half-written
  // entry landed the cursor in front of it and the next word went to the start of the sentence.
  // The first attempt set the selection in a rAF after mount and did nothing: the Overlay does
  // its own focus (`initialFocus`) on its own schedule, and whichever of the two ran last won.
  // Hanging it on the focus itself cannot lose that race. Once only, so clicking into the middle
  // of the text later still puts the caret where it was clicked.
  const caretPlaced = useRef(false)
  const caretToEnd = (el: HTMLTextAreaElement) => {
    if (caretPlaced.current) return
    caretPlaced.current = true
    if (el.value) el.setSelectionRange(el.value.length, el.value.length)
    readSelection(el)
  }

  const toggleRecord = async () => {
    if (recording) { void mic.stop(); return }
    // a finished recording is replaced only on an answer – one the sheet before this one closed
    // over and that is still on its way (RunningTake) counts. An attached memo goes unasked: its
    // file is still on the device
    const before = readDraft<RunningTake | null>(takeKey, null)
    const wanted = !(clip || before) || await askReplace()
    // …and lands first: if the new one brings nothing, the entry still has it. «Erfassen» waits
    // meanwhile, or the microphone would start under a sheet that is being filed; a memo picked
    // meanwhile (pickSeq) is the newer wish
    const seq = pickSeq.current
    if (wanted && before) { setEnding(true); await before.ended; setEnding(false) }
    const take = wanted && alive.current && seq === pickSeq.current ? await mic.start() : null
    if (take) {
      // what the entry already carries – a recording, an attached memo – stays until this one lands
      // (landClip): a refused microphone or a dropped take replaces nothing
      const own: RunningTake = { ended: take.ended }
      ownTake.current = own
      keepDraft<RunningTake>(takeKey, own)
      // one that brought nothing is not on its way any more (a clip clears this itself, landClip)
      void take.ended.then((c) => { if (!c && readDraft<RunningTake | null>(takeKey, null) === own) clearDraft(takeKey) })
      return
    }
    // no recording, so nothing took «Anhang»'s place – its focus goes back to it
    if (handFocusRef.current) { markHandFocus(false); if (focusIsAdrift()) attachBtnRef.current?.focus() }
  }
  // …and the «Anhang» menu's (AttachMenu)
  const attachActs = useStableHandlers({
    record: () => { void toggleRecord() },
    upload: () => attachRef.current?.click(),
    photo: () => fileRef.current?.click(),
    opened: () => markHandFocus(document.activeElement === attachBtnRef.current),
  })

  /** Nothing brings a spoken report or the moment in a picture back, so these two ask first. */
  const askDiscard = (what: 'audio' | 'photo') => confirmDialog({
    title: what === 'audio' ? C.discardAudioAsk : C.discardPhotoAsk,
    message: what === 'audio' ? C.discardAudioMsg : C.discardPhotoMsg,
    confirmLabel: C.discardYes, danger: true, bin: true,
  })
  const askReplace = () => confirmDialog({
    title: C.replaceAudioAsk, message: C.replaceAudioMsg, confirmLabel: C.replaceAudioYes, danger: true,
  })
  /** Drops `asked` alone, or without it the clip there is NOW: a memo replaces a recording that
   *  landed while the question stood too. */
  const discardClip = (asked?: MicClip) => {
    clipAudio.current?.pause(); setClipPlaying(false)
    setClip((c) => { if (!c || (asked && c !== asked)) return c; URL.revokeObjectURL(c.url); return null })
  }

  const importAudioFile = async (f: File) => {
    const v = validateAudioImport(f)
    if (!v.ok) {
      sayAttach(v.reason === 'size' ? fillTemplate(C.audioTooLarge, { max: MAX_AUDIO_UPLOAD_MB }) : C.audioUnsupported)
      return
    }
    // a recording the sheet before this one closed over is still on its way (RunningTake): it counts
    if ((clip || recording || readDraft<RunningTake | null>(takeKey, null)) && !(await askDiscard('audio'))) return
    if (!alive.current) return
    // one audio per entry — the new pick replaces all of them, a recording still on its way included
    mic.drop(); clearDraft(takeKey); discardClip(); discardImport()
    const seq = ++pickSeq.current
    const url = URL.createObjectURL(f)
    const durationSec = await probeAudioDuration(url)
    // a slow probe must not resurrect a pick the operator already replaced
    if (seq !== pickSeq.current || !alive.current) { URL.revokeObjectURL(url); return }
    setImported({ file: f, url, name: f.name, durationSec, contentType: v.contentType })
  }
  /** a picked document — validated against the same allowlist the server holds, so an
   *  unsupported type is refused HERE and not by a 415 after the sentence was written */
  const attachFile = (f: File) => {
    // no upload channel (a surface that renders the composer without one) — refuse the pick
    // here rather than staging a Beilage that would be dropped silently on save
    if (!uploadFile) { sayAttach(C.attachUploadFailed); return }
    const v = validateFileImport(f)
    if (!v.ok) {
      sayAttach(v.reason === 'size' ? fillTemplate(C.attachTooLarge, { max: MAX_FILE_UPLOAD_MB }) : C.attachUnsupported)
      return
    }
    setFiles((list) => [...list, { file: f, name: f.name || 'Beilage', contentType: v.contentType }])
  }

  /** ONE upload button, three destinations: a picture joins the photo list, a recording becomes
   *  THE voice memo of the entry (one per row), everything else lands as a named Beilage. What
   *  was picked decides — the operator picks a file, not a category. */
  const takePick = (picked: File[]) => {
    setAttachWarn(null) // a new pick answers for itself
    const images = picked.filter((f) => classifyPick(f) === 'photo')
    const audios = picked.filter((f) => classifyPick(f) === 'audio')
    if (images.length) addPhotos(images)
    if (audios.length) void importAudioFile(audios[0])
    // ⚠️ One recording per Eintrag — but a pick that brought several must SAY which ones it did
    // not take. Silently keeping the first is the loss the composer refuses everywhere else.
    if (audios.length > 1) {
      sayAttach(fillTemplate(C.attachAudioExtra, { names: audios.slice(1).map((f) => f.name).join(', ') }))
    }
    for (const f of picked) if (classifyPick(f) === 'file') attachFile(f)
  }
  const onAttachPicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = [...(e.target.files ?? [])]
    e.target.value = '' // the same file twice in a row must still fire
    takePick(picked)
  }
  // by POSITION, not by name: two «Bericht.pdf» from two folders are two Beilagen, and removing
  // one of them may not take the other with it
  const discardFile = (i: number) => { setAttachWarn(null); setFiles((list) => list.filter((_, n) => n !== i)) }

  // Pasting a copied Voice Memo (or photo, or PDF) is the easier mobile path than the Files
  // detour — handled on the composer root so a paste into the textarea bubbles here too.
  const onPaste = (e: ClipboardEvent) => {
    const picked = Array.from(e.clipboardData?.files ?? [])
    if (!picked.length) return // plain text paste stays with the textarea
    e.preventDefault()
    takePick(picked)
  }

  // recording start resolved to the most recent past occurrence (no date picker by design)
  const importStartAt = imported ? resolveRecordingStart(startHHMM) : null

  /** Send every staged Beilage and hand back what the row will carry. Upload-during-save, the
   *  same rule as the imported memo: a generic file has no in-app preview that could stand in
   *  for it, so the row is only created once its URLs exist. Throws — the caller keeps the
   *  sheet (and the draft) standing so the save can be retried. */
  const uploadPickedFiles = async (): Promise<{ url: string; name: string }[]> => {
    if (!files.length || !uploadFile) return []
    const out: { url: string; name: string }[] = []
    for (const f of files) {
      // re-wrap when the picker's MIME needed normalising (empty / octet-stream out of iOS
      // Files) so the backend allowlist sees a supported content type
      const blob = f.file.type === f.contentType ? f.file : new File([f.file], f.name, { type: f.contentType })
      const { url } = await uploadFile(blob, f.name)
      out.push({ url, name: f.name })
    }
    return out
  }
  const sayFileUploadFailed = (e: unknown) => {
    sayAttach(
      e instanceof ApiError && e.status === 413 ? fillTemplate(C.attachTooLarge, { max: MAX_FILE_UPLOAD_MB })
        : e instanceof ApiError && e.status === 415 ? C.attachUnsupported
          : C.attachUploadFailed,
    )
  }

  // Upload during save (2026-07-15 decision): the row is only created once the server URL
  // exists — an imported memo never enters the offline IndexedDB queue, so offline is an
  // explicit refusal and a failed upload keeps the composer open for a retry.
  const submitImported = async () => {
    if (!imported || !uploadAudio) return
    // resolve at SAVE time — the render-time value can carry a stale day-rollover decision
    // (e.g. 23:50 entered at 23:49 rolled to yesterday, but the operator saves at 23:52)
    const startAt = resolveRecordingStart(startHHMM)
    if (!startAt) return
    if (!navigator.onLine) { sayAttach(C.audioOffline); return }
    setUploading(true)
    // Beilagen first — they are the cheap half, so a refusal comes back fast. Whichever half
    // fails, the sheet stays open with everything on it and a retry re-sends: an orphaned blob
    // is harmless (nothing points at it), a lost Beilage is not.
    let attached: { url: string; name: string }[]
    try { attached = await uploadPickedFiles() } catch (e) {
      if (!alive.current) return
      sayFileUploadFailed(e); setUploading(false); return
    }
    try {
      // re-wrap when the picker's MIME needed normalising (empty/x-wav) so the backend
      // allowlist sees a supported content type
      const blob = imported.file.type === imported.contentType
        ? imported.file
        : new File([imported.file], imported.name, { type: imported.contentType })
      const { url } = await uploadAudio(blob, imported.name)
      if (!alive.current) return // closed mid-upload — cancelled, no row
      // ⚠️ HERE, not in `submit`. The draft used to be dropped before the upload was even
      // attempted, so a failed one left the sheet standing over an already-emptied store and the
      // next stray backdrop touch took the sentence with it.
      filedRef.current = true
      clearDraft(draftKey); clearDraft(restKey) // filed — the next open starts empty
      onSubmit({
        text: text.trim(), photoUrls: photos.length ? photos : undefined,
        entryType: writtenType,
        // …and the same three facts the typed entry carries. An imported memo used to drop them
        // silently: the ring could be set on the sheet and the row landed as an ordinary line.
        dueAt,
        assignee: parts.find((p) => p.kind)?.text,
        ...(noteOn ? { noteFor: { id: noteOn.id } } : openState > 0 ? { pendenz: { urgent: openState === 2 } } : {}),
        audioUrl: url, secs: imported.durationSec ?? undefined,
        files: attached.length ? attached : undefined,
        audioMeta: {
          source: 'imported', startedAt: startAt.toISOString(),
          durationSec: imported.durationSec ?? undefined, originalName: imported.name,
        },
      })
    } catch (e) {
      if (!alive.current) return
      const msg = e instanceof ApiError && e.status === 413 ? fillTemplate(C.audioTooLarge, { max: MAX_AUDIO_UPLOAD_MB })
        : e instanceof ApiError && e.status === 415 ? C.audioUnsupported
        : C.audioUploadFailed
      sayAttach(msg)
      setUploading(false)
    }
  }

  // the CAMERA button — «take one now», which is a different gesture from picking an existing
  // file (⚠️ `picked`, not `files`: that name belongs to the staged Beilagen state above)
  const onPhotoPicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = [...(e.target.files ?? [])]
    e.target.value = '' // the same file twice in a row must still fire
    if (picked.length) for (const url of addPhotos(picked)) takenPhotos.add(url)
  }
  const discardPhoto = async (url: string) => {
    if (takenPhotos.has(url) && !(await askDiscard('photo'))) return
    takenPhotos.delete(url)
    forgetLocalThumb(url)
    forgetPhotoGeo(url)
    URL.revokeObjectURL(url)
    setPhotos((ps) => ps.filter((p) => p !== url))
  }

  const canSend = imported != null && !recording
    // hard gate: an imported memo saves only with a confirmed, valid start time (the recording
    // that is about to replace it has its own)
    ? startConfirmed && importStartAt != null && !uploading
    : text.trim().length > 0 || clip != null || recording || photos.length > 0 || files.length > 0
  /** Every way to file the sheet goes through here: a recording that still runs ends first, and
   *  the row takes its clip along – it used to be filed without it, with nothing said. So does one
   *  the sheet before this one closed over: its clip is a moment away (RunningTake). */
  const withClip = (file: (audio: MicClip | null) => void) => {
    if (!recording) mic.drop() // a microphone prompt still open must not start one under the filing
    const ended = recording ? mic.stop() : readDraft<RunningTake | null>(takeKey, null)?.ended
    if (!ended) { file(clip); return }
    setEnding(true)
    void ended.then((c) => { if (!alive.current) return; setEnding(false); file(c ?? clip) })
  }
  const submit = () => {
    if (!canSend || saving) return
    setAttachWarn(null) // this attempt answers for itself
    if (imported && !recording) { mic.drop(); void submitImported(); return } // …which clears the draft once the upload lands
    withClip((audio) => {
      // the take brought nothing: the memo beside it is not filed without its start time, and an
      // entry that was the recording alone is not filed empty
      if (!audio && (imported || !(text.trim() || photos.length || files.length))) return
      if (files.length) void submitWithFiles(audio) // …ditto, once the Beilagen land
      else submitRow([], audio)
    })
  }
  /** the ordinary save — staged Beilagen have already been uploaded when this runs, so the row
   *  is created with server URLs and nothing here can fail. */
  const submitRow = (attached: { url: string; name: string }[], audio: MicClip | null, geoSettled = false) => {
    // a one-time action's busy state (docs/ui-conventions.md · One-time actions): the press is
    // taken at once and the button cannot be pressed again until the row is filed (the wait ends
    // at PHOTO_GEO_WAIT_MS at the latest – a row without its position beats no row)
    const geoWait = geoSettled ? null : photoGeoSettled(photos)
    if (geoWait) {
      setLocating(true)
      void geoWait.then(() => { if (!alive.current) return; setLocating(false); submitRow(attached, audio, true) })
      return
    }
    filedRef.current = true
    clearDraft(draftKey); clearDraft(restKey) // filed — the next open starts empty
    onSubmit({
      text: text.trim(), audioUrl: audio?.url, secs: audio?.secs, photoUrls: photos.length ? photos : undefined,
      files: attached.length ? attached : undefined,
      entryType: writtenType,
      dueAt,
      // «Wer»: the first name the sentence marks. No field asks for it — whoever writes «Trupp 2
      // entraucht Treppenhaus» has already said who it is for, and a Trupp is titled by its
      // Gruppenführer, who is in the vocabulary anyway (lib/journalLinks).
      assignee: parts.find((p) => p.kind)?.text,
      ...(noteOn
        ? { noteFor: { id: noteOn.id } }
        : openState > 0 ? { pendenz: { urgent: openState === 2 } } : {}),
      audioMeta: audio ? { source: 'recorded', startedAt: audio.startedAt, durationSec: audio.secs } : undefined,
    })
  }
  // «Ohne Beilage erfassen» (the attach row's offline line) files the sheet as it stands at the
  // press, and nothing once the sheet is gone or the row was filed another way
  const fileWithoutRef = useRef(() => {})
  useEffect(() => {
    fileWithoutRef.current = () => {
      if (!alive.current || filedRef.current || saving) return
      withClip((audio) => submitRow([], audio))
    }
  })
  /** save WITH Beilagen: they go up first, and only a complete upload files the row — offline is
   *  an explicit refusal here (not a queued promise), exactly as it is for an imported memo. */
  const submitWithFiles = async (audio: MicClip | null) => {
    if (!navigator.onLine) {
      // ⚠️ The refusal holds the typed Eintrag back too, so it offers the way forward (sweep
      // 09.11.2026, UX.12): «Ohne Beilage erfassen» files what was written, as it stands when the
      // button is pressed. Only where there IS something besides the Beilage.
      const rest = text.trim().length > 0 || audio != null || photos.length > 0
      sayAttach(C.attachOffline, rest)
      return
    }
    setUploading(true)
    let attached: { url: string; name: string }[]
    try { attached = await uploadPickedFiles() } catch (e) {
      if (!alive.current) return
      sayFileUploadFailed(e); setUploading(false); return
    }
    if (!alive.current) return // closed mid-upload — cancelled, no row
    submitRow(attached, audio)
  }

  const kbInset = useKeyboardInset()
  // the «Uhrzeit …» picker hangs off the «Pendenz» button, and on a phone opening it drops the
  // keyboard (see the menu row) — which moves the sheet, and the button with it. Re-anchor once
  // the sheet has settled, or the wheels float where the button USED to be.
  const pickerOpen = exact != null
  useEffect(() => {
    if (!pickerOpen) return
    const r = dueWrapRef.current?.getBoundingClientRect()
    if (r) setExact((e) => (e ? { ...e, anchor: r } : e))
  }, [kbInset, pickerOpen])
  // The card itself — `setCard` below fills it from `<Overlay popupRef>`, and the paste listener
  // hangs off it. (It also fed a measured «compact» rung until 19.11.2026: the one-row layout is
  // the normal one now, so there is nothing left to switch, and when the room runs out `.jc-body`
  // scrolls under a head that stays – 10-journal.css.)
  const cardRef = useRef<HTMLDivElement | null>(null)
  // ── paste (a copied Voice Memo or photo) ──────────────────────────────────────────────────
  // ⚠️ A NATIVE listener on the card, where React's `onPaste` used to sit on a `display: contents`
  // wrapper around the whole sheet. That wrapper is gone: an element with no box between a flex
  // container and its items makes every `.journal-composer > *` rule address the wrapper instead
  // of the rows — which is what quietly disabled «nothing shrinks» (see 10-journal.css) and let
  // the predictive band be squeezed to 0 again.
  const pasteRef = useRef(onPaste)
  // …kept current after each commit rather than during render (the one ref this file writes in
  // render is a documented exception, not a habit), so the listener below never re-subscribes.
  useEffect(() => { pasteRef.current = onPaste })
  const onPasteEvent = useCallback((e: ClipboardEvent) => pasteRef.current(e), [])
  // ⚠️ A CALLBACK ref, not an effect reading `.current`. Base UI mounts this popup through a
  // portal, so the element is NOT there on the first commit: an effect with `[]` runs once, finds
  // null and attaches nothing — which is precisely how the paste handler was lost for a while
  // (the sheet took a pasted photo everywhere except where it was pasted). This fires the moment
  // the element exists, and again when it goes.
  const setCard = useCallback((el: HTMLDivElement | null) => {
    cardRef.current?.removeEventListener('paste', onPasteEvent)
    cardRef.current = el
    if (!el) return
    el.addEventListener('paste', onPasteEvent)
  }, [onPasteEvent])
  return (
    // <Overlay> (Base UI) owns focus-trap + scroll-lock + backdrop-close; its pointerdown-based
    // outside-press already ignores the opening tap, so the old Android `armed` delay is gone.
    // Escape CLOSES it, like every other sheet (staging review 06.11.2026, S6). It used to be vetoed
    // (`dismissEscape={false}`) so Esc could not discard unsaved text — but the draft outlives the
    // sheet (draftKeep, above), so a close loses nothing, and an open dropdown or time wheel still
    // takes the first Escape alone (popoverGuard). The keyboard inset lifts the phone bottom sheet.
    // `--jc-kb` carries the measured keyboard height into CSS as well as the phone sheet's
    // marginBottom: on a TABLET the card is top-anchored, so a bottom margin does nothing —
    // the height has to be capped against the keyboard instead (see 10-journal.css).
    // `is-kb` is the same fact as a class: on a PHONE it shortens the field so the whole sheet
    // still fits in what the keyboard leaves (see 15-mobile.css).
    <Overlay open onClose={onClose} className={`journal-composer${kbInset > 0 ? ' is-kb' : ''}`} backdropClassName="modal-backdrop"
      ariaLabel={C.composerTitle} initialFocus={textRef} grab
      // the lift is the keyboard LESS iOS's pan (keyboardMargin · --vv-foot, 30.09.2026), the cap
      // (--jc-kb) the whole keyboard — so the sheet stands on the keys and never outgrows the band
      style={{ marginBottom: kbInset > 0 ? keyboardMargin(kbInset) : 0, '--jc-kb': `${kbInset}px` } as React.CSSProperties}
      popupRef={setCard}>
        {/* What this sheet is, and the ✕ beside it.
            ⚠️ There is no «Eintrag · Erinnerung» switch here any more (17.08.). It asked which KIND
            of row this would be BEFORE the sentence was written — and the answer stripped the
            Erinnerung of Art, Foto, Sprachnotiz and the ring, so «Auftrag erteilt» and «um 22:10
            nachfassen» had to be written as two rows about one thing. Whether something has to come
            back is a property of the entry, like the open ring, and it is asked by the «Pendenz»
            button down in the meta row. The title takes the space the tabs had. */}
        <div className="jc-mode">
          {noteOn
            ? (
              // ⚠️ The link lives IN the title row, not on one of its own. As a separate amber
              // band it pushed everything below it down, so the Meldung sheet stood a row taller
              // than the ordinary one — the same card, two heights, depending on how it was
              // opened. «Meldung» leads, the item follows: what this is, then what it is about.
              // ⚠️ A LABEL, not a control. It was a button opening the same menu the ○ switch
              // opens — and then «what is this line?» had two places to be asked, at opposite ends
              // of the sheet, depending on how the sheet had been opened. The ring is that one
              // place in both modes now (it stays visible while writing a Meldung and carries the
              // note-mode rows); this line says what the answer currently is.
              <span className="jc-mode-title jc-mode-note">
                <span className="jc-ring" aria-hidden />
                <b>{C.noteOnTitle}</b>
                <em>{C.noteOnLabel}</em>
                <span className="jc-mode-note-name">{noteOn.text}</span>
              </span>
            )
            // the word alone: the «T» beside it said «text» about the one surface that could not be
            // anything else, next to a sheet full of controls that all mean something
            : <span className="jc-mode-title"><b>{C.composerTitle}</b></span>}
          {/* ⚠️ It CLOSES — see the draftKey note above. It used to discard the draft as well,
              which made it the one ✕ in the app that destroyed work. */}
          <button className="journal-x" title={appConfig.copy.closeDialog} aria-label={appConfig.copy.closeDialog}
            onClick={onClose}><Icon id="close" /></button>
        </div>

        {/* ⚠️ ONE scroller under the head (scroll sweep 15.11.2026 #6): the frame used to be the
            scroller, so on rung 3 the grab bar, the title and the ✕ scrolled off the top with the
            rows. The head stays put; everything below it scrolls here. The rows are THIS box's
            children now, so `.jc-body > *` is where «nothing shrinks» reaches them (10-journal.css). */}
        <div className="jc-body">
          {/* The backdrop that marks known names. A <textarea> cannot style part of its own
              content, so the same text is painted behind it in a transparent div and only the
              <mark> spans show — the field itself is see-through. Both share one font, one
              padding and one line-height, and the backdrop follows the field's scroll, or the
              marks would drift off their words the moment the text got long. */}
          <div className="jc-text-wrap">
            <div className="jc-text-marks" ref={marksRef} aria-hidden>
              {parts.map((p, i) => (p.kind
                ? <mark key={i} className={`jc-mark-${p.kind}`}>{p.text}</mark>
                : <span key={i}>{p.text}</span>))}
              {/* the trailing newline needs a character after it or the div collapses a line
                  short of the textarea and every mark below it sits one line too high */}
              {'\n'}
            </div>
          <textarea
            // ⚠️ focused the moment it ATTACHES, not an effect later. iOS raises the keyboard only
            // for a focus() made inside the tap's own call stack; the opener commits this sheet with
            // flushSync from its click handler, so this ref runs inside that stack. The dialog's
            // `initialFocus` still names the same field – it lands a frame later, on a field that
            // already has the caret, and is what every other way of opening the sheet relies on.
            ref={attachText}
            className="jc-text"
            value={text}
            onChange={(e) => {
              const v = stripUnprintable(e.target.value)
              setText(v)
              setSelection({
                start: stripUnprintable(e.target.value.slice(0, e.target.selectionStart)).length,
                end: stripUnprintable(e.target.value.slice(0, e.target.selectionEnd)).length,
              })
              // …and an emptied field is a fresh start: the chips come back
              setTyped(v.trim().length > 0)
            }}
            placeholder={C.textPlaceholder}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit()
              // Tab completes active typing or inserts the existing → shortcut; other offers keep focus navigation.
              else if (e.key === 'Tab' && !e.shiftKey && !e.nativeEvent.isComposing && suggestions[0]
                && suggestions[0].source !== 'starter' && suggestions[0].source !== 'next') {
                e.preventDefault()
                accept(suggestions[0])
              }
            }}
            onSelect={(e) => readSelection(e.currentTarget)}
            onFocus={(e) => caretToEnd(e.currentTarget)}
            onScroll={(e) => { if (marksRef.current) marksRef.current.scrollTop = e.currentTarget.scrollTop }}
          />
          </div>

          {/* A single ranked band; its empty row keeps the sheet steady while typing. */}
          {(suggestions.length === 0 && pendenzHits.length === 0)
            ? <div className="jc-phrases is-empty" aria-hidden /> : (
            // Keep the keyboard focused on mousedown (the chips' own onMouseDown); the row itself
            // scrolls NATIVELY — see .jc-phrases in 18-audio.css for why the hand-rolled pan went.
            <div className="jc-phrases" data-swipe-ignore onMouseDown={(e) => { if (phone) e.preventDefault() }} role="group" aria-label={C.quickPhrasesAria}>
              {suggestions.map((c) => (
                <button
                  key={c.label}
                  className={`jc-phrase${c.opener ? ' jc-phrase-starter' : ''}${c.source === 'arrow' ? ' jc-phrase-arrow' : ''}${c.kind ? ` jc-phrase-link jc-link-${c.kind}` : ''}`}
                  title={c.source === 'arrow' ? (c.label === ARROW ? C.arrowTitle : C.arrowBackTitle) : undefined}
                  aria-label={c.source === 'arrow' ? (c.label === ARROW ? C.arrowTitle : C.arrowBackTitle) : undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => accept(c)}
                >{c.label}{c.hint && <em className="jc-phrase-hint">{c.hint}</em>}</button>
              ))}
              {/* ── an open Pendenz this sentence already names ──
                  ⚠️ LAST in the row, and never the Tab target. Every other chip here INSERTS TEXT;
                  these change what the entry is. Tab takes the top suggestion, so a Pendenz sitting
                  first would mean a reflex keystroke re-filed the entry instead of completing a
                  name — and both look like «the thing I was about to type» from the corner of an eye.
                  Amber and ringed, the colours of the link chip they produce, so the row shows at a
                  glance which of its chips write words and which one changes the sheet. */}
              {pendenzHits.map((r) => (
                <button
                  key={`p:${r.id}`}
                  className="jc-phrase jc-phrase-pendenz"
                  title={C.linkPendenzTitle}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onLinkPendenz?.({ id: r.id, text: r.text })}
                ><span className="jc-ring" /><span className="jc-phrase-text">{C.noteOnLabel}{r.text}</span></button>
              ))}
            </div>
          )}

          {/* ── what kind of statement it is, whether it has to come back, and what it carries ──
              ONE row under the text (owner pick B «One row», 19.11.2026): the Art track, the ⏱ | □
              track, and ONE «Anhang» button for mic · upload · camera. The media row it replaced
              (Aufnehmen · Datei · Foto) is gone – that was 52px of sheet on the surface that fights
              the keyboard for every row it has, and the compact rung had already shown the clip
              works. None of it may look like a field that has to be filled in before the sentence
              is accepted.
              ⚠️ One look per ROLE (owner pick 6B, 18.11.2026): a CHOICE is a track (`.useg`, the
              Segmented look – not <Segmented> itself: its options cannot carry the keep-the-caret
              mousedown, a word-or-letter label with the word as the name, or a Menu trigger), an
              ACT is a framed plate (`.jc-rec`), and «Erfassen» is the one primary. */}
          <div className="jc-controls">
            <div className="jc-row">
              {/* Art — one of three, «Info» preselected (29.09.2026). «Info» is the ordinary case and
                  prints no marker at all (lib/journalEntry); a tap on the lit one leaves it lit —
                  «Info» is the way back. No «ART» eyebrow: the three words say what they are, and
                  the group keeps the word as its accessible name. */}
              <div className="useg jc-track jc-art" role="group" aria-label={C.typeLabel}>
                {(['info', 'auftrag', 'sofort'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onMouseDown={(e) => { if (phone && document.activeElement === textRef.current) e.preventDefault() }}
                    className={`useg-btn jc-chip jc-type-${t}${entryType === t ? ' on' : ''}`}
                    aria-pressed={entryType === t}
                    // ⚠️ The WORD is the accessible name on every screen — the phone shows the
                    // initial alone, and «I» is not something anybody can be asked to tap.
                    title={C.entryTypes[t]}
                    aria-label={C.entryTypes[t]}
                    onClick={() => pickEntryType(t)}
                  >
                    {/* the word on a tablet or desktop (the 560px card holds «Sofortmassnahme» on one
                        line beside ⏱ □ and the clip) … */}
                    <span className="jc-chip-word">{C.entryTypes[t]}</span>
                    {/* …and the single letter on a phone (owner, 19.11.2026: «on mobile … just with
                        I/A/S»; 15-mobile.css). Taken off the LOCALE's own label, so it is «I · A · S»
                        in German and whatever the other three read in theirs. The selected tone
                        (blue Info, amber Auftrag, red Sofort) and the name carry the rest. */}
                    <span className="jc-chip-letter" aria-hidden>{C.entryTypes[t].charAt(0)}</span>
                  </button>
                ))}
              </div>
              {/* ── ONE «Pendenz» button, ONE menu (owner pick UX journeys B2·40, 25.11.2026) ──
                  It answers a DIFFERENT question than the Art: not what kind of statement this is,
                  but whether it stays open and when it comes back. Folding it in as a fourth Art
                  chip would pretend the four are alternatives.
                  ⚠️ Replaces the two-track ⏱ | □ of 23.08. – «the ring says bleibt offen, the clock
                  says meldet sich», two unlabelled icons. Both walkers found the clock only by
                  trying it and neither read the amber square as «Pendenz». A reminder already
                  implies a Pendenz (setDue/setOpen), so it is one worded button whose menu says the
                  whole model: erinnern in 10 / 30 / 60 min, «Uhrzeit …», «Ohne Erinnern»,
                  «Dringend», «Keine Pendenz», then the «Meldung zu» group (owner, grilling
                  25.11.2026). The ring stays on the button, in the state the menu set – the same
                  box the Verlauf row and the Pendenzen block draw.
                  ⚠️ While writing a MELDUNG the same button carries that mode: the item it reports
                  on is ticked in «Meldung zu», and «Dringend» / «Ohne Erinnern» / «Keine Pendenz»
                  let the link go first – `submit` reads `noteFor` before `pendenz`, so a draft
                  still carrying the link would quietly ignore the choice. It never sets urgency ON
                  the item a Meldung reports on (tried once: it re-ranked the whole Pendenz). A
                  reminder time on a Meldung moves the item's Wiedervorlage (types · reminder.dueAt
                  on a `note`).
                  ⚠️ A MENU, not a strip of chips: a row that unfolds inside the sheet pushes the
                  field it belongs to under the keyboard. The minutes read as a scale, short to
                  long, whichever way the popup opens. */}
              <div className="useg jc-track jc-when">
                <PendenzMenu phone={phone} textRef={textRef} wrapRef={dueWrapRef} buttonRef={dueBtnRef} dueSel={dueSel} noteId={noteOn?.id ?? null}
                  openState={openState} openPendenzen={openPendenzen} canLink={canLink}
                  dueTime={dueAt ? formatTime(new Date(dueAt)) : null} name={pendenzName} on={pendenzActs} />
              </div>
              {/* the one ACT in the row: the paper-clip and its menu (owner pick M9 · A, 17.11.2026,
                  the normal layout since pick B, 19.11.2026). The rows carry glyph + word.
                  ⚠️ NOT while recording: then the lit mic (stop square + seconds) stands here instead
                  – the one way to end a recording never hides behind a menu. A red button with a
                  square and a clock reads as «tap to stop» without a word, as the TopBar's does. */}
              {recording
                ? (
                  <button
                    ref={stopBtnRef}
                    type="button"
                    // the caret and the keyboard stay, as on «Anhang» whose place it took
                    onMouseDown={(e) => { if (phone && document.activeElement === textRef.current) e.preventDefault() }}
                    onClick={(e) => { markHandFocus(document.activeElement === e.currentTarget); void toggleRecord() }}
                    className="jc-rec on" title={C.recordStop} aria-label={C.recordStop}
                  >
                    <span className="tb-stop" /><span className="jc-rec-time">{mic.elapsed}s</span>
                  </button>
                )
                : (
                  <AttachMenu phone={phone} textRef={textRef} buttonRef={attachBtnRef} handFocus={handFocus} disabled={saving} on={attachActs} />
                )}
            </div>
            {/* a recorded clip: its readout on a line of its own under the row */}
            {clip && (
              <span className="jc-clip">
                <button className={`tl-play ${clipPlaying ? 'playing' : ''}`} title={clipPlaying ? C.recordStop : appConfig.copy.play} aria-label={clipPlaying ? C.recordStop : appConfig.copy.play} onClick={toggleClip}><Icon id={clipPlaying ? 'pause' : 'play'} /></button>
                <span className="jc-clip-name">
                  <strong>{C.audioClipLabel}</strong>
                  <em>{clip.secs}s</em>
                </span>
                <button className="jc-clip-x" title={C.discardAudio} aria-label={C.discardAudio} onClick={() => { void askDiscard('audio').then((yes) => { if (yes) discardClip(clip) }) }}><Icon id="close" /></button>
              </span>
            )}
          </div>

          {/* ⚠️ `.file-picker`, never `hidden`: Safari opens a file chooser only for an input it
              actually renders, so `.click()` on a display:none input is a silent no-op on iOS
              (see 02-base.css). Off-screen and transparent, both pickers work on a phone.
              Fixed-positioned, so they are out of the sheet's flow wherever they sit. Out of the
              accessibility tree: the attach menu's «Datei anhängen» and «Foto» rows are the controls. */}
          <input ref={fileRef} type="file" accept="image/*" capture="environment" multiple
            className="file-picker" tabIndex={-1} aria-hidden onChange={onPhotoPicked} />
          <input ref={attachRef} type="file" accept={MEDIA_IMPORT_ACCEPT} multiple
            className="file-picker" tabIndex={-1} aria-hidden onChange={onAttachPicked} />
          {/* THE form warning at the attach row (see `attachWarn`): what did not attach, and why */}
          {attachWarn && (
            <p ref={attachWarnRef} className="form-warn form-warn-amber form-warn-compact jc-attach-warn" role="status">
              <Icon id="warn" /><span className="form-warn-text">{attachWarn.text}</span>
              {attachWarn.skip && (
                <button type="button" className="form-warn-act" onClick={() => fileWithoutRef.current()}>{C.attachOfflineSkip}</button>
              )}
            </p>
          )}
          {imported && (
            <div className="jc-import">
              <div className="jc-import-row">
                <button className={`tl-play ${clipPlaying ? 'playing' : ''}`} title={clipPlaying ? C.recordStop : appConfig.copy.play} aria-label={clipPlaying ? C.recordStop : appConfig.copy.play} onClick={toggleClip}><Icon id={clipPlaying ? 'pause' : 'play'} /></button>
                <span className="jc-import-name">
                  <strong>{C.audioImportLabel}</strong>
                  <em>{imported.name}{imported.durationSec != null ? ` · ${formatAudioDuration(imported.durationSec)}` : ''}</em>
                </span>
                <button className="jc-clip-x" title={C.audioDiscardImport} aria-label={C.audioDiscardImport} onClick={discardImport}><Icon id="close" /></button>
              </div>
              <div className="jc-import-start" ref={importStartRef}>
                <span className="jc-due-label">{C.audioStartLabel}</span>
                {/* THE time field (TimeField · WheelPopover), not a stepper of its own: the same wheels
                    and typed field as every other clock in the app. Committing it counts as the
                    confirmation the gate waits for, as moving the ± did. */}
                <TimeField required value={startHHMM} ariaLabel={C.audioStartLabel}
                  onCommit={(v) => { if (v) { setStartHHMM(v); setStartConfirmed(true) } }} />
                <Chip selected={startConfirmed} icon={<Icon id="check" />} onClick={() => setStartConfirmed(true)}>
                  {C.audioStartConfirm}
                </Chip>
              </div>
              <p className="jc-import-hint">{C.audioStartHint}</p>
            </div>
          )}
          {photos.length > 0 && (
            <div className="jc-photos">
              {photos.map((url) => (
                <div className="jc-photo" key={url}>
                  {/* the session thumbnail, not the camera file (see addPhotos) */}
                  <img src={thumbUrl(url)} alt="" decoding="async" />
                  <button className="jc-clip-x" title={C.discardPhoto} aria-label={C.discardPhoto} onClick={() => void discardPhoto(url)}><Icon id="close" /></button>
                </div>
              ))}
            </div>
          )}
          {/* staged Beilagen: a document has no thumbnail worth showing, so the chip says the two
              things that identify it — the name it was picked under and how big it is. Each one
              keeps its own ✕ (entfernen: nothing has been saved yet). */}
          {files.length > 0 && (
            <div className="jc-files">
              {files.map((f, i) => (
                <span className="jc-file" key={`${f.name}:${i}`}>
                  <Icon id="attach" />
                  {/* «Beilage / Name · Grösse» — the shape .jc-clip and .jc-import already use */}
                  <span className="jc-file-name">
                    <strong>{C.attachLabel}</strong>
                    <em>{f.name} · {fmtFileSize(f.file.size)}</em>
                  </span>
                  <button className="jc-clip-x" title={C.attachDiscard} aria-label={C.attachDiscard} onClick={() => discardFile(i)}><Icon id="close" /></button>
                </span>
              ))}
            </div>
          )}

        </div>
        {/* the send, alone: «Erfassen» is the one thing on this sheet that must never share a row
            with anything else (a 3am mis-tap beside it sends instead of attaching). It stands BELOW the scroller, pinned
            like every sheet's footer: on a short screen the rows scroll, the send never does. */}
        <div className="jc-foot">
          {/* `aria-disabled` while it waits on input (ui-conventions · F2, duck sweep ELEM.4): the tap
              points at what is missing – an imported memo's start time, else the text – instead of
              being swallowed. Only a save in flight (the recording's end, upload, position) is
              natively disabled. */}
          <Button variant="primary" block aria-disabled={!canSend} disabled={saving}
            onClick={canSend ? submit : () => (imported
              ? pointAtField(importStartRef.current)
              : pointAtField(textRef.current, { focus: textRef.current }))}
            icon={saving ? <ShellLoader /> : <Icon id="check" />}>
            {uploading ? C.audioUploading : locating ? C.photoLocating : C.send}
          </Button>
        </div>
      {/* «Uhrzeit …» — the one answer that is not a row in a menu. It opens THE time picker
          (WheelPopover: wheels for a finger, a typed field for a keyboard, a day column) straight
          from the «Pendenz» button. It was a dialog with a ± stepper of its own (owner, 08.10.2026:
          «use our normal picker, to avoid having another one») — one picker, no dialog-in-dialog.
          The popover joins the dismissal guard, so its Esc / outside tap closes only it, never
          the composer underneath. */}
      {exact != null && (
        <WheelPopover
          anchor={exact.anchor}
          initial={(() => {
            const [y, m, d] = exact.day.split('-').map(Number)
            const [h, mi] = exact.hhmm.split(':').map(Number)
            return new Date(y, m - 1, d, h, mi, 0, 0)
          })()}
          // ⚠️ THE DAY, always — not «and if that time is already past, then tomorrow». An Einsatz
          // runs over midnight often enough that the rule was silently right most of the time and
          // silently wrong the rest, on a surface where nobody re-reads what they set. A bounded
          // column (today + the next days, see REMIND_DAYS), not a calendar.
          days={remindDays(exact.day)}
          title={C.dueExactTitle}
          // «Jetzt» is never a Wiedervorlage: it fires the moment it is saved
          noNow
          // what the two together mean, resolved exactly as `resolveDueAt` will resolve them —
          // including the one the wheels make possible: a time that has already gone by.
          // ⚠️ That one BLOCKS «OK» rather than quietly rolling forward: a reminder that fires the
          // second it is saved is not what «22:57» meant, and the fix is one flick of the day.
          note={(v: WheelValue) => {
            const sel = { day: `${v.y}-${pad2(v.mo)}-${pad2(v.d)}`, hhmm: `${pad2(v.h)}:${pad2(v.mi)}` }
            const at = resolveDueAt({ kind: 'at', ...sel })
            return at && Date.parse(at) <= Date.now()
              ? { text: C.duePast, blocks: true }
              : { text: `${dayLabel(sel.day)} · ${sel.hhmm}` }
          }}
          onClose={() => setExact(null)} returnFocus={dueBtnRef}
          onCommit={(v: WheelValue) => {
            setExact(null)
            setDue({ kind: 'at', day: `${v.y}-${pad2(v.mo)}-${pad2(v.d)}`, hhmm: `${pad2(v.h)}:${pad2(v.mi)}` })
          }}
        />
      )}
    </Overlay>
  )
}

/** one row of the «Pendenz» menu: the ring in the state it stands for, the words, and a tick when
 *  it is the state the switch is in right now. */
const menuRow = (state: 0 | 1 | 2, label: string, active: boolean) => (
  <>
    <span className="jc-menu-ring" data-state={state}>{state === 2 && <span className="jc-bang" />}</span>
    <span className="jc-menu-label">{label}</span>
    {active && <Icon id="check" />}
  </>
)
/** …and a reminder row of the same menu, laid out the same way so the rows share one axis:
 *  a leading slot (empty for the plain minute rows), the words, a tick when it is the choice. */
const dueRow = (lead: ReactNode, label: string, active: boolean) => (
  <>
    <span className="jc-menu-ring jc-menu-lead">{lead}</span>
    <span className="jc-menu-label">{label}</span>
    {active && <Icon id="check" />}
  </>
)

/** a press on a control beside the field keeps the caret and the keyboard on a phone */
const keepCaret = (phone: boolean, textRef: RefObject<HTMLTextAreaElement | null>) => (e: React.MouseEvent) => {
  if (phone && document.activeElement === textRef.current) e.preventDefault()
}

/** The «Pendenz» button and its menu (the composer's row, B2·40 – the WHY is at its mount).
 *  ⚠️ `memo` with plain values and stable handlers (useStableHandlers): inline, its two Base UI
 *  layers re-rendered on every keystroke of the sentence (KP phone, 29.11.2026: 28 components a
 *  key for both menus). `dueTime` and `name` are strings, so a ticking «+10 min» moves them only
 *  when the minute shown changes. */
const PendenzMenu = memo(function PendenzMenu({ phone, textRef, wrapRef, buttonRef, dueSel, noteId, openState, openPendenzen, canLink, dueTime, name, on }: {
  phone: boolean
  textRef: RefObject<HTMLTextAreaElement | null>
  /** the button's wrapper – what the «Uhrzeit …» wheels anchor to */
  wrapRef: RefObject<HTMLSpanElement | null>
  buttonRef: RefObject<HTMLButtonElement | null>
  dueSel: DueSel
  /** the Pendenz this sheet writes a Meldung on, if it does */
  noteId: string | null
  openState: 0 | 1 | 2
  openPendenzen: readonly Pick<OpenReminder, 'id' | 'text' | 'urgent'>[]
  canLink: boolean
  /** the reminder's time on the button, formatted; null = none */
  dueTime: string | null
  name: string
  on: { due: (sel: DueSel) => void; exact: () => void; noRemind: () => void; urgent: () => void; notOpen: () => void; link: (r: { id: string; text: string }) => void }
}) {
  const C = appConfig.copy.journal
  const noteOn = noteId !== null
  return (
    <span className="jc-openwrap" ref={wrapRef}>
      <Menu
        keepFocusRef={phone ? textRef : undefined}
        side="bottom"
        align="end"
        popupClassName="rp-print-menu jc-pendenz-menu"
        itemClassName={() => 'rp-print-menu-item'}
        items={[
          { kind: 'head' as const, label: C.pendenzRemindHead },
          ...C.reminderChips.map((n) => ({
            label: dueRow(null, fillTemplate(C.pendenzRemindMins, { n }), dueSel?.kind === 'in' && dueSel.mins === n),
            onClick: () => on.due({ kind: 'in', mins: n }),
          })),
          { label: dueRow(<Icon id="clock" />, C.reminderExact, dueSel?.kind === 'at'), onClick: on.exact },
          { kind: 'sep' as const },
          { label: menuRow(1, C.pendenzNoRemind, !noteOn && openState === 1 && !dueSel), onClick: on.noRemind },
          { label: menuRow(2, C.pendenzUrgent, !noteOn && openState === 2), onClick: on.urgent },
          { kind: 'sep' as const },
          { label: menuRow(0, C.pendenzNotOpen, !noteOn && openState === 0), onClick: on.notOpen },
          // the open items in the order the Pendenzen block itself uses: dringend first,
          // then the oldest. An item shows ITS OWN urgency, the block's red.
          ...((noteOn || canLink) && openPendenzen.length
            ? [
              { kind: 'head' as const, label: C.linkPendenzTitle },
              ...openPendenzen.map((r) => ({
                label: menuRow(r.urgent ? 2 : 1, r.text, r.id === noteId),
                onClick: () => on.link(r),
              })),
            ]
            : []),
        ]}
        // ⚠️ The button IS the trigger: Base UI's own trigger toggles, and a second press
        // on an anchor beside it counted as an OUTSIDE press, closed the menu and the click
        // handler opened it again on the same tap.
        trigger={(
          <button
            ref={buttonRef}
            type="button"
            onMouseDown={keepCaret(phone, textRef)}
            className="useg-btn jc-open"
            data-state={noteOn ? 1 : openState}
            title={name}
            aria-label={name}
          >
            {/* ⚠️ Not the `warn` triangle. A triangle's optical centre sits below its
                bounding box, so inside a ring it reads as hanging — and a triangle inside
                a circle is two outlines fighting at 21px. Solid disc + a drawn bang. */}
            <span className="jc-ring">{openState === 2 && !noteOn && <span className="jc-bang" />}</span>
            <span className="jc-open-word">{C.pendenzButton}</span>
            {/* the time itself on the button: «meldet sich» without «wann» is the half of
                the answer nobody can act on */}
            {dueTime && <span className="jc-due-badge">{dueTime}</span>}
          </button>
        )}
      />
    </span>
  )
})

/** The paper-clip and its «Anhang» menu (the composer's row – the WHY is at its mount). `memo`
 *  for the same reason as PendenzMenu: inline it re-rendered on every keystroke. */
const AttachMenu = memo(function AttachMenu({ phone, textRef, buttonRef, handFocus, disabled, on }: {
  phone: boolean
  textRef: RefObject<HTMLTextAreaElement | null>
  buttonRef: RefObject<HTMLButtonElement | null>
  /** the menu was opened by a hand on the button (not the keyboard): «Aufnehmen» keeps its focus */
  handFocus: boolean
  /** the entry is being filed: what is added now would not be in it, and the sheet closes over it */
  disabled: boolean
  on: { record: () => void; upload: () => void; photo: () => void; opened: () => void }
}) {
  const C = appConfig.copy.journal
  return (
    <Menu
      keepFocusRef={phone ? textRef : undefined}
      onOpenChange={(open) => { if (open) on.opened() }}
      side="top"
      align="end"
      popupClassName="rp-print-menu jc-pendenz-menu jc-attach-menu"
      itemClassName={() => 'rp-print-menu-item'}
      items={[
        { label: dueRow(<Icon id="mic" />, C.record, false), onClick: on.record, keepsFocus: handFocus },
        // ONE picker for everything that already exists as a file — a picture from the
        // gallery, an externally recorded memo, the PDF the Eigentümer just sent. What
        // was picked decides where it lands (lib/audioImport · classifyPick).
        { label: dueRow(<Icon id="upload" />, C.attachUpload, false), onClick: on.upload },
        { label: dueRow(<Icon id="cam" />, C.photo, false), onClick: on.photo },
      ]}
      trigger={(
        <button
          ref={buttonRef}
          type="button"
          disabled={disabled}
          // the caret and the keyboard stay, as on the «Pendenz» button beside it
          onMouseDown={keepCaret(phone, textRef)}
          className="jc-rec jc-attach" title={C.attachMenu} aria-label={C.attachMenu}
        ><Icon id="attach" /></button>
      )}
    />
  )
})
