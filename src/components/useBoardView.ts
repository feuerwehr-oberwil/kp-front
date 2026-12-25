import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react'
import type { BuildingDoc, PlanDocument } from '../types'
import type { PlanScale } from '../lib/planScale'
import { activeViewDeg } from '../lib/footprint'
import { TOP_INSET } from '../lib/whiteboard'
import type { BoardRest } from '../lib/useBoardRest'
import { useLatest } from '../lib/useLatest'

/**
 * The Whiteboard's zoom/pan view state. Zoom is by LAYOUT (board pixel size = fit ×
 * scale), not a CSS transform, so the PDF + symbols + text re-rasterize crisply at the
 * actual zoom. Mirrors scale/pos into refs so wheel/pinch/button math reads current
 * values synchronously (StrictMode-safe). Owns the focal-point wheel-zoom listener.
 */
/** Zoom bounds. 1 is «eingepasst» (the board exactly fills the canvas), NOT a real-world
 *  scale — so the floor below it buys margin AROUND the plan: room to drag a symbol to an
 *  edge, and a whole Gebäude floor-stack in one view. Below fit the board stays centred
 *  (see zoomTo), because panning a board smaller than its canvas only loses it. */
export const MIN_SCALE = 0.6
/** ⚠️ Since 21.09.2026 this is the FLOOR of a sheet's ceiling, not the ceiling: a sheet drawn from
 *  tiles may zoom until a paper millimetre is `MAX_CSS_PX_PER_PAPER_MM` wide (lib/planTiles ·
 *  paperMaxScale), because a multiple of «eingepasst» gave an A1 a sixth of the real magnification
 *  it gave an A4. A sheet without tiles keeps exactly this.
 *
 *  8, not 6 — one more press of the + button (each step is ×1.3). At 6 a Modul sheet stopped
 *  just short of the zoom that makes a hydrant number or a room label readable at arm's length,
 *  which is the whole reason anybody zooms a plan in the first place. The board re-rasterizes at
 *  the real zoom (layout, not a CSS transform), so the extra step costs sharpness nothing. */
export const MAX_SCALE = 8
/** …and one press MORE on the Gebäude floor-stack (16.09.2026). A storey tile is 1/N of the
 *  board, so at MAX_SCALE one storey of a five-storey stack is only as big on the glass as a
 *  Modul sheet is at 1.6 — «Gebäude könnte eine Zoomstufe mehr vertragen» (Bastian). The step is
 *  affordable now that a storey rasterises its OWN drawing at the budget a whole page gets
 *  (components/FloorPage), which is ~2.3× the pixels across the drawing it had before. */
export const MAX_SCALE_STACK = 10.4

/** A board view as it is remembered: the layout zoom, the pan offset in canvas px, and the
 *  `sig` the plan had when it was put away (see boardViewSignature). `cols` = the columns the
 *  Gebäude's storeys stood in (lib/floorArrangement; absent = one). */
export interface BoardView { scale: number; x: number; y: number; sig: string; cols?: number }
/** planId → last view. Held by the CALLER, like the plan undo stacks (see Whiteboard · hist):
 *  the Whiteboard unmounts on every surface switch, so a memory kept in its own state would be
 *  thrown away by the very act it exists to survive. */
export type BoardViews = Record<string, BoardView | undefined>

/** «eingepasst» — the board exactly fills the canvas, centred. What a first visit opens at. */
export const FIT_VIEW = { scale: 1, x: 0, y: 0 } as const

const isAt = (v: { scale: number; x: number; y: number }, w: typeof v) => v.scale === w.scale && v.x === w.x && v.y === w.y

/**
 * The view a board opens at — the Plan twin of the map's `resumeViewState` (lib/mapView):
 * the operator's own framing when we have one, else the default.
 *
 * Remembered only while the plan still LOOKS the way it did: a zoom into the top-left corner of
 * a plan whose image, floor stack or calibration has since changed frames something else now, so
 * a stale `sig` falls back to fit instead of dropping the operator somewhere arbitrary. The same
 * goes for storeys that stand in another number of columns now (`cols`, when that is known).
 */
