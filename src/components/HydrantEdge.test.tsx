// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LayerDef, LayerId } from '../types'

const load = vi.hoisted(() => vi.fn())
const loads = vi.hoisted(() => new Map<string, { state: string }>())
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
const draw = (on: boolean) => <HydrantEdge layers={[HYDRANTS]} isVisible={(id: LayerId) => on && id === HYDRANTS.id} />

describe('HydrantEdge', () => {
  afterEach(cleanup)
  beforeEach(() => {
    load.mockReset().mockResolvedValue({ fetchedAt: 'x', count: 1, geometry: { type: 'MultiPolygon', coordinates: [[RING]] } })
    loads.clear()
    loads.set(HYDRANTS.id, { state: 'ready' })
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

  it('draws no line around hydrants that are not on the map', () => {
    loads.set(HYDRANTS.id, { state: 'failed' })
    render(draw(true))
    expect(load).not.toHaveBeenCalled()
  })

  it('draws nothing when the station has no line or refuses it', async () => {
    load.mockRejectedValue(new Error('403'))
    render(draw(true))
    await waitFor(() => expect(load).toHaveBeenCalled())
    expect(screen.queryByTestId('edge')).toBeNull()
  })
})
