import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import type { Doc } from './workspace'
import type { Drawing, Entity, LngLat } from '../types'

/**
 * The geometry a Karte gesture is dragging right now, before it is written: a vertex, a body
 * move, a turn, a radius, a label anchor, a Form's turn or size, a marquee group.
 *
 * ⚠️ A module store and not a write per pointer move on purpose. Each move used to go through
 * `setDocRaw`, so every frame of a drag re-rendered the whole IncidentWorkspace, the open sheet,
 * the map, every marker and the label pass, and handed the sync a fresh sample (its armed push
 * could fire mid-drag). The Plan's twin gesture measured 37 writes, 29 ms script per move at ÷4
 * before #804 (KP phone, 29.11.2026). Now a move shows its patch here; the readers that draw the
 * dragged thing merge it in (MapView · `useLiveDrawings` / `useLiveEntities`, the sheet's
 * readouts · `useLiveDrawing`); the gesture's 'end' writes the store ONCE, with the patch laid on
 * the CURRENT document (`patchDoc`), and clears this.
 *
 * The protocol a writer follows (lib/useMapDrawing, workspace/useMapActions, workspace/MapStage):
 *   'start' → `beginDrag()` (the undo snapshot) and `clearLiveGeometry()` (no stale patch)
 *   'move'  → `showLiveGeometry(patch)` – nothing else
 *   'end'   → `setDocRaw((d) => patchDoc(d, patch))`, `clearLiveGeometry()`, `endDrag()`
 * Write first, clear second: both land in one render, and in that order no frame can show the
 * press-time geometry between them.
 *
 * ⚠️ The one thing a user can see: the dragged object's Plan twin (built through the object store
 * and the georef fit, so it reads the store, not this) moves on release, not with the finger.
 *
 * ⚠️ One store for the whole app, so it is keyed by the Einsatz (`useLiveGeometryScope`): a patch
 * is read only on the Einsatz open when it was shown, the store is emptied when that Einsatz
 * closes, and a draft / Messen path only while that tool is on (`useLivePath`). A drag interrupted
 * by an Einsatz switch left its Messen Strecke drawn on the next Einsatz's map, Messen off or not
 * (review of #904, 29.11.2026). A gesture that listens on `window` outlives the map it began on,
 * so it is held by the Einsatz (`holdLiveGesture`) and dropped when that closes: a «+» drag held
 * across the switch showed the old Messen Strecke on the next Einsatz's map, stamped with that
 * one, and its release wrote it (second review of #904).
 */
export interface LivePatch {
  drawings?: Readonly<Record<string, Partial<Drawing>>>
  entities?: Readonly<Record<string, Partial<Entity>>>
  /** a node of the line / Fläche being drawn, or of the Messen Strecke, dragged: the whole path as
   *  shown. Both live in workspace state, not the store, so here 'end' is the state write
   *  (MapView · dragPathNode) – and a write per move rendered the whole workspace the same way. */
  draft?: LngLat[]
  measure?: LngLat[]
}

/** the Einsatz the Karte is open on – null between two (and in a unit test) */
let scope: string | null = null
/** the patch shown, with the Einsatz it was shown on: a reader sees it only on that Einsatz */
let live: { scope: string | null; patch: LivePatch } | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())
/** the cancels of the window-listener gestures in flight (holdLiveGesture) */
const held = new Set<() => void>()

/** a gesture's 'move': the dragged geometry as it stands now (replaces the last one) */
export function showLiveGeometry(patch: LivePatch): void {
  live = { scope, patch }
  notify()
}

/** the gesture is over (written, or let go) – the stored geometry is the picture again */
export function clearLiveGeometry(): void {
  if (!live) return
  live = null
  notify()
}

/** the patch a gesture shows now, for a writer whose 'end' carries no geometry of its own */
export function liveGeometry(): LivePatch | null {
  return live && live.scope === scope ? live.patch : null
}

