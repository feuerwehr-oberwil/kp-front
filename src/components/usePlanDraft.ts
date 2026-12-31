// The Plan's draft machine: the shape in the hand while Linie / Fläche / Absperrkreis is armed,
// the magnet of a line being drawn, the commit funnel (✓ «Fertig», a released freehand stroke,
// «Als Linie übernehmen») and the release that asks «Speichern · Verwerfen · Weiterzeichnen» when
// an open drawing is left. Lifted out of the Whiteboard (sweep A.1, 25.10.2026). The decisions are
// lib/draftMachine's and the magnet is lib/useDraftMagnet, the same two the Karte runs through
// lib/useMapDrawing (docs/tactical-objects.md · Lage ↔ Plan parity). The pointer plumbing that
// feeds it is the Whiteboard's ink overlay (components/usePlanCreate).
//
// On the Gebäude stack it also runs the Grundriss preset (27.10.2026, docs/plans-and-buildings.md
// · Drawing a Grundriss): the Wand of the Linie is an ordinary ink with a `role` and its own look,
// drawn in Punkte mode, snapped by lib/planSnap, and the tool stays armed after each piece. A
// Wand's corner dragged – while it is still open or afterwards – snaps the same way
// (snapDraftVertex / snapWallVertex, for useWbVertexEdit).

import { useCallback, useEffect, useRef, useState } from 'react'
import type React from 'react'
import type { BoardAnno, BoardPoint, BoardTool, LineAttachment } from '../types'
import { appConfig } from '../config/appConfig'
import { newId } from '../lib/ids'
import { fillTemplate } from '../lib/format'
import { annoLogName } from '../lib/drawingEdit'
import { toast } from '../lib/ui'
import { askOpenDraft, draftActive as isDraftActive, finishKind, releaseDraft as releaseDraftOf } from '../lib/draftMachine'
import { joinTargets, useDraftMagnet } from '../lib/useDraftMagnet'
import { useLatest } from '../lib/useLatest'
import type { MagneticTarget } from '../lib/lineAttachments'
import { stackRange } from '../lib/stackFloors'
import { clamp01 } from '../lib/whiteboard'
import { GRUNDRISS_STYLE } from '../lib/grundriss'
import { backtracks, segsOf, snapMove, snapPoint, snapWall, type Anchor, type Pt, type Seg, type SnapResult, type SnapTargets } from '../lib/planSnap'
import type { PlanEndpointDrag } from './useWbVertexEdit'
import type { PlanLogExtra } from './Whiteboard'
import type { BoardGeometry } from '../lib/floorArrangement'

const COLORS = appConfig.drawing.colors

/** The style every new Plan ink is born with – never the last edited ink's (3am sweep §2,
 *  23.10.2026; the Karte's twin is useMapDrawing · DRAW_DEFAULTS). */
export const INK_DEFAULTS = { color: appConfig.drawing.defaultColor, width: 5, dashed: false, marker: '', arrow: false } as const

/** The Grundriss preset of the Linie (the Wand) – `BoardAnno.role`; its look is
 *  lib/grundriss · GRUNDRISS_STYLE (the Karte's «Art» row writes it too). */
export type GrundrissRole = NonNullable<BoardAnno['role']>
/** The symbols a Leitung is laid through: its Punkte snap onto their centre (lib/planSnap). */
const PASSAGE_SYMBOLS: ReadonlySet<string> = new Set(['GB Ture Durchgang', 'GB Ture BS R30', 'GB Treppe 8'])

/** The snap ring under the pointer, in board px: where the next point would land, and the open
 *  draft's last point when it is on that storey (the mouse's rubber band runs from there). */
export interface SnapRing { x: number; y: number; snapped: boolean; from?: [number, number] }

interface Args {
  tool: BoardTool
  setTool: (tool: BoardTool) => void
  /** which building's paper is on screen: a draft belongs to the one it was drawn on */
  sheetKey: string
  /** the sheet's drawn annos */
  annos: BoardAnno[]
  /** the board document's funnel (useBoardDoc) */
  add: (a: BoardAnno) => void
  log: (icon: string, text: string, extra?: PlanLogExtra) => void
  setSelId: (id: string | null) => void
  onLineAttached?: (annoId: string, attachment: LineAttachment) => void
  /** open ONE ↶ step over several writes (Whiteboard · Props.historyGroup) */
  historyGroup?: () => () => void
  /** the magnet's surface: board px of a stored point, the sheet's target walk (`draftStart` is
   *  the claim the draft's first end already made), and what a target becomes */
  sW: number
  sH: number
  /** where each storey stands, and the way between a pointer, stack space and a stored point */
  geo: BoardGeometry
  /** the Gebäude floor stack: the Grundriss presets and the snap live here only */
  stack: boolean
  /** the building outline of a storey as rings in board px (none off the stack, or for a pack) */
  outlinePx?: (floor: number) => Pt[][]
  planCandidatesAt: (sourceId: string, pointer: [number, number], floor: number, draftStart?: LineAttachment) => MagneticTarget[]
  planAttachmentFor: (c: MagneticTarget) => LineAttachment
  /** an endpoint drag in progress — its armed line target is rung «Angekuppelt» too */
  planEndpointDragState: PlanEndpointDrag | null
  /** the session may not write now (Whiteboard · Props.locked): an open drawing cannot be saved */
  locked?: boolean
  /** can this render's sheet still take a drawing (Whiteboard · Props.sheetOpen) */
  sheetOpen?: () => boolean
  /** «Weiterzeichnen» was picked: close whatever the leave opened (the symbol palette) */
  onContinue?: () => void
}

