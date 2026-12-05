// Exercise the journal against a fake manifest, including retry after a partial transfer.
import { beforeEach, expect, it, vi } from 'vitest'
import type { Plan } from './diff'
const io = vi.hoisted(() => ({
  api: vi.fn(), read: vi.fn(), save: vi.fn(), download: vi.fn(), stamp: vi.fn(),
  folder: { restore: vi.fn(), digest: vi.fn(), inventory: vi.fn().mockResolvedValue({ paths: [] }), root: vi.fn(), size: vi.fn(), remove: vi.fn() },
}))
vi.mock('../../api', () => ({ apiGet: io.api }))
vi.mock('../../idb', () => ({ idbRead: io.read, idbSet: io.save }))
vi.mock('./files', () => ({ download: io.download, prepareTransfers: vi.fn(), folder: io.folder, writeStamp: io.stamp }))
import { snapshot, sync } from './index'

beforeEach(() => { vi.clearAllMocks() })

it('continues past a failed file, resumes and only then stamps and deletes', async () => {
  vi.stubGlobal('location', { origin: 'https://station.test' })
  const plan = (name: string): Plan => ({
    dataset_id: name, version: 1, size_bytes: 3, path: 'House/' + name + '.pdf',
    url: '/api/reference/' + name, sha256: null,
  })
  let journal: unknown = { installed: [plan('old')], stamp: '', status: snapshot() }
  io.read.mockImplementation(() => ({ ok: true, value: structuredClone(journal) }))
  io.save.mockImplementation((_key, value) => { journal = structuredClone(value); return true })
  io.folder.root.mockResolvedValue({ id: 'docs' })
  io.folder.size.mockResolvedValue({ bytes: 3 })
  io.api.mockResolvedValue({ plans: [plan('a'), plan('b')], count: 2, total_bytes: 6 })
  io.download.mockRejectedValueOnce(new Error('transfer')).mockResolvedValue(undefined)
  const first = sync()
  expect(sync()).toBe(first)
  await first
  expect(snapshot()).toMatchObject({ phase: 'failed', count: 1, bytes: 3 })
  expect(io.folder.remove).not.toHaveBeenCalled()
  expect(io.stamp).not.toHaveBeenCalled()
  await sync()
  expect(io.download.mock.calls.map(([p]) => p.dataset_id)).toEqual(['a', 'b', 'a'])
  expect(snapshot()).toMatchObject({ phase: 'complete', count: 2, bytes: 6 })
  expect(io.folder.remove).toHaveBeenCalledWith({ path: 'House/old.pdf' })
  expect(io.stamp).toHaveBeenCalledOnce()
  io.api.mockResolvedValue({ plans: [], count: 0, total_bytes: 0 })
  await sync()
  expect(snapshot()).toMatchObject({ phase: 'failed', reason: 'short' })
  expect(io.folder.remove).toHaveBeenCalledTimes(1)
  expect(io.stamp).toHaveBeenCalledOnce()
  io.folder.root.mockResolvedValue({ id: null })
  await sync()
  expect(snapshot().phase).toBe('folder')
  expect(io.api).toHaveBeenCalledTimes(3)
  vi.unstubAllGlobals()
})

it('keeps occupied paths and releases a previous owner only after its move is verified', async () => {
  vi.stubGlobal('location', { origin: 'https://station.test' })
  const a: Plan = { dataset_id: 'a', version: 1, size_bytes: 3, path: 'H/A.pdf', url: '/api/reference/a', sha256: null }
  const b = { ...a, dataset_id: 'b', path: 'H/B.pdf' }
  let journal: unknown = { installed: [a, b], stamp: '', status: snapshot() }
  io.read.mockImplementation(() => ({ ok: true, value: structuredClone(journal) }))
  io.save.mockImplementation((_key, value) => { journal = structuredClone(value); return true })
  io.folder.root.mockResolvedValue({ id: 'docs' })
  io.folder.inventory.mockResolvedValue({ paths: [a.path, b.path] })
  io.folder.size.mockResolvedValue({ bytes: 3 })
  io.api.mockResolvedValue({ plans: [{ ...a, path: b.path }, { ...b, path: 'H/C.pdf' }], count: 2, total_bytes: 6 })
  io.download.mockClear().mockResolvedValue('digest')
  await sync()
  expect(io.download.mock.calls.map(([p]) => p.path)).toEqual(['H/C.pdf'])
  expect(snapshot().phase).toBe('failed')
  await sync()
  expect(io.download.mock.calls.map(([p]) => p.path)).toEqual(['H/C.pdf', 'H/B.pdf'])
  expect(snapshot().phase).toBe('complete')
  vi.unstubAllGlobals()
})

it('restores a matching backup before an offline manifest request', async () => {
  const path = 'House/A.pdf'
  const backup = 'House/A (alt).pdf'
  io.read.mockResolvedValue({ ok: true, value: { installed: [{ path, digest: 'abc' }], stamp: '', status: snapshot() } })
  io.folder.root.mockResolvedValue({ id: 'docs' })
  io.folder.inventory.mockResolvedValue({ saf: true, paths: [backup] })
  io.folder.digest.mockResolvedValue({ hex: 'abc' })
  io.api.mockRejectedValue(new Error('offline'))
  await sync()
  expect(io.folder.restore).toHaveBeenCalledWith({ path })
  expect(io.folder.restore.mock.invocationCallOrder[0]).toBeLessThan(io.api.mock.invocationCallOrder[0])
})