export const resumeBoardView = (saved: BoardView | undefined, sig: string, fit: { scale: number; x: number; y: number } = FIT_VIEW, cols?: number) =>
  (saved && saved.sig === sig && (cols == null || (saved.cols ?? 1) === cols) ? { scale: saved.scale, x: saved.x, y: saved.y } : { scale: fit.scale, x: fit.x, y: fit.y })

/**
 * What must still hold for a remembered view to mean the same thing. Deliberately NOT derived
 * from anything that settles DURING a visit (the aspect an image reports on load, the canvas
 * size): those change under the operator's hands and would throw away the view they just set.
 */
export const boardViewSignature = (
  plan: Pick<PlanDocument, 'imageUrl' | 'orientation' | 'osm' | 'floorStack'> | undefined,
  building: BuildingDoc | null | undefined,
  scale: PlanScale | undefined,
): string => [
  plan?.imageUrl ?? '',
  plan?.orientation ?? '',
  plan?.osm ? `${plan.osm.center.join(',')}@${plan.osm.radiusM}` : '',
  // the floor stack is drawn from the building — a storey added or the footprint re-oriented
  // redraws the whole sheet under the saved pan
  // the ACTIVE view angle (dialled or binary) — a reorient redraws the sheet under the view
  plan?.floorStack && building ? `${[...building.floors].sort((a, b) => a - b).join('/')}@${activeViewDeg(building).toFixed(1)}` : '',
  scale ? `${scale.mPerU}:${scale.ar}` : '',
].join('|')

