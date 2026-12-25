// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Sel } from '../../lib/karte/selection'
import type { LngLat } from '../../types'

const ask = vi.hoisted(() => vi.fn(async () => ({ value: { address: 'Schlossgasse 9', object: { id: 'schloss' } }, source: 'network' })))
vi.mock('../../lib/api/stationReference', () => ({ loadStationBuilding: ask }))
const { useRegister } = await import('./useKartePlace')

it('a point on a house asks the register once, also when the outlines under it come and go, and stays a point', async () => {
  const at: LngLat = [7.5701, 47.5237], sel: Sel = { kind: 'pin', at }, setSel = vi.fn()
  const { result, rerender } = renderHook(({ on }) => useRegister({ sel, pinOnBuilding: on, selObj: null, point: at, lang: 'de', objects: [], byId: new Map([['schloss', { id: 'schloss' } as never]]), setSel }), { initialProps: { on: false } })
  expect(ask).not.toHaveBeenCalled()
  for (const on of [true, false, true]) { rerender({ on }); await act(async () => {}) }
  expect(ask).toHaveBeenCalledTimes(1)
  expect(result.current.register.state).toBe('ok')
  expect(setSel).not.toHaveBeenCalled()
})
