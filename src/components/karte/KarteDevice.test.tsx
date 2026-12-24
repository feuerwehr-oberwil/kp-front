// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { KarteDeviceRows } from './KarteDevice'

const device = vi.hoisted(() => ({ addresses: null as { generatedAt: string; rows: unknown[] } | null, arrived: () => undefined as void }))
vi.mock('../../lib/karte/stationAddresses', () => ({
  storedAddresses: async () => device.addresses,
}))
vi.mock('../../lib/karte/stationRegisterWarmup', () => ({
  warmRegisters: () => new Promise<void>((resolve) => { device.arrived = resolve }),
}))
vi.mock('../../lib/karte/stationBuildings', () => ({ storedBuildings: async () => null }))

it('counts a register that arrives while the sheet is open', async () => {
  render(<KarteDeviceRows offline={false} objects={[]} map={null} />)
  await screen.findByText(/Adress/)
  expect(screen.queryByText(/2 Adressen/)).toBeNull()
  device.addresses = { generatedAt: '2026-12-24T10:00:00Z', rows: [1, 2] }
  device.arrived()
  await waitFor(() => expect(screen.getByText(/2 Adressen/)).toBeTruthy())
})
