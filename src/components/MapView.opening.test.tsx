// @vitest-environment jsdom
/**
 * How the Karte opens under the opening cover (lib/bootCover), through the real MapView: the map is
 * a stand-in that fires MapLibre's events when the test says so, and what is read is what MapView
 * asks of it – counts, no milliseconds. The pieces are tested on their own (lib/useMapOpening,
 * lib/mapView, MapLayers.opening); here it is that MapView uses them, and only under the cover.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { forwardRef, type ReactNode } from 'react'
import type { LayerDef } from '../types'

type MapProps = Record<string, unknown> & { children?: ReactNode }
const seen: { props: MapProps | null } = { props: null }

// anything the test does not name: callable, its members too, does nothing
const nothing: unknown = new Proxy(() => undefined, { get: (_t, k) => (k === 'then' || typeof k === 'symbol' ? undefined : nothing) })
const listeners = new Map<string, Set<() => void>>()
const at = (type: string) => listeners.get(type) ?? listeners.set(type, new Set()).get(type)!
const container = document.createElement('div'), canvas = document.createElement('canvas')
const size = { w: 1280, h: 900 }
Object.defineProperties(container, { clientWidth: { get: () => size.w }, clientHeight: { get: () => size.h } })
const asked = { resize: vi.fn(), fitBounds: vi.fn() }
const center = { lng: 7.55, lat: 47.51 }
let styled = false
const known: Record<string, unknown> = {
  ...asked,
  getContainer: () => container,
  getCanvas: () => canvas,
  getCanvasContainer: () => container,
  getStyle: () => (styled ? { layers: [] } : undefined),
  isStyleLoaded: () => styled,
  getCenter: () => ({ ...center }),
  getZoom: () => 16,
  getBearing: () => 0,
  project: () => ({ x: 0, y: 0 }),
  unproject: () => ({ lng: 7.55, lat: 47.51 }),
  once: (type: string, fn: () => void) => { at(type).add(fn) },
  off: (type: string, fn: () => void) => { at(type).delete(fn) },
}
const map = new Proxy(known, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : nothing) })
known.getMap = () => map // react-map-gl's ref carries the map's own methods too
const ref = { current: map }

vi.mock('react-map-gl/maplibre', () => ({
  default: forwardRef<unknown, MapProps>(function MapStandIn(props, _ref) {
    seen.props = props
    return <div>{props.children as ReactNode}</div>
  }),
  Marker: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Source: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Layer: () => null,
  useControl: () => null,
  useMap: () => ref,
}))

// maplibre-gl mints its worker URL from a Blob at import time; jsdom has no createObjectURL
window.URL.createObjectURL ??= () => 'blob:test'
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver

const { MapView } = await import('./MapView')
const noop = () => {}
const LAYERS: LayerDef[] = [{ id: 'karte', group: 'Basiskarte', label: 'Karte', icon: 'map', base: true, visible: true, tiles: ['https://tiles.test/{z}/{x}/{y}.png'] }]
const PLACES: [number, number][] = [[7.55, 47.51], [7.56, 47.52]]
const settled = vi.fn(), viewed = vi.fn()
const karte = (underCover: boolean, fitPoints: [number, number][]) => (
  <MapView
    entities={[]} layers={LAYERS} byName={{}} initialCenter={[7.555, 47.515]} preparedOverlays={[]} fitPoints={fitPoints}
    isVisible={() => true} selectedId={null} onSelect={noop} onMapClick={noop} underCover={underCover}
    drawings={[]} drawingsVisible draft={[]} draftKind={null} draggable={false} onSettled={settled}
    onMarkerDragStart={noop} onMarkerMove={noop} onMarkerDragEnd={noop} onView={viewed}
    freehand={null} onFreehand={noop} drawColor="#000" drawWidth={3} drawDashed={false}
    selectedDrawingId={null} onSelectDrawing={noop} onDelete={noop}
  />
)
const open = (underCover: boolean, fitPoints = PLACES) => render(karte(underCover, fitPoints))
const fire = (type: string) => act(() => { for (const fn of [...at(type)]) { at(type).delete(fn); fn() } })
const styleStands = () => { styled = true; fire('style.load') }
/** MapLibre's `load`, which reaches MapView through react-map-gl. The map fires it once, maybe before the
 *  children of `<Map>` mount: no listener of theirs hears it here. */
