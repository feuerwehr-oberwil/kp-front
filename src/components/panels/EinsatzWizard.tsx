import { useAddressSearch } from '../../lib/karte/useAddressSearch'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAttempt } from '../../lib/useAttempt'
import { Icon } from '../../lib/icons'
import { LoadingStatus, ShellLoader } from '../ShellLoader'
import { confirmDialog, toast } from '../../lib/ui'
import { locateBlockedText } from '../../lib/permissionPath'
import { ApiError } from '../../lib/api'
import { MapPicker } from '../MapPicker'
import { DateTimeField } from '../TimeField'
import { Combo } from '../Combo'
import { Segmented } from '../Segmented'
import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import { newId } from '../../lib/ids'
import { fmtDistance, fmtLV95, haversineM } from '../../lib/geo'
import { parseCoordinate } from '../../lib/coordParse'
import { pickerObjects, usePickerObjects } from '../../lib/karte/usePickerObjects'
import { incidentCategories, isDemoMode, shortAddress } from '../../lib/deploymentConfig'
import {
  createIncident,
  geocodeReverse,
  geocodeSearch,
  getIncident,
  patchIncident,
  type GeoHit,
  type IncidentCreate,
  type IncidentFull,
  type AlarmUpdateField,
  type IncidentMeta,
  type KpRueckLink,
  type ObjectWithPlans,
} from '../../lib/incidents'
import { Modal, realCoord } from './_shared'
import { ListGroup, ListRow } from '../ListRow'
import { CoordHitRow } from '../CoordHitRow'
import { pointAtField } from '../../lib/pointAtField'
import { objectPicklistSub, splitAddress } from '../../lib/karte/places'
import { useOnline } from '../../lib/useOnline'
import { clearDraft, draftOwner, keepDraft, readDraft } from '../../lib/draftKeep'
import { markNew } from '../../lib/alarmUpdate'
import { Button } from '../Button'
import { KpRueckLine } from './KpRueckLine'
import { MeldungSpans } from '../Meldeleiste'
import { defuseAutofill, typingFieldProps } from '../../lib/typingField'
import { serverNowIso } from '../../lib/serverClock'

// --- Einsatz eröffnen / Einsatzdaten korrigieren -------------------------------------
// `ix` (appConfig.copy.intake) is read inside each function below rather than captured at
// module-load, so the locale resolved at boot (config/copy) applies.
//
// Two jobs, one panel: a blank MANUAL create (four location methods, all on the address field —
// ONE list under it for the typed objects, addresses and coordinates · map-pick · «Hier» GPS), and correcting an
// EXISTING incident in place. There is
// no third «take the alarm» mode any more: an alarm opens its Einsatz on arrival (2026-08-02),
// so this panel is where the expert fixes what the dispatch got wrong — Stichwort, Kategorie,
// Priorität, Ort — with the crew already on the map instead of waiting behind a wizard.
// Taking a dispatch address replaces its pin as one edit. A manual location pick outranks any
// pending lookup, and a miss leaves the record explicitly unlocated.

// Single guided panel — see the note above. 3am tenet: nothing hidden, nothing to memorise,
// everything correctable, before or after the incident is born.
/** The subset of `next` that actually differs from `seed`.
 *
 *  `text` is compared too, but only when it is present in `next` — the fetch guard already keeps
 *  it out of the body when the existing Meldungstext could not be read, and an absent key here
 *  has to stay absent rather than becoming "changed to undefined".
 *
 *  Timestamps are compared as INSTANTS, not strings: the field round-trips through a formatter
 *  that drops seconds, so `2026-08-02T14:41:37Z` comes back as `…14:41:00` and a plain !==
 *  would call every save a change to the Alarmzeit — which is the bug this exists to prevent.
 *  Same-minute counts as untouched; a real edit moves the minute.
 */
export function changedOnly(next: Record<string, unknown>, seed: Record<string, unknown> | null): Record<string, unknown> {
  if (!seed) return next
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(next)) {
    if (!(k in seed)) { out[k] = v; continue } // e.g. `text`, which has no seed
    const before = seed[k]
    if (k === 'started_at') {
      const a = typeof v === 'string' ? Date.parse(v) : NaN
      const b = typeof before === 'string' ? Date.parse(before) : NaN
      if (Number.isFinite(a) && Number.isFinite(b) && Math.floor(a / 60_000) === Math.floor(b / 60_000)) continue
    }
    if (v !== before) out[k] = v
  }
  if (('lng' in out || 'lat' in out) && 'lng' in next && 'lat' in next) {
    // The map pin is one location even when only one axis moved.
    out.lng = next.lng
    out.lat = next.lat
  }
  return out
}

/** An instant as ISO, or undefined when there is none to read. */
const asIso = (v: string | undefined): string | undefined => {
  const t = v ? Date.parse(v) : NaN
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined
}

/** What was typed when the sheet closed by anything but «Abbrechen» or a save (lib/draftKeep).
 *  `text` and `alarmiertAt` ride only once the operator set them: the Alarmmeldung of an edit is
 *  fetched and the Alarmzeit of a create is «now» – neither may come back stale. */
type WizardFields = {
  title: string
  address: string
  kategorie: string | null
  coord: [number, number] | null
  /** A taken address (`tookDispatchAddress`) was left without a pin. */
  clearPin?: boolean
  isExercise: boolean
  text?: string
  alarmiertAt?: string
}
/** the part of a draft that is TEXT – what lib/draftKeep holds, and for a new Einsatz mirrors to
 *  the browser's storage so it survives a reload (owner call C2, 17.11.2026) */
