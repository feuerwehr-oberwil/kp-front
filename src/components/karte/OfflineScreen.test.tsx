// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../../config/appConfig'
import { fillTemplate, formatTime } from '../../lib/format'
import { openOfflineScreen, setupShownKey } from '../../lib/openOfflineScreen'
import { AppMenuRows } from '../panels/AppMenuRows'
import { OfflineHost } from './OfflineHost'
import OfflineScreen from './OfflineScreen'
import { publishArea } from '../../lib/stationRasterStatus'

const data = vi.hoisted(() => ({ phase: 'running', reason: 'file', count: 2, held: 2, allRegisters: false, pause: vi.fn(), sync: vi.fn(), pick: vi.fn(), show: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../../lib/native/planSync', async original => {
  const { plansUsable } = await original<typeof import('../../lib/native/planSync')>()
  const state = { get phase() { return data.phase }, get reason() { return data.reason }, get count() { return data.count }, get held() { return data.phase === 'complete' ? 5 : data.held }, folderName: 'Plans', total: 5, bytes: 2048, last: 3600000 }
  return { subscribe: () => () => {}, snapshot: () => state, pausePlans: data.pause, sync: data.sync, choosePlanFolder: data.pick, plansUsable }
})
vi.mock('../../lib/native/planSync/files', () => ({ folder: { pick: data.pick, show: data.show } }))
vi.mock('../../lib/api/stationReference', async original => ({
  ...await original<typeof import('../../lib/api/stationReference')>(),
  storedStationObjects: async () => ({ objects: [] }), storedBuildingCount: async () => 0,
}))
vi.mock('../../lib/karte/stationAddresses', async original => ({
  ...await original<typeof import('../../lib/karte/stationAddresses')>(), storedAddresses: async () => data.allRegisters ? { rows: [1], generatedAt: '2026-12-06' } : null,
}))
vi.mock('../../lib/karte/stationBuildings', async original => ({
  ...await original<typeof import('../../lib/karte/stationBuildings')>(), storedBuildings: async () => data.allRegisters ? { rows: { one: {} }, generatedAt: '2026-12-06' } : null,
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
  expect(screen.getAllByText(phase === 'running' ? c.offlineScreen.running + ' 40 %' : c.offlineScreen[phase]).length).toBeGreaterThan(0)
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
    const planTime = fillTemplate(c.offlineScreen.plansLast, { t: formatTime(new Date(3600000)) })
    expect(screen.getByText([c.offlineScreen.cadence, planTime].join(' · '))).toBeTruthy()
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
    data.phase = 'running'; data.count = 0
    view.rerender(guide())
    expect(screen.getByRole('progressbar', { name: c.planCopy.plans }).getAttribute('value')).toBe('0')
    expect(alarm.closest('li')?.getAttribute('aria-current')).toBe('step')
  } finally { data.count = 2; data.held = 2; data.allRegisters = false }
})

it('announces completed steps and hides their decorative checks', async () => {
  data.phase = 'complete'
  render(<OfflineScreen setup onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  const name = new RegExp(c.planCopy.pick + '.*' + c.offlineScreen.stepDone)
  const folderStep = await screen.findByRole('heading', { name })
  expect(folderStep.closest('li')?.querySelector('[aria-hidden="true"] svg')).toBeTruthy()
})
