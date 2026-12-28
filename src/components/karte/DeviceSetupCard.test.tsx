// @vitest-environment jsdom
// The first start's card: it names what is open, and it ends by itself or with «Später».
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appConfig } from '../../config/appConfig'
import { readReadinessStore } from '../../lib/alarmReadiness'
import { setupShownKey } from '../../lib/openOfflineScreen'
import { publishArea } from '../../lib/stationRasterStatus'

const device = vi.hoisted(() => ({
  plan: { phase: 'running', reason: 'file', held: 1, total: 4, count: 1, bytes: 0, last: 0 }, ready: false, available: true as boolean | null, run: vi.fn(), pick: vi.fn(),
}))
vi.mock('../../lib/native/planSync', async original => {
  const { plansUsable } = await original<typeof import('../../lib/native/planSync')>()
  return { subscribe: () => () => {}, snapshot: () => device.plan, choosePlanFolder: device.pick, plansUsable }
})
vi.mock('../../lib/native/offlineReadiness', () => ({ useOfflineFacts: () => ({ rows: [{ key: 'address', lamp: 'device', required: true }] }) }))
vi.mock('./useAlarmReadiness', () => ({
  useRecordAlarmCheck: vi.fn(),
  useAlarmReadiness: () => ({ rows: [device.ready ? { key: 'permission', state: 'ok', fix: null } : { key: 'permission', state: 'red', fix: 'allow', sub: 'ask', at: null }],
    store: { optedOut: false }, available: device.available, linkSession: false, role: 'editor', refresh: vi.fn() }),
}))
vi.mock('./useAlarmFixes', async original => ({ ...await original<typeof import('./useAlarmFixes')>(), useAlarmFixes: () => ({ run: device.run }) }))
import DeviceSetupCard from './DeviceSetupCard'

const k = appConfig.copy.karte
const c = k.offlineScreen
const complete = { phase: 'complete', reason: 'file', held: 4, total: 4, count: 4, bytes: 1, last: 1 }
const card = () => screen.queryByRole('region', { name: c.setup })
beforeEach(() => {
  device.plan = { phase: 'running', reason: 'file', held: 1, total: 4, count: 1, bytes: 0, last: 0 }
  device.ready = false; device.available = true
  publishArea({ phase: 'running', count: 1, total: 4, bytes: 0, last: 0 })
})
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks() })

it('shows how much is loaded and the one tap for the alarm', () => {
  render(<DeviceSetupCard phone />)
  expect((screen.getByRole('progressbar', { name: c.loadData }) as HTMLProgressElement).value).toBe(25)
  fireEvent.click(screen.getByRole('button', { name: k.device.alarm.allow }))
  expect(device.run).toHaveBeenCalledWith('allow')
  expect(screen.queryByRole('button', { name: new RegExp(k.planCopy.pick) })).toBeNull()
})

it.each([
  ['running', c.serviceArea], ['partial', c.mapWaits], ['complete', c.mapWaits], ['unavailable', c.noMap],
] as const)('names the map once the plans are there (%s)', (phase, words) => {
  device.plan = complete
  publishArea({ phase, count: 0, total: 0, bytes: 0, last: 0 })
  render(<DeviceSetupCard phone />)
  expect(screen.getByText(words)).toBeTruthy()
  expect(screen.queryByRole('progressbar')).toBeNull()
})

it.each([
  ['the alarm is ready', true, true], ['the build has no push', false, false],
])('ends for good once the data is there and %s', (_, ready, available) => {
  device.plan = complete; device.ready = ready; device.available = available
  const view = render(<DeviceSetupCard phone />)
  expect(card()).toBeTruthy()
  act(() => publishArea({ phase: 'complete', count: 4, total: 4, bytes: 1, last: 1 }))
  view.rerender(<DeviceSetupCard phone />)
  expect(card()).toBeNull()
  expect(localStorage.getItem(setupShownKey)).toBe('1')
})

it('keeps the plans\' number while the map has failed, and says when the plans lose the network', () => {
  publishArea({ phase: 'failed', count: 0, total: 0, bytes: 0, last: 0 })
  const view = render(<DeviceSetupCard phone />)
  expect(screen.getByText('25 %')).toBeTruthy()
  device.plan = { ...device.plan, phase: 'offline' }
  view.rerender(<DeviceSetupCard phone key="again" />)
  expect(screen.getByText(c.offline)).toBeTruthy()
})

it('asks Android for its folder', () => {
  device.plan = { ...device.plan, phase: 'folder', held: 0, total: 0 }
  device.pick.mockResolvedValue(undefined)
  render(<DeviceSetupCard phone />)
  fireEvent.click(screen.getByRole('button', { name: new RegExp(k.planCopy.pick) }))
  expect(device.pick).toHaveBeenCalledOnce()
})

it('«Später» ends it and holds the alarm card back too', () => {
  render(<DeviceSetupCard phone />)
  fireEvent.click(screen.getByRole('button', { name: k.device.alarm.later }))
  expect(localStorage.getItem(setupShownKey)).toBe('1')
  expect(readReadinessStore().laterUntil).toBeGreaterThan(Date.now())
})
