// @vitest-environment jsdom
// The device's copy of the objects is on the map before the server has answered.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../lib/api'
import type { StationObject, StationObjects } from '../../lib/api/stationReference'

const io = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock('../../lib/api/stationReference', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api/stationReference')>()), loadStationObjects: io.load,
}))
import { useKarteCatalogue, type karteStart } from './useKarteCatalogue'

const object = (id: string) => ({ id, name: id, plans: [] }) as unknown as StationObject
const catalogue = (...ids: string[]) => ({ generatedAt: '2026-12-25T01:00:00Z', objects: ids.map(object) }) as StationObjects
const start = { view: null, wanted: 'a', library: false, center: [7.5, 47.5], zoom: 15 } as unknown as ReturnType<typeof karteStart>

let held: (c: StationObjects) => void, answer: (r: { value: StationObjects; source: string }) => void, refuse: (e: unknown) => void
const restored = vi.fn(), map = { current: null }
const open = () => renderHook(() => useKarteCatalogue(start, map, false, restored)).result
afterEach(cleanup)
beforeEach(() => {
  restored.mockReset()
  io.load.mockReset().mockImplementation((onHeld) => { held = onHeld; return new Promise((res, rej) => { answer = res; refuse = rej }) })
})

it('shows the copy at once, then the server\'s, and opens the asked object once', async () => {
  const r = open()
  act(() => held(catalogue('a')))
  expect(r.current.objects.map((o) => o.id)).toEqual(['a'])
  await act(async () => answer({ value: catalogue('a', 'b'), source: 'network' }))
  expect(r.current.objects.map((o) => o.id)).toEqual(['a', 'b'])
  expect(r.current.cat).toMatchObject({ fromDevice: false, failed: false })
  expect(restored).toHaveBeenCalledOnce()
})

it('opens an object only the server knows when it answers', async () => {
  open()
  act(() => held(catalogue('b')))
  expect(restored).not.toHaveBeenCalled()
  await act(async () => answer({ value: catalogue('a', 'b'), source: 'network' }))
  expect(restored).toHaveBeenCalledOnce()
})

it.each([['a refusal takes the copy away', 403, []], ['a broken server leaves it', 500, ['a']]])('%s', async (_, status, ids) => {
  const r = open()
  act(() => held(catalogue('a')))
  await act(async () => refuse(new ApiError(status, 'no')))
  expect(r.current.objects.map((o) => o.id)).toEqual(ids)
  expect(r.current.cat?.failed).toBe(true)
})

it('a refusal takes the copy away also when the server is reached only later', async () => {
  const r = open()
  act(() => held(catalogue('a')))
  await act(async () => answer({ value: catalogue('a'), source: 'cache' }))
  window.dispatchEvent(new Event('online'))
  await act(async () => refuse(new ApiError(401, 'no')))
  expect(r.current.objects).toEqual([])
})

it('a slow answer to an earlier ask does not bring the objects back after a refusal', async () => {
  const r = open()
  act(() => held(catalogue('a')))
  await act(async () => answer({ value: catalogue('a'), source: 'cache' }))
  window.dispatchEvent(new Event('online'))
  const slow = answer
  window.dispatchEvent(new Event('online'))
  await act(async () => refuse(new ApiError(403, 'no')))
  await act(async () => slow({ value: catalogue('a'), source: 'network' }))
  expect(r.current.objects).toEqual([])
})

it('asks again with the network back only once the first ask has ended', async () => {
  open()
  act(() => held(catalogue('a')))
  window.dispatchEvent(new Event('online'))
  expect(io.load).toHaveBeenCalledOnce()
  await act(async () => answer({ value: catalogue('a'), source: 'cache' }))
  window.dispatchEvent(new Event('online'))
  expect(io.load).toHaveBeenCalledTimes(2)
})
