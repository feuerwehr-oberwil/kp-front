import { useMemo, useSyncExternalStore } from 'react'
import type { Doc } from './workspace'
import type { Drawing, Entity } from '../types'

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
 */
export interface LivePatch {
  drawings?: Readonly<Record<string, Partial<Drawing>>>
  entities?: Readonly<Record<string, Partial<Entity>>>
}

let live: LivePatch | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

/** a gesture's 'move': the dragged geometry as it stands now (replaces the last one) */
export function showLiveGeometry(patch: LivePatch): void {
  live = patch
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
  return live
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
const read = () => live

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
  const patch = useSyncExternalStore(subscribe, () => (id ? live?.entities?.[id] : undefined), () => undefined)
  return useMemo(() => (entity && patch ? { ...entity, ...patch } : entity), [entity, patch])
}

/** one drawing with its dragged geometry – wakes only for a patch of THIS drawing */
export function useLiveDrawing(drawing: Drawing | null): Drawing | null {
  const id = drawing?.id
  const patch = useSyncExternalStore(subscribe, () => (id ? live?.drawings?.[id] : undefined), () => undefined)
  return useMemo(() => (drawing && patch ? { ...drawing, ...patch } : drawing), [drawing, patch])
}
