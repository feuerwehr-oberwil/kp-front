/*
 * ⚠️ **Ownership decides the undo stack.** A surface's own objects belong to that surface's
 * history — the Karte's `commit`, a plan's per-document `planHistory` / `useBoardDoc`. An edit
 * that touches an object the surface does NOT own is a store-level act, and checkpoints on the
 * store's stack: a per-sheet snapshot of annotations cannot express «this object was
 * geo-anchored», so it could not undo an anchor flip at all. One gesture stays one step: a plan
 * step opens a TOKEN (`useObjectStore · beginSheetStep`) whose first cross-ownership fold takes
 * the step and whose remaining samples fold into it, and the token closes when the finger lifts
 * — a plan step is a pointer gesture. With none open, every write is its own step, which is what
 * the writers that are not gestures (the Trupp sweeps, a plan ↶, a Gebäude amend) need.
 * ⚠️ The plan laid ITS entry when the step began, before anyone knew whom the fold would touch;
 * when the store takes the step, that entry and its per-plan snapshot are withdrawn
 * (`useObjectStore · onForeignStep` → `lib/planStepLink`, 25.09.2026). A plan-panel edit of a
 * Karte-owned symbol used to cost two ↶, the second one reporting a lost step.
 */

import { useEffect, useMemo, useRef, type SetStateAction } from 'react'
import { useUndoableDoc, type UndoableDoc } from './useUndoableDoc'
import {
  anchorChanges, applyBoardToObjects, applyDocToObjects, bakeAll, bakePlan, sheetAnnos, viewsOf,
  type AnchorChange, type PlanFit, type TacticalObject,
} from './tacticalObjects'
import { annosOn, seatObjects, storeObjects, writeOpenSheet, type OpenSheet, type ShownBuilding } from './sheetHome'
import type { Doc } from './workspace'
import { listById, objectRefs, type RecordKey } from './undoKeys'
import type { BoardAnno, BoardDoc, Entity } from '../types'
import { jsonEqual } from './jsonEqual'

/**
 * THE tactical store: one collection of `TacticalObject`s, and the two legacy documents every
 * existing mutator still speaks (`Doc` for the Karte, `BoardDoc` for the plan sheets) as VIEWS
 * of it.
 *
 * ⚠️ This is the change that makes the unified object real at runtime, and it is deliberately
 * shaped so that nothing above it had to change: `doc`, `board`, `setDocRaw`, `setBoard`,
 * `commit` and the gesture pair keep their exact signatures, and every call site keeps writing
 * the document it always wrote. Underneath, each write derives the view from the LIVE store,
 * hands it to the caller's updater, and folds the result back through `applyDocToObjects` /
 * `applyBoardToObjects`.
 *
 * What that buys — and why the alternatives were rejected — is that there is no second copy to
 * go stale. Two React states holding the same object (a symbol's sheet anno and its baked map
 * body) can only be kept honest by a sync effect, and a sync effect cannot tell an operator's
 * hand-placement from its own echo: it would read an undo of a Karte drag as a fresh
 * hand-placement and silently flip the object's anchor. One store, two adapters, no echo.
 *
 * ⚠️ The undo stacks snapshot OBJECTS, not the map document. That is what makes an undo
 * anchor-faithful: a drag that moved an object off its sheet is one step, and stepping back
 * restores the sheet body along with the position rather than re-deriving an anchor from a
 * position that has been put back. It also means a Karte step restores the WHOLE store — safe
 * only because the ONE global timeline (lib/undoTimeline) steps chronologically across both
 * surfaces, so everything laid down after a Karte checkpoint has already been stepped back by
 * the time that checkpoint is reached.
 */
