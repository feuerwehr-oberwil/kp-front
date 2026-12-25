// Pure helpers extracted from MapView: world-scaled symbol/shape sizing, GeoJSON
// feature builders, and the symbol-kind predicates. No React — safe to unit-test.
import type { Feature, FeatureCollection, LineString, Polygon } from 'geojson'
import type { Map as MlMap } from 'maplibre-gl'
import type { Entity, LayerId, LngLat, ShapeKind } from '../types'
import { SHAPE_DEFS } from './shapes'
import { appConfig } from '../config/appConfig'
import { VEHICLE_SYMBOLS } from '../lib/symbols'
import { lookbackPoint } from './lineStyle'
import { dockSlotOffset, teamDockHost } from './docking'
import { cachedLabelSize } from './labelPass'
import { NOTE_BORDER_PX, NOTE_PAD_EM, noteScale, noteWPx } from './notes'
import type { LineTone } from './truppLines'

/** Our own glyph ranges (public/fonts, scripts/vendor-map-labels.mjs) – the one text the map
 *  draws itself is the basemap's names (lib/basemapLabels); everything else is DOM markers. */
export const MAP_GLYPHS = '/fonts/{fontstack}/{range}.pbf'

export const EMPTY_STYLE = { version: 8 as const, glyphs: MAP_GLYPHS, sources: {}, layers: [] }

/** The map's own ceiling (14.09.): one step past the tiles, for placing a symbol precisely —
 *  past a base's `maxzoom` MapLibre stretches the last tile level. The Einsatz map keeps it. */
export const MAP_MAX_ZOOM = 21
/** The deepest map zoom on a base map for «Karte & Objekte» (owner on #383, review round 4: «the
 *  map must not zoom past the last level the current base map serves sharply» — the Karte ONLY; the
 *  Einsatz keeps MAP_MAX_ZOOM for precise placement). The rasters are 256 px tiles on MapLibre's
 *  512 px zoom grid (MapLayers · tileSize), so a base's LAST tile level `maxzoom` is drawn 1:1 at map
 *  zoom `maxzoom − 1`; one step further would stretch it twice over (CARTO 20 → 19, swissimage 20 →
 *  19, OSM 19 → 18). A base without a `maxzoom` keeps the map's ceiling, and so does a vector base,
 *  which is drawn sharp at every zoom. */
export const baseMaxMapZoom = (base: { maxzoom?: number; vector?: boolean } | null | undefined): number =>
  base?.maxzoom != null && !base.vector ? Math.min(MAP_MAX_ZOOM, base.maxzoom - 1) : MAP_MAX_ZOOM
/** MapView's `maxZoom`: the base's sharp limit where the surface asks for it (`zoomCapAtBase`,
 *  the Karte), else the map's own ceiling (the Einsatz). */
export const mapMaxZoom = (base: Parameters<typeof baseMaxMapZoom>[0], capAtBase = false): number =>
  capAtBase ? baseMaxMapZoom(base) : MAP_MAX_ZOOM

export const vis = (on: boolean) => ({ visibility: (on ? 'visible' : 'none') as 'visible' | 'none' })

/** Native Lage drawing chrome must leave with its canvas strokes during Karte ↔ Modul pairing. */
export const nativeDrawingChromeVisible = (drawingsVisible: boolean, georefOn: boolean) =>
  drawingsVisible && !georefOn

/** A label is the line's tap target, except when it carries the one alarm that needs immediate
 * action: an overdue linked Atemschutz-Trupp. Warn/fine/out labels still open line details.
 * While a Trupp form picks its Ziel, every label answers the pick (it names its line). */
export const lineLabelAction = (truppId: string | undefined, tone: LineTone | undefined, pickingZiel = false) =>
  truppId && tone === 'crit' && !pickingZiel
    ? { kind: 'trupp' as const, id: truppId }
    : { kind: 'drawing' as const }

