// Verify the private cache slot before the adapter can publish anything under a final name.
import { afterEach, expect, it, vi } from 'vitest'
const io = vi.hoisted(() => ({
  install: vi.fn(), stat: vi.fn(), readFile: vi.fn(), deleteFile: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@capacitor/core', () => ({ registerPlugin: () => io }))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' }, Encoding: { UTF8: 'utf8' },
  Filesystem: { ...io, getUri: async () => ({ uri: 'file:///cache/kp-plan-copy.tmp' }) },
}))
vi.mock('@capacitor/file-transfer', () => ({ FileTransfer: { downloadFile: vi.fn() } }))
import { download } from './files'
const plan = { dataset_id: 'a', path: 'House/A.pdf', version: 1, size_bytes: 3, sha256: '0'.repeat(64), url: '/api/reference/a' }
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals() })

it('rejects truncated bytes and a wrong digest before replacing the old file', async () => {
  vi.stubGlobal('location', { origin: 'https://station.test' })
  io.stat.mockResolvedValueOnce({ size: 1 }).mockResolvedValue({ size: 3 })
  io.readFile.mockResolvedValue({ data: 'YWJj' })
  await expect(download(plan)).rejects.toThrow('size')
  await expect(download(plan)).rejects.toThrow('digest')
  expect(io.install).not.toHaveBeenCalled()
  expect(io.deleteFile).toHaveBeenCalledTimes(2)
  await download({ ...plan, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' })
  expect(io.install).toHaveBeenCalledWith({ path: plan.path })
})

it('keeps large files on disk during verification', async () => {
  vi.stubGlobal('location', { origin: 'https://station.test' })
  const size = 28 * 1024 * 1024
  io.stat.mockResolvedValue({ size })
  await download({ ...plan, size_bytes: size })
  expect(io.readFile).not.toHaveBeenCalled()
  expect(io.install).toHaveBeenCalledOnce()
})
