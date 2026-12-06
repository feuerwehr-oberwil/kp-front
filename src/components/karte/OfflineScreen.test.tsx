// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../../config/appConfig'
import { fillTemplate, fmtFileSize } from '../../lib/format'
import { openOfflineScreen, setupShownKey } from '../../lib/openOfflineScreen'
import { AppMenuRows } from '../panels/AppMenuRows'
import { OfflineHost } from './OfflineHost'
import OfflineScreen from './OfflineScreen'
import { publishArea } from '../../lib/stationRasterStatus'

const data = vi.hoisted(() => ({ phase: 'running', reason: 'file', count: 2, held: 2, addressDate: '2026-12-06', work: { items: 2, total: 100, done: 40 } as { items: number; total: number; done: number } | undefined, allRegisters: false, pause: vi.fn(), sync: vi.fn().mockResolvedValue(undefined), pick: vi.fn(), show: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../../lib/native/planSync', async original => {
  const { plansUsable } = await original<typeof import('../../lib/native/planSync')>()
  const state = { get phase() { return data.phase }, get reason() { return data.reason }, get count() { return data.count }, get held() { return data.phase === 'complete' ? 5 : data.held }, get work() { return data.work }, checked: 1234567, changed: 2, loadedBytes: 1024, folderName: 'Plans', total: 5, bytes: 2048, last: 3600000 }
  return { subscribe: () => () => {}, snapshot: () => state, pausePlans: data.pause, sync: data.sync, choosePlanFolder: data.pick, plansUsable }
})
vi.mock('../../lib/native/planSync/files', () => ({ folder: { pick: data.pick, show: data.show } }))
vi.mock('../../lib/api/stationReference', async original => ({
  ...await original<typeof import('../../lib/api/stationReference')>(),
  loadStationObjects: async () => {}, storedStationObjects: async () => ({ objects: [] }), storedBuildingCount: async () => 0,
}))
vi.mock('../../lib/karte/stationAddresses', async original => ({
  ...await original<typeof import('../../lib/karte/stationAddresses')>(), loadAddresses: async () => { data.addressDate = '2026-12-07' }, storedAddresses: async () => data.allRegisters ? { rows: [1], generatedAt: data.addressDate } : null,
}))
vi.mock('../../lib/karte/stationBuildings', async original => ({
  ...await original<typeof import('../../lib/karte/stationBuildings')>(), loadBuildings: async () => {}, storedBuildings: async () => data.allRegisters ? { rows: { one: {} }, generatedAt: '2026-12-06' } : null,
}))
vi.mock('./useAlarmReadiness', () => ({ useAlarmReadiness: () => ({ rows: [], available: false, store: {} }) }))
vi.mock('./AlarmReadiness', () => ({ AlarmReadinessRows: () => null }))

const c = appConfig.copy.karte
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })
it.each(['running', 'complete', 'folder', 'failed'] as const)('shows the current plan phase %s and probed sources', async phase => {
  vi.stubGlobal('androidBridge', {})
  data.phase = phase
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  expect(await screen.findByText(c.offlineScreen.weather)).toBeTruthy()
  expect(screen.getAllByText(phase === 'running' ? fillTemplate(c.offlineScreen.loading, { n: 2 }) + ' · 40 %' : c.offlineScreen[phase]).length).toBeGreaterThan(0)
  if (phase === 'running') {
    expect(screen.queryByRole('button', { name: c.offlineScreen.repick })).toBeNull()
    const reason = c.offlineScreen.loadPlans + ' (' + fillTemplate(c.offlineScreen.counts, { n: data.count, m: 5 }) + ')'
    expect(screen.getByRole('heading', { name: fillTemplate(c.offlineScreen.notReady, { reason }) })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: c.offlineScreen.pause }))
    expect(data.pause).toHaveBeenCalledOnce()
  }
  if (phase === 'complete') {
    fireEvent.click(screen.getByRole('button', { name: c.planCopy.sync }))
    fireEvent.click(screen.getByRole('button', { name: c.planCopy.show }))
    expect(data.sync).toHaveBeenCalledOnce()
    expect(data.show).toHaveBeenCalledOnce()
    const explanation = screen.getByRole('button', { name: c.offlineScreen.how })
    expect(explanation.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(explanation)
    expect(screen.getByText(c.offlineScreen.cadence)).toBeTruthy()
  }
  if (phase === 'folder') {
    expect(screen.getByRole('heading', { name: fillTemplate(c.offlineScreen.notReady, { reason: c.planCopy.pick }) })).toBeTruthy()
    expect(screen.getByRole('button', { name: c.planCopy.pick })).toBeTruthy()
  }
  if (phase === 'failed') expect(screen.getAllByText(/Datei nicht bestätigt/).length).toBeGreaterThan(0)
})