/** A gesture that listens on `window` (MapView · handOffNodeDrag) is held by the open Einsatz:
 *  `cancel` takes its listeners off and writes nothing, and runs when that Einsatz closes – before
 *  the next one can take a move. Call the returned release when the gesture ends by itself. */
export function holdLiveGesture(cancel: () => void): () => void {
  held.add(cancel)
  return () => { held.delete(cancel) }
}

/** The Einsatz whose Karte shows live geometry: called once, by the workspace of `incidentId`
 *  (IncidentWorkspace). Its unmount drops the gestures it holds and empties the store – a layout
 *  cleanup, so the next Einsatz's first render can never read the last one's patch. */
export function useLiveGeometryScope(incidentId: string): void {
  useLayoutEffect(() => {
    scope = incidentId
    return () => {
      if (scope === incidentId) scope = null
      const gone = [...held]
      held.clear()
      gone.forEach((cancel) => cancel())
      clearLiveGeometry()
    }
  }, [incidentId])
}

/** `patch` laid on `d` – the doc as it is at release, so an edit another device made during the
 *  drag stays, and an object it deleted is not brought back (an id not in `d` is skipped) */
export function patchDoc(d: Doc, patch: LivePatch): Doc {
  const { drawings, entities } = patch
  return {
    ...d,
    ...(drawings ? { drawings: d.drawings.map((x) => (drawings[x.id] ? { ...x, ...drawings[x.id] } : x)) } : null),
    ...(entities ? { entities: d.entities.map((x) => (entities[x.id] ? { ...x, ...entities[x.id] } : x)) } : null),
  }
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => { listeners.delete(l) }
}
const read = liveGeometry

function merged<T extends { id: string }>(list: T[], patches: Readonly<Record<string, Partial<T>>> | undefined): T[] {
  return patches ? list.map((x) => (patches[x.id] ? { ...x, ...patches[x.id] } : x)) : list
}

/** `drawings` with the dragged geometry merged in – the same array while no gesture shows one,
 *  and every drawing it does not touch keeps its object */
export function useLiveDrawings(drawings: Drawing[]): Drawing[] {
  const patches = useSyncExternalStore(subscribe, read, read)?.drawings
  return useMemo(() => merged(drawings, patches), [drawings, patches])
}

/** `entities` with the dragged geometry merged in (see useLiveDrawings) */
export function useLiveEntities<E extends Entity>(entities: E[]): E[] {
  const patches = useSyncExternalStore(subscribe, read, read)?.entities as Readonly<Record<string, Partial<E>>> | undefined
  return useMemo(() => merged(entities, patches), [entities, patches])
}

/** one entity with its dragged geometry – wakes only for a patch of THIS entity */
export function useLiveEntity(entity: Entity | null): Entity | null {
  const id = entity?.id
  const patch = useSyncExternalStore(subscribe, () => (id ? read()?.entities?.[id] : undefined), () => undefined)
  return useMemo(() => (entity && patch ? { ...entity, ...patch } : entity), [entity, patch])
}

/** one drawing with its dragged geometry – wakes only for a patch of THIS drawing */
export function useLiveDrawing(drawing: Drawing | null): Drawing | null {
  const id = drawing?.id
  const patch = useSyncExternalStore(subscribe, () => (id ? read()?.drawings?.[id] : undefined), () => undefined)
  return useMemo(() => (drawing && patch ? { ...drawing, ...patch } : drawing), [drawing, patch])
}

/** the draft's or the Messen Strecke's points, with a dragged node merged in – `path` itself
 *  while no node of that list is dragged, and while there is no such list to drag in (`on`: a
 *  line being drawn, Messen on) */
export function useLivePath(list: 'draft' | 'measure', path: LngLat[], on = true): LngLat[] {
  const shown = useSyncExternalStore(subscribe, () => read()?.[list], () => undefined)
  return (on && shown) || path
}