type WizardText = Omit<WizardFields, 'coord'> & {
  awaitingAddressPin?: true; tookDispatchAddress?: true
  /** the operator chose the point (`placedPin`) / the form geocoded a taken address (`guessedPin`) */
  placedPin?: true; guessedPin?: true
  /** what a new Einsatz was first sent with (`sent`) */
  sent?: SentCreate
}
/** The first create a form sent. A picked pin is not in it (it may be the device's own position, and
 *  a draft reaches the browser's storage): `keptCoord` holds that for this page. */
type SentCreate = Omit<IncidentCreate, 'lng' | 'lat'> & { id: string; lng?: null; lat?: null }

/** Only an explicitly changed pin accompanies this exact text draft in memory. A reload,
 * cancel or incident switch drops the association; a title-only correction uses the latest server pin. */
const keptCoord = new WeakMap<WizardText | SentCreate, [number, number]>()

/** Whether `now` differs from what the sheet opened with – then there is a draft to keep. */
function wizardChanged(now: WizardFields, opened: WizardFields): boolean {
  const same = now.title === opened.title && now.address === opened.address
    && now.kategorie === opened.kategorie && now.isExercise === opened.isExercise
    && now.coord?.[0] === opened.coord?.[0] && now.coord?.[1] === opened.coord?.[1]
    && !now.clearPin && now.text === undefined && now.alarmiertAt === undefined
  return !same
}

/** «Alarm neu: …» beside a field a pending «Alarm aktualisiert» changes (Banners ·
 *  AlarmUpdateBanner → «Bearbeiten»): one tap puts the alarm's value into the field – saving stays
 *  the operator's. The address hint sits above its input so the suggestions cannot hide it.
 *  Gone once the field holds it. */
function AlarmNew({ field, value, onTake }: { field: AlarmUpdateField | undefined; value: string; onTake: (v: string) => void }) {
  const alarm = field?.alarm
  if (alarm == null || alarm.trim() === value.trim()) return null
  const C = appConfig.copy.intake.alarmUpdate
  return (
    <div className="ip-alarm-new">
      <span>{C.alarmNew} <MeldungSpans text={markNew(field?.current ?? '', alarm)} /></span>
      <Button onClick={() => onTake(alarm)}>{C.take}</Button>
    </div>
  )
}

