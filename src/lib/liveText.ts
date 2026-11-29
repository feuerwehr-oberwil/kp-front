import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { patchDoc } from './liveGeometry'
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
 * `landTyped()` writes the draft (silent – no step, no row) through the writer the workspace
 * registers (`useTypedWriter`) and clears it. Landing is not ending: the typing session stays
 * open, the next key shows a draft again, and the field's end still lays the one ↶ step. The draft
 * lands wherever the document would otherwise be read without it:
 *   - the field's own end (IncidentWorkspace · noteTextEnd, useMapDrawing · commitDrawingLabel),
 *     before it reads the document – the ONE write of the edit;
 *   - every step the store takes or steps (useObjectStore: commit, a gesture's begin and end, ↶ / ↷,
 *     a sheet write): its snapshot then holds the typed text, as when every key was written – a
 *     vehicle dragged while the Notiz has the caret, and its ↶, keep the text;
 *   - the app going to the background or the tab closing (`visibilitychange` hidden, `pagehide`):
 *     written under `flushSync`, so the workspace's save effect has queued the text before the
 *     sync's own hide listener sends its keepalive (useIncidentSync). These listeners capture on
 *     `window` and are added when this module loads, before any surface adds its own.
 * The writer lands even on a surface that went read-only meanwhile (the Einsatz closed on another
 * device mid-word): the text was typed while it could be, so it is kept, as each key was.
 * Another device's edit of the same text while it is typed: the draft wins on this device, as the
 * written keys did, and the land writes it over the merged document – this device's text is what
 * the commit saves.
 *
 * The Plan keeps its draft beside its drag (Whiteboard · `textShown`): its history reads the sheet
 * with the draft laid on, so it needs no landing for its steps – only for the app going away
 * (`useLandsOnHide`).
 */
export type TypedDraft =
  | { of: 'entity'; id: string; patch: Partial<Entity> }
  | { of: 'drawing'; id: string; patch: Partial<Drawing> }

type DocWrite = (update: (d: Doc) => Doc) => void

let draft: TypedDraft | null = null
let writer: { current: DocWrite } | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

/** a keystroke: the text as it stands now (replaces the last draft) */
export function showTyped(next: TypedDraft): void {
  draft = next
  notify()
}

/** The draft, written onto the document as it is NOW (a Notiz another device removed meanwhile is
 *  not brought back – lib/liveGeometry · patchDoc), and cleared. Nothing typed: nothing happens;
 *  no workspace to write it (it went): only cleared. Write first, clear second – one render, no
 *  frame of the old text. */
export function landTyped(): void {
  const d = draft
  if (!d) return
  draft = null
  writer?.current((doc) => patchDoc(doc, d.of === 'entity' ? { entities: { [d.id]: d.patch } } : { drawings: { [d.id]: d.patch } }))
  notify()
}

/** While mounted, the workspace's write for a landing draft (see the head). */
export function useTypedWriter(write: DocWrite): void {
  const ref = useRef(write)
  useLayoutEffect(() => { ref.current = write })
  useLayoutEffect(() => {
    writer = ref
    return () => { if (writer === ref) writer = null }
  }, [])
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

// ── the app going away ─────────────────────────────────────────────────────────────────────────
const onHide = new Set<{ current: () => void }>()

/** While mounted, `land` writes this surface's own draft when the app goes away (see the head).
 *  It must write nothing when it holds nothing. */
export function useLandsOnHide(land: () => void): void {
  const ref = useRef(land)
  useLayoutEffect(() => { ref.current = land })
  useLayoutEffect(() => {
    onHide.add(ref)
    return () => { onHide.delete(ref) }
  }, [])
}

/** every draft written, and rendered with the save effect it triggers, before this returns */
function landAll(): void {
  flushSync(() => {
    landTyped()
    onHide.forEach((l) => l.current())
  })
}
if (typeof window !== 'undefined') {
  window.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') landAll() }, true)
  window.addEventListener('pagehide', landAll, true)
}
