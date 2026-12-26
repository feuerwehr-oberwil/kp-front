// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const load = vi.hoisted(() => vi.fn())
vi.mock('./api/stationReference', () => ({ loadHydrantEdge: load }))
import { useHydrantEdge } from './useHydrantEdge'

const area = (fetchedAt: string) => ({ fetchedAt, count: 1, geometry: { type: 'MultiPolygon', coordinates: [] } })
const hook = (source: string | null) => renderHook(({ source }) => useHydrantEdge(source), { initialProps: { source } })
beforeEach(() => { load.mockReset().mockResolvedValue(area('1')) })

it('asks once per hydrant file, and never shows the last file’s line with a new one', async () => {
  const { result, rerender } = hook(null)
  expect(load).not.toHaveBeenCalled()
  rerender({ source: 'v1' })
  await waitFor(() => expect(result.current?.fetchedAt).toBe('1'))
  rerender({ source: null })
  expect(result.current).toBeNull()
  rerender({ source: 'v1' })
  expect(result.current?.fetchedAt).toBe('1')
  expect(load).toHaveBeenCalledTimes(1)

  load.mockResolvedValue(area('2'))
  rerender({ source: 'v2' })
  expect(result.current).toBeNull()
  await waitFor(() => expect(result.current?.fetchedAt).toBe('2'))
})

it('asks again for a line that was not there', async () => {
  load.mockRejectedValueOnce(new Error('403')).mockResolvedValueOnce(null)
  const { result, rerender } = hook('v1')
  await act(async () => {})
  expect(result.current).toBeNull()
  for (const source of [null, 'v1', null, 'v1']) { rerender({ source }); await act(async () => {}) }
  expect(result.current?.fetchedAt).toBe('1')
})
