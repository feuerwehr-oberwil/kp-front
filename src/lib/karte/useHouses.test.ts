// @vitest-environment jsdom
// The houses are one set per page: the device's copy first, the server's when it differs.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OutlineSet } from '../api/stationReference'

const io = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock('../api/stationReference', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/stationReference')>()), loadHouses: io.load,
}))

const set = (houses: number): OutlineSet => ({
  fetchedAt: '2026-10-17T03:00:00+00:00', count: houses,
  geometry: { type: 'MultiPolygon', coordinates: Array.from({ length: houses }, (_, i) => [[[7.5 + i, 47.5], [7.501 + i, 47.5], [7.501 + i, 47.501], [7.5 + i, 47.5]]]) },
})
let held: (s: OutlineSet) => void, answer: (s: OutlineSet | null) => void, refuse: (e: unknown) => void
afterEach(cleanup)
beforeEach(() => {
  vi.resetModules()
  io.load.mockReset().mockImplementation((onHeld) => { held = onHeld; return new Promise((res, rej) => { answer = res; refuse = rej }) })
})
const open = async () => { const { useHouses } = await import('./outlines'); return { useHouses, ...renderHook(() => useHouses()) } }

it('draws the copy before the answer and keeps that index for an unchanged set', async () => {
  const { result, useHouses } = await open()
  expect(result.current).toBeNull()
  const copy = set(1)
  act(() => held(copy))
  const index = result.current
  expect(index).not.toBeNull()
  await act(async () => answer(copy))
  expect(result.current).toBe(index)
  expect(renderHook(() => useHouses()).result.current).toBe(index)
  expect(io.load).toHaveBeenCalledOnce()
})

it('takes the server\'s when it differs', async () => {
  const { result } = await open()
  act(() => held(set(1)))
  const index = result.current
  await act(async () => answer(set(2)))
  expect(result.current).not.toBe(index)
})

it('a refusal takes the copy away, and the next map asks again', async () => {
  const { result, useHouses } = await open()
  act(() => held(set(1)))
  await act(async () => refuse(new Error('403')))
  expect(result.current).toBeNull()
  renderHook(() => useHouses())
  expect(io.load).toHaveBeenCalledTimes(2)
})
