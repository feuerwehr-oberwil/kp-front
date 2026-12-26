// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LayerDef, LayerId } from '../types'

const load = vi.hoisted(() => vi.fn())
const loads = vi.hoisted(() => new Map<string, { state: string; data?: unknown }>())
vi.mock('react-map-gl/maplibre', () => ({
  useMap: () => ({ current: undefined }),
  Source: ({ data, children }: { data: unknown; children: ReactNode }) => <div data-testid="edge" data-geo={JSON.stringify(data)}>{children}</div>,
  Layer: () => null,
}))
vi.mock('../lib/api/stationReference', () => ({ loadHydrantEdge: load }))
vi.mock('../lib/layerData', () => ({ useLayerData: () => loads }))

import { HydrantEdge } from './HydrantEdge'

const HYDRANTS = { id: 'lk-hydrant', label: 'Hydranten', vectorKind: 'point', geojson: '/api/reference/geo:hydrant?v=1', group: 'Wasser', icon: 'drop', visible: true } as LayerDef
const RING = [[7.5, 47.5], [7.6, 47.5], [7.6, 47.6], [7.5, 47.5]]
const file = (n: number) => ({ type: 'FeatureCollection', features: Array.from({ length: n }, () => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [7.55, 47.52] } })) })
const draw = (on: boolean) => <HydrantEdge layers={[HYDRANTS]} isVisible={(id: LayerId) => on && id === HYDRANTS.id} />

describe('HydrantEdge', () => {
  afterEach(cleanup)
  beforeEach(() => {
    load.mockReset().mockResolvedValue({ fetchedAt: 'x', count: 1, geometry: { type: 'MultiPolygon', coordinates: [[RING]] } })
    loads.clear()
    loads.set(HYDRANTS.id, { state: 'ready', data: file(1) })
  })

  it('is asked for once, with the Hydranten Ebene, and goes with it', async () => {
    const { rerender } = render(draw(false))
    expect(load).not.toHaveBeenCalled()
    rerender(draw(true))
    expect(JSON.parse((await screen.findByTestId('edge')).dataset.geo!).geometry).toEqual({ type: 'MultiLineString', coordinates: [RING] })
    rerender(draw(false))
    expect(screen.queryByTestId('edge')).toBeNull()
    rerender(draw(true))
    expect(screen.getByTestId('edge')).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('draws no line around other hydrants than its own', async () => {
    loads.set(HYDRANTS.id, { state: 'ready', data: file(2) })
    render(draw(true))
    await act(async () => {})
    expect(load).toHaveBeenCalled()
    expect(screen.queryByTestId('edge')).toBeNull()
  })
})
