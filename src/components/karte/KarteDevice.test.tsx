// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { KarteDeviceRows } from './KarteDevice'
import { OfflineStateContext } from '../panels/deviceState'

const device = vi.hoisted(() => ({ addresses: null as { generatedAt: string; rows: unknown[] } | null, arrived: () => undefined as void }))
vi.mock('../../lib/karte/stationAddresses', () => ({
  storedAddresses: async () => device.addresses,
}))
vi.mock('../../lib/karte/stationRegisterWarmup', () => ({
  warmRegisters: () => new Promise<void>((resolve) => { device.arrived = resolve }),
}))
vi.mock('../../lib/karte/stationBuildings', () => ({ storedBuildings: async () => null }))
vi.mock('../../lib/api/stationReference', async (original) => ({
  ...await original<typeof import('../../lib/api/stationReference')>(),
  storedStationObjects: async () => ({ objects: [{}], generatedAt: '2026-12-24T10:00:00Z' }), storedBuildingCount: async () => 0,
}))
vi.mock('../../lib/karte/availability', async (original) => ({ ...await original<typeof import('../../lib/karte/availability')>(), cacheProbeable: () => true }))
vi.mock('../../lib/installPrompt', async (original) => ({ ...await original<typeof import('../../lib/installPrompt')>(), isStandalone: () => true }))

afterEach(cleanup)

it('counts a register that arrives while the sheet is open', async () => {
  render(<KarteDeviceRows offline={false} objects={[]} map={null} />)
  await screen.findByText(/Adress/)
  expect(screen.queryByText(/2 Adressen/)).toBeNull()
  device.addresses = { generatedAt: '2026-12-24T10:00:00Z', rows: [1, 2] }
  device.arrived()
  await waitFor(() => expect(screen.getByText(/2 Adressen/)).toBeTruthy())
})

it.each([[{ held: 0, total: 9 }, 'warn'], [{ held: 3, total: 9 }, 'ok'], ['far', 'warn'], [null, 'warn']] as const)('with the catalogue and the map %o the device is «%s»', async (map, state) => {
  const report = vi.fn()
  render(<OfflineStateContext.Provider value={report}><KarteDeviceRows offline objects={[]} map={map} /></OfflineStateContext.Provider>)
  await screen.findAllByText(/Objekt/)
  await waitFor(() => expect(report).toHaveBeenLastCalledWith(state))
})

it('reports nothing while the map is still being looked at', async () => {
  const report = vi.fn()
  render(<OfflineStateContext.Provider value={report}><KarteDeviceRows offline objects={[]} map={undefined} /></OfflineStateContext.Provider>)
  await screen.findByText('Objektkatalog')
  expect(report).not.toHaveBeenCalled()
})
