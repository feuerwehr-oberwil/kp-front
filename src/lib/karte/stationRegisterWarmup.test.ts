// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { apiGet } from '../api'
import { loadAddresses } from './stationAddresses'
import { loadBuildings } from './stationBuildings'
import { useRegisterWarmup } from './stationRegisterWarmup'

vi.mock('../api', async original => ({ ...await original<typeof import('../api')>(), apiGet: vi.fn() }))

it('warms both registers at session start and reconnect, sharing concurrent requests', async () => {
  vi.mocked(apiGet).mockResolvedValueOnce({ generatedAt: 'today', rows: [] })
    .mockResolvedValueOnce({ generatedAt: 'today', plantsAt: null, maxDistance: 60, rows: {} })
    .mockResolvedValueOnce({ generatedAt: 'today', rows: [] })
    .mockResolvedValueOnce({ generatedAt: 'today', plantsAt: null, maxDistance: 60, rows: {} })
  const { rerender, unmount } = renderHook((account: string | null) => useRegisterWarmup(account), { initialProps: null as string | null })
  expect(apiGet).not.toHaveBeenCalled()
  rerender('account')
  const read = () => Promise.all([loadAddresses(), loadBuildings()])
  try {
    expect(vi.mocked(apiGet).mock.calls.map(([url]) => url)).toEqual(['/api/reference/addresses', '/api/reference/gwr'])
    await read()
    expect(apiGet).toHaveBeenCalledTimes(2)
    window.dispatchEvent(new Event('online'))
    expect(apiGet).toHaveBeenCalledTimes(4)
    await read()
    expect(apiGet).toHaveBeenCalledTimes(4)
  } finally { unmount() }
  window.dispatchEvent(new Event('online'))
  expect(apiGet).toHaveBeenCalledTimes(4)
})

it('stores nothing on an Einsatz-Link that was opened on a signed-in device', () => {
  vi.mocked(apiGet).mockClear()
  history.pushState(null, '', '/l/abcdefgh.ijklmnop')
  try {
    const { unmount } = renderHook(() => useRegisterWarmup('account'))
    expect(apiGet).not.toHaveBeenCalled()
    unmount()
  } finally { history.pushState(null, '', '/') }
})