/** The Plan's draft machine; see the file header. WHEN the hand is released (a tool change,
 *  arming the Georeferenz, leaving the document) is the Whiteboard's to decide; it calls
 *  `releaseDraft`. Called where the create tools begin, so its effect runs where it always did. */
export function usePlanDraft({
  tool, setTool, sheetKey, annos, add, log, setSelId, onLineAttached, historyGroup,
  sW, sH, geo, stack, outlinePx, planCandidatesAt, planAttachmentFor, planEndpointDragState, locked = false, sheetOpen, onContinue,
}: Args) {
  const { mapX, mapY, place, localAt } = geo
  // Every new ink starts from the ONE plain default (INK_DEFAULTS) – the Karte's rule
  // (useMapDrawing · DRAW_DEFAULTS). Until 23.10.2026 the DrawEditor's edits were written back
  // here as the next ink's template, marker and arrowhead included (3am sweep §2).
  const { color, width, dashed, marker, arrow: lineArrow } = INK_DEFAULTS
  // Fläche: tapped nodes, or a dragged outline — the Lage map's `areaMode`, same default and
  // same reason (a fire's edge has no corners to tap).
  const [areaMode, setAreaMode] = useState<'nodes' | 'freehand'>('nodes')
  /** the open drawing and the tool it was started under: a release goes by that tool, whatever is
   *  armed by then */
  const [held, setHeld] = useState<{ pts: BoardPoint[]; under: BoardTool } | null>(null)
  const toolNow = useLatest(tool)
  /** the drawing a release took already: the effects of one commit can each ask for it, and all of
   *  them still see it in the hand */
  const released = useRef<typeof held>(null)
  const draft = held?.pts ?? null
  const setDraft = useCallback((next: React.SetStateAction<BoardPoint[] | null>) => {
    const armed = toolNow.current
    setHeld((was) => {
      const grown = typeof next === 'function'
      const pts = grown ? next(was?.pts ?? null) : next
      return pts && { pts, under: (grown && was?.under) || armed }
    })
  }, [toolNow])
  /** the lock as it is now, for a release or an answer that comes from an earlier render */
  const lockedNow = useLatest(locked)
  /** …and the sheet: another building's can come up while a question is open */
  const sheetNow = useLatest(sheetKey)
  /** Absperrkreis being dragged out: centre (plan-normalized, storey-local) + radius as a
   *  fraction of the plan width. The drag IS the shape here, exactly as on the Karte
   *  (useMapCanvasGestures · circle), so it lives beside `draft` and never in the document. */
  const [circleDraft, setCircleDraft] = useState<{ x: number; y: number; floor: number; r: number } | null>(null)
  const draftAttachments = useRef<{ startAttachment?: LineAttachment; endAttachment?: LineAttachment }>({})
  // the single Linie tool's input mode: Freihand (drag) ↔ Punkte (tap each vertex), like the Lage map
  const [lineMode, setLineMode] = useState<'freehand' | 'nodes'>('freehand')
  // the storey the draft was started on (a Fläche pins every vertex to it)
  const draftFloor = useRef(0)
  // the Grundriss preset the Linie draws with (Gebäude stack; see `grundriss` below) …
  const [preset, setPreset] = useState<GrundrissRole | null>(null)
  // … and the one the draft in the hand was STARTED with: a release reads it after the tool (and
  // with it `grundriss`) has already moved on
  const [draftRole, setDraftRole] = useState<GrundrissRole | null>(null)
  // the snap ring under the pointer (SnapRing), drawn by the Whiteboard
  const [ring, setRing] = useState<SnapRing | null>(null)
  // A preset belongs to its armed tool: putting the Linie down puts it down too, so the next
  // Linie is a plain one again («Weiterzeichnen» re-arms both at once, see releaseDraft); the
  // ring goes with any tool change. Adjusted while rendering (the tool it was armed for is kept
  // beside it), so no effect re-renders the board a second time.
  const [armedFor, setArmedFor] = useState(tool)
  if (armedFor !== tool) {
    setArmedFor(tool)
    setRing(null)
    if (tool !== 'line') setPreset(null)
  }
  // the magnet of a line being DRAWN — the Karte's own machine (lib/useDraftMagnet), in board px
  // over the sheet's target walk (Whiteboard · planCandidatesAt / planAttachmentFor)
  const planMagnet = useDraftMagnet<BoardPoint>({
    project: (p) => [mapX(p[2], p[0]) * sW, mapY(p[2], p[1]) * sH],
    candidates: (p) => planCandidatesAt('__draft__', [mapX(p[2], p[0]) * sW, mapY(p[2], p[1]) * sH], p[2] ?? 0, draftAttachments.current.startAttachment),
    attachmentFor: (c) => planAttachmentFor(c),
  })
  const planDraftMagnetState = planMagnet.state
  // node-based (tap each vertex, then finish): the area tool, and the Linie tool in Punkte mode.
  // In Freihand mode the Linie tool drags a stroke instead (the Whiteboard's ink overlay).
  const noding = (tool === 'area' && areaMode === 'nodes') || (tool === 'line' && lineMode === 'nodes')
  /** the drag IS the shape right now — a freehand Linie or a freehand Fläche. The one
   *  predicate the three pointer handlers share, so the two tools cannot drift apart. */
  const inking = (tool === 'line' && lineMode === 'freehand') || (tool === 'area' && areaMode === 'freehand')
  // the in-progress node draft is committable: an area needs ≥3 pts, a Punkte-mode line ≥2 (gates ✓)
  const draftActive = isDraftActive(tool, { lineMode, areaMode }, draft?.length ?? 0)
  /** The draft magnet's phases from the ink overlay (lib/useDraftMagnet). `atStart` is the caller's
   *  claim on pointerDOWN only — a MOVE re-derives it from the stroke's own first point. What the
   *  press lands on is banked into `draftAttachments` at once, as the Trupp rule reads it
   *  (Whiteboard · planCandidatesAt). */
  const updatePlanDraftMagnet = (point: BoardPoint, phase: 'start' | 'move', atStart = false) => {
    if (phase === 'start') draftAttachments.current = { ...draftAttachments.current, ...planMagnet.start(point, atStart) }
    else planMagnet.move(point)
  }
  /** The «Angekuppelt» rings, the Karte's `joinPreview` in board px (lib/useDraftMagnet ·
   *  joinTargets), ringed in the TARGET line's ink. */
  const planJoinPreview = (): { key: string; point: [number, number]; color: string }[] =>
    joinTargets(planDraftMagnetState, planEndpointDragState)
      .map((c) => ({ key: c.key, point: c.point, color: annos.find((a) => a.id === c.target.id)?.color || COLORS[0] }))
  /** Settle the stroke's magnet: an end whose ring CLOSED fills its slot in `draftAttachments`,
   *  unless the press already banked one there. */
  const finishPlanDraftMagnet = () => {
    const out = planMagnet.end()
    if (!out) return
    const da = draftAttachments.current
    draftAttachments.current = {
      ...da,
      ...(!da.startAttachment && out.startAttachment ? { startAttachment: out.startAttachment } : {}),
      ...(!da.endAttachment && out.endAttachment ? { endAttachment: out.endAttachment } : {}),
    }
  }

  // create a Linie from a finished path (a freehand drag OR a node-tapped draft), baking the sticky
  // preset's arrow/marker/dash – or the Wand's look and `role`. Mirrors the Lage map's
  // createLine, so both surfaces behave identically. Returns the anno; addLine below is the
  // interactive wrapper (select + drop to pan so the style editor opens).
  // the board writer of the LATEST render: a «Speichern» answered later (releaseDraft, tapPoint)
  // must not write through the `add` of the render that asked – that one closes over the board as
  // it was then and would overwrite whatever landed while the question was open (a remote merge).
  // ⚠️ A PASSIVE effect, not a layout one: on a sheet switch the Whiteboard's [activeId] cleanup
  // releases the open drawing, and passive cleanups run before passive setups – so that release
  // still writes through the OLD sheet's writer. A layout effect re-pointed the ref first, and the
  // drawing landed on the sheet switched to (CodeRabbit on #514, 28.10.2026).
  const addRef = useRef(add)
  useEffect(() => { addRef.current = add })
  const commitLine = (pts: BoardPoint[], role?: GrundrissRole | null, put = addRef.current, storeyEdges = false): BoardAnno => {
    const id = newId('l')
    const floor = pts[0]?.[2] ?? draftFloor.current
    const anno: BoardAnno = role
      ? { id, kind: 'draw', pts, floor, role, ...GRUNDRISS_STYLE[role] }
      : { id, kind: 'draw', pts, floor, color, width, ...draftAttachments.current,
          dashed: dashed || undefined, ...(marker ? { marker } : {}), ...(lineArrow ? { arrow: true } : {}), ...(storeyEdges ? { storeyEdges } : {}) }
    // ⚠️ the hose and the Trupp link its end makes are ONE ↶ step (hunt 24.11.2026,
    // frontend-state F5): the link's own step joins this group
    const endStep = historyGroup?.() ?? (() => {})
    try {
      put(anno)
      // a stroke that ENDED on a Trupp's chip is that Trupp's Leitung — both ends are reported,
      // because either of them may be the coupling (see Whiteboard · Props.onLineAttached)
      for (const a of [anno.startAttachment, anno.endAttachment]) if (a) onLineAttached?.(id, a)
    } finally { endStep() }
    // the jump-back aims at the line's FIRST node: a Leitung can run across two floors, and the
    // end it was started from is the end the operator was standing at when the row was written
    const W = appConfig.copy.whiteboard
    // the Karte's row for the same line («Rettungsachse gezeichnet»), on the Plan (ENT.8)
    log('pen', role === 'wand' ? W.placeWand : fillTemplate(W.drawnOnPlan, { name: annoLogName(anno) ?? '' }), { annoId: id, x: pts[0]?.[0], y: pts[0]?.[1], floor })
    draftAttachments.current = {}
    return anno
  }
  /** `storeyEdges`: a freehand stroke with the vertices thinAcross added (types · BoardAnno) */
  const addLine = (pts: BoardPoint[], storeyEdges = false) => { const { id } = commitLine(pts, undefined, undefined, storeyEdges); setSelId(id); setTool('pan') }
  // create a Fläche from a finished ring — the twin of commitLine/addLine: addArea selects it +
  // drops to pan so its draggable vertex handles are immediately usable (matches the Lage map,
  // where a finished area auto-selects for reshaping).
  // ⚠️ an area lives on ONE storey: the caller pins every vertex to the same floor.
  const commitArea = (pts: BoardPoint[], put = addRef.current): BoardAnno => {
    const id = newId('a')
    const floor = pts[0]?.[2] ?? draftFloor.current
    const anno: BoardAnno = { id, kind: 'area', pts, floor, color, width, dashed }
    put(anno)
    log('area', fillTemplate(appConfig.copy.whiteboard.drawnOnPlan, { name: annoLogName(anno) ?? '' }), { annoId: id, x: pts[0]?.[0], y: pts[0]?.[1], floor })
    return anno
  }
  const addArea = (pts: BoardPoint[]) => { const { id } = commitArea(pts); setSelId(id); setTool('pan') }
  // Absperrkreis / Gefahrenradius — the plan twin of the Karte's createCircle (lib/useMapDrawing):
  // the same hazard colour, dashed slim ring and default fill, undoable + journaled + audited
  // through the same `add`. Drops to pan with the circle selected so its radius stepper is right
  // there, exactly as the map's does.
  const addCircle = (x: number, y: number, floor: number, radiusN: number) => {
    const id = newId('c')
    const circle: BoardAnno = { id, kind: 'circle', x, y, floor, radiusN, color: appConfig.drawing.circleColor,
      dashed: true, width: appConfig.drawing.circleLineWidth, fillOpacity: appConfig.drawing.circleFillOpacity }
    add(circle)
    log('circle', fillTemplate(appConfig.copy.whiteboard.drawnOnPlan, { name: annoLogName(circle) ?? '' }), { annoId: id, x, y, floor })
    setSelId(id); setTool('pan')
  }
  /** One piece of a Wand, committed while the tool stays ARMED (no selection, no pan) – each its
   *  own ↶. Null when the points are not a line yet. */
  const commitPiece = (pts: BoardPoint[], role: GrundrissRole): BoardAnno | null =>
    pts.length < 2 ? null : commitLine(pts, role)
  // commit the in-progress node shape: a Linie (≥2 pts) or a Fläche (≥3 pts, closed + filled) —
  // the Karte's rule (lib/draftMachine · finishKind). Then drop to pan so it's immediately
  // selectable — except a Grundriss piece, whose tool stays armed for the next one.
  const finishShape = () => {
    const d = draft
    const role = draftRole
    const kind = d ? finishKind(tool, d.length) : null
    if (role) {
      if (d && kind) { setDraft(null); commitPiece(d, role) }
      return
    }
    setDraft(null)
    if (d && kind === 'line') addLine(d)
    else if (d && kind === 'area') addArea(d)
    else setTool('pan')
  }
  const cancelShape = () => { setDraft(null); draftAttachments.current = {} }

  // --- the Grundriss preset and the snap (Gebäude stack only) ------------------------------
  /** the preset in force: the Wand on the Linie, on the stack only */
  const grundriss: GrundrissRole | null = stack && tool === 'line' ? preset : null
  /** board px of a stored point on its storey */
  const toPx = (p: BoardPoint): Pt => [mapX(p[2] ?? draftFloor.current, p[0]) * sW, mapY(p[2] ?? draftFloor.current, p[1]) * sH]
  /** The stored point for a snapped spot (board px) on `floor`. Where the storeys stand apart it stays on
   *  the storey: a right angle or a crossing can lie past the edge. */
  const landed = (p: Pt, floor: number): BoardPoint => {
    const [x, y] = localAt(floor, p[0] / sW, p[1] / sH)
    return geo.apart ? [clamp01(x), clamp01(y), floor] : [x, y, floor]
  }
  /** What can pull a point on `floor` (lib/planSnap): the Wände and every Fläche (round 2: «snap
   *  to an area»), the draft's own points, the building outline, and the Durchgang / Treppe
   *  centres. `skip` leaves out one Wand corner being dragged and the two pieces at it – of a
   *  committed Wand (`id`), or of the open draft (`id: null`, `own` is then the whole draft).
   *  `moving` leaves out whole annos – a selection being moved is no target for itself. */
  const snapTargets = (floor: number, own: readonly BoardPoint[], skip?: { id: string | null; idx: number }, moving?: readonly string[]): SnapTargets => {
    const segs: Seg[] = [], ends: Pt[] = [], centres: Pt[] = []
    const take = (pts: Pt[], closed: boolean) => { segs.push(...segsOf(pts, closed)); ends.push(...pts) }
    /** an open polyline without corner `idx` and its two pieces (null = a point on another storey) */
    const takeSkipping = (px: (Pt | null)[], idx: number) => {
      px.forEach((p, i) => { if (p && i !== idx) ends.push(p) })
      segsOf(px.map((p) => p ?? [NaN, NaN])).forEach((sg, i) => { if (i !== idx && i !== idx - 1 && !sg.some((p) => Number.isNaN(p[0]))) segs.push(sg) })
    }
    for (const a of annos) {
      if (moving?.includes(a.id)) continue
      if (((a.role === 'wand' && a.kind === 'draw') || a.kind === 'area') && a.pts && (a.floor ?? 0) === floor) {
        const px = a.pts.map(([x, y, f]): Pt | null => ((f ?? a.floor ?? 0) === floor ? [mapX(floor, x) * sW, mapY(floor, y) * sH] : null))
        if (skip?.id === a.id) takeSkipping(px, skip.idx)
        else take(px.filter((p) => p != null), a.kind === 'area')
      } else if (a.kind === 'symbol' && a.symbol && PASSAGE_SYMBOLS.has(a.symbol) && a.x != null && a.y != null) {
        const { from, to } = stackRange(a)
        if (floor >= from && floor <= to) centres.push([mapX(floor, a.x) * sW, mapY(floor, a.y) * sH])
      }
    }
    if (skip?.id === null) takeSkipping(own.map((p) => ((p[2] ?? draftFloor.current) === floor ? toPx(p) : null)), skip.idx)
    else take(own.map(toPx), false)
    for (const ring of outlinePx?.(floor) ?? []) take(ring, true)
    return { segs, ends, centres }
  }
  /** Where a Punkte tap at board-normalized `n` lands on `floor`, given the draft in the hand
   *  (`own`, this storey's points) and the drawing it belongs to. Off the stack, or for a
   *  Fläche, nothing pulls it. */
  const snapAt = (n: [number, number], floor: number, own: readonly BoardPoint[], role: GrundrissRole | null): SnapResult & { pt: BoardPoint } => {
    const free = place(n, floor)
    const at: Pt = [mapX(floor, free[0]) * sW, mapY(floor, free[1]) * sH]
    const mode = role ?? (tool === 'line' ? 'line' : null)
    if (!stack || !mode || !(sW > 0 && sH > 0)) return { p: [at[0], at[1]], snapped: false, pt: free }
    const res = snapPoint(at, { mode, draft: own.map(toPx), targets: snapTargets(floor, role ? own : []) })
    // a point nothing moved keeps the tap's own coordinates (no round trip through px)
    const moved = res.p[0] !== at[0] || res.p[1] !== at[1]
    if (!moved) return { ...res, pt: free }
    const pt = landed(res.p, floor), [x, y] = geo.apart ? toPx(pt) : res.p
    return { ...res, p: [x, y], pt }
  }
  /** the snap ring for a pointer at board-normalized `n` (null clears it) — the mouse's hover and
   *  a finger's press; only where something can snap */
  const showRing = (n: [number, number] | null, floor: number, mouse: boolean) => {
    if (!n || !stack || !(grundriss || (tool === 'line' && lineMode === 'nodes'))) { setRing(null); return }
    const role = draft ? draftRole : grundriss
    // over another storey than the open piece's, a tap starts a new piece there (tapPoint)
    const own = draft && role && floor !== draftFloor.current ? [] : (draft ?? []).filter((p) => (p[2] ?? draftFloor.current) === floor)
    const s = snapAt(n, floor, own, role)
    const last = own[own.length - 1]
    const prev = own[own.length - 2]
    const back = role && last && prev && backtracks(toPx(prev), toPx(last), s.p)
    const next: SnapRing = { x: s.p[0], y: s.p[1], snapped: s.snapped, ...(mouse && last && !s.finish && !back ? { from: [...toPx(last)] as [number, number] } : {}) }
    // a pointer that stays caught on the same spot re-renders nothing
    setRing((was) => (was && was.x === next.x && was.y === next.y && was.snapped === next.snapped
      && was.from?.[0] === next.from?.[0] && was.from?.[1] === next.from?.[1] ? was : next))
  }

  /**
   * One Punkte tap on the ink overlay at board-normalized `n`, over storey `floor` — what
   * usePlanCreate hands every node tap of the Linie / Fläche. Plain inks: a Linie's points follow
   * the pointer's storey, a Fläche stays on its first; on the stack a Linie's point snaps onto a
   * Durchgang / Treppe. A Wand stays on its storey, snaps (lib/planSnap), finishes on its last
   * point, closes on its first, and a point straight back along the piece just drawn commits that
   * piece and starts the next one there (one ↶ per piece). A tap on ANOTHER storey while a piece
   * is open asks first, then starts there.
   */
  const tapPoint = (n: [number, number], floor: number) => {
    const role = draft ? draftRole : grundriss
    if (draft && role && floor !== draftFloor.current) {
      const d = draft
      const first = snapAt(n, floor, [], role).pt
      const startThere = () => { draftAttachments.current = {}; draftFloor.current = floor; setDraftRole(role); setDraft([first]) }
      // a lone first point is no piece: nothing to ask about
      if (d.length < 2) { startThere(); return }
      void askOpenDraft(drawingName('line', role), lockedNow).then((answer) => {
        // locked meanwhile: the piece went with the tool, and its toast said so (releaseDraft)
        // …and so it did with its sheet, which settled it (Whiteboard · the document cleanup)
        if (answer === 'continue' || answer === 'locked' || sheetNow.current !== sheetKey) return
        if (answer === 'save') commitPiece(d, role)
        startThere()
      })
      return
    }
    if (!draft) { draftFloor.current = floor; setDraftRole(role) }
    const pointFloor = tool === 'line' && !role ? floor : draftFloor.current
    const own = (draft ?? []).filter((p) => (p[2] ?? draftFloor.current) === pointFloor)
    const s = snapAt(n, pointFloor, own, role)
    if (role && draft) {
      if (s.finish) { finishShape(); return }
      if (s.close) { closePiece(); return }
      const last = draft[draft.length - 1], prev = draft[draft.length - 2]
      if (prev && backtracks(toPx(prev), toPx(last), s.p)) {
        commitPiece(draft, role)
        setDraft([s.pt])
        return
      }
    }
    setDraft((d) => (d ? [...d, s.pt] : [s.pt]))
  }
  /** Close the open Wand on its first point: it runs back to where it started. The tool stays
   *  armed. */
  const closePiece = () => {
    const d = draft, role = draftRole
    if (!d || !role) return
    setDraft(null)
    commitPiece([...d, d[0]], role)
  }
  /** A still tap on one of the draft's own grips (WbDraftHandles sit above the ink overlay, so a
   *  tap there never reaches tapPoint): on a Wand the last point finishes it and the first of a
   *  Wand with ≥3 points closes it. A plain ink's grips only reshape. */
  const tapDraftVertex = (idx: number) => {
    const d = draft, role = draftRole
    if (!d || !role) return
    if (idx === d.length - 1) finishShape()
    else if (idx === 0 && d.length >= 3) closePiece()
  }
  /** Pick the Linie's / Fläche's input on the dock: Freihand, Punkte, or (Linie, on the stack) the
   *  Wand. An open drawing of another kind is left first (it asks), so a Wand never turns into a
   *  Leitung half-way; a stroke still under the finger is dropped. */
  const pickInput = (next: 'freehand' | 'nodes' | GrundrissRole) => {
    const role = next === 'freehand' || next === 'nodes' || tool !== 'line' ? null : next
    const mode = next === 'freehand' ? 'freehand' : 'nodes'
    if (draft?.length && (role !== draftRole || mode === 'freehand' || inking)) releaseDraft()
    setPreset(role)
    if (tool === 'area') setAreaMode(mode)
    else setLineMode(mode)
  }

  /**
   * Where corner `idx` of a Wand dragged to board-normalized `n` lands: the same targets and the
   * same right-angle preference as drawing, against BOTH of its neighbours, minus the corner
   * itself and its two pieces. Shows the ring there. Returns the stored point, on `floor`.
   */
  const snapCorner = (pts: readonly BoardPoint[], idx: number, floor: number, n: [number, number], skipId: string | null): BoardPoint => {
    const free = place(n, floor)
    if (!stack || !(sW > 0 && sH > 0)) return free
    const px = (p?: BoardPoint): Pt | undefined => (p && (p[2] ?? floor) === floor ? [mapX(floor, p[0]) * sW, mapY(floor, p[1]) * sH] : undefined)
    const anchors: Anchor[] = []
    for (const [nb, before] of [[idx - 1, idx - 2], [idx + 1, idx + 2]]) {
      const from = px(pts[nb])
      if (from) anchors.push({ from, before: px(pts[before]) })
    }
    const s = snapWall([mapX(floor, free[0]) * sW, mapY(floor, free[1]) * sH], { anchors, targets: snapTargets(floor, skipId === null ? pts : [], { id: skipId, idx }) })
    const pt = landed(s.p, floor), [x, y] = geo.apart ? toPx(pt) : s.p
    setRing({ x, y, snapped: s.snapped })
    return pt
  }
  /** A committed Wand's corner dragged to `n` (useWbVertexEdit · vertMove) – it stays on its
   *  storey. `null` for `n` clears the ring. */
  const snapWallVertex = (wall: BoardAnno, idx: number, n: [number, number] | null): BoardPoint | null => {
    if (!n || !wall.pts) { setRing(null); return null }
    return snapCorner(wall.pts, idx, wall.pts[idx]?.[2] ?? wall.floor ?? 0, n, wall.id)
  }
  /** A node of the OPEN Wand dragged to `n` (useWbVertexEdit · draftVertMove; round 3 – the Wand
   *  stays open while it is drawn, so this is the drag the owner makes most). `null` when the
   *  draft is no Wand (the caller keeps its plain move) or for `n` = null, which clears the ring. */
  const snapDraftVertex = (idx: number, n: [number, number] | null): BoardPoint | null => {
    if (!n || !draft || !draftRole) { setRing(null); return null }
    return snapCorner(draft, idx, draftFloor.current, n, null)
  }

  /**
   * A rigid move of the selection `ids` (round 3, 27.10.2026; useWbBodyDrag · drawMove,
   * useWbSelectionBar · barApply): `moved` are its Wand corners and ends where this frame puts
   * them – board-normalized x, board-wide y – on storey `floor`. Returns the extra shift (same
   * units) that lands one of them exactly on a Wand, a Fläche edge or the outline (lib/planSnap ·
   * snapMove) and shows the ring there; null, and no ring, when nothing is in reach, off the stack
   * or for `moved` = null (the release).
   */
  const snapMoveOf = (ids: readonly string[], floor: number, moved: readonly (readonly [number, number])[] | null): [number, number] | null => {
    if (!moved?.length || !stack || !(sW > 0 && sH > 0)) { setRing(null); return null }
    const { segs, ends } = snapTargets(floor, [], undefined, ids)
    // `moved` is stack space; the targets lie where the storey is drawn
    const ox = mapX(floor, 0), oy = mapY(floor, 0) - geo.stackY(floor, 0)
    const hit = snapMove(moved.map(([x, y]): Pt => [(x + ox) * sW, (y + oy) * sH]), { segs, ends })
    setRing(hit ? { x: hit.at[0], y: hit.at[1], snapped: true } : null)
    return hit ? [hit.d[0] / sW, hit.d[1] / sH] : null
  }

  // --- leaving an open drawing (27.10.2026: asks; replaced the A6 auto-commit of 29.08.) ------
  /** what the open drawing is called in the question and on its pill */
  const drawingName = (kind: 'line' | 'area', role: GrundrissRole | null) =>
    role ? appConfig.copy.whiteboard.grundriss[role] : kind === 'line' ? appConfig.copy.drawingEditor.line : appConfig.copy.drawingEditor.area
  /**
   * Whatever disarms a create tool with a draft still in the hand — picking another tool or mode,
   * ✕, Escape, arming the Georeferenz, switching the document, leaving the surface — lands here
   * (the Lage map runs the identical contract — the decision and the question are
   * lib/draftMachine's). A committable draft (Punkte-Linie ≥2, Fläche ≥3) asks «Speichern ·
   * Verwerfen · Weiterzeichnen»: the leave itself goes through at once and the drawing waits in
   * the question — «Speichern» commits it through the same commitLine/commitArea the ✓ takes (one
   * ↶, no selection stolen), «Weiterzeichnen» hands it back to the hand under its re-armed tool.
   * `ask: false` is the leave nobody can answer for — the DOCUMENT goes, and with it the funnel
   * the answer would write through: it commits at once and a toast says so. Under a lock nothing
   * can be saved, so the drawing goes and a toast says that. A fragment below the minimum and a
   * mid-stroke Freihand remnant go silently.
   */
  const releaseDraft = ({ ask = true }: { ask?: boolean } = {}) => {
    if (!held?.pts.length || released.current === held) return
    const d = held.pts
    const role = draftRole
    const closed = { get current() { return lockedNow.current || sheetOpen?.() === false } }
    // ⚠️ the lock of NOW, not of this closure: the document cleanup calls the release of the last
    // unlocked render when the Wiedergabe takes the sheet away in the same step (releaseRef)
    const release = releaseDraftOf({ from: held.under, lineMode: role ? 'nodes' : lineMode, areaMode, count: d.length, locked: closed.current, ask })
    if (release.type === 'keep') return
    released.current = held
    setDraft(null)
    const att = { ...draftAttachments.current } // commitLine consumes the ref
    draftAttachments.current = {}
    const sayDiscarded = () => toast(appConfig.copy.toolDock.draftDiscarded, { icon: 'info' })
    if (release.type === 'discard') sayDiscarded()
    // a stroke cut off mid-drag: its magnet goes with it, or the ring would hang on the sheet
    if (release.type === 'drop') planMagnet.end()
    if (release.type === 'drop' || release.type === 'discard') return
    const kind = release.kind
    // the sheet went while the question was open: its own writer still leads there (lib/sheetHome ·
    // writeOpenSheet), the latest one would put the drawing on the sheet that took its place
    const gone = () => sheetNow.current !== sheetKey
    const save = () => {
      draftAttachments.current = att
      const put = gone() ? add : addRef.current
      if (kind === 'line') commitLine(d, role, put)
      else commitArea(d, put)
    }
    const name = drawingName(kind, role)
    const saveAndSay = () => { save(); toast(fillTemplate(appConfig.copy.toolDock.autoCommitted, { name })) }
    if (release.type === 'commit') { saveAndSay(); return }
    void askOpenDraft(name, closed).then((answer) => {
      if (answer === 'locked') sayDiscarded()
      // «Weiterzeichnen» has no sheet to go on with: kept, like a drawing whose document is left
      else if (gone() && answer !== 'discard') saveAndSay()
      else if (answer === 'save') save()
      else if (answer === 'continue') {
        draftAttachments.current = att
        draftFloor.current = d[0]?.[2] ?? 0
        setDraftRole(role)
        setHeld({ pts: d, under: kind })
        if (kind === 'line') setLineMode('nodes')
        else setAreaMode('nodes')
        setPreset(role)
        setTool(kind)
        onContinue?.()
      }
    })
  }

  // Another tool in the hand is a leave. «Weiterzeichnen» arms the drawing's own tool, so it is none.
  // …and a half-dragged cordon goes with the tool: its overlay unmounts with it, so nothing would
  // ever end the gesture and the preview ring would hang on the sheet
  useEffect(() => {
    if (held && held.under !== tool) releaseDraft()
    setCircleDraft(null)
  }, [tool]) // eslint-disable-line react-hooks/exhaustive-deps -- a leave is a change of the tool only

  return {
    lineMode, setLineMode, areaMode, setAreaMode, draft, setDraft, circleDraft, setCircleDraft,
    // refs the ink overlay and the vertex grips write too — named as refs across the hook boundary
    draftAttachmentsRef: draftAttachments, draftFloorRef: draftFloor, setDraftRole,
    noding, inking, draftActive, planDraftMagnetState, updatePlanDraftMagnet, planJoinPreview, finishPlanDraftMagnet,
    addLine, addArea, addCircle, finishShape, cancelShape, releaseDraft,
    grundriss, pickInput, tapPoint, tapDraftVertex, snapWallVertex, snapDraftVertex, snapMoveOf, ring, showRing, openName: draft?.length ? drawingName(tool === 'area' ? 'area' : 'line', draftRole) : null,
  }
}
