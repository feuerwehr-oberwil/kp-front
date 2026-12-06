// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../../config/appConfig'
import { fillTemplate, formatTime } from '../../lib/format'
import { openOfflineScreen, setupShownKey } from '../../lib/openOfflineScreen'
import { AppMenuRows } from '../panels/AppMenuRows'
import { OfflineHost } from './OfflineHost'
import OfflineScreen from './OfflineScreen'
import { publishArea } from '../../lib/stationRasterStatus'

const data = vi.hoisted(() => ({ phase: 'running', reason: 'file', count: 2, pause: vi.fn(), sync: vi.fn(), pick: vi.fn() }))
vi.mock('../../lib/native/planSync', async original => {
  const { plansUsable } = await original<typeof import('../../lib/native/planSync')>()
  const state = { get phase() { return data.phase }, get reason() { return data.reason }, get count() { return data.count }, folderName: 'Plans', total: 5, bytes: 2048, last: 3600000 }
  return { subscribe: () => () => {}, snapshot: () => state, pausePlans: data.pause, sync: data.sync, choosePlanFolder: data.pick, plansUsable }
})
vi.mock('../../lib/native/planSync/files', () => ({ folder: { pick: data.pick } }))
vi.mock('../../lib/api/stationReference', async original => ({
  ...await original<typeof import('../../lib/api/stationReference')>(),
  storedStationObjects: async () => ({ objects: [] }), storedBuildingCount: async () => 0,
}))
vi.mock('../../lib/karte/stationAddresses', async original => ({
  ...await original<typeof import('../../lib/karte/stationAddresses')>(), storedAddresses: async () => null,
}))
vi.mock('../../lib/karte/stationBuildings', async original => ({
  ...await original<typeof import('../../lib/karte/stationBuildings')>(), storedBuildings: async () => null,
}))
vi.mock('./AlarmReadiness', () => ({ AlarmReadinessRows: () => null }))

const c = appConfig.copy.karte
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })
it.each(['running', 'complete', 'folder', 'failed'] as const)('shows the current plan phase %s and probed sources', async phase => {
  vi.stubGlobal('androidBridge', {})
  data.phase = phase
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  expect(await screen.findByText(c.offlineScreen.weather)).toBeTruthy()
  expect(screen.getByText(c.offlineScreen[phase])).toBeTruthy()
  if (phase === 'running') {
    expect(screen.queryByRole('button', { name: c.offlineScreen.repick })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: c.offlineScreen.pause }))
    expect(data.pause).toHaveBeenCalledOnce()
  }
  if (phase === 'complete') {
    const planTime = fillTemplate(c.offlineScreen.plansLast, { t: formatTime(new Date(3600000)) })
    expect(screen.getByText([c.offlineScreen.cadence, planTime].join(' · '))).toBeTruthy()
  }
  if (phase === 'folder') expect(screen.getByRole('button', { name: c.planCopy.pick })).toBeTruthy()
  if (phase === 'failed') expect(screen.getByText(/Datei nicht bestätigt/)).toBeTruthy()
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
  await screen.findByText(c.offlineScreen.weather)
  fireEvent.click(screen.getByRole('button', { name: c.offlineScreen.repick }))
  expect(data.pick).toHaveBeenCalledOnce()
})

it('a fully cached map stays «vollständig» when its last refresh failed offline', async () => {
  data.phase = 'running'
  publishArea({ phase: 'failed', count: 10, total: 10, bytes: 1024, last: 0 })
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  await screen.findByText(c.offlineScreen.weather)
  expect(screen.getByText(c.offlineScreen.complete)).toBeTruthy()
  expect(screen.queryByText(c.offlineScreen.failed)).toBeNull()
})

it('offline with every plan in the folder, the card stays «vollständig» and says the list is out of reach', async () => {
  data.phase = 'failed'; data.reason = 'manifest'; data.count = 5
  publishArea({ phase: 'running', count: 1, total: 10, bytes: 0, last: 0 })
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  await screen.findByText(c.offlineScreen.weather)
  expect(screen.getByText(c.offlineScreen.complete)).toBeTruthy()
  expect(screen.queryByText(c.offlineScreen.failed)).toBeNull()
  expect(screen.getByText(new RegExp(c.planCopy.manifest))).toBeTruthy()
  data.reason = 'file'; data.count = 2
})
