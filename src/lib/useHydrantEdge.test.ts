// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const load = vi.hoisted(() => vi.fn())
vi.mock('./api/stationReference', () => ({ loadHydrantEdge: load }))
import { useHydrantEdge } from './useHydrantEdge'

const area = (count: number) => ({ fetchedAt: 'x', count, geometry: { type: 'MultiPolygon', coordinates: [] } })
const settle = () => act(async () => {})
beforeEach(() => { load.mockReset().mockResolvedValue(area(12)) })

it('holds the area only for the hydrants it was made from', async () => {
  const { result, rerender } = renderHook(({ drawn }) => useHydrantEdge(drawn), { initialProps: { drawn: 0 } })
  expect(load).not.toHaveBeenCalled()
  rerender({ drawn: 12 })
  await settle()
  expect(result.current?.count).toBe(12)
  rerender({ drawn: 0 })
  expect(result.current).toBeNull()
  rerender({ drawn: 12 })
  expect(result.current?.count).toBe(12)
  expect(load).toHaveBeenCalledTimes(1)

  rerender({ drawn: 5 }) // an offline crop, or an older file
  await settle()
  expect(result.current).toBeNull()
  load.mockResolvedValue(area(13)) // a new file reaches the map
  rerender({ drawn: 13 })
  await settle()
  expect(result.current?.count).toBe(13)
})

it('asks again for a line that was not there', async () => {
  load.mockRejectedValueOnce(new Error('403'))
  const { result, rerender } = renderHook(({ drawn }) => useHydrantEdge(drawn), { initialProps: { drawn: 12 } })
  await settle()
  expect(result.current).toBeNull()
  rerender({ drawn: 0 })
  rerender({ drawn: 12 })
  await settle()
  expect(result.current?.count).toBe(12)
})
