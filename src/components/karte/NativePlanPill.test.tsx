// @vitest-environment jsdom
// Only a healthy alarm and a complete native plan copy can claim offline readiness.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { patchReadinessStore, readReadinessStore } from '../../lib/alarmReadiness'
import { appConfig } from '../../config/appConfig'
const mocks = vi.hoisted(() => ({ snapshot: vi.fn(), alarm: vi.fn(), loaded: vi.fn(), available: vi.fn(() => true), permission: vi.fn(() => 'granted'), role: 'editor', native: false, link: false }))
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
vi.mock('../../lib/nativePlatform', () => ({ isNativeApp: () => mocks.native }))
vi.mock('../../lib/native/push', () => ({ alarmPermission: async () => mocks.permission() }))
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { id: 'test', role: mocks.role, link_scoped: mocks.link } }) }))
import { publishArea } from '../../lib/stationRasterStatus'
import { AlarmReadinessRows, AlarmReadyPill } from './AlarmReadiness'
const c = appConfig.copy.karte
afterEach(() => { cleanup(); mocks.native = false; mocks.link = false; localStorage.clear(); vi.unstubAllGlobals() })

it('does not load plan sync in the browser pill', () => {
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  render(<AlarmReadyPill phone={false} />)
  expect(screen.getByRole('button', { name: c.device.alarm.pillReady })).toBeTruthy()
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

it.each([
  ['complete', 'ready', c.offlineScreen.deviceReady], ['complete', 'down', c.device.alarm.pillDown],
  ['failed', 'ready', c.offlineScreen.syncFailed], ['running', 'ready', 'Offline-Daten laden – 0 von 1'],
  ['folder', 'ready', c.device.alarm.offlineMissing],
])('shows the wording for %s and %s', async (phase, alarm, word) => {
  publishArea({ count: 1, total: 1, bytes: 32, last: 0 })
  nativeWithAlarm()
  mocks.alarm.mockReturnValue({ state: alarm, okAt: null })
  mocks.snapshot.mockReturnValue({ phase, held: phase === 'complete' ? 1 : 0, last: 0, count: 0, total: 1, bytes: 0, reason: 'file' })
  render(<AlarmReadyPill phone={false} />)
  expect(await screen.findByRole('button', { name: word })).toBeTruthy()
})

it.each([false, true])('shows coverage until the last byte arrives (verifying %s)', async verifying => {
  nativeWithAlarm()
  publishArea({ count: 1, total: 1, bytes: 32, last: 0 })
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  mocks.snapshot.mockReturnValue({ phase: 'running', held: 199, total: 200, work: { total: 1000, done: verifying ? 1000 : 999 } })
  render(<AlarmReadyPill phone />)
  fireEvent.click(await screen.findByRole('button', { name: 'Offline-Daten laden – 199 von 200' }))
  expect(screen.getByText(verifying ? c.offlineScreen.checking : 'lädt 99 %')).toBeTruthy()
  expect(screen.queryByRole('progressbar')?.getAttribute('value')).toBe(verifying ? undefined : '99')
})

it('never calls the alarm ready while the connection is down', async () => {
  publishArea({ count: 1, total: 1, bytes: 32, last: 0 })
  nativeWithAlarm()
  mocks.alarm.mockReturnValue({ state: 'down', okAt: null })
  mocks.snapshot.mockReturnValue({ phase: 'complete', held: 1, last: 0, count: 0, total: 1, bytes: 0, reason: 'file' })
  render(<AlarmReadyPill phone />)
  // the loading fallback carries the same label – wait for the native trigger
  const native = () => document.querySelector('[data-native-device]')
  await waitFor(() => expect(native()).toBeTruthy())
  fireEvent.click(native()!)
  expect(await screen.findByRole('dialog')).toBeTruthy()
  expect(screen.getByText(c.offlineScreen.alarmUnreachable)).toBeTruthy()
})

it('opens the native sheet, hands off to Details and closes with Android Back', async () => {
  nativeWithAlarm()
  publishArea({ count: 1, total: 1, bytes: 32, last: 0 })
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  mocks.snapshot.mockReturnValue({ phase: 'running', held: 1, count: 0, total: 1, bytes: 32, last: 0 })
  const open = vi.fn()
  window.addEventListener('kp-open-offline', open, { once: true })
  render(<AlarmReadyPill phone />)
  const dot = await screen.findByRole('button', { name: c.offlineScreen.deviceReady })
  expect(readReadinessStore().lastCheck).toBeNull()
  fireEvent.click(dot)
  await waitFor(() => expect(readReadinessStore().lastCheck).toBeGreaterThan(0))
  expect(await screen.findByRole('dialog')).toBeTruthy()
  expect(screen.queryByText('100 %')).toBeNull()
  expect(screen.getByRole('button', { name: c.device.alarm.testShort })).toBeTruthy()
  fireEvent(window, new Event('kp-native-back', { cancelable: true }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  fireEvent.click(dot)
  fireEvent.click(await screen.findByRole('button', { name: c.offlineScreen.details }))
  expect(open).toHaveBeenCalledOnce()
})

it('updates the connected native dot and its label for missing tiles and an alarm opt-out', async () => {
  nativeWithAlarm()
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  mocks.snapshot.mockReturnValue({ phase: 'complete', held: 1, count: 1, total: 1, bytes: 32 })
  const area = { count: 0, total: 1, bytes: 0, last: 0 }
  publishArea(area)
  render(<AlarmReadyPill phone />)
  const dot = await screen.findByRole('button', { name: c.device.alarm.offlineMissing })
  expect(dot.getAttribute('data-alarm-ready')).toBe('warn')
  act(() => { patchReadinessStore({ optedOut: true }) })
  expect(dot.getAttribute('aria-label')).toBe(c.device.alarm.alarmMissing)
  act(() => publishArea({ ...area, count: 1 }))
  expect(dot.getAttribute('aria-label')).toBe(c.device.alarm.alarmMissing)
  act(() => { patchReadinessStore({ optedOut: false }) })
  expect(dot.getAttribute('data-alarm-ready')).toBe('ready')
})

it.each(['channelOff', 'appOff', 'default', 'other account', 'viewer', 'keyless'])('keeps the native dot amber for %s', async reason => {
  nativeWithAlarm()
  if (reason === 'keyless') mocks.available.mockReturnValue(false)
  else if (reason === 'viewer') mocks.role = 'viewer'
  else if (reason === 'other account') patchReadinessStore({ nativeUserId: 'previous' })
  else mocks.permission.mockReturnValue(reason)
  publishArea({ count: 1, total: 1, bytes: 32, last: 0 })
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  mocks.snapshot.mockReturnValue({ phase: 'complete', held: 1, total: 1 })
  render(<AlarmReadyPill phone />)
  const dot = await screen.findByRole('button', { name: c.device.alarm.alarmMissing })
  fireEvent.click(dot)
  if (reason === 'keyless') {
    expect(await screen.findByText(c.offlineScreen.keyless)).toBeTruthy()
    expect(document.querySelector('[data-alarm-row="permission"]')).toBeNull()
  } else {
    await screen.findByRole('dialog')
  }
  expect(dot.getAttribute('data-alarm-ready')).toBe('warn')
})

it('hides the keyless readiness row in a link session', async () => {
  nativeWithAlarm()
  mocks.link = true
  mocks.available.mockReturnValue(false)
  await act(async () => { render(<AlarmReadinessRows />) })
  expect(screen.queryByText(c.device.alarm.nativeUnavailable)).toBeNull()
})

it('turns the dot amber when permission is revoked and native resume fires without a visibility change', async () => {
  nativeWithAlarm()
  publishArea({ count: 1, total: 1, bytes: 32, last: 0 })
  mocks.snapshot.mockReturnValue({ phase: 'complete', held: 1, total: 1 })
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  render(<AlarmReadyPill phone />)
  const dot = await screen.findByRole('button', { name: c.offlineScreen.deviceReady })
  mocks.permission.mockReturnValue('appOff')
  act(() => { resumeEvents.dispatchEvent(new Event('resume')) })
  await waitFor(() => expect(dot.getAttribute('data-alarm-ready')).toBe('warn'))
})
