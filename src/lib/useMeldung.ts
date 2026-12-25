import { useEffect, useSyncExternalStore } from 'react'
import { rankMeldungen, type Meldung } from './meldungen'
import { dropEnded, openWorse, putAside, type Folded } from './meldungenFold'

// The Meldeleiste's register.
//
// Publishers stay where their state lives — the alarm pool is App's, the Wiedervorlagen are the
// workspace's, the waiting build is the service worker's — and the strip stays the ONE place
// that ranks and paints. The alternative was prop-drilling six messages through two screens'
// worth of components, or six components each bringing their own geometry, z-index and live
// region, which is exactly the pile this replaces.

const store = new Map<string, Meldung>()
const listeners = new Set<() => void>()
let snapshot: Meldung[] = []

// …and what this device put aside (lib/meldungenFold). It counts only while a sign stands in a top
// bar: a screen without one (the Atemschutz-Link) shows every row, so none can go without a way back.
let folded: Folded = new Map()
let signs = 0
const NONE: Folded = new Map()

const tell = () => { for (const l of listeners) l() }
const emit = () => {
  const all = [...store.values()]
  snapshot = all.filter((m) => !m.withheld)
  if (folded.size) {
    folded = openWorse(folded, all)
    // not at once: when the surface changes, the same row goes with one publisher and comes with the
    // next in ONE pass of effects (the Einsatz covered by «Karte & Objekte»)
    queueMicrotask(() => { folded = dropEnded(folded, [...store.values()]) })
  }
  tell()
}

/** useSyncExternalStore wiring for the strip — nobody else should need these. */
export const subscribeMeldungen = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export const getMeldungen = () => snapshot

export const getFolded = () => (signs > 0 ? folded : NONE)
/** Is there a sign to put the rows into? */
export const canFold = () => signs > 0

/** Put these rows aside on this device, as they were painted: one that got worse since stays, one
 *  that ended since is no row any more. */
export function foldMeldungen(rows: readonly Meldung[]) {
  folded = openWorse(putAside(folded, rows.filter((m) => store.has(m.id))), [...store.values()])
  tell()
}
/** …and all of them back that the sign counts: a row withheld right now stays aside. */
export function unfoldMeldungen() { folded = new Map([...folded].filter(([id]) => store.get(id)?.withheld)); tell() }

/** The top bar's sign (components/MeldungenSign): registers it, and answers with the rows put aside,
 *  the most important first. */
export function useMeldungenAside(): Meldung[] {
  useEffect(() => {
    signs++
    tell()
    return () => { signs--; tell() }
  }, [])
  const items = useSyncExternalStore(subscribeMeldungen, getMeldungen, getMeldungen)
  const aside = useSyncExternalStore(subscribeMeldungen, getFolded, getFolded)
  return rankMeldungen(items.filter((m) => aside.has(m.id)))
}

/** The record as its publisher last wrote it – what a tap on the strip runs. The strip paints the
 *  snapshot of its last repaint, and a repaint waits for `face` to change, so the painted handlers
 *  can be a render old (a row's «Bestimmen» still closing over the screen it was published on). */
export const liveMeldung = (m: Meldung): Meldung => store.get(m.id) ?? m

/** Everything about a Meldung that can be READ. Handlers close over live state and are rebuilt on
 *  every render of their publisher; the strip only has to repaint when one of these changes – a tap
 *  reads the handler off the live record (`liveMeldung`). */
const face = (m: Meldung): string => [
  m.kind, m.tone, m.icon, m.title, m.said ?? '', JSON.stringify(m.sub ?? ''), JSON.stringify(m.sub2 ?? ''), m.lineEnd ?? '', m.dismiss?.label ?? '', m.wrap ? 'wrap' : '', m.subLines ? `sub${m.subLines}` : '',
  JSON.stringify(m.quote ?? ''),
  // never shown, but they decide whether the row is painted (lib/meldungenFold)
  JSON.stringify(m.facts ?? ''), m.withheld ? 'withheld' : '', m.short ? 'short' : '',
  // whether the title is a way in at all is READ from the row (underlined words vs plain text),
  // so a message that gains or loses its `onOpen` has to repaint
  m.onOpen ? `open·${m.onOpen.label}` : '',
  ...(m.actions ?? []).map((a) => `${a.label}·${a.primary ? 1 : 0}·${a.go ? 1 : 0}·${a.disabled ? 1 : 0}·${a.busy ? 1 : 0}`
    // a menu's rows are read too (the candidates of «Bestimmen» change while it stands)
    + (a.menu ?? []).map((it) => ('label' in it ? String(it.label) : '—')).join('|')),
].join('')

/**
 * Publish one message into the Meldeleiste for as long as the caller is mounted; pass `null` and
 * it is withdrawn. The caller keeps its own state and decides IF there is something to say — the
 * strip decides where it stands among the others.
 */
/**
 * Is a message of this kind currently standing in the strip? For the one case where a publisher
 * must yield rather than queue: «Einsatzdaten prüfen» asks the EL to confirm a dispatch's guesses,
 * which is a nonsense question while an alarm is still waiting to be opened — the data being
 * reviewed may not even be the Einsatz they are about to take. Ranking decides ORDER; this decides
 * whether there is anything to say at all.
 */
export function useMeldungKindPending(kind: Meldung['kind']): boolean {
  return useSyncExternalStore(
    subscribeMeldungen,
    () => snapshot.some((m) => m.kind === kind),
    () => false,
  )
}

/**
 * Does one of these messages stand OPEN on the strip – painted, not put aside? On a phone what can wait
 * (the ringing question, the Gebäude card's first open) waits for it: one thing at a time.
 */
export function useMeldungOpen(...kinds: Meldung['kind'][]): boolean {
  return useSyncExternalStore(
    subscribeMeldungen,
    () => snapshot.some((m) => kinds.includes(m.kind) && !getFolded().has(m.id)),
    () => false,
  )
}

export function useMeldung(m: Meldung | null) {
  const id = m?.id
  // No dependency array on purpose: the record is rebuilt every render and its handlers close
  // over live state, so the stored copy has to be replaced every time. `face` is what keeps that
  // from repainting the strip when nothing readable changed.
  useEffect(() => {
    if (!m) return
    const prev = store.get(m.id)
    store.set(m.id, m)
    if (!prev || face(prev) !== face(m)) emit()
  })
  // …and the row goes when its publisher goes, or when the message loses its identity — id
  // changed, or became undefined because the caller now has nothing to say.
  useEffect(() => () => { if (id != null) { store.delete(id); emit() } }, [id])
}