it('shows setup once, opens from the native menu and consumes Android Back', async () => {
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
  const first = render(<OfflineHost />)
  expect(await screen.findByRole('heading', { name: c.offlineScreen.setup })).toBeTruthy()
  expect(localStorage.getItem(setupShownKey)).toBe('1')
  first.unmount()
  render(<><OfflineHost /><AppMenuRows activeId={null} incidents={[]} isEditor user={{ display_name: 'Tester', color: null, role: 'editor' }}
    onSwitch={vi.fn()} onHelp={vi.fn()} onOffline={openOfflineScreen} /></>)
  expect(screen.queryByRole('main')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: c.offlineScreen.title }))
  expect(await screen.findByRole('heading', { name: c.offlineScreen.title })).toBeTruthy()
  const back = new Event('kp-native-back', { cancelable: true })
  act(() => { window.dispatchEvent(back) })
  expect(back.defaultPrevented).toBe(true)
  expect(screen.queryByRole('main')).toBeNull()
})

it.each([false, true])('offers a replacement Android folder when idle (setup %s)', async setup => {
  vi.stubGlobal('androidBridge', {})
  data.phase = 'complete'
  data.pick.mockReset().mockResolvedValue(undefined)
  render(<OfflineScreen setup={setup} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  await screen.findByRole('button', { name: c.offlineScreen.repick })
  fireEvent.click(screen.getByRole('button', { name: c.offlineScreen.repick }))
  expect(data.pick).toHaveBeenCalledOnce()
})

it('a fully cached map stays «vollständig» when its last refresh failed offline', async () => {
  data.phase = 'running'
  publishArea({ phase: 'failed', count: 10, total: 10, bytes: 1024, last: 0 })
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  await screen.findByText(c.offlineScreen.weather)
  expect(screen.getAllByText(c.offlineScreen.complete).length).toBeGreaterThan(0)
  expect(screen.queryByText(c.offlineScreen.failed)).toBeNull()
})

it('offline with every plan in the folder, the card stays «vollständig» and says the list is out of reach', async () => {
  data.phase = 'failed'; data.reason = 'manifest'; data.count = 5; data.held = 5
  publishArea({ phase: 'running', count: 1, total: 10, bytes: 0, last: 0 })
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  await screen.findByText(c.offlineScreen.weather)
  expect(screen.getAllByText(c.offlineScreen.complete).length).toBeGreaterThan(0)
  expect(screen.queryByText(c.offlineScreen.failed)).toBeNull()
  expect(screen.getByText(new RegExp(c.planCopy.manifest))).toBeTruthy()
  data.reason = 'file'; data.count = 2; data.held = 2
})

it.each(['complete', 'failed'] as const)('shows offline readiness for a full folder (%s) and cached map', async phase => {
  data.phase = phase; data.reason = 'manifest'; data.count = 5; data.held = 5; data.allRegisters = true
  publishArea({ phase: 'failed', count: 4, total: 4, bytes: 2400, last: 0 })
  try {
    render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    expect(await screen.findByRole('heading', { name: c.offlineScreen.readyLine })).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
  } finally { data.count = 2; data.held = 2; data.allRegisters = false; data.reason = 'file' }
})

it('keeps the guide at the alarm step when a routine sync starts on a complete device', async () => {
  data.phase = 'complete'; data.allRegisters = true; data.held = 5
  publishArea({ count: 4, total: 4, bytes: 2400, last: 0 })
  const guide = () => <OfflineScreen setup onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />
  try {
    const view = render(guide())
    const alarm = await screen.findByRole('heading', { name: c.device.alarm.title })
    await waitFor(() => expect(alarm.closest('li')?.getAttribute('aria-current')).toBe('step'))
    data.phase = 'running'; data.count = 0; data.work = undefined
    view.rerender(guide())
    expect(screen.queryByRole('progressbar', { name: c.planCopy.plans })).toBeNull()
    expect(alarm.closest('li')?.getAttribute('aria-current')).toBe('step')
  } finally { data.count = 2; data.held = 2; data.allRegisters = false; data.work = { items: 2, total: 100, done: 40 } }
})

it('announces completed steps and hides their decorative checks', async () => {
  data.phase = 'complete'
  render(<OfflineScreen setup onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  const name = new RegExp(c.planCopy.pick + '.*' + c.offlineScreen.stepDone)
  const folderStep = await screen.findByRole('heading', { name })
  expect(folderStep.closest('li')?.querySelector('[aria-hidden="true"] svg')).toBeTruthy()
})

it('shows change-only progress for plans and tiles, and sums the last transfer sizes', async () => {
  data.phase = 'running'
  publishArea({ phase: 'running', count: 90, total: 100, bytes: 900, last: 0, checked: 1234567, loadedBytes: 1024,
    work: { items: 10, done: 3, total: 10 } })
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  const plans = screen.getByRole('progressbar', { name: c.planCopy.plans }) as HTMLProgressElement
  const map = screen.getByRole('progressbar', { name: c.offlineScreen.serviceArea }) as HTMLProgressElement
  expect([plans.position, map.position]).toEqual([0.4, 0.3])
  expect(screen.getByText(fillTemplate(c.offlineScreen.usage, { size: fmtFileSize(2048) }))).toBeTruthy()
  await screen.findByText(c.offlineScreen.weather)
})

it('shows a new register date once, then unchanged after the next refresh', async () => {
  data.allRegisters = true
  data.phase = 'complete'
  try {
    render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    await screen.findByText(c.offlineScreen.weather)
    const refresh = screen.getByRole('button', { name: c.offlineScreen.all })
    fireEvent.click(refresh)
    await screen.findByText(/neuer Stand 07.12./)
    fireEvent.click(refresh)
    await screen.findByText(/Stand 07.12. · unverändert/)
  } finally { data.allRegisters = false; data.addressDate = '2026-12-06' }
})

it('checks the manifest without a percentage, progress bar or pause action', async () => {
  data.phase = 'running'; data.work = undefined
  try {
    render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    await screen.findByText(c.offlineScreen.weather)
    expect(screen.getAllByText(c.offlineScreen.checking).length).toBeGreaterThan(0)
    expect(screen.queryByRole('progressbar', { name: c.planCopy.plans })).toBeNull()
    expect(screen.queryByRole('button', { name: c.offlineScreen.pause })).toBeNull()
  } finally { data.work = { items: 2, total: 100, done: 40 } }
})

it('in flight mode both rows show their last confirmed times and Alles stays idle', async () => {
  const link = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  data.phase = 'complete'
  data.allRegisters = true
  publishArea({ phase: 'partial', count: 10, total: 10, bytes: 1024, last: 0, lastSuccess: 7200000 })
  try {
    render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    await screen.findByRole('heading', { name: c.offlineScreen.readyLine })
    const all = screen.getByRole('button', { name: c.offlineScreen.all })
    await act(async () => { fireEvent.click(all) })
    expect(all.getAttribute('aria-busy')).toBe('false')
    expect(screen.getAllByText(c.offlineScreen.offline)).toHaveLength(2)
    expect(screen.getAllByText(/letzter Stand/)).toHaveLength(2)
    expect(screen.queryByRole('progressbar')).toBeNull()
  } finally { link.mockRestore(); data.allRegisters = false }
})