export interface ObjectStore {
  /** every object as the shown building's surfaces read it (lib/sheetHome · seatObjects) — what
   *  the views are derived from */
  objects: TacticalObject[]
  /** …and as it is STORED — what gets saved and merged, whichever building is shown */
  storedObjects: TacticalObject[]
  /** the Karte's document, derived */
  doc: Doc
  /**
   * What every plan sheet DRAWS: the annos anchored on it, plus every geo-anchored object
   * projected onto it through its own fit (lib/planProjection). The sheet edits both with its
   * native chrome and hands the whole list back through `setBoard`, which reads each anno as the
   * gesture it was.
   *
   * ⚠️ NOT what gets persisted. `viewsOf(objects).board` is the anchor-only view the blob
   * carries: a projection is derived, and writing one into the record would give an object two
   * homes again — the very thing the unified store exists to end.
   */
  board: BoardDoc
  /** raw map write, NO history checkpoint — silent updates mid-drag.
   *
   *  ⚠️ `gesture: false` says a MACHINE produced this document, not a hand. Only a hand places
   *  an object, so a machine's changed position writes through onto the sheet anno instead of
   *  flipping the anchor to the Karte — see applyDocToObjects. The live-GPS re-route is the one
   *  caller: it rewrites an attached Leitung's coords on every poll, and read as a placement it
   *  would have torn plan-drawn hoses off their sheet with nobody touching anything.
   *
   *  ⚠️ `movedIds` narrows the same question WITHIN a hand gesture: a map write is per-document,
   *  so dragging one object also carries its docked placard and re-routes the hoses attached to
   *  it. Only the named ids were placed by the hand; the rest of that write is machine-treated. */
  setDocRaw: (update: SetStateAction<Doc>, opts?: { gesture?: boolean; movedIds?: readonly string[] }) => void
  /**
   * Plan write.
   *
   * ⚠️ OWNERSHIP DECIDES THE STACK. An edit of the sheet's OWN annos is silent here, because the
   * plan surface keeps its own per-document history (workspace/usePlanStacks, Whiteboard
   * · useBoardDoc) and restores it straight back through this setter. But a sheet also draws
   * objects it does not own — the Karte's, projected onto it — and an edit of one of those is a
   * store-level act: it moves a map object, or flips its anchor, and a per-sheet snapshot of
   * annotations cannot express «this object was geo-anchored» to undo it with. So a fold that
   * touches a non-sheet-anchored object lays a checkpoint on THIS stack — the one the twin era
   * already used for exactly these edits, through the Karte's own writers.
   *
   * ⚠️ `gesture: false` says a MACHINE produced this list — the same door `setDocRaw` has, and
   * for the same reason: only a hand places an object, so a changed position crosses through the
   * fit instead of flipping an anchor (tacticalObjects · applyBoardToObjects). A plan ↶/↷
   * restoring a snapshot, the Trupp sweeps settling a chip at a hose end, a Gebäude amend or
   * storey removal: none of them is a placement. Absent ⇒ a gesture, which every surface
   * writer is. (It hard-coded `true` until 24.09.2026, so each of those could flip an anchor.)
   */
  setBoard: SetBoard
  /** A plan step is beginning (workspace/usePlanStacks · rememberPlanStep). One gesture is one step on
   *  either stack, so the first cross-ownership fold after this arms is the only one that
   *  checkpoints; a discrete write outside a gesture is its own step and needs no arming. */
  beginSheetStep: () => void
  /** …and it is over — called by the surface from its own `phase === 'end'` paths. ⚠️ The
   *  surface has to say so: no DOM event can. A release writes its final frame from the same
   *  pointerup a listener would hear, so anything watching the window closes the gesture one
   *  fold too early and the last sample lands as a second undo step (↶ then half-un-turns the
   *  object). See the net in the effect below for what the window is still good for. */
  endSheetStep: () => void
  /** checkpoint the store, then apply a map update — one undo step (no-op if readOnly).
   *  `gesture: false` — the step is an undo step but NOT a hand-placement: a restored snapshot
   *  («Zurück auf Stand am Einsatzort», lib/gpsReturn) writes through the fit instead of
   *  flipping a plan-drawn object's anchor (docs/tactical-objects.md · «A MACHINE write never flips an anchor»). */
  commit: (updater: (d: Doc) => Doc, opts?: { gesture?: boolean }) => void
  beginDrag: UndoableDoc<Doc>['beginDrag']
  endDrag: UndoableDoc<Doc>['endDrag']
  dropDrag: UndoableDoc<Doc>['dropDrag']
  steppedOver: UndoableDoc<Doc>['steppedOver']
  /** a hand is mid-gesture on either surface: a Karte drag (`beginDrag`) or a plan step
   *  (`beginSheetStep`) is open. Read live — for the save path (useIncidentSync · gestureOpen). */
  gestureOpen: () => boolean
  /** `expect` = the step the timeline entry stands for; a different top is not stepped */
  undo: (expect?: string) => boolean
  redo: (expect?: string) => boolean
  canUndo: boolean
  canRedo: boolean
  /** replace the store wholesale and drop the history with it */
  replaceObjects: (objects: TacticalObject[]) => void
  /**
   * Hydrate from merged/remote state and KEEP the steps the timeline kept (25.09.2026): each is
   * re-laid onto the merged objects as a patch of the objects it wrote (lib/undoKeys ·
   * rebaseHistory), so a ↶ can no longer carry a pre-merge object back over another device's.
   */
  rebaseObjects: (objects: TacticalObject[], keep: (step: string) => boolean) => void
  /** the `objects:<id>` records store step `id` writes — `null` when the stack holds no such step */
  stepKeys: (id: string) => RecordKey[] | null
  /** the LIVE store (not this render's snapshot), read like `objects` */
  liveObjects: () => TacticalObject[]
  /** …and as stored — what a merge is diffed against */
  liveStoredObjects: () => TacticalObject[]
  /** …and the two views of it, derived on the call — for a writer that has to read an object
   *  written earlier in the same tick (a hose drawn and then linked, truppActions/lines) */
  liveViews: () => { doc: Doc; board: BoardDoc }
  /** the Plan's own write of the sheet it has open, and that sheet as it is now — also when
   *  another building came up since that render (lib/sheetHome · writeOpenSheet) */
  writeSheet: (sheet: OpenSheet, next: BoardAnno[], opts?: { gesture?: boolean }) => void
  sheetNow: (sheet: OpenSheet) => BoardAnno[]
  /** what every sheet would draw of these STORED objects – a merge asks before it writes them */
  boardOf: (stored: TacticalObject[]) => BoardDoc
  /**
   * Re-derive every baked map body: the georeference of some plan has changed, so every symbol
   * standing on that sheet now stands somewhere else on the ground. Returns HOW MANY objects
   * actually moved, so the caller can say so — and say nothing when nothing did.
   *
   * `checkpoint` lays the re-verting down as one undo step. The SEED bake (a legacy blob
   * getting its map bodies for the first time) deliberately takes no checkpoint: nothing moved
   * from anywhere, there is nothing to step back to, and a stack entry for it would be a step
   * the operator never took.
   *
   * ⚠️ `count` says WHAT the caller means by «moved» (23.09.2026): the fit effect counts only
   * relocations on the sheets whose fit changed (georefTwins · movedOnSheets), because a re-bake
   * re-derives every body and some differ for reasons that are no fit's. Without it every changed
   * object counts. And the checkpoint follows the count: a re-bake that moved nothing the caller
   * counts is still written, but it is not an undo step — there is nothing to take back.
   */
  rebake: (opts?: { checkpoint?: boolean; count?: (before: TacticalObject[], after: TacticalObject[]) => number }) => number
}

