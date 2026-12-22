// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../config/appConfig'
import { geocodeReverse } from '../lib/api/geo'
import { houseIndex } from '../lib/karte/outlines'
import type { LngLat } from '../types'
import { MapPicker } from './MapPicker'

const ring: LngLat[] = [[7.56, 47.50], [7.561, 47.50], [7.561, 47.501], [7.56, 47.501]]
vi.mock('../lib/karte/outlines', async (original) => ({
  ...(await original<typeof import('../lib/karte/outlines')>()),
  useHouses: () => houseIndex([ring]),
  loadCell: async () => [],
}))
vi.mock('../lib/maplibreWorker', () => ({}))
vi.mock('./MapAttribution', () => ({ QuietAttributionControl: () => null }))
vi.mock('../lib/api/geo', () => ({ geocodeReverse: vi.fn() }))
vi.mock('react-map-gl/maplibre', () => ({
  default: ({ children, onMoveEnd }: { children: ReactNode; onMoveEnd: (e: unknown) => void }) => <>
    {children}
    <button onClick={() => onMoveEnd({ target: { getCenter: () => ({ lng: 7.562, lat: 47.501 }) } })}>Pan to street</button>
  </>,
  Source: ({ data }: { data: unknown }) => <output data-testid="footprint">{JSON.stringify(data)}</output>,
  Layer: () => null,
}))

afterEach(cleanup)

it('outlines the house under the flag and shows its address, then clears both on the street', async () => {
  const address = 'Teststrasse 2, 9999 Musterdorf'
  vi.mocked(geocodeReverse).mockResolvedValue({ label: address, lat: 47.5005, lng: 7.5605, nearby: [{ label: address, lat: 47.5004, lng: 7.5604 }] })
  render(<MapPicker initial={[7.5605, 47.5005]} onCancel={() => {}} onConfirm={() => {}} />)
  expect(JSON.parse(screen.getByTestId('footprint').textContent ?? '').geometry.coordinates).toEqual([[...ring, ring[0]]])
  expect(await screen.findByText(address)).toBeTruthy()
  fireEvent.click(screen.getByText('Pan to street'))
  expect(screen.queryByTestId('footprint')).toBeNull()
  expect(screen.getByText('47.50100, 7.56200')).toBeTruthy()
})

it('hands over the outlined house, and shows the coordinates when the nearest address is not its own', async () => {
  vi.mocked(geocodeReverse).mockResolvedValue(
    { label: 'Teststrasse 4, 9999 Musterdorf', lat: 47.5005, lng: 7.5605, nearby: [{ label: 'Teststrasse 4, 9999 Musterdorf', lat: 47.5005, lng: 7.5611 }] })
  const onConfirm = vi.fn()
  render(<MapPicker initial={[7.5605, 47.5005]} onCancel={() => {}} onConfirm={onConfirm} />)
  expect(await screen.findByText('47.50050, 7.56050')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: appConfig.copy.mapPicker.confirm }))
  expect(onConfirm).toHaveBeenCalledWith([7.5605, 47.5005], ring)
})