// ── Trupp marker geometry (mirrors `.team-dot` / `.wb-resource-pill`, 09-whiteboard.css) ────
// A Trupp marker is ONE piece – the dot is the head of its name plate (M2 C, owner pick
// 18.11.2026: an 8px gap between them read as two things) – so where the piece is anchored decides
// what the coordinate MEANS. Both halves of the map have to agree on it: MapMarkers anchors the
// marker, MapView's label pass measures the same boxes without a DOM.
/** `.team-dot i` — the dot IS the position, so it is what sits on the coordinate. 16px: an inside
 *  Trupp's dot fills it, an out Trupp's 13px dot sits centred in the same box (09-whiteboard ·
 *  .team-dot.raus i), so coming out moves neither the point nor the name. */
export const TEAM_DOT_PX = 16
/** `.team-dot b { margin-left }` — how far the name plate tucks under the dot: its left edge is
 *  the dot's centre, so dot and plate touch at every size and the plate starts ON the point. */
export const TEAM_PLATE_TUCK = 8
/** The selected pill's accent cap, centre-to-left-edge: 1px border + 8px padding + half of the
 *  4px cap — so selecting a Trupp swaps the chrome without moving the point it states. */
export const TEAM_PILL_CAP_PX = 11
/** the resting marker's name plate, as the label pass measures it (`.team-dot b` – 700 12.5px
 *  Sora, 2px top/bottom, 12px left – the tuck under the dot plus 4px of air – and 8px right,
 *  line-height 1.25). ONE definition: MapView books the box with it, and it is held to the CSS by
 *  mapView.labelCss.test.ts. */
export const TEAM_LABEL_STYLE = { font: '700 12.5px Sora, system-ui, sans-serif', maxTextW: Infinity, chromeW: 20, chromeH: 4, lineH: 15.625 }
/** M3 A (owner pick 18.11.2026): below this zoom a resting Trupp marker is its dot alone – the
 *  names (and the trail times) piled up over each other around the Einsatzort. Measured on the
 *  mock's Zimmerbrand (seven Trupps within ~35 m): at 17.3 two plates touch, at 16.7 they are one
 *  pile, and the owner's «zoomed out» frame was 16.2. One step above the Karte's station objects
 *  (lib/karte/labels · LABEL_MIN_ZOOM 16), because Trupps stand far tighter than buildings; the
 *  Einsatz opens at 17.6, with names. The selection is exempt, and so is a Trupp in alarm
 *  (`teamNameAtZoom`). */
export const TEAM_NAME_MIN_ZOOM = 17
/** Does a resting Trupp marker carry its name at this zoom? A Trupp in alarm (Notfall,
 *  überfällig – lib/truppLines · truppMarkerTone `crit`) always does: that is the one name the
 *  operator must not have to tap for. */
export const teamNameAtZoom = (zoom: number, tone: LineTone): boolean => zoom >= TEAM_NAME_MIN_ZOOM || tone === 'crit'
/** The label-pass boxes of the other on-map labels, as their CSS draws them. ONE place, held to the
 *  CSS by mapView.labelCss.test.ts: a type step there (stage 2 took them 11.5 → 11px, the 4px grid;
 *  the hill climb took the names, captions, readouts and trail times up to --fs-1 12.5px, 04.11.2026,
 *  for a gloved arm's length in sunlight) that is not copied here books boxes that are wider or
 *  taller than what is on screen.
 *  `.sym-caption` (03-map.css) — 700 --fs-1 Sora, wraps at compound seams inside its 120px
 *  span, 4px/8px padding, line-height 1.35, hung `margin-top` under the glyph. */
export const SYM_CAPTION_STYLE = { font: '700 12.5px Sora, system-ui, sans-serif', maxTextW: 120, chromeW: 16, chromeH: 8, lineH: 16.875 }
/** `.sym-pill` (03-map.css) — 700 --fs-micro mono, never wraps, 20px tall; the chrome is the
 *  0/8px padding plus the 13px Messgerät and its 4px gap. Centred on the glyph's anchor. */
