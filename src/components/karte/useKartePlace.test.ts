// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Sel } from '../../lib/karte/selection'
import { noteAnswered, resetConnectivityForTests } from '../../lib/connectivity'
import type { LngLat } from '../../types'

const ask = vi.hoisted(() => vi.fn(async () => ({ value: { address: 'Schlossgasse 9', object: { id: 'schloss' } }, source: 'network' })))
vi.mock('../../lib/api/stationReference', () => ({ loadStationBuilding: ask }))
const { useHydrants, useRegister } = await import('./useKartePlace')

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); resetConnectivityForTests() })

it('a point on a house asks the register once, also when the outlines under it come and go, and stays a point', async () => {
  const at: LngLat = [7.5701, 47.5237], sel: Sel = { kind: 'pin', at }, setSel = vi.fn()
  const { result, rerender } = renderHook(({ on }) => useRegister({ sel, pinOnBuilding: on, selObj: null, point: at, lang: 'de', objects: [], byId: new Map([['schloss', { id: 'schloss' } as never]]), setSel }), { initialProps: { on: false } })
  expect(ask).not.toHaveBeenCalled()
  for (const on of [true, false, true]) { rerender({ on }); await act(async () => {}) }
  expect(ask).toHaveBeenCalledTimes(1)
  expect(result.current.register.state).toBe('ok')
  expect(setSel).not.toHaveBeenCalled()
})

it('hydrants whose answer stalls behind its headers are asked again when the server answers next', async () => {
  vi.useFakeTimers()
  const get = vi.fn(async (_url: string, _init: RequestInit) => new Response(new ReadableStream()))
  vi.stubGlobal('fetch', get)
  const layers = [{ id: 'hydranten', geojson: '/api/reference/geo:hydranten', vectorKind: 'point', visible: true } as never]
  const { result } = renderHook(() => useHydrants(layers, true))
  await act(() => vi.advanceTimersByTimeAsync(6000))
  expect(result.current.failed).toBe(true)
  await act(async () => { noteAnswered() })
  expect(get).toHaveBeenCalledTimes(2)
  expect(get.mock.calls.map(([, init]) => init.signal!.aborted)).toEqual([true, false])
})
