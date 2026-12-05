// @vitest-environment jsdom
// Only a healthy alarm and a complete native plan copy can claim offline readiness.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../../config/appConfig'
const mocks = vi.hoisted(() => ({ snapshot: vi.fn(), alarm: vi.fn(), loaded: vi.fn() }))
vi.mock('../../lib/native/planSync', () => {
  mocks.loaded()
  return { subscribe: () => () => {}, snapshot: mocks.snapshot, sync: vi.fn() }
})
vi.mock('../../lib/native/planSync/files', () => ({ folder: {} }))
vi.mock('../../lib/alarmPollHealth', () => ({ useAlarmPollHealth: mocks.alarm }))
import { publishArea } from '../../lib/stationRasterStatus'
import { AlarmReadyPill } from './AlarmReadiness'
const c = appConfig.copy.karte
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('does not load plan sync in the browser pill', () => {
  mocks.alarm.mockReturnValue({ state: 'ready', okAt: null })
  render(<AlarmReadyPill phone={false} />)
  expect(screen.getByRole('button', { name: c.device.alarm.pillReady })).toBeTruthy()
  expect(mocks.loaded).not.toHaveBeenCalled()
})

it.each([
  ['complete', 'ready', c.planCopy.ready], ['complete', 'down', c.device.alarm.pillDown],
  ['failed', 'ready', c.device.alarm.pillReady], ['running', 'ready', c.device.alarm.pillReady],
  ['folder', 'ready', c.device.alarm.pillReady],
])('shows the wording for %s and %s', async (phase, alarm, word) => {
  publishArea({ count: 1, total: 1, bytes: 32, last: 0 })
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
  mocks.alarm.mockReturnValue({ state: alarm, okAt: null })
  mocks.snapshot.mockReturnValue({ phase, last: 0, count: 0, total: 1, bytes: 0, reason: 'file' })
  render(<AlarmReadyPill phone={false} />)
  expect(await screen.findByRole('button', { name: word })).toBeTruthy()
})