/** The plan writer — `SetStateAction` plus the one option a machine writer has to pass. */
export type SetBoard = (update: SetStateAction<BoardDoc>, opts?: { gesture?: boolean }) => void

export interface ObjectStoreOptions {
  /** the building whose plans fill the module slots now: a mark on another building's Modul 1 is
   *  on THAT sheet (lib/sheetHome). Only the reading depends on it, never what is stored. */
  shownBuilding?: ShownBuilding
  /** the plans' solved fits, read at WRITE time — a ref-backed getter, because the fits are
   *  derived far below this hook and a bake must use the current one, not the one that existed
   *  when the mutator was created. */
  getFits: () => ReadonlyMap<string, PlanFit>
  /** the layer a freshly baked map body lands on when the object has never had one */
  defaultLayer: Entity['layer']
  /** ⚠️ Bumped when a fit REALLY changes (IncidentWorkspace · fitSignature). The board view is
   *  derived THROUGH the fits, and `getFits` is a ref no memo can see into — this is what tells
   *  it a corrected georeference moved every projection on that sheet. */
  fitsVersion: number
  /** told whenever a step is laid down, with its id and the objects before and after it, so the
   *  global timeline can record it – and name it (see useUndoableDoc) */
  onCheckpoint?: (step: string, before: TacticalObject[], after: TacticalObject[]) => void
  /**
   * …and whenever a write moved an object BETWEEN the surfaces (tacticalObjects · anchorChanges).
   *
   * ⚠️ It is reported here because it can be reported nowhere else. The audit stream is emitted by
   * the surface the finger was on, and that surface speaks one document; an anchor flip changes
   * both, and the half it cannot see is the half a view-based replay needs to stay coherent (see
   * lib/replay). Once per gesture, not once per sample: the first fold past the deadzone performs
   * the flip and every later one finds it already made.
   */
  onAnchorChange?: (changes: AnchorChange[]) => void
  /** Committed edits made through another sheet, in the owning views' replay vocabulary. */
  onForeignSheetEdit?: (events: ForeignSheetEditEvent[]) => void
  /**
   * ⚠️ A plan step's fold reached an object the sheet does not own, so THIS stack took the step
   * (this file's header · «Ownership decides the undo stack»). The plan surface laid its own checkpoint when
   * the step began (workspace/usePlanStacks · rememberPlanStep), before anyone knew whom the edit would
   * touch — and one gesture is ONE step, so the caller withdraws that plan entry here. Without it
   * a plan-panel edit of a Karte-owned symbol cost two ↶ presses, and the second reported a lost
   * step. Fired once per open plan step, outside the store's updater.
   */
  onForeignStep?: () => void
  /** A compound act already holds its ONE store step (workspace/compoundStep): a foreign edit
   *  inside it folds into that step and lays none of its own — a second one wrote a second
   *  Verlauf row for one ↶ (review of #742). */
  holdsStep?: () => boolean
}

