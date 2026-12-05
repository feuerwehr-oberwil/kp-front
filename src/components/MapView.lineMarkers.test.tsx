// @vitest-environment jsdom
/**
 * The repeated marker of a line (—R— Rettungsachse, ▲ Haltelinie) through the real MapView: one
 * DOM marker per glyph, so only the glyphs inside the canvas plus a margin are created
 * (MapView · markerPointsAlong). `<Map>` is a stand-in and the map instance a fake with MapLibre's
 * Web Mercator (512 px tiles) on a 1024 × 768 canvas; the test counts the LineMarkers MapView
 * renders. What rests on the fake: that MapLibre places a Marker where its lng/lat projects.
 * The same harness turns the map under a twisting finger (lib/liveBearing) for the twist leaves,
 * and reads the drawings source for the Atemschutz halo.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { forwardRef, type ReactNode } from 'react'
import type { Drawing, LngLat, Trupp } from '../types'
import { markerParamsAlong, markerSpacing, lerpPoint } from '../lib/lineStyle'
import { setLiveBearing } from '../lib/liveBearing'
import { END_TAG_HELD_OFFSET } from '../lib/endTagSpots'

type MapProps = Record<string, unknown> & { children?: ReactNode }
const captured: { props: MapProps | null } = { props: null }
const capture = (props: MapProps) => { captured.props = props }
/** the last `data` each GeoJSON source was handed, by source id */
const sources = new Map<string, unknown>()

vi.mock('react-map-gl/maplibre', () => ({
  default: forwardRef<unknown, MapProps>(function MapStandIn(props, _ref) {
    capture(props)
    return <div data-testid="map">{props.children as ReactNode}</div>
  }),
  Marker: ({ children, longitude, latitude, offset }: { children?: ReactNode; longitude: number; latitude: number; offset?: [number, number] }) =>
    <div data-ll={`${longitude},${latitude}`} data-offset={offset ? JSON.stringify(offset) : undefined}>{children}</div>,
  Source: ({ children, id, data }: { children?: ReactNode; id: string; data?: unknown }) => { sources.set(id, data); return <div>{children}</div> },
  Layer: () => null,
  useControl: () => null,
  useMap: () => ({ current: undefined }),
}))
vi.mock('./LineMarker', () => ({ LineMarker: ({ deg = 0 }: { deg?: number }) => <i data-line-marker="" data-deg={deg} /> }))
vi.mock('../lib/lineDecor', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/lineDecor')>(),
  TeilstueckFork: ({ angleDeg }: { angleDeg: number }) => <i data-fork="" data-deg={angleDeg} />,
}))

// maplibre-gl mints its worker URL from a Blob at import time; jsdom has no createObjectURL
window.URL.createObjectURL ??= () => 'blob:test'
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver

const { MapView } = await import('./MapView')
const noop = () => {}
/** one identity, as the workspace's memoised one: the label pass compares it by identity */
const allVisible = () => true

