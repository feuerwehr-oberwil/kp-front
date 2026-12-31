// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ApiError } from '../api'
import { listObjects } from '../incidents'
import { usePickerObjects } from './usePickerObjects'

vi.mock('../incidents', async (orig) => ({ ...await orig<typeof import('../incidents')>(), listObjects: vi.fn() }))

it('the objects that did not load are asked for again', async () => {
  vi.mocked(listObjects).mockRejectedValueOnce(new ApiError(400, 'down')).mockResolvedValueOnce([])
  const { result } = renderHook(() => usePickerObjects(true))
  await act(async () => {})
  expect(result.current.error).toBe(true)
  await act(async () => { result.current.again() })
  expect(result.current).toMatchObject({ error: false, data: { source: 'network', objects: [] } })
})