export function EinsatzWizard({ edit, kpRueckLink, nearCoord, onClose, onCreated }: {
  /** existing incident to correct in place (PATCH) instead of creating; null = manual create */
  edit?: IncidentMeta | null
  /** the live link of `edit` to its card in KP Rück, as the list has it now */
  kpRueckLink?: KpRueckLink | null
  /** current incident coord, used to rank the object library by proximity */
  nearCoord?: [number, number] | null
  onClose: () => void
  onCreated: (inc: IncidentFull) => void
}) {
  const ix = appConfig.copy.intake // read per-render so the resolved locale applies
  // a pending «Alarm aktualisiert» offers the alarm's value beside each field it changes
  const alarmNew = (f: AlarmUpdateField['field']) => edit?.alarm_update?.fields.find((x) => x.field === f)
  // ⚠️ An outside tap, a swipe down, Esc or the ✕ close this sheet, and they used to take the
  // address, Stichwort, Kategorie, Alarmzeit and Alarmmeldung with them (sweep 09.11.2026, UX.5).
  // What differs from what the sheet opened with is kept like the composer's draft and seeds the
  // next open – per Einsatz when correcting. «Abbrechen» and a save are what drop it. A correction's
  // close SAVES (see `dismiss`); the draft then only holds what could not be saved yet.
  const draftKey = `einsatz-wizard:${edit?.id ?? 'new'}`
  const [draft] = useState(() => readDraft<WizardText | null>(draftKey, null))
  const [title, setTitle] = useState(draft?.title ?? edit?.title ?? '')
  const [address, setAddress] = useState(draft?.address ?? edit?.address ?? '')
  // Alarmmeldung (= incident.text). On edit it's fetched from the incident below
  // (IncidentMeta carries no text). `textReady` guards the PATCH so a save before the fetch
  // lands can't blank an existing Meldungstext.
  const [text, setText] = useState(draft?.text ?? '')
  const fetchedText = useRef('')
  /** the number of the latest Einsatzort choice – see `newPlace` */
  const placeSeq = useRef(0)
  const textTouched = useRef(draft?.text !== undefined)
  const [textReady, setTextReady] = useState(!edit)
  // Alarmierungszeit (= incident.started_at): correctable in edit mode, and settable on
  // MANUAL create so a fully analog incident (no Divera) can be nachgetragen days later
  // with its real alarm time — that timestamp is what a website/statistics feed reads.
  // Defaults to now, so live creation needs no interaction. Held as ISO like every Rapport time
  // (TimeField · DateTimeField); a draft kept before 12.11.2026 holds a datetime-local string,
  // which `asIso` reads as the same local instant.
  const [openedAlarm] = useState(() => edit ? edit.started_at : serverNowIso())
  // a draft's cleared time stays cleared: the server stamps an omitted one (Sol r2 S1 on kp-front-7)
  const [alarmiertAt, setAlarmiertAt] = useState(() => draft?.alarmiertAt === '' ? '' : asIso(draft?.alarmiertAt) ?? openedAlarm)
  // ⚠️ …and once a create was SENT, the time it sent is the Alarmierungszeit, touched or not
  // (Astra hunt kp-front-7, 12.12.2026): «Server nicht erreichbar», a reload, and the draft came
  // back with a fresh «now» – the retry filed the wait as the alarm time.
  const sentAlarm = useRef(false)
  // …and what it sent: a retry after a lost answer and a restart goes out under the same id, so it
  // opens no second Einsatz, and says what the person changed since
  const sent = useRef(draft?.sent)
  // a NEW Einsatz's category defaults to the first VKF type (Brandbekämpfung) so the dropdown is
  // never empty; the list is the server's (`categoryLabels`), the option text translated per
  // locale. A correction opens on the stored one, none included: the default was written into an
  // Einsatz that had none by any save, and since a close saves, by a bare open and close (Sol
  // review 29.11.2026)
  const kategorien = incidentCategories()
  const kategorieText = (k: string) => ix.kategorienLabels[k] ?? k
  const openedKategorie = edit ? edit.type ?? null : kategorien[0] ?? null
  const [kategorie, setKategorie] = useState<string | null>(draft ? draft.kategorie : openedKategorie)
  // Priorität has NO control any more (18.09.2026): it is inferred from the alarm keywords and
  // nobody was correcting it here — a field on the intake form that only ever repeated a guess.
  // The value itself is untouched: an existing incident keeps whatever it carries (so the diff
  // below never reports a change), and a manual create sends none, which the backend derives.
  const priority = edit ? (edit.priority === 'HIGH' ? 'HIGH' : 'LOW') : null
  // [lng, lat] resolved location (object / address hit / map-pick / the alarm's own coord)
  // `tookDispatchAddress`: the address was taken over whole, off the dispatch or off an object without
  // a position, so an edit saves its pin with it, «none» included.
  // A dismissed lookup restarts from its address text. A settled miss keeps only clearPin.
  const [lookupAddress, setLookupAddress] = useState<string | null>(draft?.awaitingAddressPin ? draft.address : null)
  const [tookDispatchAddress, setTookDispatchAddress] = useState(!!(draft?.tookDispatchAddress || draft?.clearPin || draft?.awaitingAddressPin))
  const [coord, setCoord] = useState<[number, number] | null>(() =>
    (draft && keptCoord.get(draft)) ?? (draft?.clearPin ? null : realCoord(edit?.lng, edit?.lat)),
  )
  // The operator chose the point here (map, «Hier», an address hit, an object). That is their pin
  // even on the coordinate the Einsatz already had: the save sends it, so the server stops
  // treating a guessed pin as a guess (backend · Incident.address_pin; Sol S5, 13.12.2026).
  const [placedPin, setPlacedPin] = useState(!!draft?.placedPin)
  // …and the opposite: the point is the form's own first hit for a dispatch address it took. The
  // save says so (`address_pin: 'guess'`), so the server drops it when the alerting system finds
  // no hit fitting that address, before or after the save (Sol r2, 13.12.2026).
  const [guessedPin, setGuessedPin] = useState(!!draft?.guessedPin)
  // Übung — stats-excluded + deletable. A Probealarm that opened itself gets retro-tagged here.
  const [isExercise, setIsExercise] = useState(draft?.isExercise ?? !!edit?.is_exercise)
  const [busy, setBusy] = useState(false)
  /** what the sheet opened with – frozen like `seed`: the draft is «what the operator changed» */
  const [opened] = useState<WizardFields>(() => ({
    title: edit?.title ?? '', address: edit?.address ?? '', kategorie: openedKategorie,
    coord: realCoord(edit?.lng, edit?.lat), isExercise: !!edit?.is_exercise,
  }))
  /** what the form holds now, as a draft keeps it */
  const formNow = useCallback((): WizardText => ({
    title, address, kategorie, isExercise, clearPin: tookDispatchAddress && !coord,
    tookDispatchAddress: tookDispatchAddress || undefined,
    placedPin: placedPin || undefined, guessedPin: guessedPin || undefined,
    awaitingAddressPin: lookupAddress ? true : undefined,
    text: textTouched.current ? text : undefined,
    alarmiertAt: alarmiertAt !== openedAlarm || sentAlarm.current ? alarmiertAt : undefined,
    sent: sent.current,
  }), [title, address, kategorie, isExercise, tookDispatchAddress, placedPin, guessedPin, coord, lookupAddress, text, alarmiertAt, openedAlarm])
  /** did the operator change anything since the sheet opened – the draft's and the close's test */
  const touched = useCallback((fields: WizardText) => tookDispatchAddress || placedPin || wizardChanged({ ...fields, coord }, opened),
    [tookDispatchAddress, placedPin, coord, opened])
  useEffect(() => {
    const fields = formNow()
    if (touched(fields)) {
      keepDraft(draftKey, fields)
      if (coord && (tookDispatchAddress || placedPin || coord[0] !== opened.coord?.[0] || coord[1] !== opened.coord?.[1])) keptCoord.set(fields, coord)
    } else clearDraft(draftKey)
  }, [formNow, touched, tookDispatchAddress, placedPin, coord, opened.coord, draftKey])
  // closing drops every answer still on its way (placeSeq): a late «Hier» fix must not open the
  // move confirm over whatever the operator went on to do
  const close = () => { placeSeq.current++; onClose() }
  /** «Abbrechen»: the deliberate way out, so the draft goes too */
  const cancel = () => { clearDraft(draftKey); close() }
  // the Alarmmeldung fetch FAILED — the textarea is disabled and says so, and `text` stays out of
  // the PATCH body, so a save cannot blank what could not be read (see the fetch below)
  const [textFailed, setTextFailed] = useState(false)
  const { attempt: textAttempt, again: readTextAgain } = useAttempt(textFailed)

  /** What the incident looked like when this panel opened — the baseline the save diffs against
   *  (see submit). Frozen on mount on purpose: it is «what the operator started from», so a
   *  background sync landing mid-edit must not quietly widen or narrow what the save writes. */
  const seed = useRef(edit ? {
    title: edit.title ?? '',
    type: edit.type ?? null,
    priority: edit.priority === 'HIGH' ? 'HIGH' : 'LOW',
    address: edit.address ?? null,
    started_at: edit.started_at ?? null,
    is_exercise: !!edit.is_exercise,
    lng: realCoord(edit.lng, edit.lat)?.[0] ?? null,
    lat: realCoord(edit.lng, edit.lat)?.[1] ?? null,
  } as Record<string, unknown> : null).current

  // THE list under the address field (owner 15.11.2026, round 2: «objekt oder adresse suchen
  // should just be in-line with the normal search bar»): typing shows the matching Feuerwehrpläne
  // objects AND the geocoder's addresses in one menu, objects first – the Karte & Objekte search
  // is the model (karte/KarteSearch). The object picker's own search field and fold are gone, and
  // so is the «Aus Plänen» button (owner, 15.11.2026: «the map and current location are enough») –
  // an object is found by typing its name or address, like everywhere else.
  const [menu, setMenu] = useState<'closed' | 'typing'>('closed')
  const online = useOnline()
  const addrOpen = menu !== 'closed'
  const { state: addressState, list: hits } = useAddressSearch(addrOpen && !parseCoordinate(address) ? address.trim() : '', online, coord ?? nearCoord ?? null)
  const addrFailed = addressState === 'error'
  const closeMenu = () => setMenu('closed')
  // ⚠️ The menu has to CLOSE on an outside tap, the way Combo does. Nothing but picking a hit
  // ever closed it, so in edit mode — where the field is prefilled — merely tapping in to fix a
  // typo opened a 220px list over the Stichwort field below it.
  // The next tap anywhere in that band landed on an address row and silently rewrote the address
  // AND the coordinate. Esc closes the menu before the sheet, so the way out is not «discard
  // every edit».
  const addrRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!addrOpen) return
    const onDown = (e: PointerEvent) => {
      if (!addrRef.current?.contains(e.target as Node)) closeMenu()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()   // the sheet's own Esc must not fire and throw the edits away
      closeMenu()
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [addrOpen])

  // the object library, loaded while the menu is open (null = not here yet)
  const { data: objects } = usePickerObjects(addrOpen, coord ?? nearCoord)

  // map picker (self-contained — works with no active incident yet)
  const [mapOpen, setMapOpen] = useState(false)
  useEffect(() => {
    if (!lookupAddress) return
    let current = true
    const seq = placeSeq.current
    void geocodeSearch(lookupAddress).then((hits) => {
      if (current && seq === placeSeq.current && hits[0]) { setCoord([hits[0].lng, hits[0].lat]); setGuessedPin(true) }
    }).catch(() => { /* no match or offline: the address stays explicitly unlocated */ })
      .finally(() => { if (current) setLookupAddress(null) })
    return () => { current = false }
  }, [lookupAddress])

  // «Hier» — the PRIMARY location method: the EL usually stands at (or near) the Einsatzort,
  // so one tap takes a GPS fix; object library / map pick are the fallbacks for elsewhere
  const [locating, setLocating] = useState(false)
  // «Hier» found no position: said in the form's warning slot under the address (toast diet,
  // 17.11.2026 – a refusal inside an open form is said at the field), for as long as the
  // coordinate it failed to replace still stands. Any new coordinate (address hit, map, object)
  // or the next «Hier» press ends it.
  const [hereFailed, setHereFailed] = useState<{ at: [number, number] | null; blocked?: boolean } | null>(null)
  // ⚠️ On an EXISTING Einsatz «Hier» always asks first. It is the largest button in the panel
  // and it moves the Einsatzort to wherever the device is standing — and the panel is most often
  // opened from the Magazin, hours later, to fix an address. One mis-tap moved the incident to
  // the station and took the map, the Kroki framing, the offline tile box and the nearest-object
  // plan surfacing with it, silently. Creating is untouched: there is nothing to move yet.
  const confirmMove = async (c: [number, number]): Promise<boolean> => {
    const from = realCoord(edit?.lng, edit?.lat)
    if (!edit || !from) return true
    return confirmDialog({
      title: ix.moveConfirmTitle,
      message: fillTemplate(ix.moveConfirmMsg, { d: fmtDistance(haversineM(from, c)) }),
      confirmLabel: ix.moveConfirmBtn,
    })
  }
  // ⚠️ Every choice of the Einsatzort gets a number, and an answer that arrives for an older one
  // is dropped (hunt 24.11.2026, frontend-state F2): «Hier» pressed, then an object picked while
  // the GPS was still looking – the late fix replaced the object's coordinate, and the Einsatz
  // opened where the phone stood. A newer choice also ends the «sucht…» state of the old one.
  // (`placeSeq` is declared with the form's other refs, above its first reader.)
  const newPlace = () => { setLocating(false); return ++placeSeq.current }
  const useHere = () => {
    if (locating) return
    // blocked says where to allow it (lib/permissionPath, rare-user round F9)
    const failed = (err?: GeolocationPositionError) => setHereFailed({ at: coord, blocked: err?.code === 1 })
    if (!navigator.geolocation) { failed(); return }
    setHereFailed(null)
    // not a choice yet (no newPlace): a pending dispatch lookup may still land – only the fix the
    // operator accepts replaces it (applyPicked). Any choice made meanwhile drops this fix.
    const seq = placeSeq.current
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (p) => {
        if (seq !== placeSeq.current) return
        setLocating(false)
        const c: [number, number] = [p.coords.longitude, p.coords.latitude]
        void confirmMove(c).then((ok) => { if (ok && seq === placeSeq.current) applyPicked(c) })
      },
      (err) => { if (seq !== placeSeq.current) return; setLocating(false); failed(err) },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    )
  }

  // a coordinate from the map picker → set it and reverse-geocode the address (so a
  // map-click fills the nearest registered address, not just bare coords)
  const applyPicked = (c: [number, number]) => {
    const seq = newPlace()
    setLookupAddress(null); setCoord(c); setPlacedPin(true); setGuessedPin(false); setMapOpen(false); closeMenu()
    // ⚠️ Fills a BLANK address only — the same rule the Rapport uses for the Kroki-seeded
    // Einsatzleiter. A nudge of the map pin used to overwrite an address somebody had just
    // typed by hand, and a typed address is a statement; a reverse-geocode is a guess.
    geocodeReverse(c[1], c[0])
      .then((hit) => { if (hit?.label && seq === placeSeq.current) setAddress((a) => (a.trim() ? a : hit.label)) })
      .catch(() => {})
  }

  const typed = address.trim()
  const shownObjects = useMemo(() => typed.length < 2 ? [] : pickerObjects(objects, typed, coord ?? nearCoord),
    [objects, typed, coord, nearCoord])

  // Edit mode: pull the incident's Meldungstext (Alarmmeldung) — it isn't in IncidentMeta.
  useEffect(() => {
    if (!edit) return
    let alive = true
    getIncident(edit.id)
      .then((full) => {
        if (!alive) return
        fetchedText.current = full.text ?? ''
        if (!textTouched.current) setText(fetchedText.current)
        setTextReady(true)
        setTextFailed(false)
      })
      // ⚠️ NOT setTextReady(true). The guard exists so a save before the fetch lands cannot
      // blank an existing Meldungstext — and the failure path is exactly when that matters:
      // on a bad connection `text` is still '' and the PATCH would write null over the
      // dispatch message the Rapport prints as «Alarmmeldung». Left false, the field stays
      // out of the body entirely and the textarea says why.
      .catch(() => { if (alive) setTextFailed(true) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit?.id, textAttempt])

  const pickHit = (h: GeoHit) => {
    newPlace()
    setLookupAddress(null); setAddress(h.label); setCoord([h.lng, h.lat]); setPlacedPin(true); setGuessedPin(false); closeMenu()
  }
  /** typed coordinates picked: the point is the Einsatzort, and «Adresse» holds its LV95 as the app
   *  prints it (owner pick, 24.12.2026) – a place without an address still has a text in the lists
   *  and the Rapport, offline too. The crew can type a better text over it. */
  const pickCoord = (c: [number, number]) => {
    newPlace()
    setLookupAddress(null); setAddress(fmtLV95(c[0], c[1])); setCoord(c); setPlacedPin(true); setGuessedPin(false); closeMenu()
  }
  /** The form takes over an address whole: its own point, or the address is looked up for one. */
  const locateAddress = (taken: string, c: [number, number] | null) => {
    setCoord(c)
    setPlacedPin(false); setGuessedPin(false) // not the operator's point – the lookup may make it a guess
    setTookDispatchAddress(true)
    setLookupAddress(c ? null : taken)
  }
  const pickObject = (o: ObjectWithPlans) => {
    newPlace()
    setLookupAddress(null)
    if (!title.trim()) setTitle(o.name)
    if (o.address) setAddress(o.address)
    if (o.lng != null && o.lat != null) { setCoord([o.lng, o.lat]); setPlacedPin(true); setGuessedPin(false) }
    // no position on the object: the pin of the place before must not stand beside its address
    else if (o.address) locateAddress(o.address, null)
    closeMenu()
  }

  // «Eröffnen» must never be a dead-end: after the primary «Hier»/GPS path the title is often
  // blank, which used to leave the button disabled with no hint. Fall back to the address
  // short-form, then the category label (set once the config has loaded) — a sensible incident name.
  // ⚠️ CREATE only. On an existing Einsatz the fallback is a silent rename: select-all in the
  // Stichwort field and, before a character is typed, the panel has already resolved a title —
  // save and «Gebäudebrand Schulhaus» becomes «Schulstrasse 4». Correcting is not creating; a
  // blank field there means «I am mid-edit», so the save waits instead of inventing a name.
  const effectiveTitle = edit
    ? title.trim()
    : title.trim() ||
      (address.trim() ? shortAddress(address.trim()) ?? '' : '') ||
      (kategorie ? kategorieText(kategorie) : '')
  // Demo: a visitor may explore the whole wizard, but actually opening a new Einsatz is blocked
  // (it would write to the shared backend). Editing the demo incident stays fully open.
  const demoBlocked = isDemoMode() && !edit
  const titleRef = useRef<HTMLLabelElement>(null)
  const demoRef = useRef<HTMLParagraphElement>(null)
  const alarmRef = useRef<HTMLLabelElement>(null)
  /** `dismissing`: a close that saves (`dismiss`) – one that cannot save closes into the draft */
  const submit = async (dismissing = false) => {
    if (busy) return
    // Blocked — the Stichwort (an edit with it emptied) or the demo: the button stays tappable
    // and points at what holds it back (lib/pointAtField); a grey «Speichern» with a «*» somewhere
    // above it said nothing. `busy` stays a native disabled: that press is in flight.
    if (!effectiveTitle) {
      if (dismissing) { close(); return }
      pointAtField(titleRef.current, { focus: titleRef.current?.querySelector('input') }); return
    }
    if (demoBlocked) { pointAtField(demoRef.current); return }
    // a correction whose Alarmzeit was cleared: no save at all, by «Speichern» or a close – the
    // rest written alone would drop the cleared time silently (lead's Sol check, #906). The sheet
    // stays and points at the field.
    if (edit && alarmiertAt !== openedAlarm && !asIso(alarmiertAt)) { pointAtField(alarmRef.current); return }
    // The save waits for no position: an address still looked up goes out without a pin. What arrives
    // from here on is dropped – that hit, and a «Hier» fix that would open the move confirm.
    placeSeq.current++
    setBusy(true)
    // A correction writes the Alarmmeldung only when this operator actually changed it.
    const full = {
      title: effectiveTitle,
      type: kategorie,
      ...(priority ? { priority } : {}),
      address: address.trim() || null,
      ...(textReady && (!edit || (textTouched.current && text.trim() !== fetchedText.current.trim()))
        ? { text: text.trim() || null } : {}),
      ...(asIso(alarmiertAt) ? { started_at: asIso(alarmiertAt) } : {}),
      is_exercise: isExercise,
      // An accepted address without a usable pin clears the old pair.
      ...(coord ? { lng: coord[0], lat: coord[1] } : tookDispatchAddress ? { lng: null, lat: null } : {}),
    } satisfies IncidentCreate
    // ⚠️ On EDIT, send only what actually changed. The full body re-wrote eight fields every
    // time, including three the operator may never have looked at — and `started_at` is the
    // expensive one: it is seeded through a formatter that drops seconds, and the backend stamps
    // `started_at_source = "manual"` whenever it arrives. So fixing a typo in the address rounded
    // a 03:14:37 alarm to 03:14:00 and told the statistics consumer a human had asserted the
    // time. A null `type`/`priority` was likewise invented into a value the backend deliberately
    // derives itself. Diffing also shrinks the last-write-wins window to the touched fields.
    const patch = edit ? changedOnly(full, seed) : null
    // Taking the dispatch explicitly selects this whole location. Another tablet may have
    // moved its pin since opening, even when both chosen coordinates equal the original ones.
    if (patch && tookDispatchAddress) {
      Object.assign(patch, { address: full.address, lng: coord?.[0] ?? null, lat: coord?.[1] ?? null },
        guessedPin && coord ? { address_pin: 'guess' as const } : {})
    }
    // …and so does a point the operator placed, even on the coordinate it already had (`placedPin`)
    else if (patch && placedPin && coord) Object.assign(patch, { lng: coord[0], lat: coord[1] })
    // nothing was touched — closing is the honest outcome, and it skips a write that would
    // otherwise re-stamp the record for no reason
    if (patch && !Object.keys(patch).length) { cancel(); return }
    let changed: Partial<IncidentCreate> = {}
    if (!edit) {
      const first = sent.current, pin = first && keptCoord.get(first)
      if (first) {
        changed = changedOnly(full, { ...first, ...(pin && { lng: pin[0], lat: pin[1] }) })
        // the same address looked up again is no choice of the person
        if (!placedPin && !('address' in changed)) { delete changed.lng; delete changed.lat }
      } else {
        const { lng: _lng, lat: _lat, ...said }: IncidentCreate = full
        sent.current = { ...said, id: newId('incident'), ...(!coord && tookDispatchAddress && { lng: null, lat: null }) }
        if (coord) keptCoord.set(sent.current, coord)
      }
      // the draft holds the time this attempt sends (see `sentAlarm`) before it goes out: a
      // failure, a reload or a close keeps it; an edit while it is on its way rewrites the draft
      // through the effect above; a success or «Abbrechen» clears it (Sol r1 S1)
      sentAlarm.current = true
      const kept = formNow()
      keepDraft(draftKey, kept)
      if (coord) keptCoord.set(kept, coord)
    }
    const author = draftOwner
    try {
      const inc = edit && patch ? await patchIncident(edit.id, patch) : await createIncident({ ...full, id: sent.current?.id }, changed)
      // no «Einsatz erstellt» toast (toast diet, 17.11.2026): the Einsatz opening IS the answer
      clearDraft(draftKey, author) // saved – the next open starts from the record
      onCreated(inc)
    } catch (e) {
      toast(e instanceof ApiError && e.status !== 0 ? e.detail : edit ? ix.errorUpdate : ix.errorCreate, { icon: 'warn', tone: 'fail' })
      setBusy(false)
      // a close that could not save still closes: the toast says why, the draft keeps the edit
      if (dismissing) close()
    }
  }
  /**
   * Every close but «Abbrechen» – the ✕, a tap beside, Esc, the native back, a swipe down
   * (ui-conventions · Editor sheets: any close with typed changes SAVES, only «Abbrechen»
   * discards; UX pattern sweep 29.11.2026). «Einsatzdaten bearbeiten» saves through «Speichern»'s
   * own door – nothing changed closes, as there. It used to close into a hidden draft while the
   * Einsatz kept the old value. A close that cannot save (no Stichwort, offline, an Alarmmeldung
   * typed before the stored one could be read) closes into the draft.
   * Nothing changed – measured against what the FORM opened with, so a Kategorie the picker only
   * defaulted is no change – closes without a write. «Neuer Einsatz» is a create: its close keeps
   * the draft, as before – nothing is opened by a tap beside.
   */
  const dismiss = () => {
    if (!edit) { close(); return }
    if (!touched(formNow())) { cancel(); return }
    // the save leaves an Alarmmeldung out while the stored one is unread (`textReady`): keep it
    if (textTouched.current && !textReady) { close(); return }
    void submit(true)
  }

  // the Karte search's rows (karte/KarteSearch): glyph · name · address · distance. No chevron –
  // a pick fills the form, it opens nothing
  const objRow = (o: ObjectWithPlans) => (
    <ListRow key={o.id} onClick={() => pickObject(o)} chevron={false} lead={<Icon id="footprint" />} title={o.name}
      sub={objectPicklistSub(o, o.plans.length ? ix.objectPlans(o.plans.length) : ix.objectNoPlans)}
      end={o.distance_m != null ? fmtDistance(o.distance_m) : undefined} />
  )
  // typed coordinates (lib/coordParse) are one point: its row stands alone, without «Objekte» and
  // «Adressen», and needs no network
  const typedCoord = useMemo(() => parseCoordinate(typed), [typed])
  const menuBody = typedCoord ? (
    <>
      <ListGroup label={appConfig.copy.karte.searchCoords}>
        <CoordHitRow chevron={false} at={typedCoord} from={coord ?? nearCoord} onPick={() => pickCoord(typedCoord)} />
      </ListGroup>
      <div className="ip-ac-note">{appConfig.copy.karte.searchCoordsHint}</div>
    </>
  ) : !!typed && (typed.length >= 3 || shownObjects.length > 0) && (
    <>
      {shownObjects.length > 0 && <ListGroup label={ix.objectsGroup}>{shownObjects.map(objRow)}</ListGroup>}
      {/* the address search's four states (LISTS.1, the Karte search's): offline is not «no
          address», a failed lookup is not either – the objects above still work without both */}
      {objects?.source === 'device' && ((online && !addrFailed) || typed.length < 3) && <div className="ip-ac-note">{appConfig.copy.karte.deviceObjects}</div>}
      {typed.length >= 3 && (
        !hits.length ? (
          <ListGroup label={addressState === 'device' ? appConfig.copy.karte.deviceAddresses : ix.addressGroup} bare>
            {addressState === 'offline' ? <div className="ip-ac-note"><Icon id="cloud-off" /> {ix.addressOffline}</div>
              : addrFailed ? <div className="form-warn form-warn-amber form-warn-compact"><Icon id="warn" /><span className="form-warn-text">{objects?.source === 'device' ? appConfig.copy.karte.searchFailed : ix.addressFailed}</span></div>
              : addressState === 'loading' ? <div className="ip-ac-note"><LoadingStatus>{ix.addressSearching}</LoadingStatus></div>
              : <p className="no-hits">{fillTemplate(appConfig.copy.noHits, { q: typed })}</p>}
          </ListGroup>
        ) : (
          <ListGroup label={addressState === 'device' ? appConfig.copy.karte.deviceAddresses : ix.addressGroup}>
            {hits.map((h, i) => {
              const [street, place] = splitAddress(h.label)
              return <ListRow key={`${h.label}:${i}`} onClick={() => pickHit(h)} chevron={false} lead={<Icon id="pin" />} title={street} sub={place} />
            })}
          </ListGroup>
        )
      )}
    </>
  )
  const menuShown = addrOpen && !!menuBody

  return (
    <>
    {mapOpen && <MapPicker initial={coord} onCancel={() => setMapOpen(false)} onConfirm={applyPicked} />}
    {/* `fit` (owner, 30.11.2026): a short form, so the sheet ends under its last field instead of
        an empty band above the buttons on a tall tablet. The address list is absolute
        (`.ip-ac-menu`), so typing does not resize the sheet. */}
    <Modal title={edit ? ix.editTitle : isExercise ? ix.titleNewExercise : ix.titleNew} onClose={dismiss} fit footer={<>
      {/* «Abbrechen» in both modes (29.09.2026): the wizard is ONE step, and closing it goes back
          to the landing without opening anything — a cancel, not a «Zurück» to a previous step */}
      <button className="ip-btn" onClick={cancel}>{ix.cancel}</button>
      <button className="ip-btn primary" disabled={busy} aria-disabled={busy || !effectiveTitle || demoBlocked} onClick={() => void submit()}>
        {/* one verb, title and button alike: «eröffnen» – and «Übung» once the kind says so */}
        {busy ? <><ShellLoader /> {edit ? ix.saving : ix.opening}</> : edit ? ix.save : isExercise ? ix.openExercise : ix.open}
      </button>
    </>}>
      {/* «Ernstfall | Übung» is the FIRST question (owner pick C7 = B, 17.11.2026): the kind used
          to be an «Übung? Nein | Ja» switch under Kategorie, missed on a drill evening – a real
          Einsatz then stays undeletable from the list for good. Both kinds are named, «Ernstfall»
          preselected. No line under it (owner, 17.11.2026: the two words say it; the Hilfe says
          what an Übung does not count towards). Same control when editing. Stored field and API
          unchanged (`is_exercise`). */}
      <div className="ip-kind">
        <Segmented ariaLabel={ix.kindLabel} value={isExercise} onChange={setIsExercise}
          options={[{ value: false, label: ix.kindReal }, { value: true, label: ix.exerciseLabel }]} />
      </div>
      {/* ONE flat list of fields, no section eyebrows (owner review 10.11.2026: «only like 5
          things to put in») – each field's own label says what it is. --- Standort --- */}
      <div className="ip-field" ref={addrRef}>
        {/* ⚠️ defused (lib/typingField): «Adresse» / «Strasse» made Safari offer contact AutoFill */}
        <span id="einsatz-address-label">{defuseAutofill(ix.addressLabel)}</span>
        <AlarmNew field={alarmNew('address')} value={address} onTake={(v) => {
          newPlace() // the dispatch's place is a choice too: a pending «Hier» fix must not replace it
          setAddress(v); closeMenu()
          // the pin comes along: the alarm's own coordinate, else the first hit for the address
          const u = edit?.alarm_update
          const c = realCoord(u?.lng, u?.lat)
          locateAddress(v, c)
        }} />
        {/* The location methods ride the field's own right edge (owner pick 1A, 15.11.2026):
            «Auf Karte» | «Hier». They used to be a row of two buttons under the field plus «Hier»
            in it, and a «Koordinaten» fold under those – three rows for one question. «Aus Plänen»
            went too (round 2): typing finds the Feuerwehrpläne objects in the field's one menu.
            «Hier» (GPS) stays last, after the divider: the EL usually stands at (or near) the
            Einsatzort, so it is the primary method and has to be reachable the moment the field is
            in view. Icon-only, so each carries its word as `aria-label` and `title`. */}
        <div className="ip-ac-input-wrap">
          <input
            {...typingFieldProps('search', 'einsatz-address')}
            aria-labelledby="einsatz-address-label" value={address} maxLength={255 /* the server's limit */}
            placeholder={defuseAutofill(ix.addressPlaceholder)}
            onChange={(e) => { setLookupAddress(null); setAddress(e.target.value); setMenu((m) => (m === 'closed' ? 'typing' : m)) }}
            onFocus={() => setMenu((m) => (m === 'closed' ? 'typing' : m))}
          />
          <div className="ip-ac-tools">
            <button type="button" className="ip-ac-tool" aria-label={ix.mapPickButton} title={ix.mapPickButton} onClick={() => { closeMenu(); setMapOpen(true) }}>
              <Icon id="map" />
            </button>
            <span className="ip-ac-sep" aria-hidden="true" />
            <button type="button" className="ip-ac-tool ip-ac-locate" disabled={locating} onClick={useHere}
              aria-label={ix.hereButton} title={ix.hereButton}>
              {locating ? <ShellLoader /> : <Icon id="locate" />}
            </button>
          </div>
          {/* inside the wrap so it hangs from the INPUT, not from the warning line under it */}
          {menuShown && <div className="ip-ac-menu">{menuBody}</div>}
        </div>
        {/* ⚠️ The ONLY trace of the coordinate left on the form (owner pick 1A, 15.11.2026). The
            literal coordinate and its ✕ «Standort entfernen» went with the «Koordinaten» fold –
            five decimals nobody read. What stays is the one fact that matters: this Einsatz has NO
            location yet (no address hit, object, map pick or GPS fix), which an address typed by
            hand does not give it. A warning, so it is never behind anything; nothing when set. */}
        {lookupAddress ? <LoadingStatus>{ix.addressSearching}</LoadingStatus> : hereFailed?.at === coord ? (
          <p className="form-warn form-warn-amber form-warn-compact" role="status">
            <Icon id="warn" /><span className="form-warn-text">{hereFailed.blocked ? locateBlockedText() : ix.hereFailed}</span>
          </p>
        ) : !coord && (
          <p className="form-warn form-warn-amber form-warn-compact" role="status">
            <Icon id="warn" /><span className="form-warn-text">{ix.coordMissing}</span>
          </p>
        )}
      </div>

      {/* --- Stichwort & Kategorie --- */}
      <label ref={titleRef} className="ip-field"><span>{ix.titleLabel} *</span>
        {/* no autofocus — the EL usually sets the location (address / object / map) first, so
            opening with the keyboard up over the Stichwort field would be in the way */}
        {/* both limits are the server's: an Einsatz opened offline could not be sent with more */}
        <input value={title} maxLength={1000} onChange={(e) => setTitle(e.target.value)} placeholder={ix.titlePlaceholder} />
      </label>
      <AlarmNew field={alarmNew('title')} value={title} onTake={setTitle} />
      <div className="ip-field"><span>{ix.categoryLabel}</span>
        {/* themed Combo instead of the OS select; options are display labels, the stored
            value stays the (German) kategorie key — mapped back on change */}
        <Combo
          value={kategorie ? kategorieText(kategorie) : ''}
          options={kategorien.map(kategorieText)}
          placeholder={ix.categoryLabel}
          searchPlaceholder={ix.categorySearch}
          clearable={false}
          onChange={(label) => {
            const key = kategorien.find((k) => kategorieText(k) === label) ?? label
            setKategorie(key)
          }}
        />
      </div>
      {/* --- Alarmierung — the dispatch facts, everything before we arrived: when we were alarmed
          + the alarm message. The Rapportangaben hold the rest. ONE section in both modes
          (29.09.2026): the wizard asked «Meldungstext (optional)» then «Alarmzeit» with no
          eyebrow, the edit sheet «Alarmzeit» then «Alarmmeldung» under «Alarmierung» — one field,
          two names, two places, and the Rapport says «Alarmmeldung». The eyebrow went with the
          other two on 10.11.2026; order and names stay.
          Creating, the time is prefilled with now — leave it for a live incident, set it back to
          enter an analog one afterwards (the paper report keeps the bookkeeping; this row is what
          puts the right date into the catalogue). --- */}
      <label className="ip-field" ref={alarmRef}><span>{ix.alarmTime}</span>
        <DateTimeField ariaLabel={ix.alarmTime} value={alarmiertAt}
          onCommit={(iso) => setAlarmiertAt(iso ?? '')} />
      </label>
      <label className="ip-field"><span>{ix.alarmMessage}</span>
        {/* editing: disabled while the existing Meldungstext could not be read — editing it
            would mean typing over something invisible, and saving would blank it */}
        <textarea className="ip-textarea" rows={edit ? 3 : 2} value={text} maxLength={10_000} disabled={!textReady}
          onChange={(e) => { textTouched.current = true; setText(e.target.value) }}
          placeholder={ix.detailsPlaceholder} />
      </label>
      {textFailed && (
        <div className="form-warn form-warn-amber form-warn-compact" role="status">
          <Icon id="warn" /><span className="form-warn-text">{ix.alarmTextUnavailable}</span>
          <button type="button" className="form-warn-act" onClick={readTextAgain}>{appConfig.copy.capture.retry}</button>
        </div>
      )}
      {textReady && <AlarmNew field={alarmNew('text')} value={text} onTake={(v) => { textTouched.current = true; setText(v) }} />}

      {edit && kpRueckLink && kpRueckLink.status !== 'asking' && <KpRueckLine id={edit.id} link={kpRueckLink} />}

      {demoBlocked && <p ref={demoRef} className="ip-demo-block"><Icon id="info" /> {ix.demoBlocked}</p>}
    </Modal>
    </>
  )
}