const load = () => { act(() => (seen.props!.onLoad as (e: unknown) => void)({ target: map })) }
const timers = () => act(() => { vi.advanceTimersByTime(1_000) }) // the feeds poll on: never «all»

beforeEach(() => {
  vi.useFakeTimers()
  listeners.clear(); styled = false; seen.props = null
  center.lng = 7.55; size.w = 1280; size.h = 900; canvas.style.width = '1280px'; canvas.style.height = '900px'
  for (const f of [...Object.values(asked), settled, viewed]) f.mockReset()
})
afterEach(() => { cleanup(); vi.useRealTimers() })

const bornWith = () => Object.keys((seen.props!.mapStyle as { sources: object }).sources)

describe('the Karte under the opening cover', () => {
  it('is born with the frame it ends on and with its base raster', () => {
    open(true)
    expect(seen.props!.initialViewState).toMatchObject({ bounds: PLACES })
    expect(bornWith()).toEqual(['s-karte'])
  })

  it('is framed and drawn on once its style stands, before the first tile has come', () => {
    open(true)
    timers()
    expect(asked.fitBounds).not.toHaveBeenCalled()
    styleStands(); timers()
    expect(asked.fitBounds).toHaveBeenCalledOnce()
    load(); timers()
    expect(asked.fitBounds).toHaveBeenCalledOnce()
  })

  it('is framed again for a tablet turned while the tiles were on their way, and not after that', () => {
    const { rerender } = render(karte(true, PLACES))
    styleStands(); timers()
    size.w = 900; size.h = 1280
    load(); timers()
    expect(asked.fitBounds).toHaveBeenCalledTimes(2)
    size.w = 1280; size.h = 900
    rerender(karte(true, [...PLACES])); timers()
    expect(asked.fitBounds).toHaveBeenCalledTimes(2)
  })

  // slow tiles: the cover is off after its cap, and the crew works on the map before its `load`
  it('stays where somebody moved it before `load`, also on a tablet turned meanwhile', () => {
    open(true)
    styleStands(); timers()
    size.w = 900; size.h = 1280; center.lng = 7.6
    load(); timers()
    expect(asked.fitBounds).toHaveBeenCalledOnce()
  })

  it('counts as whole at the first idle after its sources had their turn, not before', () => {
    open(true)
    styleStands(); timers(); fire('idle') // a base out of the cache: at rest without its Lage
    load(); fire('idle')
    expect(settled).not.toHaveBeenCalled()
    timers(); fire('idle')
    expect(settled).toHaveBeenCalledOnce()
  })
})

describe('the Karte in view', () => {
  it('opens as it always has: the base comes with MapLayers, the drawings with `load`', () => {
    open(false)
    expect(bornWith()).toEqual([])
    styleStands(); timers()
    expect(asked.fitBounds).not.toHaveBeenCalled()
    load(); timers(); fire('idle')
    expect(asked.fitBounds).toHaveBeenCalledOnce()
    expect(settled).toHaveBeenCalledOnce()
  })

  it.each([['the size it has', 1280, 0], ['another one', 700, 1]])('is resized only for a container that got %s', (_what, w, calls) => {
    open(false)
    styleStands(); size.w = w
    asked.resize.mockImplementation(() => { canvas.style.width = `${size.w}px` })
    load(); timers()
    expect(asked.resize).toHaveBeenCalledTimes(calls)
  })

  it('tells its first view although nothing moved it: an Einsatz without content is framed by nobody', () => {
    open(false, [])
    styleStands(); load(); timers()
    expect(viewed).toHaveBeenCalledExactlyOnceWith({ bearing: 0, center: [7.55, 47.51], zoom: 16 })
  })
})