const W = 1024, H = 768
const LAT0 = 47.515, LNG0 = 7.555
/** the fake's camera; `bearing` turns the screen as MapLibre does (the top of the glass faces it) */
const view = { center: [LNG0, LAT0] as LngLat, zoom: 19, bearing: 0 }
const world = () => 512 * 2 ** view.zoom
const mx = (lng: number) => ((lng + 180) / 360) * world()
const my = (lat: number) => ((1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2) * world()
const project = ([lng, lat]: LngLat) => {
  const dx = mx(lng) - mx(view.center[0]), dy = my(lat) - my(view.center[1])
  const a = (-view.bearing * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a)
  return { x: dx * c - dy * s + W / 2, y: dx * s + dy * c + H / 2 }
}

/** every `project` call the fake answered */
const projections = { n: 0 }

/** The map instance after `load`: Web Mercator around `view` in a 1024 × 768 container whose
 *  canvas backing store is capped at half of that */
function fakeMap() {
  // MapLibre caps the backing store on a large high-DPI screen: the canvas is smaller than the
  // container it fills, and only the container says how much of the map is on the glass
  const canvas = document.createElement('canvas')
  canvas.width = W / 2; canvas.height = H / 2
  const container = document.createElement('div')
  Object.defineProperty(container, 'clientWidth', { value: W })
  Object.defineProperty(container, 'clientHeight', { value: H })
  const m: Record<string, unknown> = {
    project: (c: LngLat | { lng: number; lat: number }) => { projections.n++; return project(Array.isArray(c) ? c : [c.lng, c.lat]) },
    unproject: () => ({ lng: LNG0, lat: LAT0 }),
    getCenter: () => ({ lng: view.center[0], lat: view.center[1] }),
    getZoom: () => view.zoom,
    getBearing: () => view.bearing,
    getCanvas: () => canvas,
    getCanvasContainer: () => document.createElement('div'),
    getContainer: () => container,
    isStyleLoaded: () => true,
    getStyle: () => ({ layers: [] }),
  }
  const nothing: unknown = new Proxy(() => undefined, { get: (_t, k) => (k === 'then' || typeof k === 'symbol' ? undefined : nothing) })
  return new Proxy(m, { get: (t, k) => (k in t ? t[k as string] : typeof k === 'string' ? nothing : undefined) })
}

// 200 m east–west through the centre: 100 m either side (1° lng = 111 320 m × cos lat)
const halfDeg = 100 / (111_320 * Math.cos((LAT0 * Math.PI) / 180))
const haltelinie = (dLat = 0): Drawing => ({
  id: 'h1', kind: 'line', marker: '▲', color: '#e8392b',
  coords: [[LNG0 - halfDeg, LAT0 + dLat], [LNG0 + halfDeg, LAT0 + dLat]],
})

function mount(drawings: Drawing[], extra: Partial<LageProps> = {}) {
  const p = () => captured.props as Record<string, (e: unknown) => void>
  const { container, rerender } = render(<Lage drawings={drawings} {...extra} />)
  /** the same Lage, rendered again with another freehand ink – nothing on a line changes */
  const renderAgain = (drawColor: string) => rerender(<Lage drawings={drawings} drawColor={drawColor} {...extra} />)
  act(() => { p().onLoad({ target: fakeMap() }) })
  /** pan / zoom the fake, then the moveend MapView re-renders on */
  const moveTo = (center: LngLat, zoom: number) => {
    view.center = center; view.zoom = zoom
    act(() => { p().onMoveEnd({ originalEvent: undefined, viewState: { longitude: center[0], latitude: center[1], zoom, bearing: 0, pitch: 0, padding: {} } }) })
  }
  const glyphs = () => [...container.querySelectorAll('[data-line-marker]')].map((el) => el.parentElement!.dataset.ll!)
  /** a finger twists the map to `bearing` – a rotate frame, no moveend */
  const twistTo = (bearing: number) => { view.bearing = bearing; act(() => { setLiveBearing(bearing) }) }
  /** the rendered angle of each fork and line glyph, deg */
  const angles = (sel: string) => [...container.querySelectorAll<HTMLElement>(sel)].map((el) => Number(el.dataset.deg))
  /** the offset of the marker holding each end tag */
  const tagOffsets = () => [...container.querySelectorAll('.line-end-tag-wrap')].map((el) => JSON.parse(el.parentElement!.dataset.offset!) as [number, number])
  return { glyphs, moveTo, twistTo, angles, tagOffsets, rerender: (next: Drawing[]) => rerender(<Lage drawings={next} {...extra} />), renderAgain }
}
type LageProps = { drawings: Drawing[]; drawColor?: string; trupps?: Trupp[]; truppSeverities?: Record<string, 1 | 2> }
function Lage({ drawings, drawColor = '#000', trupps, truppSeverities }: LageProps) {
  return <MapView
    trupps={trupps} truppSeverities={truppSeverities}
    entities={[]} layers={[]} byName={{}} initialCenter={view.center} preparedOverlays={[]}
    isVisible={allVisible} selectedId={null} onSelect={noop} onMapClick={noop}
    drawings={drawings} drawingsVisible draft={[]} draftKind={null} draggable={false}
    onMarkerDragStart={noop} onMarkerMove={noop} onMarkerDragEnd={noop} onView={noop}
    freehand={null} onFreehand={noop} drawColor={drawColor} drawWidth={3} drawDashed={false}
    selectedDrawingId={null} onSelectDrawing={noop} onDelete={noop}
  />
}

/** every glyph of the whole line at the current zoom, unclipped – the rhythm the Plan draws too */
const fullRhythm = (d: Drawing) => markerParamsAlong(d.coords.map((c) => { const q = project(c); return [q.x, q.y] as [number, number] }), markerSpacing(d.marker))
  .map(({ seg, t }) => { const c = lerpPoint(d.coords[seg], d.coords[seg + 1], t); return `${c[0]},${c[1]}` })

beforeEach(() => { captured.props = null; sources.clear(); view.center = [LNG0, LAT0]; view.zoom = 19; view.bearing = 0 })
afterEach(cleanup)

// the clip window: the canvas plus one canvas extent and the 1400 px of a flick on each side
const WINDOW_GLYPHS = Math.floor((3 * W + 2 * 1400) / 15) + 1

describe('a Haltelinie\'s ▲ chain on the Karte', () => {
  it('creates only the glyphs inside the canvas and its margin – independent of the line\'s length', () => {
    const { glyphs, moveTo } = mount([haltelinie()])
    // z19: the 200 m (≈ 1 980 px) fit the window, every glyph stays
    expect(glyphs()).toHaveLength(fullRhythm(haltelinie()).length)
    moveTo(view.center, 21)
    expect(fullRhythm(haltelinie()).length).toBeGreaterThan(500) // ≈ 7 900 px of line
    expect(glyphs().length).toBeLessThanOrEqual(WINDOW_GLYPHS)
    // …and the glyph a drag across the glass plus a full flick (≈ 1307 px) brings in is already there
    const xs = glyphs().map((g) => project(g.split(',').map(Number) as LngLat).x)
    expect(Math.min(...xs)).toBeLessThan(-W - 1307)
    expect(Math.max(...xs)).toBeGreaterThan(2 * W + 1307)
  })

  it('keeps the rhythm when the window moves: every glyph stands where the whole chain has one', () => {
    const { glyphs, moveTo } = mount([haltelinie()])
    moveTo(view.center, 21)
    const before = glyphs()
    // a pan of 700 px east (0.05 m/px at z21)
    moveTo([LNG0 + 700 * (halfDeg * 2) / 7_900, LAT0], 21)
    const after = glyphs()
    const whole = new Set(fullRhythm(haltelinie()))
    expect(after.every((g) => whole.has(g))).toBe(true)
    // the glyphs both windows hold are the same ground points, not shifted ones
    expect(after.filter((g) => before.includes(g)).length).toBeGreaterThan(WINDOW_GLYPHS / 2)
  })

  it('a line fully off screen creates no glyph', () => {
    const { glyphs, moveTo } = mount([haltelinie()])
    moveTo([LNG0, LAT0 + 0.02], 19) // ≈ 2 200 m north
    expect(glyphs()).toHaveLength(0)
  })
})

describe('the line decorations between two moves of the map', () => {
  // a Leitung with its number (an end tag) beside the Haltelinie's chain
  const leitung: Drawing = { id: 'l1', kind: 'line', lineNo: 1, color: '#1f6feb', coords: [[LNG0 - halfDeg, LAT0 + 0.0002], [LNG0 + halfDeg, LAT0 + 0.0002]] }

  it('a render that moves no line projects none of them again (lib/itemCache)', () => {
    const { glyphs, renderAgain, moveTo } = mount([haltelinie(), leitung])
    const shown = glyphs()
    projections.n = 0
    renderAgain('#e8392b')
    expect(projections.n).toBe(0)
    expect(glyphs()).toEqual(shown)
    // …and the next moveend walks them again, at the new camera
    moveTo(view.center, 20)
    expect(projections.n).toBeGreaterThan(0)
  })
})

describe('the line decorations while a finger twists the map (MapView · the twist leaves)', () => {
  const leitung = (over: Partial<Drawing> = {}): Drawing => ({
    id: 'l1', kind: 'line', lineNo: 1, teilstueck: true, marker: '▲', color: '#1f6feb',
    coords: [[LNG0 - halfDeg / 4, LAT0], [LNG0 + halfDeg / 4, LAT0]], ...over,
  })
  /** the same angle, whatever whole turns lie between */
  const turn = (deg: number) => Math.round(((deg % 360) + 540) % 360 - 180)

  it('a hand-placed end tag stays straight above its point – the screen-up offset is not turned', () => {
    const { twistTo, tagOffsets } = mount([leitung({ endLabelAt: [LNG0, LAT0 + 0.0001] })])
    expect(tagOffsets()).toEqual([END_TAG_HELD_OFFSET])
    twistTo(90)
    expect(tagOffsets().map(([x, y]) => [Math.round(x), Math.round(y)])).toEqual([END_TAG_HELD_OFFSET])
  })

  it('a Leitung changed mid-twist points its fork and glyphs the same way as one that was not', () => {
    const still = leitung({ id: 'still' })
    const { twistTo, angles, rerender } = mount([leitung(), still])
    twistTo(90)
    // the line runs east: at a quarter turn east is the top of the glass
    expect(angles('[data-fork]').map(turn)).toEqual([-90, -90])
    // …a remote edit lands mid-twist: a new object for l1, projected at the LIVE bearing
    rerender([leitung({ coords: [[LNG0 - halfDeg / 3, LAT0], [LNG0 + halfDeg / 3, LAT0]] }), still])
    expect(angles('[data-fork]').map(turn)).toEqual([-90, -90])
    expect(new Set(angles('[data-line-marker]').map(turn))).toEqual(new Set([-90]))
  })
})

describe('the Atemschutz halo of a Leitung (s-draw · truppTone)', () => {
  it('reaches a Leitung whose stored id holds a comma', () => {
    const line: Drawing = { id: 'd1,copy', kind: 'line', color: '#1f6feb', coords: [[LNG0 - halfDeg, LAT0], [LNG0 + halfDeg, LAT0]] }
    const trupp: Trupp = { id: 't1', name: 'Leader t1', entryPressureBar: 300, entryTime: '2026-08-05T10:00:00Z', lastContactTime: '2026-08-05T10:05:00Z', status: 'aktiv', lineId: 'd1,copy' }
    mount([line], { trupps: [trupp], truppSeverities: { t1: 2 } })
    const draw = sources.get('s-draw') as { features: { properties: { id: string; truppTone: string } }[] }
    expect(draw.features.map((f) => [f.properties.id, f.properties.truppTone])).toEqual([['d1,copy', 'crit']])
  })
})
