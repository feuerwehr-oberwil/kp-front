// @vitest-environment jsdom
// The set-up guide's register summary counts only what an Einsatz needs offline.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import { refreshDevice } from '../../lib/native/offlineReadiness'
import OfflineScreen from './OfflineScreen'

const device = vi.hoisted(() => ({ free: 10e9, revision: 0, failed: false }))

vi.mock('../../lib/native/planSync', async original => {
  const { plansUsable } = await original<typeof import('../../lib/native/planSync')>()
  const state = { phase: 'complete', reason: 'file', count: 5, held: 5, total: 5, bytes: 2048, last: 0, folderName: 'Plans' }
  return { subscribe: () => () => {}, snapshot: () => state, pausePlans: vi.fn(), sync: vi.fn(), choosePlanFolder: vi.fn(), plansUsable }
})
vi.mock('../../lib/native/planSync/files', () => ({ folder: { pick: vi.fn(), show: vi.fn() } }))
vi.mock('../../lib/native/offlineReadiness', () => ({
  refreshDevice: vi.fn(),
  useOfflineFacts: () => ({
    revision: device.revision,
    rows: [
      { key: 'catalogue', title: 'Objekte', sub: '16', lamp: 'device', required: true },
      { key: 'address', title: 'Adressen', sub: '29 374', lamp: 'part', required: true, issue: device.failed ? 'failed' : undefined },
      { key: 'weather', title: 'Wetter', sub: 'nur mit Netz', lamp: 'online', required: false },
    ],
    budget: { free: device.free }, registerBytes: 1024, layersMeasured: true,
  }),
}))
vi.mock('./useAlarmReadiness', () => ({ useAlarmReadiness: () => ({ rows: [], deviceReady: true, available: false, store: {} }) }))
vi.mock('./AlarmReadiness', () => ({ AlarmReadinessRows: () => null }))

afterEach(() => { cleanup(); device.failed = false; device.revision = 0 })

it('the guide counts Wetter (online-only by design) out of «Register & Kataloge … bereit»', () => {
  render(<OfflineScreen setup onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  expect(screen.getByText(fillTemplate(appConfig.copy.karte.offlineScreen.readyCount, { n: 1, m: 2 }))).toBeTruthy()
})

it('opens the register list to identify the missing source and refreshes the full device', async () => {
  const k = appConfig.copy.karte
  render(<OfflineScreen setup onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  const summary = screen.getByRole('button', { name: new RegExp(k.offlineScreen.registers) })
  fireEvent.click(summary)
  expect(summary.getAttribute('aria-expanded')).toBe('true')
  const address = screen.getByText('Adressen').closest('.list-row') as HTMLElement
  expect(within(address).getByText(k.offlineScreen.partial)).toBeTruthy()
  fireEvent.click(summary)
  expect(screen.queryByText('Adressen')).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: k.planCopy.sync })) })
  expect(refreshDevice).toHaveBeenCalledOnce()
})

it.each([NaN, -1])('omits an invalid free-space reading (%s)', free => {
  device.free = free
  try {
    render(<OfflineScreen setup onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    expect(screen.queryByText(/frei für Karte und Register/)).toBeNull()
  } finally { device.free = 10e9 }
})

it('uses only the current register failure, including after a retry finishes', async () => {
  const c = appConfig.copy.karte.offlineScreen
  let finish = () => {}
  vi.mocked(refreshDevice).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  device.failed = true
  const page = () => <OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />
  const view = render(page())
  const failure = () => screen.queryByRole('heading', { name: c.syncFailed })
  expect(failure()?.getAttribute('data-status')).toBe('warn')
  fireEvent.click(screen.getByRole('button', { name: c.retry }))
  expect(failure()).toBeNull()
  await act(async () => finish())
  expect(failure()).toBeNull()
  device.revision = 1
  view.rerender(page())
  expect(failure()?.getAttribute('data-status')).toBe('warn')
})
