// @vitest-environment jsdom
/**
 * A node of the line being drawn, or of the Messen Strecke, dragged through the real MapView
 * (`<Map>` and `<Marker>` are stand-ins, as in MapView.endTag.test): the path is workspace state,
 * so a write per move rendered the whole workspace (KP phone 29.11.2026). The moves are only
 * shown (lib/liveGeometry) – the handle follows the finger – and the release writes once.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { forwardRef, useEffect, type ReactNode } from 'react'
import type { LngLat } from '../types'
import { liveGeometry, useLiveGeometryScope } from '../lib/liveGeometry'

type MarkerProps = { longitude: number; latitude: number; draggable?: boolean; children?: ReactNode
  onDrag?: (e: { lngLat: { lng: number; lat: number } }) => void; onDragEnd?: (e: { lngLat: { lng: number; lat: number } }) => void }
const markers = vi.hoisted(() => ({ now: [] as MarkerProps[] }))

/** a map that answers every call with itself – only `getContainer` and `unproject` must be real
 *  (MapView · handOffNodeDrag): a client px is the lng/lat */
const fakeMap: unknown = new Proxy(function map() {}, {
  get: (_, k) => (k === 'getContainer' ? () => document.body
    : k === 'unproject' ? ([x, y]: [number, number]) => ({ lng: x, lat: y })
    : k === Symbol.toPrimitive ? () => 0
    : k === 'then' || k === Symbol.iterator ? undefined : fakeMap),
  apply: () => fakeMap,
})

vi.mock('react-map-gl/maplibre', () => ({
  default: forwardRef<unknown, { children?: ReactNode; onLoad?: (e: { target: unknown }) => void }>(function MapStandIn(props, _ref) {
    markers.now = []
    const { onLoad } = props
    useEffect(() => { onLoad?.({ target: fakeMap }) }, [onLoad])
    return <div data-testid="map">{props.children}</div>
  }),
  Marker: (p: MarkerProps) => { markers.now.push(p); return <div>{p.children}</div> },
  Source: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Layer: () => null,
  useControl: () => null,
  useMap: () => ({ current: undefined }),
}))

window.URL.createObjectURL ??= () => 'blob:test'
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver

const { MapView } = await import('./MapView')
const noop = () => {}
const path: LngLat[] = [[7.555, 47.515], [7.556, 47.516]]

function mount(over: Record<string, unknown>) {
  return render(
    <MapView
      entities={[]} layers={[]} byName={{}} initialCenter={[7.555, 47.515]} preparedOverlays={[]}
      isVisible={() => true} selectedId={null} onSelect={noop} onMapClick={noop}
      drawings={[]} drawingsVisible draft={[]} draftKind={null} draggable={false}
      onMarkerDragStart={noop} onMarkerMove={noop} onMarkerDragEnd={noop} onView={noop}
      freehand={null} onFreehand={noop} drawColor="#000" drawWidth={3} drawDashed={false}
      selectedDrawingId={null} onSelectDrawing={noop} onDelete={noop}
      {...over}
    />,
  )
}
/** the draggable node pads of the latest render (the stand-in Map collects them per render) */
const pads = () => markers.now.filter((m) => m.draggable)

afterEach(cleanup)

describe('a draft / Messen node drag', () => {
  it.each([
    ['a node of the line being drawn', 'onDraftDrag', { draft: path, draftKind: 'line', placing: true }],
    ['a Messen point', 'onMeasureDrag', { measurePoints: path, measureKind: 'line', placing: true }],
  ] as const)('%s: 40 moves are shown, ONE write on release', (_, writer, props) => {
    const write = vi.fn()
    mount({ ...props, [writer]: write })
    const at = (k: number) => ({ lngLat: { lng: 7.556 + k / 10000, lat: 47.516 } })
    for (let k = 1; k <= 40; k++) act(() => { pads()[1].onDrag?.(at(k)) })
    expect(write).not.toHaveBeenCalled()
    // the pad follows the finger all the same
    expect(pads()[1].longitude).toBeCloseTo(7.556 + 40 / 10000)
    act(() => { pads()[1].onDragEnd?.(at(41)) })
    expect(write).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledWith(1, [7.556 + 41 / 10000, 47.516])
  })
})

// second review of #904 (29.11.2026): the «+» hand-off listens on `window`, so it outlived the map
// it began on – a pointer held across an Einsatz switch kept showing the old Messen Strecke on the
// next Einsatz's map, and its release wrote it
describe('a «+» drag held across an Einsatz switch', () => {
  function Einsatz({ id, children }: { id: string; children: ReactNode }) {
    useLiveGeometryScope(id)
    return <>{children}</>
  }

  it('is dropped with its Einsatz: nothing shown on the next one, nothing written', () => {
    const writeA = vi.fn(), writeB = vi.fn()
    const messen = (write: typeof writeA) => ({ measurePoints: path, measureKind: 'line' as const, placing: true, onMeasureDrag: write, onMeasureInsert: noop })
    const tree = (id: string, write: typeof writeA) => (
      <Einsatz key={id} id={id}>
        <MapView
          entities={[]} layers={[]} byName={{}} initialCenter={[7.555, 47.515]} preparedOverlays={[]}
          isVisible={() => true} selectedId={null} onSelect={noop} onMapClick={noop}
          drawings={[]} drawingsVisible draft={[]} draftKind={null} draggable={false}
          onMarkerDragStart={noop} onMarkerMove={noop} onMarkerDragEnd={noop} onView={noop}
          freehand={null} onFreehand={noop} drawColor="#000" drawWidth={3} drawDashed={false}
          selectedDrawingId={null} onSelectDrawing={noop} onDelete={noop}
          {...messen(write)}
        />
      </Einsatz>
    )
    const { container, rerender } = render(tree('A', writeA))
    const plus = container.querySelector('.measure-insert')!
    fireEvent.pointerDown(plus, { clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 120, clientY: 100, pointerId: 1 })
    expect(liveGeometry()?.measure).toHaveLength(3)
    rerender(tree('B', writeB))
    fireEvent.pointerMove(window, { clientX: 140, clientY: 100, pointerId: 1 })
    expect(liveGeometry()).toBeNull()
    fireEvent.pointerUp(window, { clientX: 140, clientY: 100, pointerId: 1 })
    expect(writeA).not.toHaveBeenCalled()
    expect(writeB).not.toHaveBeenCalled()
  })
})
