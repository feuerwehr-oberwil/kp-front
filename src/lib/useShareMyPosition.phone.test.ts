// @vitest-environment jsdom
// «Standort teilen» in the phone app: the phone reports, the hook says when to start and to stop.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadPrefs, savePrefs } from './prefs'
import { useShareMyPosition } from './useShareMyPosition'

type Said = { state: 'on' | 'taken' | 'imprecise'; at?: number }
const phone = vi.hoisted(() => ({
  start: vi.fn(async (_: { path: string }) => undefined), stop: vi.fn(async () => undefined), current: vi.fn(async (): Promise<{ path?: string }> => ({})),
  say: undefined as undefined | ((o: Said) => void),
  addListener: async (_: 'position', say: (o: Said) => void) => { phone.say = say; return { remove: async () => undefined } },
}))
vi.mock('./native/features', () => ({ has: () => true, SharePosition: phone }))

const PATH = '/api/incidents/inc-1/positions'
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('navigator', { ...window.navigator, geolocation: { watchPosition: vi.fn() } }); vi.stubGlobal('fetch', vi.fn(async () => new Response())) })
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks()
  const prefs = loadPrefs(); delete prefs.sharePosition; savePrefs(prefs)
})
const mount = () => renderHook(() => useShareMyPosition('inc-1', true))

it('starts the phone on the tap, shows what it says, and ends it before the position is deleted', async () => {
  const { result, unmount } = mount()
  expect(phone.start).not.toHaveBeenCalled()
  await act(async () => result.current.start({ id: 'p1', displayName: 'Muster Anna' }))
  expect(phone.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: PATH, person: expect.objectContaining({ person_id: 'p1' }) }))
  expect(navigator.geolocation.watchPosition).not.toHaveBeenCalled()
  act(() => phone.say?.({ state: 'on', at: Date.now() }))
  expect(result.current.state).toBe('on')
  act(() => { vi.advanceTimersByTime(100_000) }) // the station took nothing for that long
  expect(result.current.state).toBe('paused')
  await act(async () => { result.current.stop() })
  expect(phone.stop.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(fetch).mock.invocationCallOrder[0])
  expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`${PATH}/p1`), expect.objectContaining({ method: 'DELETE' }))
  unmount()
})

it('takes a running report up again after iOS restarted the page, and ends one for another Einsatz', async () => {
  const first = mount()
  await act(async () => first.result.current.start({ id: 'p1', displayName: 'Muster Anna' }))
  first.unmount()
  phone.current.mockResolvedValueOnce({ path: PATH })
  const again = mount()
  await act(async () => {}) // the answer of `current`
  act(() => { vi.advanceTimersByTime(2_000) })
  expect(again.result.current.state).toBe('starting')
  expect(phone.stop).not.toHaveBeenCalled()
  phone.current.mockResolvedValueOnce({ path: '/api/incidents/other/positions' })
  await act(async () => { mount() })
  expect(phone.stop).toHaveBeenCalledOnce()
})
