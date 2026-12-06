// @vitest-environment jsdom
// Only a healthy alarm and a complete native plan copy can claim offline readiness.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { patchReadinessStore } from '../../lib/alarmReadiness'
import { appConfig } from '../../config/appConfig'
const mocks = vi.hoisted(() => ({ snapshot: vi.fn(), alarm: vi.fn(), loaded: vi.fn() }))
vi.mock('../../lib/native/planSync', async original => {
  mocks.loaded()
  const { plansUsable } = await original<typeof import('../../lib/native/planSync')>()
  return { subscribe: () => () => {}, snapshot: mocks.snapshot, sync: vi.fn(), plansUsable }
})
vi.mock('../../lib/native/planSync/files', () => ({ folder: {} }))
vi.mock('../../lib/alarmPollHealth', async original => ({
  ...await original<typeof import('../../lib/alarmPollHealth')>(), useAlarmPollHealth: mocks.alarm,
}))
vi.mock('../../lib/push', async original => ({
  ...await original<typeof import('../../lib/push')>(), pushAvailable: async () => true,
}))
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ user: { id: 'test' } }) }))
import { publishArea } from '../../lib/stationRasterStatus'
import { AlarmReadyPill } from './AlarmReadiness'
const c = appConfig.copy.karte
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

it('does not load plan sync in the browser pill', () => {
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  render(<AlarmReadyPill phone={false} />)
  expect(screen.getByRole('button', { name: c.device.alarm.pillReady })).toBeTruthy()
  expect(mocks.loaded).not.toHaveBeenCalled()
})

function nativeWithAlarm() {
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
  vi.stubGlobal('Notification', { permission: 'granted' })
  patchReadinessStore({ subscribedAt: Date.now() })
}

it.each([
  ['complete', 'ready', c.planCopy.ready], ['complete', 'down', c.device.alarm.pillDown],
  ['failed', 'ready', c.device.alarm.offlineMissing], ['running', 'ready', c.device.alarm.offlineMissing],
  ['folder', 'ready', c.device.alarm.offlineMissing],
])('shows the wording for %s and %s', async (phase, alarm, word) => {
  publishArea({ count: 1, total: 1, bytes: 32, last: 0 })
  nativeWithAlarm()
  mocks.alarm.mockReturnValue({ state: alarm, okAt: null })
  mocks.snapshot.mockReturnValue({ phase, held: phase === 'complete' ? 1 : 0, last: 0, count: 0, total: 1, bytes: 0, reason: 'file' })
  render(<AlarmReadyPill phone={false} />)
  expect(await screen.findByRole('button', { name: word })).toBeTruthy()
})

it('opens the native sheet, hands off to Details and closes with Android Back', async () => {
  nativeWithAlarm()
  publishArea({ count: 1, total: 1, bytes: 32, last: 0 })
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  mocks.snapshot.mockReturnValue({ phase: 'running', held: 1, count: 0, total: 1, bytes: 32, last: 0 })
  const open = vi.fn()
  window.addEventListener('kp-open-offline', open, { once: true })
  render(<AlarmReadyPill phone />)
  const dot = await screen.findByRole('button', { name: c.planCopy.ready })
  fireEvent.click(dot)
  expect(await screen.findByRole('dialog')).toBeTruthy()
  expect(screen.getByText('100 %')).toBeTruthy()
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
  act(() => patchReadinessStore({ optedOut: true }))
  expect(dot.getAttribute('aria-label')).toBe([c.device.alarm.offlineMissing, c.device.alarm.alarmMissing].join(' · '))
  act(() => publishArea({ ...area, count: 1 }))
  expect(dot.getAttribute('aria-label')).toBe(c.device.alarm.alarmMissing)
  act(() => patchReadinessStore({ optedOut: false }))
  expect(dot.getAttribute('data-alarm-ready')).toBe('ready')
})
