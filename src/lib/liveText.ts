import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { patchDoc } from './liveGeometry'
import { serverNow } from './serverClock'
import type { Doc } from './workspace'
import type { Drawing, Entity } from '../types'

/**
 * The text a Karte field is typing right now, before it is written: a Notiz's text (the editor on
 * the map and the Notiz panel), a Linie's or Fläche's label (DrawEditor).
 *
 * ⚠️ A module store and not a write per keystroke on purpose. Each key used to go through
 * `setDocRaw`, so every letter re-rendered the whole IncidentWorkspace, MapView, every marker and
 * the open sheet, and handed the sync a fresh sample: 10 keys into a Notiz on the KP phone's
 * viewport were 38 React commits, 21 of them the workspace's own, ~1.7 s of main thread per key
 * (commit logger, 29.11.2026). Now a key shows its draft here; only the readers that draw it merge
 * it in (EntityMarker · `useTypedEntity`, MapView and the Linie sheet · `useTypedDrawings` /
 * `useTypedDrawing`, the Notiz panel · `useTypedFollow`).
 *
 * `landTyped()` writes every draft (silent – no step, no row): the Karte's through the writer the
 * workspace registers (`useTypedWriter`), each surface's own through `useLandsDraft` (the Plan's).
 * Landing is not ending: the typing session stays open, the next key shows a draft again, and the
 * field's end still lays the one ↶ step. The drafts land:
 *   - once typing PAUSES (`TYPED_IDLE_MS` after the last key – review of #907, 29.11.2026): a crash
 *     or a dead battery mid-edit loses at most the last pause's keys, as when a pause in typing
 *     already saved them. One write per pause, not per key;
 *   - at the field's own end (IncidentWorkspace · noteTextEnd, useMapDrawing · commitDrawingLabel),
 *     before it reads the document;
 *   - before every step the store takes or steps (useObjectStore: commit, a gesture's begin and end,
 *     ↶ / ↷, a sheet write): its snapshot then holds the typed text, as when every key was written –
 *     a vehicle dragged while the Notiz has the caret, and its ↶, keep the text; the Karte's ↶ of a
 *     Notiz it lends the Plan meets that Notiz with its typed text;
 *   - when the Einsatz is switched (lib/incidentSelection · open, before the old engine's last
 *     flush) and when the app goes to the background or the tab closes (`visibilitychange` hidden,
 *     `pagehide`): `landTypedNow`, under `flushSync`, so the workspace's save effect has queued the
 *     text before that flush or the sync's own hide listener sends its keepalive (useIncidentSync).
 *     These listeners capture on `window` and are added when this module loads.
 * A land onto the document as it is NOW is a patch of the typed fields of the one object – another
 * device's edit of anything else stays, and an object it removed is not brought back. A draft is
 * never cleared unsaved: with no workspace of its Einsatz to write it (a remount between two of
 * its renders) it stays and lands after the next pause; only a draft of an Einsatz that is no
 * longer open is dropped, by the next one's writer.
 * The writer lands even on a surface that went read-only meanwhile (the Einsatz closed on another
 * device mid-word): the text was typed while it could be, so it is kept, as each key was.
 * Another device's edit of the same text while it is typed: the draft wins on this device, as the
 * written keys did, and the land writes it over the merged document – this device's text is what
 * the commit saves. Each land dates its save at its last key (`takeTypedAt`), not at the landing.
 *
 * The Plan keeps its draft beside its drag (Whiteboard · `textShown`): its history reads the sheet
 * with the draft laid on, and it lands through `useLandsDraft`.
 */
export type TypedDraft =
  | { of: 'entity'; id: string; patch: Partial<Entity> }
  | { of: 'drawing'; id: string; patch: Partial<Drawing> }

/** the pause after the last key that writes the drafts (commit on idle, review of #907) */
export const TYPED_IDLE_MS = 800

type DocWrite = (update: (d: Doc) => Doc) => void

/** the draft, with the Einsatz it was typed on and the time of its last key (serverNow) */
let draft: (TypedDraft & { scope: string | null; at: number }) | null = null
let writer: { scope: string; write: { current: DocWrite } } | null = null
let idle: ReturnType<typeof setTimeout> | null = null
/** the last key of what the lands since the last save changed (`takeTypedAt`) */
let typedAt: number | null = null
const surfaces = new Set<{ current: () => void }>()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

/** A key typed into any draft – the Karte's (`showTyped`) or a surface's own: the drafts land
 *  once typing pauses. */
export function keyTyped(): void {
  if (idle) clearTimeout(idle)
  idle = setTimeout(() => { idle = null; landTyped() }, TYPED_IDLE_MS)
}

/** a keystroke: the text as it stands now (replaces the last draft) */
export function showTyped(next: TypedDraft): void {
  draft = { ...next, scope: writer?.scope ?? null, at: serverNow() }
  keyTyped()
  notify()
}

/** Every draft written onto the document as it is NOW (see the head), the Karte's cleared. Nothing
 *  typed: nothing happens. Write first, clear second – one render, no frame of the old text. */
