// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { idbSet } from './idb'
import { useWeather } from './useWeather'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const READING = { wind_dir_deg: 10, observed_at: '2026-12-05T07:30:00Z' }

it('keeps the last reading beside the error when a refresh fails', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(READING)).mockRejectedValue(new TypeError('offline')))
  const { result } = renderHook(() => useWeather([7.5, 47.5]))
  await waitFor(() => expect(result.current).toEqual({ data: READING, error: null, stale: false }))
  await act(() => vi.advanceTimersByTimeAsync(11 * 60_000))
  await waitFor(() => expect(result.current.error).toBeTruthy())
  expect(result.current.data).toEqual(READING)
})

it('drops a reading of another place when the new place has none', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(READING)).mockRejectedValue(new TypeError('offline')))
  const { result, rerender } = renderHook(({ lat }) => useWeather([7.5, lat]), { initialProps: { lat: 47.5 } })
  await waitFor(() => expect(result.current.data).toEqual(READING))
  rerender({ lat: 48 })
  await waitFor(() => expect(result.current.error).toBeTruthy())
  expect(result.current.data).toBeNull()
})

const PATH = '/api/weather?lat=47.2&lng=7.2'
const held = (minutes: number) => ({ wind_dir_deg: 200, observed_at: new Date(Date.now() - minutes * 60_000).toISOString() })

it('shows the reading this device keeps, as an old one, until the server answers', async () => {
  const old = held(40)
  await idbSet('kp-front-weather', [{ path: PATH, data: old }])
  let answer = (_: Response) => {}
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { answer = r })))
  const { result } = renderHook(() => useWeather([7.2, 47.2]))
  await waitFor(() => expect(result.current).toEqual({ data: old, error: null, stale: true }))
  await act(async () => answer(Response.json(READING)))
  await waitFor(() => expect(result.current).toEqual({ data: READING, error: null, stale: false }))
})

it('takes no reading from the device that is hours old', async () => {
  await idbSet('kp-front-weather', [{ path: PATH, data: held(200) }])
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
  const { result } = renderHook(() => useWeather([7.2, 47.2]))
  await waitFor(() => expect(result.current.error).toBeTruthy())
  await act(() => new Promise((r) => setTimeout(r, 50)))
  expect(result.current.data).toBeNull()
})
