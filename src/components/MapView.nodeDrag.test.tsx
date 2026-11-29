// @vitest-environment jsdom
/**
 * A node of the line being drawn, or of the Messen Strecke, dragged through the real MapView
 * (`<Map>` and `<Marker>` are stand-ins, as in MapView.endTag.test): the path is workspace state,
 * so a write per move rendered the whole workspace (KP phone 29.11.2026). The moves are only
 * shown (lib/liveGeometry) – the handle follows the finger – and the release writes once.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { forwardRef, type ReactNode } from 'react'
import type { LngLat } from '../types'

type MarkerProps = { longitude: number; latitude: number; draggable?: boolean; children?: ReactNode
  onDrag?: (e: { lngLat: { lng: number; lat: number } }) => void; onDragEnd?: (e: { lngLat: { lng: number; lat: number } }) => void }
const markers = vi.hoisted(() => ({ now: [] as MarkerProps[] }))

vi.mock('react-map-gl/maplibre', () => ({
  default: forwardRef<unknown, { children?: ReactNode }>(function MapStandIn(props, _ref) {
    markers.now = []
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
