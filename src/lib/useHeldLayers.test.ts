// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { LayerDef } from '../types'
import { useHeldLayers } from './useHeldLayers'

const phone = vi.hoisted(() => ({ native: true, asked: vi.fn(async (rows: [string, string | null][], _known?: ReadonlyMap<string, string>) => new Map(rows.map(([id]) => [id, 'held']))) }))
vi.mock('./nativePlatform', () => ({ isNativeApp: () => phone.native }))
vi.mock('./native/heldLayers', () => ({ heldLayers: phone.asked }))

const layer = (visible: boolean): LayerDef => ({ id: 'hydranten', group: 'Wasser', label: 'Hydranten', icon: 'drop', visible, geojson: '/api/reference/geo:hydranten' })

it('reads the store when it opens, not again for a toggle, and sees a download that ends meanwhile', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  phone.asked.mockResolvedValueOnce(new Map([['hydranten', 'missing']]))
  const { result, rerender, unmount } = renderHook(({ open, on }) => useHeldLayers(open, [layer(on)]), { initialProps: { open: false, on: true } })
  expect(phone.asked).not.toHaveBeenCalled()
  rerender({ open: true, on: true })
  await waitFor(() => expect(result.current.get('hydranten')).toBe('missing'))
  rerender({ open: true, on: false })
  expect(phone.asked).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(3_000)
  await waitFor(() => expect(result.current.get('hydranten')).toBe('held'))
  rerender({ open: false, on: false })
  rerender({ open: true, on: false })
  await waitFor(() => expect(result.current.get('hydranten')).toBe('held'))
  expect(phone.asked).toHaveBeenLastCalledWith([['hydranten', '/api/reference/geo:hydranten']], new Map())
  unmount()
  vi.useRealTimers()
})

it('asks nothing in a browser', () => {
  phone.native = false
  phone.asked.mockClear()
  const { result } = renderHook(() => useHeldLayers(true, [layer(true)]))
  expect(result.current.size).toBe(0)
  expect(phone.asked).not.toHaveBeenCalled()
})
