// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useWeather } from './useWeather'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const READING = { wind_dir_deg: 10, observed_at: '2026-12-05T07:30:00Z' }

it('keeps the last reading beside the error when a refresh fails', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(READING)).mockRejectedValue(new TypeError('offline')))
  const { result } = renderHook(() => useWeather([7.5, 47.5]))
  await waitFor(() => expect(result.current).toEqual({ data: READING, error: null }))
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
