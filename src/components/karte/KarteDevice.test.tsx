// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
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

it('counts a register that arrives while the sheet is open', async () => {
  render(<KarteDeviceRows offline={false} objects={[]} map={null} />)
  await screen.findByText(/Adress/)
  expect(screen.queryByText(/2 Adressen/)).toBeNull()
  device.addresses = { generatedAt: '2026-12-24T10:00:00Z', rows: [1, 2] }
  device.arrived()
  await waitFor(() => expect(screen.getByText(/2 Adressen/)).toBeTruthy())
})

it.each([[0, 'warn'], [3, 'ok']] as const)('with the catalogue and %i of 9 map tiles the device is «%s»', async (held, state) => {
  const report = vi.fn()
  render(<OfflineStateContext.Provider value={report}><KarteDeviceRows offline objects={[]} map={{ held, total: 9 }} /></OfflineStateContext.Provider>)
  await waitFor(() => expect(report).toHaveBeenLastCalledWith(state))
})