export interface ForeignSheetEditEvent {
  op: 'board.edit' | 'entity.edit' | 'draw.edit'
  payload: Record<string, unknown>
}

export function useObjectStore(
  init: TacticalObject[],
  readOnly: boolean,
  { shownBuilding, getFits, defaultLayer, fitsVersion, onCheckpoint, onAnchorChange, onForeignSheetEdit, onForeignStep, holdsStep }: ObjectStoreOptions,
): ObjectStore {
  const store = useUndoableDoc<TacticalObject[]>(init, readOnly, onCheckpoint, OBJECT_RECORDS)
  // ⚠️ Everything below reads and folds the SEATED list (lib/sheetHome); the stack itself – the
  // document, its history, what is saved – holds the stored one. `folding` is the one way between.
  const seat = (objects: TacticalObject[]) => seatObjects(objects, shownBuilding)
  const folding = (fold: (seated: TacticalObject[]) => TacticalObject[]) => (stored: TacticalObject[]) => {
    const seated = seat(stored)
    const next = fold(seated)
    return next === seated ? stored : storeObjects(next, stored, shownBuilding)
  }
  const setObjects = (fold: (seated: TacticalObject[]) => TacticalObject[]) => store.setDocRaw(folding(fold))
  const objects = useMemo(() => seatObjects(store.doc, shownBuilding), [store.doc, shownBuilding])
  const liveObjects = () => seat(store.current())

  const views = useMemo(() => viewsOf(objects), [objects])
  const doc = useMemo<Doc>(() => ({ entities: views.entities, drawings: views.drawings }), [views])
  // ⚠️ Projections FIRST, the sheet's own annos after — a sheet's ink paints over what the Karte
  // lends it, the mirror of the map view putting geo-anchored objects before the baked bodies of
  // sheet-drawn ones. Each surface paints the other's work underneath its own.
  const board = useMemo(() => boardViewOf(objects, getFits()), [objects, fitsVersion]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Fold a map document back into the store. `next === view` is the no-op an updater signals by
   *  returning what it was given (the live-GPS pass does it on every poll) — passing that on
   *  would rebuild the store, and with it every identity the memos above hang off.
   *
   *  ⚠️ The fits travel WITH the fold: a Karte edit of a sheet-anchored object writes its
   *  unit-bearing fields — a Form's width, a Hubretter's reach, an Absperrkreis's radius, a
   *  Trupp's recorded breadcrumbs — back onto the anno through that plan's own fit. */
  const foldDoc = (objects: TacticalObject[], next: Doc, view: Doc, opts?: { gesture?: boolean; movedIds?: readonly string[] }): TacticalObject[] =>
    next === view ? objects : applyDocToObjects(objects, next, getFits(), opts?.gesture ?? true,
      opts?.movedIds ? new Set(opts.movedIds) : undefined)

  /**
   * Every write, wrapped so the flips it made are reported once it is done.
   *
   * ⚠️ The fold hands its answer out through a local and the CALLBACK runs after the write, not
   * inside the updater — the same shape `rebake` uses for its `moved` count, and safe for the
   * same reason: the updater runs eagerly, exactly once (useUndoableDoc). Emitting from inside it
   * would put an audit append in a function React is entitled to re-invoke.
   */
  const reporting = (write: (see: (before: TacticalObject[], after: TacticalObject[]) => void) => void) => {
    let changes: AnchorChange[] = []
    write((before, after) => { changes = anchorChanges(before, after) })
    if (changes.length) onAnchorChange?.(changes)
  }

  const setDocRaw: ObjectStore['setDocRaw'] = (a, opts) => {
    reporting((see) => setObjects((objects) => {
      const view = docViewOf(objects)
      const next = foldDoc(objects, typeof a === 'function' ? a(view) : a, view, opts)
      see(objects, next)
      return next
    }))
  }

  const commit: ObjectStore['commit'] = (updater, opts) => {
    reporting((see) => store.commit(folding((objects) => {
      const view = docViewOf(objects)
      const next = foldDoc(objects, updater(view), view, opts)
      see(objects, next)
      return next
    })))
  }

  /**
   * …and the plan side. Only the plans whose anno list the updater actually replaced are folded
   * and re-baked: a plan drag fires this per pointer move, and re-deriving every sheet's map
   * bodies on each one would be arithmetic nobody asked for. A key that vanished from the result
   * is an empty list, which deletes that sheet's objects — the same reading `setBoard` has always
   * had, now with the object going rather than just its anno.
   */
  /**
   * The plan gesture currently running, as a token — and the token the store's step for it was
   * laid down under.
   *
   * ⚠️ A token that is OPENED and CLOSED, not a flag. As a tri-state that only ever moved
   * «open» → «done» this latched: after the first plan gesture of a session every later
   * cross-ownership write — the seven board sweeps in useTruppActions, a plan ↶ through
   * planStepAt, a Gebäude amend — found it already «done» and laid down no undo step at all.
   *
   * While one is open, its first cross-ownership fold takes the step and the rest of the samples
   * fold into it. With none open — every writer that is not a gesture — each write is its own
   * step, which is what the Trupp sweeps, a plan ↶ and a Gebäude amend need.
   *
   * ⚠️ The SURFACE opens and closes it. A gesture's end is not something the DOM can be asked
   * about: the release writes its final frame from the same pointerup any listener would hear,
   * so watching the window closed the gesture one fold too early and the last sample became a
   * second undo step — a bar turn then half-un-turned on the first ↶.
   */
  const sheetStep = useRef<symbol | null>(null)
  const stepped = useRef<symbol | undefined>(undefined)
  /** …and the id of the store step that token took — a merge that drops that step re-opens the
   *  token (`rebaseObjects`), or the rest of the gesture would fold into a step that is gone and
   *  lay none of its own */
  const steppedStep = useRef<string | null>(null)
  const foreignPending = useRef(new Map<string, { before: TacticalObject; after: TacticalObject }>())
  const foreignReporter = useRef(onForeignSheetEdit)
  foreignReporter.current = onForeignSheetEdit
  const flushForeign = () => {
    const events: ForeignSheetEditEvent[] = []
    const current = new Map(liveObjects().map((o) => [o.id, o]))
    for (const { before, after } of foreignPending.current.values()) {
      if (!after.sheet || current.get(after.id)?.sheet?.planId !== after.sheet.planId || jsonEqual(before, after)) continue
      // Full replacement preserves field removals through JSON transport as well.
      events.push({ op: 'board.edit', payload: { id: after.id, planId: after.sheet.planId, patch: after.sheet.anno, replace: true } })
      if (after.entity) events.push({ op: 'entity.edit', payload: { id: after.id, patch: after.entity, replace: true } })
      if (after.drawing) events.push({ op: 'draw.edit', payload: { id: after.id, patch: after.drawing, replace: true } })
    }
    foreignPending.current.clear()
    if (events.length) foreignReporter.current?.(events)
  }
  const beginSheetStep = () => { flushForeign(); sheetStep.current = Symbol('sheet-step') }
  const endSheetStep = () => { sheetStep.current = null; flushForeign() }

  /**
   * …and the net under it, for the gesture that never says it ended: a plan step taken from the
   * KEYBOARD opens a token no `phase === 'end'` will ever close, and the next discrete write
   * would fold into a gesture that is long over.
   *
   * ⚠️ `setTimeout(…, 0)`, so it runs AFTER the release's own final fold, and only for the
   * PRIMARY pointer — a stray second finger lifting mid-gesture used to close the token, after
   * which a 60 Hz stream checkpointed per sample and evicted the operator's real history past
   * `historyCap` on both stacks. One listener pair for the life of the hook, removed with it.
   */
  useEffect(() => {
    const onUp = (e: PointerEvent) => {
      if (!e.isPrimary) return
      const token = sheetStep.current
      if (!token) return
      setTimeout(() => { if (sheetStep.current === token) endSheetStep() }, 0)
    }
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [])

  /** A lent object as the open plan gesture found it: the `before` its first changed frame
   *  recorded. Empty outside a gesture – every write there flushes (applyBoardToObjects ·
   *  `gestureStart`). */
  const gestureStart = (id: string) => foreignPending.current.get(id)?.before
  const setBoard: SetBoard = (a, opts) => {
    const changedOwners = new Map<string, { before: TacticalObject; after: TacticalObject }>()
    let tookPlanStep = false
    reporting((see) => setObjects((objects) => {
      const view = boardViewOf(objects, getFits())
      const next = typeof a === 'function' ? a(view) : a
      if (next === view) return objects
      let out = objects
      let foreignEdit = false
      for (const planId of new Set([...Object.keys(view), ...Object.keys(next)])) {
        const annos = next[planId] ?? []
        if (annos === view[planId]) continue
        const plan = getFits().get(planId)
        const folded = bakePlan(applyBoardToObjects(out, planId, annos, plan, defaultLayer, opts?.gesture ?? true, getFits(), gestureStart), planId, plan, defaultLayer)
        const foldedById = new Map(folded.map((o) => [o.id, o]))
        for (const before of out) {
          if (!before.sheet || before.sheet.planId === planId) continue
          const after = foldedById.get(before.id)
          if (after && after.sheet?.planId === before.sheet.planId && !jsonEqual(before, after)) {
            changedOwners.set(before.id, { before: changedOwners.get(before.id)?.before ?? before, after })
          }
        }
        foreignEdit ||= touchedForeign(out, folded, planId)
        out = folded
      }
      const gesture = sheetStep.current
      // no gesture open ⇒ a discrete write, and every one of those is its own step
      if (out !== objects && foreignEdit && (gesture === null || stepped.current !== gesture) && !holdsStep?.()) {
        steppedStep.current = store.checkpoint(store.current())
        stepped.current = gesture ?? undefined // …the gesture's remaining samples fold into it
        tookPlanStep = gesture !== null
      }
      see(objects, out)
      return out
    }))
    // Outside the updater, like anchor reporting. Samples coalesce until the surface
    // commits its gesture; passive projection/re-bake never enters this write path.
    for (const [id, change] of changedOwners) foreignPending.current.set(id, {
      before: foreignPending.current.get(id)?.before ?? change.before, after: change.after,
    })
    if (sheetStep.current === null) flushForeign()
    if (tookPlanStep) onForeignStep?.()
  }

  const rebake: ObjectStore['rebake'] = (opts) => {
    // A dry pass first: `commit` lays down a checkpoint whether or not its updater changes
    // anything, and an undo step for a fit change on a sheet nobody has drawn on is a step the
    // operator never took. ⚠️ Against the LIVE store (`current()`), the same value the updater
    // below will see — reading this render's snapshot answered about a state one write behind.
    const live = liveObjects()
    const baked = bakeAll(live, getFits(), defaultLayer)
    if (baked === live) return 0
    // ⚠️ Counted on the dry pass, BEFORE the write, because the count decides whether the write
    // is a step. The updater below runs eagerly against the same live store (useUndoableDoc).
    const moved = opts?.count ? opts.count(live, baked) : baked.reduce((n, o, i) => n + (o === live[i] ? 0 : 1), 0)
    const of = (objects: TacticalObject[]) => bakeAll(objects, getFits(), defaultLayer)
    if (opts?.checkpoint && moved > 0) store.commit(folding(of)); else setObjects(of)
    return moved
  }

  /**
   * ⚠️ The writers handed out keep ONE identity for the life of the store (24.09.2026).
   *
   * Each of them is a closure over this render — `store`, `readOnly`, `onAnchorChange`, the undo
   * stacks — so each render made a new one, and an effect that listed one in its deps re-ran
   * after every render. The live-GPS pass did exactly that with `setDocRaw`: its write rendered,
   * the render made a new `setDocRaw`, the effect ran again and wrote again — a render storm and
   * React #185 on every device with the vehicle feed (Übung 23.09.2026). So the identities below
   * are fixed, and each forwards to the implementation of the LATEST render through a ref,
   * which keeps every semantic the closures had: `commit` still sees the current `readOnly`,
   * `reporting` the current `onAnchorChange`, `undo` the current stack. Assigned during render
   * like `foreignReporter` above — a child's layout effect that writes must reach this render's
   * store, not the last one's.
   */
  const gestureOpen = () => store.dragging() || sheetStep.current !== null
  const rebaseObjects: ObjectStore['rebaseObjects'] = (objects, keep) => {
    store.rebase(objects, keep)
    // ⚠️ the open plan gesture's step went with the merge: its next sample must lay a new one
    if (steppedStep.current && !keep(steppedStep.current)) { stepped.current = undefined; steppedStep.current = null }
  }
  const writeSheet: ObjectStore['writeSheet'] = (sheet, next, opts) => setBoard((b) => writeOpenSheet(b, sheet, next, shownBuilding), opts)
  const sheetNow: ObjectStore['sheetNow'] = (sheet) => annosOn(liveViews().board, sheet, shownBuilding)
  const boardOf: ObjectStore['boardOf'] = (stored) => boardViewOf(seat(stored), getFits())
  const liveViews = () => { const live = liveObjects(); return { doc: docViewOf(live), board: boardViewOf(live, getFits()) } }
  const impl = useRef({ setDocRaw, setBoard, beginSheetStep, endSheetStep, commit, beginDrag: store.beginDrag, endDrag: store.endDrag, dropDrag: store.dropDrag, steppedOver: store.steppedOver, undo: store.undo, redo: store.redo, rebake, gestureOpen, rebaseObjects, stepKeys: store.stepKeys, liveObjects, liveStoredObjects: store.current, liveViews, writeSheet, sheetNow, boardOf })
  impl.current = { setDocRaw, setBoard, beginSheetStep, endSheetStep, commit, beginDrag: store.beginDrag, endDrag: store.endDrag, dropDrag: store.dropDrag, steppedOver: store.steppedOver, undo: store.undo, redo: store.redo, rebake, gestureOpen, rebaseObjects, stepKeys: store.stepKeys, liveObjects, liveStoredObjects: store.current, liveViews, writeSheet, sheetNow, boardOf }
  // ⚠️ Every forwarder spreads the WHOLE parameter list, typed off the public signature, and
  // carries no cast: a hand-written `(a) => …` behind an `as` silently dropped `setBoard`'s
  // `{ gesture }` (24.09.2026), and tsc could not say so. Add an option to a writer and it
  // arrives; drop one from the implementation and this stops compiling.
  const writers = useMemo(() => ({
    setDocRaw: (...args: Parameters<ObjectStore['setDocRaw']>) => impl.current.setDocRaw(...args),
    setBoard: (...args: Parameters<ObjectStore['setBoard']>) => impl.current.setBoard(...args),
    beginSheetStep: (...args: Parameters<ObjectStore['beginSheetStep']>) => impl.current.beginSheetStep(...args),
    endSheetStep: (...args: Parameters<ObjectStore['endSheetStep']>) => impl.current.endSheetStep(...args),
    commit: (...args: Parameters<ObjectStore['commit']>) => impl.current.commit(...args),
    beginDrag: (...args: Parameters<ObjectStore['beginDrag']>) => impl.current.beginDrag(...args),
    endDrag: (...args: Parameters<ObjectStore['endDrag']>) => impl.current.endDrag(...args),
    dropDrag: (...args: Parameters<ObjectStore['dropDrag']>) => impl.current.dropDrag(...args),
    steppedOver: (...args: Parameters<ObjectStore['steppedOver']>) => impl.current.steppedOver(...args),
    undo: (...args: Parameters<ObjectStore['undo']>) => impl.current.undo(...args),
    redo: (...args: Parameters<ObjectStore['redo']>) => impl.current.redo(...args),
    rebake: (...args: Parameters<ObjectStore['rebake']>) => impl.current.rebake(...args),
    rebaseObjects: (...args: Parameters<ObjectStore['rebaseObjects']>) => impl.current.rebaseObjects(...args),
    stepKeys: (...args: Parameters<ObjectStore['stepKeys']>) => impl.current.stepKeys(...args),
    liveObjects: () => impl.current.liveObjects(),
    liveStoredObjects: () => impl.current.liveStoredObjects(),
    liveViews: () => impl.current.liveViews(),
    writeSheet: (...args: Parameters<ObjectStore['writeSheet']>) => impl.current.writeSheet(...args),
    sheetNow: (...args: Parameters<ObjectStore['sheetNow']>) => impl.current.sheetNow(...args),
    boardOf: (...args: Parameters<ObjectStore['boardOf']>) => impl.current.boardOf(...args),
    // read by the save path (useIncidentSync) per sample: a drag or an open plan step
    gestureOpen: () => impl.current.gestureOpen(),
  }), [])

  return {
    objects, storedObjects: store.doc, doc, board,
    ...writers,
    canUndo: store.canUndo, canRedo: store.canRedo,
    replaceObjects: store.replace,
  }
}

/**
 * Did this fold touch an object the sheet does not OWN — one the Karte holds and the sheet was
 * merely showing? That is what decides which undo stack is owed a step: a sheet's own
 * annotations are restored by its own history, and anything else is a store-level act.
 */
function touchedForeign(before: TacticalObject[], after: TacticalObject[], planId: string): boolean {
  const now = new Map(after.map((o) => [o.id, o]))
  for (const o of before) if (o.sheet?.planId !== planId && now.get(o.id) !== o) return true
  return false
}

/** How the store is made of records for undo: one object per id, the merge's own unit — and what
 *  each object LINKS to (docking, Leitung attachments, its Trupp, a Gebäude storey), so a step
 *  that re-states a link is dropped with the record it links to (undoKeys · objectRefs). */
const OBJECT_RECORDS = listById<TacticalObject>('objects', objectRefs)

/** …and what every sheet DRAWS, for the same reason: an updater must see the LIVE store. ONE
 *  builder per sheet (tacticalObjects · sheetAnnos), shared with the write seam's own «what did
 *  it look like a moment ago» — see the note there for what two orders cost. Exported for the
 *  merge, which has to know which sheets a changed object is shown on (undoKeys · planViewChanges). */
export function boardViewOf(objects: TacticalObject[], fits: ReadonlyMap<string, PlanFit>): BoardDoc {
  const out: BoardDoc = {}
  const planIds = new Set<string>(fits.keys())
  for (const o of objects) if (o.sheet) planIds.add(o.sheet.planId)
  for (const planId of planIds) {
    const annos = sheetAnnos(objects, planId, fits.get(planId))
    if (annos.length) out[planId] = annos
  }
  return out
}

/** The Karte's document of one store snapshot. Derived per write (the render path uses the memo
 *  above) — an updater must see the LIVE store, or two writes in the same tick would each build
 *  on the pre-render one and the second would silently revert the first. */
function docViewOf(objects: TacticalObject[]): Doc {
  const { entities, drawings } = viewsOf(objects)
  return { entities, drawings }
}
