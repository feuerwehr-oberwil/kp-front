// Verify the private cache slot before the adapter can publish anything under a final name.
import { afterEach, expect, it, vi } from 'vitest'
const io = vi.hoisted(() => ({
  install: vi.fn(), transfer: vi.fn(), stat: vi.fn(), deleteFile: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => io }))
vi.mock('@capacitor/filesystem', () => ({ Directory: { Cache: 'CACHE' }, Filesystem: io }))
import { download } from './files'
const plan = { dataset_id: 'a', path: 'House/A.pdf', version: 1, size_bytes: 3, sha256: '0'.repeat(64), url: '/api/reference/a' }
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals() })

it('checks the response version, size and digest before publishing a unique cache file', async () => {
  vi.stubGlobal('location', { origin: 'https://station.test' })
  io.transfer.mockResolvedValueOnce({ version: '2', digest: plan.sha256 })
    .mockResolvedValueOnce({ version: '', digest: plan.sha256 })
    .mockResolvedValue({ version: '1', digest: plan.sha256 })
  io.stat.mockResolvedValue({ size: 3 })
  await expect(download(plan)).rejects.toThrow('version')
  await expect(download(plan)).rejects.toThrow('version')
  io.stat.mockResolvedValueOnce({ size: 1 })
  const received = vi.fn()
  await expect(download(plan, false, received)).rejects.toThrow('size')
  expect(received).toHaveBeenCalledWith(1)
  await expect(download({ ...plan, sha256: 'f'.repeat(64) })).rejects.toThrow('digest')
  expect(io.install).not.toHaveBeenCalled()
  await download(plan)
  const slots = io.transfer.mock.calls.map(([request]) => request.slot)
  expect(new Set(slots).size).toBe(5)
  expect(io.deleteFile.mock.calls.map(([slot]) => slot.path)).toEqual(slots)
  expect(io.install).toHaveBeenCalledWith(expect.objectContaining({ path: plan.path, slot: slots[4] }))
})
