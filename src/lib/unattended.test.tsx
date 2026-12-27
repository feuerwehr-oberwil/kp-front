// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyUpdateNow, onUpdateAvailable } from './swUpdate'
import { useLifeSign, useUnattendedUpdates } from './unattended'

vi.mock('./swUpdate', () => ({ applyUpdateNow: vi.fn(async () => {}), onUpdateAvailable: vi.fn() }))

const store = new Map<string, string>()
beforeEach(() => {
  vi.useFakeTimers()
  store.clear()
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } })
  vi.mocked(applyUpdateNow).mockClear()
  // a build is waiting from the start
  vi.mocked(onUpdateAvailable).mockImplementation((cb) => { cb(true); return () => {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('waits with an update until the alarm is over, then tries once per half hour', () => {
  const { rerender } = renderHook(({ quiet }) => useUnattendedUpdates(quiet), { initialProps: { quiet: false } })
  vi.advanceTimersByTime(3_600_000)
  expect(applyUpdateNow).not.toHaveBeenCalled()
  rerender({ quiet: true })
  expect(applyUpdateNow).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(20 * 60_000)
  expect(applyUpdateNow).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(11 * 60_000)
  expect(applyUpdateNow).toHaveBeenCalledTimes(2)
})

it('writes the title the watchdog on the PC reads', () => {
  const { rerender } = renderHook(({ quiet }) => useLifeSign(quiet, '03:14'), { initialProps: { quiet: true } })
  expect(document.title).toBe('KP Monitor | frei | 03:14')
  rerender({ quiet: false })
  expect(document.title).toBe('KP Monitor | alarm | 03:14')
})