export function landTyped(): void {
  if (idle) { clearTimeout(idle); idle = null }
  const d = draft
  const w = writer
  if (d && w && w.scope === d.scope) {
    draft = null
    w.write.current((doc) => {
      const changed = d.of === 'entity' ? changes(doc.entities, d.id, d.patch) : changes(doc.drawings, d.id, d.patch)
      if (changed) typedLanded(d.at)
      return patchDoc(doc, d.of === 'entity' ? { entities: { [d.id]: d.patch } } : { drawings: { [d.id]: d.patch } })
    })
    notify()
  }
  surfaces.forEach((l) => l.current())
}

/** whether `patch` changes the object `id` of `list` – false when it is gone */
function changes<T extends { id: string }>(list: readonly T[], id: string, patch: Partial<T>): boolean {
  const x = list.find((y) => y.id === id)
  return !!x && (Object.keys(patch) as (keyof T)[]).some((k) => x[k] !== patch[k])
}

/** a surface's own draft changed the document; its last key was at `at` (Whiteboard · landText) */
export function typedLanded(at: number): void {
  typedAt = Math.max(typedAt ?? 0, at)
}

/** The last key of what the lands since the last call changed (serverNow ms), or undefined – the
 *  save effect takes it on every run and dates its save then (useIncidentSync · sync.save). A
 *  close on another device rejects an edit made after it (backend · happened_after_close), and a
 *  land comes a pause after its last key. Set only by a land that changed the document, so the
 *  save its write triggers is the one that takes it. */
export function takeTypedAt(): number | undefined {
  const at = typedAt ?? undefined
  typedAt = null
  return at
}

/** every draft written, and rendered with the save effect it triggers, before this returns */
export function landTypedNow(): void {
  flushSync(landTyped)
}

/** While mounted, the workspace's write for a landing draft of Einsatz `scope` (see the head). */
export function useTypedWriter(scope: string, write: DocWrite): void {
  const ref = useRef(write)
  useLayoutEffect(() => { ref.current = write })
  useLayoutEffect(() => {
    const w = { scope, write: ref }
    writer = w
    // a draft of another Einsatz has no document any more; one of this Einsatz outlived a remount
    // and lands after the pause – past the first save effect, which takes what it finds as loaded
    if (draft && draft.scope !== scope) { draft = null; notify() } else if (draft) keyTyped()
    return () => { if (writer === w) writer = null }
  }, [scope])
}

const typedEntity = (id: string): Partial<Entity> | undefined =>
  draft?.of === 'entity' && draft.id === id ? draft.patch : undefined

function onTyped(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const entityPatch = (id: string) => () => typedEntity(id)
const drawingPatch = (id: string | undefined) => () => (id && draft?.of === 'drawing' && draft.id === id ? draft.patch : undefined)
const drawingDraft = () => (draft?.of === 'drawing' ? draft : null)
const none = () => undefined

/** one entity with what is typed into it – wakes only for a draft of THIS entity */
export function useTypedEntity<E extends Entity>(entity: E): E {
  const patch = useSyncExternalStore(onTyped, entityPatch(entity.id), none) as Partial<E> | undefined
  return useMemo(() => (patch ? { ...entity, ...patch } : entity), [entity, patch])
}

/** one drawing with its typed label – wakes only for a draft of THIS drawing */
export function useTypedDrawing(drawing: Drawing | null): Drawing | null {
  const patch = useSyncExternalStore(onTyped, drawingPatch(drawing?.id), none)
  return useMemo(() => (drawing && patch ? { ...drawing, ...patch } : drawing), [drawing, patch])
}

/** `drawings` with a typed label merged in – the same array while no label is typed, and every
 *  drawing it does not touch keeps its object */
export function useTypedDrawings(drawings: Drawing[]): Drawing[] {
  const d = useSyncExternalStore(onTyped, drawingDraft, () => null)
  return useMemo(() => (d ? drawings.map((x) => (x.id === d.id ? { ...x, ...d.patch } : x)) : drawings), [drawings, d])
}

/** `follow(text)` for every key typed into entity `id` – a subscription that renders nothing
 *  itself, for a field that shows the same text and decides when to take it (ContextPanel's
 *  Notiz text, which follows the editor on the map but not its own keys) */
export function useTypedFollow(id: string, follow: (label: string) => void): void {
  const ref = useRef(follow)
  useLayoutEffect(() => { ref.current = follow })
  useEffect(() => onTyped(() => {
    const label = typedEntity(id)?.label
    if (label !== undefined) ref.current(label)
  }), [id])
}

// ── a surface's own draft, and the app going away ───────────────────────────────────────────────

/** While mounted, `land` writes this surface's own draft whenever the drafts land (see the head).
 *  It must write nothing when it holds nothing, and clear its draft BEFORE it writes: its write may
 *  reach a store writer that lands the drafts again (useObjectStore · setBoard). */
export function useLandsDraft(land: () => void): void {
  const ref = useRef(land)
  useLayoutEffect(() => { ref.current = land })
  useLayoutEffect(() => {
    surfaces.add(ref)
    return () => { surfaces.delete(ref) }
  }, [])
}

if (typeof window !== 'undefined') {
  window.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') landTypedNow() }, true)
  window.addEventListener('pagehide', landTypedNow, true)
}
