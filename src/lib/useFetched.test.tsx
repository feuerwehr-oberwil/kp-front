// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useFetched } from './useFetched'

it('keeps the last answer when a later round fails, and says so', async () => {
  const load = vi.fn<() => Promise<string>>().mockResolvedValueOnce('eins').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('zwei')
  const { result } = renderHook(() => useFetched(load))
  await vi.waitFor(() => expect(result.current.data).toBe('eins'))
  await act(() => result.current.reload())
  expect(result.current).toMatchObject({ data: 'eins', failed: true })
  await act(() => result.current.reload())
  expect(result.current).toMatchObject({ data: 'zwei', failed: false })
})