export const SYM_PILL_STYLE = { font: '700 11px "Spline Sans Mono", ui-monospace, monospace', maxTextW: Infinity, chromeW: 2 * 8 + 13 + 4, chromeH: 0, lineH: 20 }
/** `.sym-caption { margin-top }` (03-map.css) */
export const SYM_CAPTION_GAP = 4
/** `.measure-label.draw-label` (11-measure.css) — 700 --fs-1 mono, never wraps, 2px/8px padding, line-height 1.25 */
export const READOUT_LABEL_STYLE = { font: '700 12.5px "Spline Sans Mono", ui-monospace, monospace', maxTextW: Infinity, chromeW: 16, chromeH: 4, lineH: 15.625 }
/** `.measure-label.draw-label .dl-words` (11-measure.css) — a line's FREE TEXT on the same plate:
 *  the names' 700 --fs-1 Sora (the measured values above stay mono), same chrome. */
export const READOUT_WORDS_STYLE = { ...READOUT_LABEL_STYLE, font: '700 12.5px Sora, system-ui, sans-serif' }
/** `.map-trail-dot i` (09-whiteboard.css) — a breadcrumb's time: 400 --fs-micro mono (one step
 *  under the names' 700 --fs-1 plate, hill climb r33), 1px/4px padding, line-height 1.25, hung
 *  CRUMB_LABEL_DX right of the coordinate (12px off the 9px dot's left edge, the dot centred on the point). */
export const CRUMB_LABEL_STYLE = { font: '400 11px "Spline Sans Mono", ui-monospace, monospace', maxTextW: Infinity, chromeW: 8, chromeH: 2, lineH: 13.75 }
export const CRUMB_LABEL_DX = 12 - 9 / 2
/** `.line-end-tag` (09-whiteboard.css) — the plates' 700 --fs-1/1, 2px/4px padding plus a 1.5px border
 *  (a ~20px plate since hill climb r17); `inline-grid` stacks the Trupp row */
export const END_TAG_LABEL_STYLE = { font: '700 12.5px Sora, system-ui, sans-serif', maxTextW: Infinity, chromeW: 11, chromeH: 7, lineH: 12.5 }
/** The font a Karte marker inherits when it sets no family of its own: MapLibre's
 *  `.maplibregl-map { font: 12px/20px Helvetica Neue, Arial, Helvetica, sans-serif }`
 *  (maplibre-gl.css, which every marker sits inside). The note pill (08-toasts · `.note-pill`)
 *  is one – it draws in this, not in --body (Chromium, computed style, 08.12.2026). */
export const MAP_INHERITED_FONT_FAMILY = '"Helvetica Neue", Arial, Helvetica, sans-serif'
/** A Karte note's box as drawn (EntityMarker · `.note-pill.box`, 08-toasts.css): exactly `noteW`
 *  wide, its text 500 at 12px × the size step in MAP_INHERITED_FONT_FAMILY, wrapping (inside a
 *  long word too) within `.38em .7em` padding and a 1px border at line-height 1.35 – so one line
 *  high until it wraps. The label pass books this box; booking `noteW` as a square held ~100px of
 *  empty map above and below a one-line note and hid the end tag of a Leitung that ends near it
 *  (show run, 23.11.2026). Measured in Sora, it wrapped notes that the map draws on one line. */
export function noteBoxPx(e: Pick<Entity, 'label' | 'noteW' | 'noteSize'>): { w: number; h: number } {
  const fs = 12 * noteScale(e.noteSize)
  const w = noteWPx(e.noteW)
  const chromeW = NOTE_PAD_EM * fs + NOTE_BORDER_PX
  // an empty note draws its placeholder (EntityMarker · .note-pill-ph), so it is one line high
  const text = e.label || appConfig.copy.whiteboard.text
  const { h } = cachedLabelSize(text, { font: `500 ${fs}px ${MAP_INHERITED_FONT_FAMILY}`, maxTextW: w - chromeW, chromeW, chromeH: 2 * 0.38 * fs + NOTE_BORDER_PX, lineH: 1.35 * fs, noteBox: true })
  return { w, h }
}
/** the whole resting marker's width: the dot, then the plate from the dot's centre on. ⚠️ No
 *  Leitung field any more (11.10.2026, owner: «on the map the trupps are numbered – which we don't
 *  need»): the Karte's marker is the Gebäude chip's — name only — and the Leitung's number stays
 *  on the hose's own end tag. */
