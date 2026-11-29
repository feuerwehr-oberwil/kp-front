import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Map as MlMap, MapMouseEvent, MapTouchEvent } from 'maplibre-gl'
import type { Drawing, Entity, LineAttachment, LngLat } from '../types'
import { haversineM } from '../lib/geo'
import { rdpIndices, isTapStroke, FREEHAND_SIMPLIFY_PX } from '../lib/lineStyle'
import { isMarqueeTap, marqueeContains, type MarqueeRect } from '../lib/marquee'
import { isTypingTarget } from '../lib/hotkeys'
import { createTapDragZoom } from '../lib/tapDragZoom'
import { frameBatch } from '../lib/frameBatch'
import { liveValue } from '../lib/liveValue'

type Rect = MarqueeRect
/** the Absperrkreis being sized: its centre and geodesic radius (components/MapView · CirclePreview) */
export type Circle = { center: LngLat; radiusM: number }

interface Args {
  mapInst: RefObject<MlMap | null>
  mapReady: boolean
  /** the freehand tool armed, by kind; null = the drag pans. A change of kind ends the stroke. */
  freehand: 'line' | 'area' | null
  onFreehand: (coords: LngLat[], attachments?: { startAttachment?: LineAttachment; endAttachment?: LineAttachment }) => void
  onFreehandPointer?: (phase: 'start' | 'move' | 'end', coord: LngLat) => { startAttachment?: LineAttachment; endAttachment?: LineAttachment } | void
  marqueeEnabled: boolean
  drawings: Drawing[]
  /** placed map entities (symbols/shapes/notes…) the marquee should also catch */
  entities: Entity[]
  /** report the boxed drawings AND entities so a lasso can grab both */
  onMarquee?: (drawIds: string[], entityIds: string[], twinKeys: string[]) => void
  /** the mirrored objects on this surface, as bare key + points — a lasso boxes a projection
   *  exactly like the object beside it (D-09); the group's writers fold each one through its
   *  own fit (MapView · onContentTwinTransform). */
  twinPoints?: { key: string; points: LngLat[] }[]
  /** the Absperrkreis (circle) tool is active — drag from centre out to set the radius */
  circleEnabled?: boolean
  /** commit a finished circle (centre + geodesic radius in metres) */
  onCircle?: (center: LngLat, radiusM: number) => void
  /** below this radius a drag counts as a tap → a default-size circle is placed instead */
  circleMinRadiusM?: number
  /** radius a fresh circle starts/snaps to (visible default; also used for a tap) */
  circleInitialRadiusM?: number
}

/**
 * Canvas-level pointer gestures that run directly on the MapLibre instance
 * (freehand drawing + marquee multi-select), toggling dragPan per gesture.
 * Returns the live freehand path and the in-progress marquee box for rendering, and the
 * Absperrkreis preview as a live value its one leaf reads (lib/liveValue).
 *
 * IMPORTANT — every gesture's draw-complete callbacks (onFreehand/onCircle/onMarquee) and the
 * marquee's drawings/entities are read through REFS, not effect deps. App re-renders on a 15s
 * cadence (the live-GPS poll recreates these callbacks each render); if those identities sat in
 * the effect deps, a poll landing MID-STROKE would re-run the effect, whose cleanup resets the
 * gesture's active flag + re-enables dragPan — silently killing the in-progress stroke (no
 * commit, no editor, the map pans out from under the finger). Keeping the listeners bound for
 * the whole gesture (deps = enable-flag + mapReady only) is what makes the map match the Plan.
 *
 * A freehand stroke commits when the operator releases it – a lifted finger or a mouse button let
 * go, on the map or off it (a finger that slid onto the rail still ends its line). Every other
 * end drops it – a second finger, a system-cancelled touch, and a tool change (Escape, another
 * tool, Linie ↔ Fläche): nothing is committed and the preview is emptied.
 */