export function useBoardView(
  canvasRef: RefObject<HTMLDivElement | null>,
  /** the canvas element as state — re-attaches the wheel listener when the canvas
   *  (re)mounts, e.g. after the Whiteboard first rendered a viewer-only doc without it */
  canvasEl?: HTMLDivElement | null,
  /** per-plan view memory. Omitted (tests, standalone use) ⇒ every plan opens fitted, as before.
   *  Scope mirrors the Lage map's `viewRef`: device-local and incident-scoped, never the synced
   *  workspace — a viewer's zoom is nobody else's business, and it does not survive a reload. */
  memory?: { views: MutableRefObject<BoardViews>; planId: string; signature: string },
  /** this board's zoom ceiling — the floor-stack's is one step higher than a sheet's */
  maxScale: number = MAX_SCALE,
  /** how far below the canvas centre the fitted board sits — half the top bar, less half the
   *  Gebäude's bottom chip row (Whiteboard · vShift) */
  centreShift: number = TOP_INSET / 2,
) {
  const initial = memory ? resumeBoardView(memory.views.current[memory.planId], memory.signature) : FIT_VIEW
  const restRef = useRef<BoardRest>({ ...FIT_VIEW, top: 0 })
  /** nobody has moved this board since it was fitted, so it goes where «eingepasst» goes */
  const rested = useRef(isAt(initial, FIT_VIEW))
  const [scale, setScale] = useState(initial.scale)
  const [pos, setPos] = useState({ x: initial.x, y: initial.y })
  // refs mirror scale/pos so wheel/zoom math reads current values synchronously
  // (StrictMode-safe: no impure state updaters)
  const scaleRef = useRef(initial.scale)
  const posRef = useRef({ x: initial.x, y: initial.y })
  const show = (s: number, p: { x: number; y: number }) => {
    scaleRef.current = s; posRef.current = p; setScale(s)
    setPos((was) => (was.x === p.x && was.y === p.y ? was : p))
  }
  const applyView = (s: number, p: { x: number; y: number }) => {
    rested.current = isAt({ scale: s, ...p }, restRef.current)
    show(s, p)
    // write THROUGH to the memory rather than saving on teardown: an unmount cleanup would have
    // to close over the plan that was showing, and the surface switch that unmounts us also
    // re-renders with the next one. Every pan/zoom already funnels through here. A fitted board
    // leaves nothing: it opens fitted again, to the strip of then.
    if (memory) memory.views.current[memory.planId] = rested.current ? undefined : { scale: s, x: p.x, y: p.y, sig: memory.signature, cols: restRef.current.cols }
  }
  /** «Einpassen» */
  const fitView = () => applyView(restRef.current.scale, { x: restRef.current.x, y: restRef.current.y })
  /** «eingepasst» has moved (useBoardRest). A board at rest goes with it – unless a message moved it
   *  while a hand works on the sheet (`hold`): then it stands, and «Einpassen» is the way there.
   *  ⚠️ It never writes the memory: on a switch between plans it runs before the restore below, and
   *  would wipe the view of the plan coming in. */
  const takeRest = (rest: BoardRest, hold: boolean) => {
    const was = restRef.current
    if (isAt(rest, was) && rest.top === was.top && rest.cols === was.cols && rest.shiftX === was.shiftX) return
    restRef.current = rest
    if (rested.current && !(hold && rest.top !== was.top)) show(rest.scale, { x: rest.x, y: rest.y })
  }
  // Restore on the way IN. The initial state above already framed the plan this hook mounted on,
  // so `restored` starts there and this only fires on a switch BETWEEN plans.
  const restored = useRef(memory?.planId)
  useEffect(() => {
    if (!memory || restored.current === memory.planId) return
    restored.current = memory.planId
    const v = resumeBoardView(memory.views.current[memory.planId], memory.signature, restRef.current, restRef.current.cols)
    applyView(v.scale, { x: v.x, y: v.y })
    // keyed on the plan ONLY: a signature that changes mid-visit (a calibration saved while you
    // work) must not yank the view you are looking at — it is compared on the way back in.
  }, [memory?.planId]) // eslint-disable-line react-hooks/exhaustive-deps

  // ⚠️ Through a ref: the wheel listener below is bound once per canvas and would otherwise clamp
  // at the ceiling of the render it was born in — and a sheet's ceiling now ARRIVES (it follows
  // the paper size, which the tile manifest states a moment after mount; lib/planTiles).
  const maxRef = useRef(maxScale)
  maxRef.current = maxScale
  // the same reason for the centre shift (it changes with the surface: a sheet ↔ the Gebäude)
  const shiftRef = useRef(centreShift)
  useEffect(() => { shiftRef.current = centreShift }, [centreShift])
  const clamp = (s: number) => Math.min(maxRef.current, Math.max(MIN_SCALE, s))
  // zoom keeping a focal point fixed — cursor for the wheel, centre for the buttons
  const zoomTo = (factor: number, mx?: number, my?: number) => {
    const el = canvasRef.current; if (!el) return
    const s = scaleRef.current, p = posRef.current
    const n = clamp(s * factor); if (n === s) return
    // at or below fit the board is no larger than the canvas, so there is nothing to pan to:
    // it snaps back to dead centre. That also makes zooming out THROUGH fit land on the
    // familiar eingepasst view instead of an off-centre one.
    const rest = restRef.current
    if (Math.abs(n - rest.scale) < 1e-6) { fitView(); return }
    if (n < rest.scale) { applyView(n, { x: 0, y: rest.y }); return }
    const k = n / s
    // board is rendered centred + `centreShift` lower (see the board transform), so
    // the y focal centre is the canvas centre shifted down by the same amount – and the grid of
    // storeys, off centre between its side lanes, shifts the x one (`shiftX`)
    const cx = el.clientWidth / 2 + (rest.shiftX ?? 0), cy = el.clientHeight / 2 + shiftRef.current
    const fx = mx ?? cx, fy = my ?? cy
    applyView(n, { x: (fx - cx) * (1 - k) + k * p.x, y: (fy - cy) * (1 - k) + k * p.y })
  }
  const zoom = (f: number) => zoomTo(f)
  const zoomNow = useLatest(zoomTo) // the listener outlives a switch of plans, whose view it writes
  useEffect(() => {
    const el = canvasEl ?? canvasRef.current; if (!el) return
    const onWheel = (e: WheelEvent) => {
      // a Messungen list longer than the board scrolls under the wheel (a pinch still zooms the board)
      const list = !e.ctrlKey && e.target instanceof Element && e.target.closest('.wb-readings-list')
      if (list && list.scrollHeight > list.clientHeight) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoomNow.current(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [canvasEl]) // eslint-disable-line react-hooks/exhaustive-deps

  return { scale, pos, scaleRef, posRef, restRef, rested, applyView, fitView, takeRest, zoomTo, zoom, clamp }
}