export const teamStripPx = (label: string): number =>
  TEAM_DOT_PX - TEAM_PLATE_TUCK + cachedLabelSize(label, TEAM_LABEL_STYLE).w

// Symbol size tied to the real world (m), scaling with zoom — but clamped into a
// NARROW band: at normal Einsatz zooms a symbol looks almost constant (like a map
// pin), never grows past the roof (no "Offizier as big as a house") and shrinks
// slightly when zooming out, so a cluster doesn't clump together.
const SIZE_M: Record<string, number> = { vehicle: 11, command: 10, hydrant: 6, symbol: 8, area: 8 }
// the band (px). `mul` is the global S/M/L factor (lib/prefs · symbolMul); it
// scales the whole band, so the ceiling/floor grow along with it. The Gebäude stack draws its
// symbols on this floor too (components/Whiteboard · symBase), so a symbol reads the same size there.
export const SYM_MIN = 28
// …except a VEHICLE, which has a higher floor of its own. A vehicle is the only kind whose NAME
// is baked into the glyph body (lib/useVehiclePositions · vehicleSymbolSvg), so the name can only
// grow with the glyph. At the owner's tablet zoom every GPS vehicle at the Magazin sits exactly
// ON the floor, where the name came out ~6.5px tall and was unreadable at arm's length (review 7
// point 3, 20.10.2026 — owner picked variant D: floor 28 → 34 px together with a bigger NAME_FS).
// Per kind on purpose, not a new global floor: a hydrant or a Schadenlage symbol carries no name
// and has no reason to grow, and a wider band would clump the Magazin cluster together.
const SYM_MIN_KIND: Record<string, number> = { vehicle: 34 }
const SYM_MAX = 48
/** CSS px per metre on a 256-px tile grid – the symbols' screen-size curve (symPx) and the Kroki's
 *  print grid (lib/krokiPayload) read it. ⚠️ Not the live map's ground scale: see groundPxPerM. */
export const pxPerM = (lat: number, z: number) => Math.pow(2, z) / (156543.03392 * Math.cos((lat * Math.PI) / 180))
/** CSS px per metre on the LIVE map. MapLibre's zoom counts 512-px tiles, so it is `pxPerM` one
 *  zoom up (lib/karte/arrival does the same). ⚠️ Metre-sized things on the map read this (hunt
 *  24.11.2026, karte F2): with `pxPerM` a 40 m Absperrung covered 20 m of ground, the Hubretter
 *  reach likewise, and their grips converted the drag back with the same half scale. */
export const groundPxPerM = (lat: number, z: number) => pxPerM(lat, z + 1)
/** Below this many px a metre-sized shape is drawn as a labelled dot (EntityMarker): ground-true it
 *  would be too small to see or tap when zoomed far out. */
export const SHAPE_DOT_BELOW_PX = 16
/** A metre-sized shape's width on the LIVE map: ground-true at every zoom, no floor and no ceiling
 *  (owner, 24.11.2026: «georeferenced things are ground-true at every zoom»). */
export const groundShapePx = (sizeM: number | undefined, lat: number, z: number) => (sizeM ?? 40) * groundPxPerM(lat, z)
/** A shape's width in ground metres: the stored one, else its kind's default (an unknown kind:
 *  40 m). ONE answer for every live-map reader – the box, the dot, the grips, the label pass. */
export const shapeSizeM = (e: { sizeM?: number; shape?: string }): number =>
  e.sizeM ?? SHAPE_DEFS[(e.shape ?? 'square') as ShapeKind]?.defaultSizeM ?? 40
export const symPx = (kind: string, lat: number, z: number, mul = 1) =>
  Math.max(SYM_MIN_KIND[kind] ?? SYM_MIN, Math.min(SYM_MAX, (SIZE_M[kind] ?? 8) * pxPerM(lat, z))) * mul

