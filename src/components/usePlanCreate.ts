// The create tools on the Plan's ink overlay: Linie (Freihand or Punkte), Fläche, Absperrkreis,
// Notiz, Symbol, Form (the Rotation's two taps), Trupp, Maßstab and Messen. Freehand draws on the
// drag itself; every other tool places on a genuine TAP, so a drag pans the board and a second
// finger pinches it, as on the Lage map. Lifted out of the Whiteboard (sweep A.1, 25.10.2026);
// what a draft becomes is components/usePlanDraft's, the Rotation's claim ring is useWbRotor's.
// Lage ↔ Plan parity: docs/tactical-objects.md.

import { useCallback, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type React from 'react'
import type { BoardAnno, BoardPoint, BoardTool, NoteSize, ShapeKind, Trupp } from '../types'
import type { SymbolsApi } from '../lib/useSymbols'
import { appConfig } from '../config/appConfig'
import { newId } from '../lib/ids'
import { fillTemplate, formatSymbolName, formatTime } from '../lib/format'
import { serverNow } from '../lib/serverClock'
import { DRAG_DEADZONE_PX } from '../lib/useHoldToDrag'
import { oneFingerZoom, type OneFingerZoom } from '../lib/tapDragZoom'
import { rdpIndices, isTapStroke, FREEHAND_SIMPLIFY_PX } from '../lib/lineStyle'
import { frameBatch } from '../lib/frameBatch'
import { minPoints } from '../lib/vertexOps'
import { nextTeamName } from '../lib/placedTrupps'
import { seedSymbolProps } from '../lib/symbols'
import { SHAPE_DEFS, SHAPE_MIN_N, SHAPE_TWO_POINT, rotationBox, type rotationBoundsN } from '../lib/shapes'
import { autoNoteWN, noteScale } from '../lib/notes'
import { floorLabel } from '../lib/whiteboard'
import { withDrawingStorey, type SheetDrawing } from '../lib/floorPackBinding'
import { DOOR_SNAP_PX, DOOR_SYMBOL, nearestWall } from '../lib/grundriss'
import type { useBoardView } from './useBoardView'
import type { usePlanDraft } from './usePlanDraft'
import type { usePlanMeasure } from './usePlanMeasure'
import type { useWbRotor } from './useWbRotor'
import type { PlanLogExtra } from './Whiteboard'
import { thinAcross, type BoardGeometry } from '../lib/floorArrangement'

const TEAM_COLORS = appConfig.drawing.teamColors // distinct accent per team (cycled)

/** A placement press on the ink overlay, deferred to pointer-up: where it went down, the pan it
 *  offsets from, and whether it has travelled (then it is a pan, not a tap). */
export type InkTap = { x: number; y: number; px: number; py: number; moved: boolean }

type BoardView = ReturnType<typeof useBoardView>

interface Args {
  tool: BoardTool
  setTool: (tool: BoardTool) => void
  /** what the symbol / Form tool places next, and the place-lock (lib/useTacticalSelection · usePlacement) */
  pending: string | null
  /** the name an armed own vehicle is placed with (components/Palette · VehicleCell) */
  pendingLabel?: string
  pendingShape: ShapeKind | null
  placeLock: boolean
  setPaletteOpen: (open: boolean) => void
  /** the Gebäude floor stack: a press lands on the storey under it */
  stack: boolean
  /** a plain sheet's storey drawings (Modul 6 with its storeys side by side): a symbol landing in
   *  one takes its storey (lib/floorPackBinding · withDrawingStorey); empty elsewhere */
  drawings: readonly SheetDrawing[]
  toNorm: (clientX: number, clientY: number) => [number, number] | null
  /** the board on the glass: `w` is one storey's width in client px */
  boardUnit: () => { w: number } | null
  /** a stored point → client px */
  toClient: (floor: number | undefined, x: number, y: number) => { x: number; y: number } | null
  /** where each storey stands, and the way between a pointer, stack space and a stored point */
  geo: BoardGeometry
  sW: number
  sH: number
  /** a storey tile's height / width (lib/whiteboard · tileAspectOf) – a Durchgang's turn on its wall */
  tileAR: number
  scale: number
  posRef: BoardView['posRef']
  scaleRef: BoardView['scaleRef']
  applyView: BoardView['applyView']
  zoomTo: BoardView['zoomTo']
  canvasRef: React.RefObject<HTMLDivElement | null>
  /** the placement press in flight — the Whiteboard's, because the rotor's claim ring reads it too */
  inkTapRef: React.MutableRefObject<InkTap | null>
  /** the hooks this one drives: the draft in the hand, the Rotation's claim ring, Maßstab/Messen */
  planDraft: ReturnType<typeof usePlanDraft>
  rotor: ReturnType<typeof useWbRotor>
  measure: ReturnType<typeof usePlanMeasure>
  /** a two-point Form (Rotation) is armed, and its first point once it is laid */
  rotPlacing: boolean
  rotStart: BoardPoint | null
  setRotStart: (p: BoardPoint | null) => void
  /** the Rotation's run bounds in plan-width fractions (lib/shapes · rotationBoundsN) */
  rotN: ReturnType<typeof rotationBoundsN>
  /** the style the next Notiz carries, and its base font size (Whiteboard · txtBase) */
  noteDefaults: { size: NoteSize; plain: boolean; color: string }
  txtBase: number
  setNotePanelId: (id: string | null) => void
  setNotePlacedId: (id: string | null) => void
  sym: SymbolsApi
  onRecent: (name: string) => void
  annos: BoardAnno[]
  trupps: Trupp[]
  placedTeamNames?: () => (string | undefined)[]
  onLinkTrupp?: (annoId: string, truppId: string) => void
  /** a Trupp chip waits for the picker: where it was tapped */
  setTruppPick: (at: { x: number; y: number; floor: number } | null) => void
  add: (a: BoardAnno) => void
  log: (icon: string, text: string, extra?: PlanLogExtra) => void
  setSelId: (id: string | null) => void
  /** a press, offered to the one-finger zoom with what the tool leaves it (useBoardGestures) */
  tapZoomPress: (e: React.PointerEvent, allow: OneFingerZoom) => void
  /** the one-finger zoom has taken this pointer — it neither pans nor places */
  tapZoomOwns: (pointerId: number) => boolean
}

/** The ink overlay's pointer handlers and the placement they make; see the file header. */
export function usePlanCreate({
  tool, setTool, pending, pendingLabel, pendingShape, placeLock, setPaletteOpen, stack, drawings,
  toNorm, toClient, boardUnit, geo, sW, sH, tileAR, scale, posRef, scaleRef, applyView, zoomTo, canvasRef, inkTapRef,
  planDraft, rotor, measure, rotPlacing, rotStart, setRotStart, rotN, noteDefaults, txtBase, setNotePanelId, setNotePlacedId,
  sym, onRecent, annos, trupps, placedTeamNames, onLinkTrupp, setTruppPick, add, log, setSelId, tapZoomPress, tapZoomOwns,
}: Args) {
  const { floorAt, place, held, localY, stackY, mapX, mapY } = geo
  const {
    draft, setDraft, circleDraft, setCircleDraft, draftAttachmentsRef, draftFloorRef, setDraftRole, inking, noding, lineMode, areaMode,
    updatePlanDraftMagnet, finishPlanDraftMagnet, addLine, addArea, addCircle, grundriss, tapPoint, showRing,
  } = planDraft
  // a Leitung's ends couple (the draft magnet); a Wand is layout and couples to nothing
  const magnetic = tool === 'line' && !grundriss
  const { claimRotTarget, clearRotMagnet, rotMagnetRef, rotPanPaused: rotPanPausedRef } = rotor
  const { calNodes, setCalNodes, setCalPrompt, calWhyRef, setRefMInput, lastRefM, calibrated, setMeasPath, measMode } = measure
  // two-finger pinch tracking ON the create-tool ink overlay, so the user can pinch-zoom the
  // plan WITHOUT leaving the active draw/measure tool (the overlay otherwise swallows pointers)
  const inkPtrs = useRef<Map<number, { x: number; y: number }>>(new Map())
  const inkPinch = useRef<number | null>(null)
  /** The capture layer's ref. When the layer goes away under a finger (a lock, a tool put down),
   *  that press is over: its release lands elsewhere, and a finger left in the map would make the
   *  next one the second of a pinch. */
  const inkLayer = useCallback(() => () => {
    inkPtrs.current.clear()
    inkPinch.current = null
    inkTapRef.current = null
    rotPanPausedRef.current = false
  }, [inkTapRef, rotPanPausedRef])
  const inkPinchPts = () => {
    const [a, b] = [...inkPtrs.current.values()]
    if (!a || !b) return null
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }
  }

  // A freehand Linie's samples wait here and join `draft` once per animation frame: a pencil gives
  // several per frame, and each `setDraft` renders the whole Whiteboard. `draft` stays the one
  // owner of the stroke – the frame commits it at once (flushSync), so the release reads a
  // committed `draft` plus the samples no frame has drawn yet (`ink.take`). A draft dropped
  // meanwhile (a tool change mid-stroke) stays dropped. A freehand Fläche is not batched.
  const [ink] = useState(() => {
    let queue: BoardPoint[] = []
    const frame = frameBatch(() => {
      const q = queue; queue = []
      flushSync(() => { setDraft((d) => (d ? [...d, ...q] : d)) })
    })
    return {
      push: (p: BoardPoint) => { queue.push(p); frame.schedule() },
      /** the samples no frame has drawn yet; their frame is called off */
      take: () => { const q = queue; queue = []; frame.cancel(); return q },
      drop: () => { queue = []; frame.cancel() },
    }
  })

  /** Where a Durchgang placed at (x, y) on `floor` lands: on the nearest Wand within ~30 screen px,
   *  turned along it (lib/grundriss), else free and unturned. Gebäude stack only – null elsewhere. */
  const doorSeat = (x: number, y: number, floor: number) =>
    stack && pending === DOOR_SYMBOL && sW ? nearestWall(annos, floor, x, y, tileAR, DOOR_SNAP_PX / sW) : null
  // the Durchgang the next tap would place, shown under a MOUSE before the tap (a finger has no hover)
  const [doorGhost, setDoorGhost] = useState<{ x: number; y: number; floor: number; rotation: number } | null>(null)
  const hoverDoor = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse' || tool !== 'symbol' || pending !== DOOR_SYMBOL || !stack) { if (doorGhost) setDoorGhost(null); return }
    const n = toNorm(e.clientX, e.clientY); if (!n) return
    const floor = floorAt(n[1]), [x, y] = place(n, floor)
    const seat = doorSeat(x, y, floor)
    setDoorGhost(seat ? { x: seat.x, y: seat.y, floor, rotation: seat.rotation } : { x, y, floor, rotation: 0 })
  }

  // --- create-tool interactions (on the ink overlay) ---
  // every created anno carries its storey (floor) and tile-local coords; on a
  // single-sheet doc that's floor 0 and coords == board-normalized.
  const inkDown = (e: React.PointerEvent) => {
    inkPtrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (inkPtrs.current.size >= 2) {
      // a second finger means "pinch-zoom", not "place another point": abort an in-progress
      // freehand stroke (node/area drafts keep their tapped vertices) and start the pinch
      e.stopPropagation()
      // an aborted stroke leaves no line, so it may leave no attachment either — the start one
      // armed on pointerdown would otherwise ride along into the next line (see inkUp)
      if (inking) { ink.drop(); setDraft(null); if (tool === 'line') { finishPlanDraftMagnet(); draftAttachmentsRef.current = {} } }
      setCircleDraft(null) // two fingers navigate — no cordon is laid by a pinch
      inkTapRef.current = null // a second finger → pinch-zoom, not a node tap
      inkPinch.current = inkPinchPts()?.dist ?? null
      return
    }
    // one finger under a create tool (lib/tapDragZoom · oneFingerZoom): Messen's tap-and-drag zooms
    // (a quick second tap is still a point), Freihand's double tap zooms (its drag is the stroke),
    // every other tool places on a tap — the Kreis included — so there only the pinch zooms
    tapZoomPress(e, oneFingerZoom(inking ? 'draw' : tool === 'measure' ? 'measure' : 'place'))
    const n = toNorm(e.clientX, e.clientY); if (!n) return
    e.stopPropagation() // placement owns this pointer — don't let the stage ALSO start a board pan
    const floor = stack ? floorAt(n[1]) : 0
    const [x, y] = place(n, floor)
    if (magnetic) {
      const atStart = !draft?.length
      if (atStart) draftAttachmentsRef.current = {}
      else draftAttachmentsRef.current = { ...draftAttachmentsRef.current, endAttachment: undefined }
      updatePlanDraftMagnet([x, y, floor], 'start', atStart)
    }
    if (tool === 'circle') {
      // Absperrkreis: press = the centre, drag = the radius, exactly the Karte's grammar
      // (useMapCanvasGestures · circle). The ring shows at its default radius the instant the
      // finger lands — «etwas ist hier, zieh es auf» — instead of a zero-size point, and a
      // release without a drag commits that default rather than nothing.
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
      draftFloorRef.current = floor
      setCircleDraft({ x, y, floor, r: appConfig.drawing.circleInitialRadiusN })
      return
    }
    if (inking) {
      // Freehand is the one create gesture that IS the drag — the stroke follows the finger,
      // so it can't double as a pan. Every OTHER create tool places on a single tap (placeNode/inkUp).
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
      draftFloorRef.current = floor
      setDraftRole(null) // a stroke is never a Grundriss piece
      ink.drop()
      setDraft([[x, y, floor]])
      return
    }
    // All tap-to-place tools — Maßstab, node-draw (Linie/Fläche), Text, Symbol, Trupp —
    // mirror the Lage map: a DRAG pans the board, only a genuine tap drops/places. Defer to
    // pointer-up so a pan never leaves a stray node/symbol/chip behind; capture so the drag tracks
    // past the overlay edge.
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    inkTapRef.current = { x: e.clientX, y: e.clientY, px: posRef.current.x, py: posRef.current.y, moved: false }
    // …and a two-point shape's tap may claim a symbol: press, hold until the ring closes, let go
    if (rotPlacing) claimRotTarget({ x: e.clientX, y: e.clientY }, floor)
    // a finger sees where the point will land while it presses (the mouse already did, hovering)
    if (noding) showRing(n, floor, e.pointerType === 'mouse')
  }
  // create a resource chip — linked to a tracked Trupp when one is picked, else a generic team
  const placeTeamChip = (x: number, y: number, floor: number, trupp?: Trupp) => {
    const teams = annos.filter((a) => a.kind === 'resource').length
    const id = newId('r')
    // generic chips are numbered from the ONE counter of the Einsatz — every surface's chips
    // and every registered Trupp — so a second «Trupp 1» cannot appear anywhere (placedTeamNames)
    const name = trupp ? trupp.name : nextTeamName([
      ...annos.filter((a) => a.kind === 'resource').map((a) => a.text),
      ...(placedTeamNames?.() ?? []),
    ], trupps)
    const color = TEAM_COLORS[teams % TEAM_COLORS.length]
    add({ id, kind: 'resource', x, y, floor, text: name, t: formatTime(new Date(serverNow())), color, trail: [], truppId: trupp?.id })
    if (trupp) onLinkTrupp?.(id, trupp.id)
    // the row already states a place («auf Plan gesetzt»); on a floor stack that place is a
    // storey, so it is named (18.09.2026 — same rule as useTruppActions · placeTruppOnPlan)
    setSelId(id); log('flag', fillTemplate(appConfig.copy.whiteboard.placeTeam, { name }) + (stack ? ` · ${floorLabel(floor)}` : ''), { annoId: id, x, y, floor })
  }
  // deferred placement for the node tools: run on a genuine tap (pointer-up without a pan). Mirrors
  // the bodies the Lage map runs on click — Maßstab nodes, node-draw vertices, Text, Symbol,
  // Trupp. Freehand is the exception (it draws on the drag itself), so it never routes through here.
  const placeNode = (e: React.PointerEvent) => {
    const n = toNorm(e.clientX, e.clientY); if (!n) return
    let floor = stack ? floorAt(n[1]) : 0
    let [x, y] = place(n, floor)
    // a two-point shape's tap lands ON the symbol whose ring closed under it, not beside it
    if (rotPlacing) {
      const claimed = rotMagnetRef.current?.armed ? rotMagnetRef.current : null
      clearRotMagnet()
      if (claimed) { x = claimed.x; y = claimed.y; floor = claimed.floor }
    }
    if (tool === 'scale') {
      // Maßstab: tap the TWO endpoints of the printed scale bar; the second tap opens the
      // metre-entry popover. Coords stay board-normalized (converted to measure space on confirm).
      const next: [number, number][] = [...calNodes, n]
      if (next.length >= 2) { setCalNodes([]); setCalPrompt({ a: next[0], b: next[1], why: calWhyRef.current }); setRefMInput(lastRefM == null ? '' : String(lastRefM)) }
      else setCalNodes(next)
      return
    }
    if (tool === 'measure') {
      // Messen: each tap drops a measurement node (mirrors the Lage map's measure tool). A plan
      // without a scale has nothing to measure in: where it can be set, Messen is already at
      // «Massstab» (usePlanMeasure); a locked surface just can't measure until someone with edit
      // rights has set the scale – the panel says exactly that.
      if (!calibrated) return
      // a Fläche is measured on one storey, its first point's; a Strecke may go on on another
      setMeasPath((p) => [...p, measMode === 'area' && p.length ? held(n, floorAt(p[0][1])) : n])
      return
    }
    if (noding) {
      // node-based Linie / Fläche: each tap drops a vertex; ✓ («Fertig») closes the shape, never a
      // double tap (UX sweep M4, owner 20./21.10.2026: a double tap is a map function, and while a
      // tool is armed the tool owns every tap). A quick second tap lands on the grip the first one
      // just laid, so it adds no corner. Where the point lands — storey, snap, the Grundriss
      // pieces' finish / close / backtrack — is the draft machine's (usePlanDraft · tapPoint).
      tapPoint(n, floor)
      return
    }
    if (tool === 'text') {
      const id = newId('t')
      // carries whatever was chosen in the armed dock; the 'm'/off/no-colour defaults stay
      // ABSENT rather than written out, so an untouched note is byte-identical to a legacy one
      add({
        id, kind: 'text', x, y, floor, text: '',
        // a fresh note follows what gets typed into it (lib/notes · autoNoteWN); dragging the
        // width grip later ends that and the dragged width stands
        wN: autoNoteWN('', txtBase * scale * noteScale(noteDefaults.size), sW), noteAutoW: true,
        noteSize: noteDefaults.size === 'm' ? undefined : noteDefaults.size,
        notePlain: noteDefaults.plain || undefined,
        color: noteDefaults.color || undefined,
      })
      // Straight into typing — in the detail sheet, with the caret already in its text field
      // (05.09., in lockstep with the Karte: IncidentWorkspace's note placement). The on-canvas
      // inline editor is still the desktop double-tap.
      setSelId(id); setNotePanelId(id); setNotePlacedId(id); setTool('pan'); log('type', appConfig.copy.whiteboard.placeText, { annoId: id, x, y, floor })
      return
    }
    if (tool === 'symbol') {
      if (!pending) { setPaletteOpen(true); return }
      const id = newId('s'); const s = pending
      // a Durchgang near a Wand sits ON it, turned along it, on this storey only (lib/grundriss)
      const seat = doorSeat(x, y, floor)
      if (seat) { x = seat.x; y = seat.y }
      // shared seeding (label / subtitle / fields) — identical to the Lage placement
      // path, so a plan symbol now carries the same editable structure as a map one
      // …and on a sheet with storey drawings (Modul 6) it takes the storey of the drawing it lands in
      add(withDrawingStorey(null, { id, kind: 'symbol', x, y, floor, ...seedSymbolProps(s, sym.symbols, pendingLabel), ...(seat ? { rotation: seat.rotation, onWall: seat.wallId } : null) }, drawings))
      onRecent(s); log('hex', fillTemplate(appConfig.copy.whiteboard.placeSymbol, { name: pendingLabel || formatSymbolName(s) }), { annoId: id, x, y, floor })
      // unlocked: place once, then drop to pan with the new symbol selected so its
      // editor + rotor are immediately usable. locked: stay armed (no selection) to
      // drop several in a row. Same one-at-a-time / lock model as the Lage map.
      if (placeLock) setSelId(null)
      else { setTool('pan'); setSelId(id) }
      return
    }
    if (tool === 'shape') {
      if (!pendingShape) { setPaletteOpen(true); return }
      const id = newId('sh'); const k = pendingShape
      const def = SHAPE_DEFS[k]
      const name = appConfig.copy.shapes.names[k] ?? appConfig.copy.shapes.kindLabel
      // same defaults + naming as the Lage placement path; size is normalized to the plan width
      let geom: Pick<BoardAnno, 'x' | 'y' | 'floor' | 'rotation' | 'sizeN' | 'aspect'> =
        { x, y, floor, sizeN: def.defaultSizeN, rotation: 0 }
      // ── A Rotation is laid between two PLACES (lib/shapes · SHAPE_TWO_POINT) ──────────────
      // The twin of the Lage map's two taps, in plan space: first the Wasserbezug, then the
      // Brandstelle. A second tap on the SAME spot lays down the default run instead, so nobody
      // is ever left holding half a gesture with no way to finish it.
      if (SHAPE_TWO_POINT[k]) {
        if (!rotStart) { setRotStart([x, y, floor]); return }
        // ⚠️ y is normalized against the board HEIGHT and sizeN against its WIDTH, so the two
        // axes are only comparable once y is scaled by the board's own proportions
        const f0 = rotStart[2] ?? floor
        // …and where the storeys stand apart its second point stays on the first one's storey: a loop
        // over the gap would lie on neither
        if (geo.apart && floor !== f0) { [x, y] = place([x, stackY(floor, y)], f0); floor = f0 }
        const gy0 = stackY(f0, rotStart[1]), gy1 = stackY(floor, y)
        const dx = x - rotStart[0], dy = (gy1 - gy0) * (sH / sW)
        const span = Math.hypot(dx, dy)
        const apart = span >= SHAPE_MIN_N
        const box = rotationBox(apart ? span : rotN.runN, rotN.w)
        geom = {
          x: apart ? (x + rotStart[0]) / 2 : rotStart[0],
          // the midpoint is halved in BOARD space and re-localised into the first tap's storey —
          // averaging two storey-local y's from different storeys puts the loop nowhere
          y: apart ? localY((gy0 + gy1) / 2, f0) : rotStart[1],
          floor: f0,
          rotation: apart ? Math.round((((Math.atan2(dy, dx) * 180) / Math.PI % 360) + 360) % 360) : 0,
          sizeN: box.size,
          aspect: Math.round(box.aspect * 1000) / 1000,
        }
        setRotStart(null)
      }
      add({ id, kind: 'shape', shape: k, color: def.defaultColor, label: name, ...geom })
      // a Form's row is the Karte's («Pfeil platziert»), on the Plan (ENT.8) – not «Symbol …»
      log('hex', fillTemplate(appConfig.copy.whiteboard.shapeOnPlan, { name }), { annoId: id, x: geom.x, y: geom.y, floor: geom.floor })
      // unlocked: place once → pan with the shape selected (its two ends usable); locked: keep
      // placing – a two-point Rotation too, as on the Lage (useMapActions · onMapClick, GESTURES.14)
      if (placeLock) setSelId(null)
      else { setTool('pan'); setSelId(id) }
      return
    }
    if (tool === 'resource') {
      // if any Trupps are being tracked, ask WHICH one this chip is (listing the names);
      // otherwise drop a generic Team N. Placed trupps are listed too so the names always appear
      // once a Trupp is tracked — and so are the ones that are OUT (05.09.), which is the same
      // list the picker itself renders.
      if (trupps.length) { setTruppPick({ x, y, floor }); setTool('pan') }
      else { placeTeamChip(x, y, floor); setTool('pan') }
    }
  }
  const inkMove = (e: React.PointerEvent) => {
    if (!inkTapRef.current) hoverDoor(e)
    if (inkPtrs.current.has(e.pointerId)) inkPtrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (inkPinch.current != null) {
      const m = inkPinchPts(); const el = canvasRef.current
      if (m && el && inkPinch.current > 0 && m.dist > 0) {
        const r = el.getBoundingClientRect(); zoomTo(m.dist / inkPinch.current, m.mx - r.left, m.my - r.top)
      }
      if (m) inkPinch.current = m.dist
      return
    }
    if (inkTapRef.current) {
      // a two-point shape's press keeps its claim under the travelling finger
      if (rotPlacing) {
        const wasPaused = rotPanPausedRef.current
        const at = toNorm(e.clientX, e.clientY)
        claimRotTarget({ x: e.clientX, y: e.clientY }, at && stack ? floorAt(at[1]) : 0)
        // while the ring fills the board must not pan (rotPanPaused): the wobble budget is the
        // magnet radius, not the tap threshold below. Leaving the ring hands the pan back —
        // re-anchored to where the finger rests now, so the board doesn't jump by the wobble.
        if (rotPanPausedRef.current) return
        if (wasPaused) {
          const st = inkTapRef.current
          // …and if the finger has already travelled past the tap threshold by the time it left
          // the ring, this was a drag all along: the tap dies here, as it does on the Karte,
          // where MapLibre's own click tolerance is long gone by that distance.
          if (Math.hypot(e.clientX - st.x, e.clientY - st.y) > DRAG_DEADZONE_PX) st.moved = true
          st.x = e.clientX; st.y = e.clientY; st.px = posRef.current.x; st.py = posRef.current.y
        }
      }
      const n = toNorm(e.clientX, e.clientY)
      const floor = n && stack ? floorAt(n[1]) : draftFloorRef.current
      if (magnetic && n) updatePlanDraftMagnet(place(n, floor), 'move')
      // node tool: drag pans the board (and disqualifies the tap). 8px of slop tolerates finger
      // jitter so a still tap still places. Pan from the recorded origin, like useBoardGestures.
      const st = inkTapRef.current, dx = e.clientX - st.x, dy = e.clientY - st.y
      if (!st.moved && Math.hypot(dx, dy) > 8) st.moved = true
      // …unless it is the second press of tap-and-drag: then the drag ZOOMS (stageMove, as the
      // move bubbles on) and the board must not pan under it — and the release places nothing
      if (st.moved && !tapZoomOwns(e.pointerId)) applyView(scaleRef.current, { x: st.px + dx, y: st.py + dy })
      // the ring follows a still press; a pan is no placement, so it has none
      if (noding) showRing(st.moved ? null : n, floor, e.pointerType === 'mouse')
      return
    }
    // a mouse hovering a Punkte tool: the ring follows the pointer, the rubber band from the last point
    if (noding && e.pointerType === 'mouse' && inkPtrs.current.size === 0) {
      const n = toNorm(e.clientX, e.clientY)
      showRing(n, n && stack ? floorAt(n[1]) : 0, true)
      return
    }
    if (circleDraft) {
      // the radius is the pointer's distance from the centre as a fraction of the sheet's width
      const c = toClient(circleDraft.floor, circleDraft.x, circleDraft.y), unit = boardUnit(); if (!c || !unit) return
      setCircleDraft({ ...circleDraft, r: Math.hypot(e.clientX - c.x, e.clientY - c.y) / unit.w })
      return
    }
    if (!inking || !draft) return
    const n = toNorm(e.clientX, e.clientY); if (n) {
      // a Fläche is one storey's: where the storeys stand apart it stays on its first, at its edge
      const floor = stack && !(geo.apart && tool === 'area') ? floorAt(n[1]) : draftFloorRef.current
      const p = place(n, floor)
      if (tool === 'line') { updatePlanDraftMagnet(p, 'move'); ink.push(p) }
      else setDraft((d) => (d ? [...d, p] : [p]))
    }
  }
  const inkUp = (e?: React.PointerEvent) => {
    if (e) inkPtrs.current.delete(e.pointerId)
    // the claim survives just long enough for placeNode to consume it, and no longer
    if (rotPlacing && (!e || e.type !== 'pointerup' || inkTapRef.current?.moved)) clearRotMagnet()
    if (inkPtrs.current.size < 2) inkPinch.current = null
    if (inkTapRef.current) {
      const st = inkTapRef.current; inkTapRef.current = null
      rotPanPausedRef.current = false // the press is over — whatever happens next pans normally
      // a clean pointer-up that never panned is a tap → drop the node; a drag (moved) or a
      // pointer-cancel just leaves the panned view as-is, with no stray node placed.
      if (e && e.type === 'pointerup' && !st.moved) placeNode(e)
      finishPlanDraftMagnet()
      // a finger's ring goes with the finger; the mouse's is re-aimed by its next move
      if (e?.pointerType !== 'mouse') showRing(null, 0, false)
      return
    }
    if (circleDraft) {
      const c = circleDraft; setCircleDraft(null)
      // a real drag keeps its dragged radius; a tap (below the minimum) drops the default-size
      // cordon, so the tool never does «nothing» — the radius is editable either way
      if (e && e.type === 'pointerup') {
        addCircle(c.x, c.y, c.floor, c.r >= appConfig.drawing.circleMinRadiusN ? c.r : appConfig.drawing.circleInitialRadiusN)
      }
      return
    }
    // A freehand stroke commits when the operator lifts the finger. Any other end – the system took
    // the touch (a call, a system gesture) – drops it, as on the Karte (useMapCanvasGestures).
    const released = e?.type === 'pointerup'
    // A dragged Fläche: the same thinned stroke as a freehand Linie, closed into a ring. No
    // magnet and no attachments — those belong to a Leitung's ends, and an area has none.
    if (tool === 'area' && areaMode === 'freehand' && draft) {
      const px = draft.map(([x, y, floor]): [number, number] => [mapX(floor ?? draftFloorRef.current, x) * sW, mapY(floor ?? draftFloorRef.current, y) * sH])
      if (released && !isTapStroke(px)) {
        const idx = rdpIndices(px, FREEHAND_SIMPLIFY_PX)
        if (idx.length >= minPoints('area')) addArea(idx.map((i) => draft[i]))
      }
      setDraft(null)
      return
    }
    if (tool === 'line' && lineMode === 'freehand' && draft) {
      // ⚠️ The magnet is settled BEFORE the line is built. `finishPlanDraftMagnet` is what writes an
      // armed END attachment into `draftAttachments`, and `addLine` is what consumes that ref and
      // empties it — in the other order the end attachment missed its own line and was left lying
      // in the ref for whatever got drawn next.
      finishPlanDraftMagnet()
      // thin the raw stroke into a clean, editable polyline (drops the point clusters a slow finger
      // dumps at the start/end). Node-mode lines keep their explicit taps (finishShape doesn't thin).
      const stroke = [...draft, ...ink.take()]
      const px = stroke.map(([x, y, floor]): [number, number] => [mapX(floor ?? draftFloorRef.current, x) * sW, mapY(floor ?? draftFloorRef.current, y) * sH])
      if (released && !isTapStroke(px)) {
        const { startAttachment, endAttachment } = draftAttachmentsRef.current
        const across = geo.apart
          ? thinAcross(stroke, geo, ([x, y, floor]) => [mapX(floor, x) * sW, mapY(floor, y) * sH], { start: !!startAttachment, end: !!endAttachment })
          : []
        addLine(across.length ? across : rdpIndices(px, FREEHAND_SIMPLIFY_PX).map((i) => stroke[i]))
      } else {
        // ── Abheben ist der Rückzieher ──────────────────────────────────────────────────────
        // The stroke went nowhere (or was cut off), so nothing may be left behind — least of all the start
        // attachment that armed the instant the finger landed on a target (lineAttachments ·
        // armDwell). Without this the next line drawn anywhere on the plan inherited it.
        draftAttachmentsRef.current = {}
      }
      setDraft(null)
    }
  }

  return { inkLayer, inkDown, inkMove, inkUp, placeTeamChip, doorGhost, clearDoorGhost: () => setDoorGhost(null) }
}
