// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useWakeLock } from './useWakeLock'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('reports a refusal, clears it after reacquiring and detects an unexpected release', async () => {
  const sentinel = Object.assign(new EventTarget(), { released: false, release: vi.fn().mockResolvedValue(undefined) })
  const request = vi.fn().mockRejectedValueOnce(new Error('battery saver')).mockResolvedValue(sentinel)
  vi.stubGlobal('navigator', { wakeLock: { request } })
  const { result } = renderHook(() => useWakeLock(true))
  await waitFor(() => expect(result.current).toBe(true))
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(result.current).toBe(false)
  act(() => { sentinel.released = true; sentinel.dispatchEvent(new Event('release')) })
  expect(result.current).toBe(true)
})

it('reports a disabled or unsupported lock without requesting it', () => {
  const request = vi.fn()
  vi.stubGlobal('navigator', { wakeLock: { request } })
  const { result, rerender } = renderHook((active: boolean) => useWakeLock(active), { initialProps: false })
  expect(result.current).toBe(true)
  vi.stubGlobal('navigator', {})
  rerender(true)
  expect(result.current).toBe(true)
  expect(request).not.toHaveBeenCalled()
})