/**
 * Where a DOCKED Trupp marker is actually drawn: its host, and the screen-px offset from that
 * host's glyph centre to the marker's dot (lib/docking · dockSlotOffset — right of the tile, on a
 * tether). Null for everything that is not a docked Trupp marker, and for a bond whose host is
 * gone or has no coordinate — those simply keep standing on their own point.
 *
 * ⚠️ Both halves of the map read THIS, or they disagree about where the marker is: MapMarkers
 * anchors the `<Marker>` on the host and offsets it, MapView's label pass books the same box
 * without a DOM. A pass that arbitrated the marker's stored coordinate while the eye saw it beside
 * the tile would clear labels for ground nothing is drawn on.
 */
export function teamDockAnchor(
  e: Entity, entities: readonly Entity[], slots: ReadonlyMap<string, number>, zoom: number, symMul = 1,
): { host: Entity; hostPx: number; dx: number; dy: number } | null {
  const host = teamDockHost(e, entities)
  if (!host) return null
  const hostPx = symPx(host.kind, host.coord[1], zoom, symMul)
  return { host, hostPx, ...dockSlotOffset(hostPx, slots.get(e.id) ?? 0) }
}
// A shape on the KROKI (print and its preview, 256-px grid): sized in real-world metres, clamped
// to 24 px and a per-kind ceiling (lib/shapes · SHAPE_MAX_PX) so the raster stays bounded. The live
// map draws shapes ground-true instead (groundShapePx).
export const shapePx = (sizeM: number | undefined, lat: number, z: number, maxPx = 900) => Math.max(24, Math.min(maxPx, (sizeM ?? 40) * pxPerM(lat, z)))
// directional tactical symbols that support drag-to-rotate, and the generic placed vehicle —
// one pair of predicates for the Karte and the Plan, defined beside ROTATABLE (lib/symbols)
export { isRotatableSym, isVehicleSym } from './symbols'

/**
 * The layer an entity actually belongs to. Vehicles answer «Fahrzeuge» whatever their stored
 * layer says: only the live GPS glyphs were ever put on that layer, so a TLF someone placed by
 * hand sat on «Taktische Zeichen» and could not be toggled away with the rest of the fleet —
 * two kinds of the same thing on two different switches.
 *
 * Resolved at read time rather than migrated, so every Einsatz already in the database toggles
 * correctly too, without rewriting a single stored workspace. New placements store the right
 * layer anyway (see IncidentWorkspace · placeSymbol), so this is a compatibility shim for old
 * data, not a permanent indirection.
 */
export const effectiveLayer = (e: Entity): LayerId =>
  (e.kind === 'symbol' && e.symbol && VEHICLE_SYMBOLS.has(e.symbol)
    ? appConfig.gps.layerId
    : e.layer)
/** `initialViewState` for a map instance: the live view when we have one (so a WebGL
 *  context-loss remount resumes the operator's framing instead of snapping back to the
 *  incident's initial one), else the incident's opening view. */
export const resumeViewState = (
  live: { center: LngLat; zoom: number; bearing: number } | null,
  center: LngLat,
  zoom: number,
  bearing: number,
) => (live
  ? { longitude: live.center[0], latitude: live.center[1], zoom: live.zoom, bearing: live.bearing }
  : { longitude: center[0], latitude: center[1], zoom, bearing })

/** What frames `points`: their box – or the one place, when they all stand on it. A loop, because the points
 *  of all drawings together can be more than a call takes arguments (`Math.min(...lngs)` throws). */
export function fitFrame(points: readonly LngLat[]): { bounds: [LngLat, LngLat] } | { point: LngLat } {
  const min: LngLat = [Infinity, Infinity], max: LngLat = [-Infinity, -Infinity]
  for (const point of points) for (const axis of [0, 1] as const) {
    min[axis] = Math.min(min[axis], point[axis])
    max[axis] = Math.max(max[axis], point[axis])
  }
  return min[0] === max[0] && min[1] === max[1] ? { point: min } : { bounds: [min, max] }
}
/** …the breathing room around that box, and the closest it may go */
export const FIT_OPTIONS = { padding: 48, maxZoom: 18, duration: 0 } as const

