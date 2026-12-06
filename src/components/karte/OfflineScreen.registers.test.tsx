// @vitest-environment jsdom
// The set-up guide's register summary counts only what an Einsatz needs offline.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import OfflineScreen from './OfflineScreen'

vi.mock('../../lib/native/planSync', async original => {
  const { plansUsable } = await original<typeof import('../../lib/native/planSync')>()
  const state = { phase: 'complete', reason: 'file', count: 5, total: 5, bytes: 2048, last: 0, folderName: 'Plans' }
  return { subscribe: () => () => {}, snapshot: () => state, pausePlans: vi.fn(), sync: vi.fn(), choosePlanFolder: vi.fn(), plansUsable }
})
vi.mock('../../lib/native/planSync/files', () => ({ folder: { pick: vi.fn(), show: vi.fn() } }))
vi.mock('../../lib/native/offlineReadiness', () => ({
  refreshDevice: vi.fn(),
  useOfflineFacts: () => ({
    rows: [
      { key: 'catalogue', title: 'Objekte', sub: '16', lamp: 'device', required: true },
      { key: 'address', title: 'Adressen', sub: '29 374', lamp: 'device', required: true },
      { key: 'weather', title: 'Wetter', sub: 'nur mit Netz', lamp: 'online', required: false },
    ],
    budget: { free: 10e9 }, registerBytes: 1024, layersMeasured: true,
  }),
}))
vi.mock('./useAlarmReadiness', () => ({ useAlarmReadiness: () => ({ rows: [], available: false, store: {} }) }))
vi.mock('./AlarmReadiness', () => ({ AlarmReadinessRows: () => null }))

afterEach(cleanup)

it('the guide counts Wetter (online-only by design) out of «Register & Kataloge … bereit»', () => {
  render(<OfflineScreen setup onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  expect(screen.getByText(fillTemplate(appConfig.copy.karte.offlineScreen.readyCount, { n: 2, m: 2 }))).toBeTruthy()
})
