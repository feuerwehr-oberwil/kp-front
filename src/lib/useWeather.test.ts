// @vitest-environment jsdom
// The home weather receipt follows its map cell when the home map remounts offline.
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useWeather } from './useWeather'
import { idbGet } from './idb'

afterEach(() => vi.unstubAllGlobals())

it('restores the dated observation at its location after an offline return', async () => {
  const reading = { wind_dir_deg: 10, observed_at: '2026-12-05T07:30:00Z' }
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(reading)).mockRejectedValue(new TypeError('offline'))
  vi.stubGlobal('fetch', fetch)
  const live = renderHook(() => useWeather([7.5, 47.5], true, true))
  await waitFor(() => expect(live.result.current.data).toEqual(reading))
  await waitFor(async () => expect(await idbGet('kp-front-home-weather')).toMatchObject({ data: reading }))
  live.unmount()
  const home = renderHook(({ lat }) => useWeather([7.5, lat], true, true), { initialProps: { lat: 47.5 } })
  await waitFor(() => expect(home.result.current.data).toEqual(reading))
  expect(home.result.current.error).toBeTruthy()
  home.rerender({ lat: 48 })
  expect(home.result.current.data).toBeNull()
  await waitFor(() => expect(home.result.current.error).toBeTruthy())
  expect(home.result.current.data).toBeNull()
  home.unmount()
})
