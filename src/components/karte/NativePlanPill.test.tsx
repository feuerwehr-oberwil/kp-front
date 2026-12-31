// @vitest-environment jsdom
// Only a healthy alarm and a complete native plan copy can claim offline readiness.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { patchReadinessStore } from '../../lib/alarmReadiness'
import { appConfig } from '../../config/appConfig'
const mocks = vi.hoisted(() => ({ snapshot: vi.fn(), alarm: vi.fn(), loaded: vi.fn(), available: vi.fn(() => true), permission: vi.fn(() => 'granted'), role: 'editor', native: false, ios: false, link: false }))
const resumeEvents = vi.hoisted(() => new EventTarget())
vi.mock('@capacitor/app', () => ({ App: {
  addListener: async (event: string, listener: () => void) => {
    resumeEvents.addEventListener(event, listener)
    return { remove: async () => resumeEvents.removeEventListener(event, listener) }
  },
} }))
vi.mock('../../lib/native/planSync', async original => {
  mocks.loaded()
  const { plansUsable } = await original<typeof import('../../lib/native/planSync')>()
  return { subscribe: () => () => {}, snapshot: mocks.snapshot, sync: vi.fn(), plansUsable }
})
vi.mock('../../lib/native/offlineReadiness', () => ({
  refreshDevice: vi.fn(), useOfflineFacts: () => ({ rows: [{ key: 'catalogue', lamp: 'device', required: true }] }),
}))
vi.mock('../../lib/native/planSync/files', () => ({ folder: {} }))
vi.mock('../../lib/alarmPollHealth', async original => ({
  ...await original<typeof import('../../lib/alarmPollHealth')>(), useAlarmPollHealth: mocks.alarm,
}))
vi.mock('../../lib/push', async original => ({
  ...await original<typeof import('../../lib/push')>(), pushAvailable: async () => mocks.available(),
}))
vi.mock('../../lib/nativePlatform', () => ({ isNativeApp: () => mocks.native, isIosApp: () => mocks.ios }))
vi.mock('../../lib/native/push', () => ({ alarmPermission: async () => mocks.permission() }))
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { id: 'test', role: mocks.role, link_scoped: mocks.link } }) }))
import { publishArea } from '../../lib/stationRasterStatus'
import { AlarmReadinessRows, AlarmReadyPill } from './AlarmReadiness'
const c = appConfig.copy.karte
afterEach(() => { cleanup(); mocks.native = false; mocks.ios = false; mocks.link = false; localStorage.clear(); vi.unstubAllGlobals() })

const d = c.devicePage
const sign = () => document.querySelector('[data-device-sign]')
const show = () => render(<AlarmReadyPill onOpen={openPage} />)
const openPage = vi.fn()

it('does not load plan sync in the browser', () => {
  mocks.alarm.mockReturnValue({ state: 'down', okAt: null })
  show()
  expect(sign()?.textContent).toBe(d.down)
  expect(mocks.loaded).not.toHaveBeenCalled()
})

function nativeWithAlarm() {
  mocks.native = true
  vi.stubGlobal('Notification', { permission: 'denied' })
  mocks.available.mockReturnValue(true)
  mocks.permission.mockReturnValue('granted')
  mocks.role = 'editor'
  patchReadinessStore({ subscribedAt: Date.now(), nativeUserId: 'test' })
}

const full = { phase: 'complete', held: 1, last: 0, count: 0, total: 1, bytes: 0, reason: 'file' }
const map = { count: 1, total: 1, bytes: 32, last: 0 }
/** the native sign is there, whatever it says: only it knows the plans */
const settled = () => waitFor(() => { expect(mocks.snapshot).toHaveBeenCalled(); expect(sign()?.getAttribute('data-device-sign')).not.toBe('pending') })

it.each([
  ['complete', 'down', d.down], ['failed', 'ready', d.signSync], ['folder', 'ready', d.signData], ['paused', 'ready', d.signData],
])('says for %s and %s: %s', async (phase, alarm, word) => {
  publishArea(map)
  nativeWithAlarm()
  mocks.alarm.mockReturnValue({ state: alarm, okAt: null })
  mocks.snapshot.mockReturnValue({ ...full, phase, held: phase === 'complete' ? 1 : 0 })
  show()
  await waitFor(() => expect(sign()?.textContent).toBe(word))
  fireEvent.click(sign()!)
  expect(openPage).toHaveBeenCalled()
})

it('shows nothing when the alarm, the plans, the map and the registers are ready – also during a routine check', async () => {
  publishArea(map)
  nativeWithAlarm()
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  mocks.snapshot.mockReset().mockReturnValue({ ...full, phase: 'running' })
  show()
  await settled()
  expect(sign()).toBeNull()
})

it.each([[999, '99 %'], [1000, c.offlineScreen.running]])('counts the plans until the last byte arrives (%i of 1000)', async (done, word) => {
  nativeWithAlarm()
  publishArea(map)
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  mocks.snapshot.mockReturnValue({ ...full, phase: 'running', held: 199, total: 200, work: { total: 1000, done } })
  show()
  await waitFor(() => expect(sign()?.textContent).toBe(word))
  expect(sign()?.getAttribute('data-device-sign')).toBe('load')
})

it('follows missing tiles and an alarm opt-out', async () => {
  nativeWithAlarm()
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  mocks.snapshot.mockReturnValue(full)
  publishArea({ ...map, count: 0 })
  show()
  await waitFor(() => expect(sign()?.textContent).toBe(d.signData))
  act(() => { patchReadinessStore({ optedOut: true }) })
  expect(sign()?.textContent).toBe(d.signAlarm)
  act(() => publishArea(map))
  expect(sign()?.textContent).toBe(d.signAlarm)
  act(() => { patchReadinessStore({ optedOut: false }) })
  expect(sign()).toBeNull()
})

it.each(['channelOff', 'appOff', 'default', 'other account', 'viewer', 'keyless'])('says «Alarm fehlt» for %s', async reason => {
  nativeWithAlarm()
  if (reason === 'keyless') mocks.available.mockReturnValue(false)
  else if (reason === 'viewer') mocks.role = 'viewer'
  else if (reason === 'other account') patchReadinessStore({ nativeUserId: 'previous' })
  else mocks.permission.mockReturnValue(reason)
  publishArea(map)
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  mocks.snapshot.mockReturnValue(full)
  show()
  await waitFor(() => expect(sign()?.textContent).toBe(d.signAlarm))
})

it('hides the keyless readiness row in a link session', async () => {
  nativeWithAlarm()
  mocks.link = true
  mocks.available.mockReturnValue(false)
  await act(async () => { render(<AlarmReadinessRows />) })
  expect(screen.queryByText(c.device.alarm.nativeUnavailable)).toBeNull()
})

it('tells an iPhone that alarms come through the web app', async () => {
  nativeWithAlarm()
  mocks.ios = true
  mocks.available.mockReturnValue(false)
  await act(async () => { render(<AlarmReadinessRows />) })
  expect(screen.getByText(c.device.alarm.iosUnavailable)).toBeTruthy()
  expect(screen.getByText(c.device.alarm.iosUnavailableSub)).toBeTruthy()
})

it('comes when the permission is taken away and the app returns without a visibility change', async () => {
  nativeWithAlarm()
  publishArea(map)
  mocks.snapshot.mockReset().mockReturnValue(full)
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  show()
  await settled()
  expect(sign()).toBeNull()
  mocks.permission.mockReturnValue('appOff')
  act(() => { resumeEvents.dispatchEvent(new Event('resume')) })
  await waitFor(() => expect(sign()?.textContent).toBe(d.signAlarm))
})