/** Give the map its container's size, when it has another one. ⚠️ MapLibre's `resize()` does not ask: at the
 *  same size it still clears the canvas and ends in a `moveend`, which renders all of MapView – four
 *  times after every start (measured). */
export function fitContainer(map: MlMap) {
  const { clientWidth, clientHeight } = map.getContainer(), { style } = map.getCanvas()
  // rounded: a fractional pixel ratio leaves the canvas a fraction of a px off its container
  if (Math.round(parseFloat(style.width)) !== clientWidth || Math.round(parseFloat(style.height)) !== clientHeight) map.resize()
}

/** The view a map instance is BORN with: the live one on a remount (`resumeViewState`), else the
 *  Einsatz's content framed, else its place. The same frame MapView's fit gives it once it has loaded: born on
 *  the bare Einsatzort, the map first fetched, decoded and drew every tile of a view nobody sees
 *  (40 at 1280×900), and only then asked for the framed one's 24 – the opening cover waited for both
 *  (measured). */
export const firstViewState = (
  live: { center: LngLat; zoom: number; bearing: number } | null,
  fitPoints: readonly LngLat[] | undefined,
  center: LngLat,
  zoom: number,
  bearing: number,
) => {
  if (live || !fitPoints?.length) return resumeViewState(live, center, zoom, bearing)
  const frame = fitFrame(fitPoints)
  return 'point' in frame
    ? resumeViewState(null, frame.point, zoom, bearing)
    : { ...resumeViewState(null, center, zoom, bearing), bounds: frame.bounds, fitBoundsOptions: { padding: FIT_OPTIONS.padding, maxZoom: FIT_OPTIONS.maxZoom } }
}

/** How many insertable segments a measured / edited path has. An area closes back to its first
 *  point, so it has one more than a line of the same vertices — but only once it IS a ring
 *  (two points are still just a line). Shared by the tap-the-line hit test and the "+" handles
 *  drawn at each midpoint, so the two routes offer exactly the same insert positions. */
export const pathSegmentCount = (points: number, isArea: boolean): number =>
  points < 2 ? 0 : isArea && points >= 3 ? points : points - 1

export type FC = FeatureCollection
export const fc = (features: Feature[]): FC => ({ type: 'FeatureCollection', features })
export const lineFeat = (coords: LngLat[], props: Record<string, unknown> = {}): Feature<LineString> => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: props })
export const polyFeat = (coords: LngLat[], props: Record<string, unknown> = {}): Feature<Polygon> => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[...coords, coords[0]]] }, properties: props })

/** Web-Mercator northing — the y half of the projection, without a map instance. */
const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))

/** Web-Mercator world pixel at a zoom. On a NORTH-UP map these are screen pixels up to a pan,
 *  so a distance measured here is a distance on screen — which is what the decorations below
 *  need and what saves them from asking the map to project every vertex on every render. */
export function worldPx(c: LngLat, z: number): [number, number] {
  const s = 256 * Math.pow(2, z)
  return [((c[0] + 180) / 360) * s, (0.5 - mercY(c[1]) / (2 * Math.PI)) * s]
}

/**
 * Bearing (deg, screen) the Teilstück fork caps a hose line with.
 *
 * ⚠️ NOT the raw last segment. A hose is drawn with a finger or a mouse and its final vertex is
 * routinely a few pixels from the one before it — at that length the segment carries almost no
 * direction, so a fork aimed by it stands ACROSS the line instead of capping it. The printed
 * Kroki never had this because kroki.py looks a fixed distance back from the tip for its
 * reference point (`_lookback`), and `lineStyle · lookbackPoint` is the same walk for the same
 * reason on the arrowheads. `minPx` mirrors the server's `max(10, width · 2.5)`.
 */
export function forkBearing(coords: LngLat[], zoom: number, minPx: number): number {
  const px = coords.map((c) => worldPx(c, zoom))
  const tip = px[px.length - 1]
  const ref = lookbackPoint(px, minPx)
  return (Math.atan2(tip[1] - ref[1], tip[0] - ref[0]) * 180) / Math.PI
}

