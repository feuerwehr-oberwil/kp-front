// @vitest-environment jsdom
/**
 * The Karte stays mounted while another tab covers it (MapStage · `offScreen`), so its canvas and
 * its buttons must leave the Tab order: Tab on the Checkliste landed on the hidden canvas, and the
 * arrow keys then moved a map nobody saw. `<Map>` is a stand-in; what is read is the real
 * container's `inert`, on the SAME map instance – back on the Karte nothing is rebuilt. No `load`
 * is fired: the canvas is a Tab stop before it.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { forwardRef, type ReactNode } from 'react'

type MapProps = Record<string, unknown> & { children?: ReactNode }
// the instance as `<Map>`'s children get it: a real container, every other call answers inertly
const container = document.createElement('div')
const nothing: unknown = new Proxy(() => undefined, { get: (_t, k) => (k === 'then' || typeof k === 'symbol' ? undefined : nothing) })
const map = { current: new Proxy({ getContainer: () => container } as Record<string, unknown>, { get: (t, k) => (typeof k === 'string' ? t[k] ?? nothing : undefined) }) }
vi.mock('react-map-gl/maplibre', () => ({
  default: forwardRef<unknown, MapProps>(function MapStandIn(props, _ref) {
    return <div>{props.children as ReactNode}</div>
  }),
  Marker: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Source: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Layer: () => null,
  useControl: () => null,
  useMap: () => map,
}))

// maplibre-gl mints its worker URL from a Blob at import time; jsdom has no createObjectURL
window.URL.createObjectURL ??= () => 'blob:test'
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver

const { MapView } = await import('./MapView')
const noop = () => {}
const view = (offScreen: boolean) => (
  <MapView
    entities={[]} layers={[]} byName={{}} initialCenter={[7.555, 47.515]} preparedOverlays={[]}
    isVisible={() => true} selectedId={null} onSelect={noop} onMapClick={noop}
    drawings={[]} drawingsVisible draft={[]} draftKind={null} draggable={false}
    onMarkerDragStart={noop} onMarkerMove={noop} onMarkerDragEnd={noop} onView={noop} offScreen={offScreen}
    freehand={null} onFreehand={noop} drawColor="#000" drawWidth={3} drawDashed={false}
    selectedDrawingId={null} onSelectDrawing={noop} onDelete={noop}
  />
)

afterEach(cleanup)

it('takes the covered map out of the Tab order before it has loaded, and gives the same map back', () => {
  const { rerender } = render(view(true))
  expect(container.inert).toBe(true)
  rerender(view(false))
  expect(container.inert).toBe(false)
  rerender(view(true))
  expect(container.inert).toBe(true)
})