export function useMapCanvasGestures({ mapInst, mapReady, freehand, onFreehand, onFreehandPointer, marqueeEnabled, drawings, entities, twinPoints = [], onMarquee, circleEnabled = false, onCircle, circleMinRadiusM = 5, circleInitialRadiusM = 25 }: Args) {
  const [fhPath, setFhPath] = useState<LngLat[] | null>(null)

  // Freehand drawing happens ON the map canvas (not a blocking overlay) so the map can
  // still be moved while the pen is active: ONE finger draws, TWO fingers pan/zoom, and
  // on desktop holding Space pans. We toggle maplibre's dragPan per gesture — disabled
  // for a single-finger/mouse stroke, re-enabled the moment a 2nd finger lands.
  const fhActive = useRef(false)
  const usingTouch = useRef(false)
  const spaceHeld = useRef(false)
  // Raw stroke points live in a REF (not state) so a captured point doesn't re-render the heavy
  // MapView on every pointer sample — that per-point render janks the main thread and the browser
  // then coalesces away touch samples, thinning the stroke ("blocky, few nodes"). We mirror the
  // ref into `fhPath` state once per animation frame, purely to draw the live preview.
  const fhPoints = useRef<LngLat[]>([])
  const fhRaf = useRef<number | null>(null)
  // "latest ref" mirrors — synced in an effect (NOT during render) so the gesture effects can
  // read fresh callbacks/data without listing them as deps (which would rebind mid-stroke).
  const onFreehandRef = useRef(onFreehand)
  const onFreehandPointerRef = useRef(onFreehandPointer)
  const drawingsRef = useRef(drawings)
  const entitiesRef = useRef(entities)
  const onMarqueeRef = useRef(onMarquee)
  const twinPointsRef = useRef(twinPoints)
  const onCircleRef = useRef(onCircle)
  useEffect(() => {
    onFreehandRef.current = onFreehand
    onFreehandPointerRef.current = onFreehandPointer
    drawingsRef.current = drawings
    entitiesRef.current = entities
    onMarqueeRef.current = onMarquee
    twinPointsRef.current = twinPoints
    onCircleRef.current = onCircle
  })
  useEffect(() => {
    const map = mapInst.current
    if (!map || !mapReady || !freehand) return
    const cancelRaf = () => { if (fhRaf.current != null) { cancelAnimationFrame(fhRaf.current); fhRaf.current = null } }
    const flushPreview = () => { fhRaf.current = null; if (fhActive.current) setFhPath(fhPoints.current.slice()) }
    const schedule = () => { if (fhRaf.current == null) fhRaf.current = requestAnimationFrame(flushPreview) }
    const start = (ll: LngLat) => { fhActive.current = true; fhPoints.current = [ll]; setFhPath([ll]); map.dragPan.disable(); onFreehandPointerRef.current?.('start', ll) }
    const addPoint = (ll: LngLat) => { fhPoints.current.push(ll); schedule(); onFreehandPointerRef.current?.('move', ll) }
    const finish = (commit: boolean) => {
      map.dragPan.enable()
      cancelRaf()
      if (!fhActive.current) return
      fhActive.current = false
      const p = fhPoints.current
      fhPoints.current = []
      setFhPath(null)
      const attachments = p.length ? onFreehandPointerRef.current?.('end', p[p.length - 1]) || undefined : undefined
      if (commit && p.length >= 2) {
        // thin the raw stroke into a clean, editable polyline before committing — project to
        // screen px so the tolerance is zoom-correct, keep the RDP nodes (parity with the Plan).
        const px = p.map((c) => { const pt = map.project(c as [number, number]); return [pt.x, pt.y] as [number, number] })
        // ── Abheben ist der Rückzieher ────────────────────────────────────────────────────────
        // …but only if the stroke went somewhere. A pointerdown that lands on a target arms its
        // start attachment at once, so letting go without drawing has to be the way back out — and
        // a fingertip's wobble makes two coordinates, which used to be enough to commit a stub of a
        // line, already coupled to whatever it started on (26.08. field test). `attachments` above
        // is still collected: that call is what clears the magnet ring off the screen.
        if (!isTapStroke(px)) {
          const idx = rdpIndices(px, FREEHAND_SIMPLIFY_PX)
          onFreehandRef.current(idx.length >= 2 ? idx.map((i) => p[i]) : p, attachments)
        }
      }
    }
    const onTouchStart = (e: MapTouchEvent) => {
      usingTouch.current = true
      if ((e.originalEvent.touches?.length ?? 1) >= 2) { finish(false); return } // 2 fingers → let the map pan/zoom
      start([e.lngLat.lng, e.lngLat.lat])
    }
    const onTouchMove = (e: MapTouchEvent) => {
      if (!fhActive.current) return
      if ((e.originalEvent.touches?.length ?? 1) >= 2) { finish(false); return }
      addPoint([e.lngLat.lng, e.lngLat.lat])
    }
    const onTouchEnd = (e: MapTouchEvent) => { if ((e.originalEvent.touches?.length ?? 0) === 0) finish(true) }
    const onMouseDown = (e: MapMouseEvent) => { if (usingTouch.current || spaceHeld.current) return; start([e.lngLat.lng, e.lngLat.lat]) }
    const onMouseMove = (e: MapMouseEvent) => { if (!fhActive.current || usingTouch.current) return; addPoint([e.lngLat.lng, e.lngLat.lat]) }
    const onMouseUp = () => { if (!usingTouch.current) finish(true) }
    // MapLibre's `mouseup` fires on the canvas only; a release anywhere else (a marker, a control,
    // off the map) lands here, after it, and commits like a finger lifted there does.
    const onDocMouseUp = () => { if (!usingTouch.current) finish(true) }
    const onTouchCancel = () => finish(false)
    const doc = map.getCanvas().ownerDocument
    // hybrid device (iPad + trackpad): a REAL mouse press reclaims the tool after a finger set the
    // latch – the compat mousedown a touch synthesizes never fires a 'mouse' pointerdown, so this
    // can't unlatch the very events the latch exists to swallow.
    const onPtrDown = (ev: PointerEvent) => { if (ev.pointerType === 'mouse') usingTouch.current = false }
    map.getCanvas().addEventListener('pointerdown', onPtrDown, true)
    doc.addEventListener('mouseup', onDocMouseUp)
    map.on('touchstart', onTouchStart); map.on('touchmove', onTouchMove); map.on('touchend', onTouchEnd); map.on('touchcancel', onTouchCancel)
    map.on('mousedown', onMouseDown); map.on('mousemove', onMouseMove); map.on('mouseup', onMouseUp)
    return () => {
      map.getCanvas().removeEventListener('pointerdown', onPtrDown, true)
      doc.removeEventListener('mouseup', onDocMouseUp)
      map.off('touchstart', onTouchStart); map.off('touchmove', onTouchMove); map.off('touchend', onTouchEnd); map.off('touchcancel', onTouchCancel)
      map.off('mousedown', onMouseDown); map.off('mousemove', onMouseMove); map.off('mouseup', onMouseUp)
      finish(false)
    }
  }, [freehand, mapReady]) // eslint-disable-line react-hooks/exhaustive-deps -- mapInst stable; onFreehand read via ref so a mid-stroke App re-render can't rebind; a change of kind rebinds on purpose (cleanup drops the stroke)
  // desktop: hold Space to pan instead of drawing. Bound to the WINDOW, so it needs the same
  // typing guard every other bare-key shortcut has (lib/hotkeys): a space typed into a note or a
  // Trupp name is a word break, not a pan grip. `keyup` stays unguarded so the latch always
  // clears, even if focus moved into a field while the key was down.
  const freehandArmed = freehand != null
  useEffect(() => {
    if (!freehandArmed) return
    const down = (e: KeyboardEvent) => { if (e.code === 'Space' && !isTypingTarget(document.activeElement)) spaceHeld.current = true }
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') spaceHeld.current = false }
    window.addEventListener('keydown', down); window.addEventListener('keyup', up)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); spaceHeld.current = false }
  }, [freehandArmed])

  // marquee multi-select — only active while the dedicated lasso tool is chosen, so the
  // gesture is unambiguous: ONE finger / a plain mouse drag boxes (two fingers still
  // pan/zoom on touch). On release, every drawing with a vertex inside the box is selected.
  const [marquee, setMarquee] = useState<Rect | null>(null)
  const marqueeRef = useRef<Rect | null>(null)
  const mUsingTouch = useRef(false)
  // drawings/entities/onMarquee are read through the latest-ref mirrors above so the listeners
  // stay bound across App re-renders (a poll updating them mid-drag must NOT tear the gesture down).
  useEffect(() => {
    const map = mapInst.current
    if (!map || !mapReady || !marqueeEnabled) return
    const setRect = (r: Rect) => { marqueeRef.current = r; setMarquee(r) }
    const clientXY = (e: MapMouseEvent | MapTouchEvent): [number, number] => {
      const oe = e.originalEvent
      const t = 'touches' in oe ? oe.touches?.[0] ?? oe.changedTouches?.[0] : undefined
      return t ? [t.clientX, t.clientY] : [(oe as MouseEvent).clientX, (oe as MouseEvent).clientY]
    }
    const begin = (cx: number, cy: number) => { setRect({ x0: cx, y0: cy, x1: cx, y1: cy }); map.dragPan.disable() }
    const cancel = () => { map.dragPan.enable(); marqueeRef.current = null; setMarquee(null) }
    const commitSel = () => {
      map.dragPan.enable()
      const r = marqueeRef.current; marqueeRef.current = null; setMarquee(null)
      if (!r) return
      if (isMarqueeTap(r)) return // a tap, not a box → let click select
      const rect = map.getContainer().getBoundingClientRect()
      // back-project lng/lat through MapLibre into client px; shared bounds test does the rest
      const inBox = marqueeContains(r, ([lng, lat]: LngLat) => {
        const p = map.project([lng, lat] as [number, number])
        return { cx: rect.left + p.x, cy: rect.top + p.y }
      })
      // a drawing is caught if any vertex falls in the box; an entity if its point does
      const drawIds = drawingsRef.current.filter((d) => Array.isArray(d.coords) && d.coords.some((c) => inBox(c))).map((d) => d.id)
      const entityIds = entitiesRef.current.filter((e) => Array.isArray(e.coord) && inBox(e.coord)).map((e) => e.id)
      // …and a mirrored object on the same rule: any of its points inside the box
      const twinKeys = twinPointsRef.current.filter((t) => t.points.some((c) => inBox(c))).map((t) => t.key)
      onMarqueeRef.current?.(drawIds, entityIds, twinKeys)
    }
    // The second press of a TAP PAIR is MapLibre's tap-and-drag zoom, not a Rahmen (sweep
    // 27.10.2026 #8: one finger zooms under Mehrfach too — lib/tapDragZoom · oneFingerZoom). Same
    // recogniser and numbers as MapLibre's, so the two agree on which press that is; a box still
    // starts on any FRESH press.
    const pair = createTapDragZoom()
    const sample = (e: MapTouchEvent) => { const [x, y] = clientXY(e); return { id: 0, x, y, t: e.originalEvent.timeStamp, pointerType: 'touch' } }
    const onTouchStart = (e: MapTouchEvent) => {
      mUsingTouch.current = true
      if ((e.originalEvent.touches?.length ?? 1) >= 2) { pair.cancel(); cancel(); return }
      if (pair.down(sample(e))?.kind === 'arm') return
      const [cx, cy] = clientXY(e); begin(cx, cy)
    }
    const onTouchMove = (e: MapTouchEvent) => {
      pair.move(sample(e))
      if (!marqueeRef.current) return
      if ((e.originalEvent.touches?.length ?? 1) >= 2) { cancel(); return }
      const [cx, cy] = clientXY(e); setRect({ ...marqueeRef.current, x1: cx, y1: cy })
    }
    const onTouchEnd = (e: MapTouchEvent) => {
      if ((e.originalEvent.touches?.length ?? 0) !== 0) return
      pair.up(sample(e))
      if (marqueeRef.current) commitSel()
    }
    const onMouseDown = (e: MapMouseEvent) => { if (mUsingTouch.current) return; const [cx, cy] = clientXY(e); begin(cx, cy) }
    const onMouseMove = (e: MapMouseEvent) => { if (!marqueeRef.current || mUsingTouch.current) return; const [cx, cy] = clientXY(e); setRect({ ...marqueeRef.current, x1: cx, y1: cy }) }
    const onMouseUp = () => { if (!mUsingTouch.current && marqueeRef.current) commitSel() }
    // hybrid device: a real 'mouse' pointerdown unlatches – touch's compat mousedown never fires one
    const onPtrDown = (ev: PointerEvent) => { if (ev.pointerType === 'mouse') mUsingTouch.current = false }
    map.getCanvas().addEventListener('pointerdown', onPtrDown, true)
    map.on('touchstart', onTouchStart); map.on('touchmove', onTouchMove); map.on('touchend', onTouchEnd)
    map.on('mousedown', onMouseDown); map.on('mousemove', onMouseMove); map.on('mouseup', onMouseUp)
    return () => {
      map.getCanvas().removeEventListener('pointerdown', onPtrDown, true)
      map.off('touchstart', onTouchStart); map.off('touchmove', onTouchMove); map.off('touchend', onTouchEnd)
      map.off('mousedown', onMouseDown); map.off('mousemove', onMouseMove); map.off('mouseup', onMouseUp)
      map.dragPan.enable(); marqueeRef.current = null
    }
  }, [marqueeEnabled, mapReady]) // eslint-disable-line react-hooks/exhaustive-deps -- mapInst stable; drawings/entities/onMarquee read via refs so a poll mid-drag can't rebind

  // Absperrkreis (Gefahrenradius) — drag from the centre outward to size the circle.
  // Same gesture grammar as the marquee: ONE finger / plain mouse drag draws, TWO fingers
  // still pan/zoom on touch. The radius is the geodesic distance centre→pointer, so the
  // ring edge tracks the finger. Released below the min radius = a stray tap, discarded.
  // ⚠️ The preview is NOT state of the map's owner: as state it rendered all of MapView – label
  // pass, every marker, 53 layers – per pointer move (KP phone, 29.11.2026). It is a live value
  // (lib/liveValue) read by the one preview leaf (MapView · CirclePreview), pushed at most once
  // per frame (lib/frameBatch); `circleRef` stays the gesture's own truth.
  const [circlePreview] = useState(() => liveValue<Circle | null>(null))
  const circleRef = useRef<Circle | null>(null)
  const [circleFrame] = useState(() => {
    let next: Circle | null = null
    const frame = frameBatch(() => circlePreview.set(next))
    return {
      push: (c: Circle) => { next = c; frame.schedule() },
      clear: () => { frame.cancel(); circlePreview.set(null) },
    }
  })
  const cUsingTouch = useRef(false)
  useEffect(() => {
    const map = mapInst.current
    if (!map || !mapReady || !circleEnabled) return
    const set = (c: Circle | null) => {
      circleRef.current = c
      if (c) circleFrame.push(c)
      else circleFrame.clear()
    }
    // start the preview at the default radius so the ring is visible the instant the
    // finger lands ("something is here, drag to size it") instead of a zero-size point.
    const begin = (ll: LngLat) => { set({ center: ll, radiusM: circleInitialRadiusM }); map.dragPan.disable() }
    const update = (ll: LngLat) => { const c = circleRef.current; if (c) set({ center: c.center, radiusM: haversineM(c.center, ll) }) }
    const cancel = () => { map.dragPan.enable(); set(null) }
    const finish = () => {
      map.dragPan.enable()
      const c = circleRef.current; set(null)
      // a real drag uses the dragged radius; a tap (under the min) drops a default-size
      // circle so the tool never does "nothing" — the radius is then editable.
      if (c) onCircleRef.current?.(c.center, Math.round(c.radiusM >= circleMinRadiusM ? c.radiusM : circleInitialRadiusM))
    }
    const ll = (e: MapMouseEvent | MapTouchEvent): LngLat => [e.lngLat.lng, e.lngLat.lat]
    const onTouchStart = (e: MapTouchEvent) => {
      cUsingTouch.current = true
      if ((e.originalEvent.touches?.length ?? 1) >= 2) { cancel(); return }
      begin(ll(e))
    }
    const onTouchMove = (e: MapTouchEvent) => {
      if (!circleRef.current) return
      if ((e.originalEvent.touches?.length ?? 1) >= 2) { cancel(); return }
      update(ll(e))
    }
    const onTouchEnd = (e: MapTouchEvent) => { if ((e.originalEvent.touches?.length ?? 0) === 0 && circleRef.current) finish() }
    const onMouseDown = (e: MapMouseEvent) => { if (cUsingTouch.current) return; begin(ll(e)) }
    const onMouseMove = (e: MapMouseEvent) => { if (!circleRef.current || cUsingTouch.current) return; update(ll(e)) }
    const onMouseUp = () => { if (!cUsingTouch.current && circleRef.current) finish() }
    // hybrid device: a real 'mouse' pointerdown unlatches – touch's compat mousedown never fires one
    const onPtrDown = (ev: PointerEvent) => { if (ev.pointerType === 'mouse') cUsingTouch.current = false }
    map.getCanvas().addEventListener('pointerdown', onPtrDown, true)
    map.on('touchstart', onTouchStart); map.on('touchmove', onTouchMove); map.on('touchend', onTouchEnd)
    map.on('mousedown', onMouseDown); map.on('mousemove', onMouseMove); map.on('mouseup', onMouseUp)
    return () => {
      map.getCanvas().removeEventListener('pointerdown', onPtrDown, true)
      map.off('touchstart', onTouchStart); map.off('touchmove', onTouchMove); map.off('touchend', onTouchEnd)
      map.off('mousedown', onMouseDown); map.off('mousemove', onMouseMove); map.off('mouseup', onMouseUp)
      map.dragPan.enable(); circleRef.current = null
      circleFrame.clear()
    }
  }, [circleEnabled, mapReady, circleMinRadiusM, circleInitialRadiusM]) // eslint-disable-line react-hooks/exhaustive-deps -- mapInst stable; onCircle read via ref so a poll mid-drag can't rebind

  return { fhPath, marquee, circlePreview }
}
