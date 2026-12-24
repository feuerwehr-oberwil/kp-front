// Exercise the journal against a fake manifest, including retry after a partial transfer.
import { beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '../../api'
import { backupPath, type Plan } from './diff'
const io = vi.hoisted(() => ({
  api: vi.fn(), read: vi.fn(), save: vi.fn(), download: vi.fn(), stamp: vi.fn(),
  installed: vi.fn(),
  folder: { pick: vi.fn(), restore: vi.fn(), digest: vi.fn(), inventory: vi.fn().mockResolvedValue({ paths: [] }), root: vi.fn(), size: vi.fn(), remove: vi.fn() },
}))
vi.mock('../../api', async original => ({ ...await original<typeof import('../../api')>(), apiGet: io.api }))
vi.mock('../../idb', () => ({ idbRead: io.read, idbSet: io.save }))
vi.mock('./files', () => ({ download: io.download, prepareTransfers: vi.fn(), folder: io.folder, readInstalled: io.installed, writeStamp: io.stamp }))
import { choosePlanFolder, forgetPlans, heldDatasets, pausePlans, plansUsable, readPlan, snapshot, sync } from './index'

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
  io.folder.root.mockResolvedValue({ id: null })
  await sync()
  expect(snapshot().phase).toBe('folder')
  expect(io.api).toHaveBeenCalledTimes(2)
  vi.unstubAllGlobals()
})

it('takes the plan of an interrupted run along when the app leaves its station, never somebody else\'s file', async () => {
  const sha256 = 'a'.repeat(64)
  const plan: Plan = { dataset_id: 'a', version: 1, size_bytes: 3, path: 'House/A.pdf', url: '/api/reference/a', sha256 }
  vi.stubGlobal('location', { origin: 'https://station.test' })
  let journal: unknown = { installed: [], stamp: '', status: snapshot() }
  io.read.mockImplementation(() => ({ ok: true, value: structuredClone(journal) }))
  io.save.mockImplementation((_key, value) => { journal = structuredClone(value); return true })
  io.folder.root.mockResolvedValue({ id: 'documents' })
  io.folder.inventory.mockResolvedValue({ paths: [] })
  io.folder.size.mockResolvedValue({ bytes: 3 })
  io.api.mockResolvedValue({ plans: [plan], count: 1, total_bytes: 3 })
  // the file is in the folder, and the app ends before its row is written
  let atInstall: unknown
  io.download.mockImplementation(async () => { atInstall = journal; return sha256 })
  await sync()
  journal = atInstall

  io.folder.digest.mockResolvedValue({ hex: 'other' })
  await forgetPlans()
  expect(io.folder.remove).not.toHaveBeenCalledWith({ path: plan.path })
  journal = atInstall
  io.folder.digest.mockResolvedValue({ hex: sha256 })
  await forgetPlans()
  expect(io.folder.remove).toHaveBeenCalledWith({ path: plan.path })

  // the station has dropped it before the next run: that one deletes it, though it had no row
  vi.clearAllMocks()
  journal = atInstall
  io.folder.inventory.mockResolvedValueOnce({ paths: [plan.path] })
  io.api.mockResolvedValue({ plans: [{ ...plan, dataset_id: 'b', path: 'House/B.pdf' }], count: 1, total_bytes: 3 })
  io.download.mockResolvedValue(sha256)
  await sync()
  expect(snapshot().phase).toBe('complete')
  expect(io.folder.remove).toHaveBeenCalledWith({ path: plan.path })
  expect(journal).toMatchObject({ installed: [{ dataset_id: 'b' }], installing: [] })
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
  const before = structuredClone(journal)
  // the move of the first owner fails: its place stays as it is
  io.download.mockRejectedValueOnce(new Error('network'))
  await sync()
  expect(io.download.mock.calls.map(([p]) => p.path)).toEqual(['H/C.pdf'])
  expect(snapshot()).toMatchObject({ phase: 'failed' })
  io.download.mockClear()
  await sync()
  expect(io.download.mock.calls.map(([p]) => p.path)).toEqual(['H/C.pdf', 'H/B.pdf'])
  expect(snapshot().phase).toBe('complete')

  // two plans swapped their names: each place holds the other's copy, so one of them goes first
  journal = before
  io.api.mockResolvedValue({ plans: [{ ...a, path: b.path }, { ...b, path: a.path }], count: 2, total_bytes: 6 })
  io.download.mockClear()
  await sync()
  expect(io.download.mock.calls.map(([p]) => [p.dataset_id, p.path])).toEqual([['a', 'H/B.pdf'], ['b', 'H/A.pdf']])
  expect(snapshot()).toMatchObject({ phase: 'complete', held: 2 })
  expect(journal).toMatchObject({ installed: [{ dataset_id: 'a', path: 'H/B.pdf' }, { dataset_id: 'b', path: 'H/A.pdf' }] })
  vi.unstubAllGlobals()
})

it('restores a matching backup before an offline manifest request', async () => {
  const path = 'House/A.pdf'
  const backup = 'House/A (alt).pdf'
  io.read.mockResolvedValue({ ok: true, value: { installed: [{ path, digest: 'abc' }], backups: [backup], stamp: '', status: snapshot() } })
  io.folder.root.mockResolvedValue({ id: 'docs' })
  io.folder.inventory.mockResolvedValue({ saf: true, paths: [backup] })
  io.folder.digest.mockResolvedValue({ hex: 'abc' })
  io.api.mockRejectedValue(new Error('offline'))
  await sync()
  expect(io.folder.restore).toHaveBeenCalledWith({ path })
  expect(io.folder.restore.mock.invocationCallOrder[0]).toBeLessThan(io.api.mock.invocationCallOrder[0])
})

it('verifies a restored backup by its digest and fetches it again when it does not match', async () => {
  vi.stubGlobal('location', { origin: 'https://station.test' })
  const a: Plan = { dataset_id: 'a', version: 1, size_bytes: 3, path: 'House/A.pdf', url: '/api/reference/a', sha256: null }
  io.read.mockResolvedValue({ ok: true, value: { installed: [{ ...a, digest: 'abc' }], backups: ['House/A (alt).pdf'], stamp: '', status: snapshot() } })
  io.save.mockReturnValue(true)
  io.folder.root.mockResolvedValue({ id: 'docs' })
  io.folder.inventory.mockResolvedValue({ saf: true, paths: ['House/A (alt).pdf'] })
  io.folder.size.mockResolvedValue({ bytes: 3 })
  io.folder.digest.mockResolvedValue({ hex: 'other' })
  io.api.mockResolvedValue({ plans: [a], count: 1, total_bytes: 3 })
  io.download.mockResolvedValue('abc')
  await sync()
  expect(io.download.mock.calls.map(([p]) => p.dataset_id)).toEqual(['a'])
  vi.unstubAllGlobals()
})

it('offline, counts what the folder still holds, not the last run', async () => {
  const a: Plan = { dataset_id: 'a', version: 1, size_bytes: 3, path: 'H/A.pdf', url: '/api/reference/a', sha256: null }
  const b = { ...a, dataset_id: 'b', path: 'H/B.pdf' }
  const status = { ...snapshot(), phase: 'complete', count: 2, total: 2, bytes: 6 }
  const required = [a, b].map(p => ({ id: p.dataset_id, version: p.version, path: p.path }))
  io.read.mockResolvedValue({ ok: true, value: { installed: [a, b], required, stamp: '', status } })
  io.save.mockReturnValue(true)
  io.folder.root.mockResolvedValue({ id: 'docs' })
  io.folder.inventory.mockResolvedValue({ saf: true, paths: [a.path] })
  io.api.mockRejectedValue(new Error('offline'))
  await sync()
  expect(snapshot()).toMatchObject({ phase: 'failed', count: 1, total: 2, bytes: 3 })
})

it('offline, retired PDFs the delete floor kept do not push the count past the total', async () => {
  const plan = (n: number): Plan => ({ dataset_id: 'p' + n, version: 1, size_bytes: 3, path: `H/${n}.pdf`, url: '/api/reference/p' + n, sha256: null })
  const kept = [1, 2, 3, 4].map(plan)
  const status = { ...snapshot(), phase: 'complete', count: 2, total: 2, bytes: 6 }
  io.read.mockResolvedValue({ ok: true, value: { required: kept.slice(0, 2).map(p => ({ id: p.dataset_id, version: p.version, path: p.path })), installed: kept, stamp: '', status } })
  io.folder.root.mockResolvedValue({ id: 'docs' })
  io.folder.inventory.mockResolvedValue({ saf: true, paths: kept.map(p => p.path) })
  io.api.mockRejectedValue(new Error('offline'))
  await sync()
  expect(snapshot()).toMatchObject({ count: 2, total: 2 })
})

/** The app ended while a replacement had this plan's old file moved aside. */
let interrupted: (plan: Plan, paths: string[]) => void
function setupInventory(installed: Plan[], plans: Plan[], backups: string[] = []) {
  vi.stubGlobal('location', { origin: 'https://station.test' })
  let journal = { installed, backups, stamp: '', status: snapshot() }
  interrupted = (plan, paths) => {
    journal = { ...journal, backups: [backupPath(plan.path)] }
    io.folder.inventory.mockResolvedValue({ saf: true, paths: [backupPath(plan.path), ...paths] })
  }
  io.read.mockImplementation(() => ({ ok: true, value: structuredClone(journal) }))
  io.save.mockImplementation((_key, value) => { journal = structuredClone(value); return true })
  io.folder.root.mockResolvedValue({ id: 'docs' })
  io.folder.inventory.mockResolvedValue({ saf: true, paths: installed.map(plan => plan.path) })
  io.folder.size.mockResolvedValue({ bytes: 3 })
  io.api.mockResolvedValue({ plans, count: plans.length, total_bytes: plans.length * 3 })
  return () => journal.installed
}

it('resumes after two of ten plans were moved and journaled before cleanup', async () => {
  const plans = Array.from({ length: 10 }, (_, i) => ({
    dataset_id: String(i), version: 1, size_bytes: 3, path: 'H/' + i + '.pdf',
    url: '/api/reference/' + i, sha256: null,
  }))
  const previous = plans.slice(0, 2).map(plan => ({ ...plan, path: 'Old/' + plan.dataset_id + '.pdf' }))
  const installed = setupInventory([...previous, ...plans], plans)
  await sync()
  expect(snapshot().phase).toBe('complete')
  expect(installed()).toEqual(plans)
  expect(io.folder.remove.mock.calls.map(([file]) => file.path)).toEqual(previous.map(plan => plan.path))
  expect(io.download).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
})

it('transfers a retired path to its new owner only after a successful publish', async () => {
  const old = { dataset_id: 'old', version: 1, size_bytes: 3, path: 'H/A.pdf', url: '/api/reference/old', sha256: null, digest: 'old' }
  const next = { ...old, dataset_id: 'new', url: '/api/reference/new' }
  const installed = setupInventory([old], [next])
  io.download.mockRejectedValueOnce(new Error('install')).mockResolvedValueOnce('verified')
  await sync()
  expect(snapshot().phase).toBe('failed')
  expect(installed()).toEqual([old])
  await sync()
  expect(snapshot().phase).toBe('complete')
  expect(installed()).toMatchObject([{ dataset_id: 'new', path: old.path, digest: 'verified' }])
  expect(io.folder.remove.mock.calls).toEqual([[{ path: 'H/A (alt).pdf' }]])
  vi.unstubAllGlobals()
})

const plans = Array.from({ length: 20 }, (_, i): Plan => ({
  dataset_id: String(i), version: 1, size_bytes: 3, path: 'H/' + i + '.pdf',
  url: '/api/reference/' + i, sha256: null,
}))

it('retires one of eight indexed plans', async () => {
  setupInventory(plans.slice(0, 8), plans.slice(0, 7))
  await sync()
  expect(io.folder.remove.mock.calls).toEqual([[{ path: plans[7].path, keepPath: undefined }]])
  expect(snapshot()).toMatchObject({ changed: 0, removed: 1, loadedBytes: 0, work: undefined })
})

it('installs a revision but skips all removals when twenty indexed plans shrink to five', async () => {
  const manifest = plans.slice(0, 5)
  manifest[0] = { ...manifest[0], version: 2 }
  const installed = setupInventory(plans, manifest)
  await sync()
  expect(snapshot()).toMatchObject({ phase: 'complete', skippedDeletes: true, count: 5, held: 5 })
  expect(installed()).toHaveLength(20)
  expect(installed()).toContainEqual(expect.objectContaining({ path: manifest[0].path, version: 2 }))
  expect(io.folder.remove).not.toHaveBeenCalled()
})

it('adopts a matching crash leftover, preserves a mismatched one and ignores unrelated PDFs', async () => {
  const sha256 = 'a'.repeat(64)
  const manifest = plans.slice(0, 2).map(plan => ({ ...plan, sha256 }))
  const installed = setupInventory([], manifest)
  io.folder.inventory.mockResolvedValue({ paths: plans.map(plan => plan.path) })
  io.folder.digest.mockResolvedValueOnce({ hex: sha256 }).mockResolvedValueOnce({ hex: 'b'.repeat(64) })
  await sync()
  expect(io.download.mock.calls).toEqual([[manifest[1], true, expect.any(Function)]])
  expect(installed()).toHaveLength(2)
  expect(io.folder.remove).not.toHaveBeenCalled()
})

it('without a digest from the server, somebody’s own file of the same size stays beside the plan', async () => {
  const manifest = [{ ...plans[0], sha256: null }]
  setupInventory([], manifest)
  io.folder.inventory.mockResolvedValue({ paths: [plans[0].path] })
  await sync()
  expect(io.download.mock.calls).toEqual([[manifest[0], true, expect.any(Function)]])
})

it('keeps no unnoted old copy on the iPhone when the station has a plan with the backup’s name', async () => {
  const [a] = plans
  const alt = { ...plans[1], path: 'H/0 (alt).pdf' }
  setupInventory([a, alt], [{ ...a, version: 2 }, alt])
  io.download.mockResolvedValue('new')
  io.folder.inventory.mockResolvedValue({ paths: [a.path, alt.path] })
  await sync()
  expect(io.download.mock.calls).toEqual([[expect.objectContaining({ version: 2 }), false, expect.any(Function)]])
})

it('never puts back or removes somebody’s own «(alt)» file, only the copy this run moved aside', async () => {
  const [a, b] = plans
  const own = 'H/0 (alt).pdf'
  setupInventory([a, b], [a, { ...b, version: 2 }])
  io.download.mockResolvedValue('new')
  io.folder.inventory.mockResolvedValue({ saf: true, paths: [a.path, own, b.path] })
  await sync()
  expect(snapshot().phase).toBe('complete')
  expect(io.folder.remove.mock.calls).toEqual([[{ path: 'H/1 (alt).pdf' }]])
  // its plan is gone, or replaced: the file is still no copy of ours
  io.folder.remove.mockClear()
  io.api.mockResolvedValue({ plans: [{ ...a, version: 2 }, { ...b, version: 2 }], count: 2, total_bytes: 6 })
  io.folder.inventory.mockResolvedValue({ saf: true, paths: [own, b.path] })
  await sync()
  expect(io.folder.restore).not.toHaveBeenCalled()
  expect(io.folder.remove).not.toHaveBeenCalled()
  await forgetPlans()
  expect(io.folder.remove.mock.calls.map(([file]) => file.path)).not.toContain(own)
})

it('a replacement that failed before it moved the old file leaves no claim on the name', async () => {
  const [a] = plans
  setupInventory([a], [{ ...a, version: 2 }])
  io.download.mockRejectedValueOnce(new Error('transfer')).mockResolvedValueOnce('new')
  io.folder.size.mockImplementation(async ({ path }: { path: string }) => ({ bytes: path === a.path ? 3 : -1 }))
  await sync()
  // somebody puts their own file there before the next run
  io.folder.inventory.mockResolvedValue({ saf: true, paths: [a.path, backupPath(a.path)] })
  await sync()
  expect(snapshot().phase).toBe('complete')
  expect(io.folder.remove).not.toHaveBeenCalled()
})

it('leaving the station after an interrupted run keeps a file that has no checksum to know it by', async () => {
  setupInventory([], [plans[0]])
  io.folder.inventory.mockResolvedValue({ saf: true, paths: [] })
  io.download.mockRejectedValueOnce(new Error('ended'))
  await sync()
  await forgetPlans()
  expect(io.folder.remove).not.toHaveBeenCalledWith({ path: plans[0].path })
})

it('opens the other copy of a moved plan when the file of the pinned one is gone', async () => {
  const row = (version: number, path: string) => ({ dataset_id: 'a', version, size_bytes: 3, path })
  io.folder.root.mockResolvedValue({ id: 'docs' })
  io.read.mockResolvedValue({ ok: true, value: { installed: [row(1, 'H/old.pdf'), row(2, 'H/new.pdf')], stamp: '', status: snapshot() } })
  io.installed.mockImplementation(async ({ path }: { path: string }) => {
    if (path === 'H/new.pdf') throw new Error('gone')
    return new Uint8Array(3)
  })
  expect(await readPlan('a', 2)).toMatchObject({ version: 1 })
  io.installed.mockRejectedValue(new Error('gone'))
  await expect(readPlan('a', 2)).rejects.toThrow('gone')
})

it('continues restoring missing files after one failure and deletes nothing before the manifest', async () => {
  const moved = plans.slice(0, 3).map(plan => plan.path.replace('.pdf', ' (alt).pdf'))
  setupInventory(plans.slice(0, 3), [], moved)
  io.folder.inventory.mockResolvedValue({ saf: true, paths: [...moved, plans[2].path] })
  io.folder.restore.mockRejectedValueOnce(new Error('provider'))
  io.api.mockRejectedValueOnce(new Error('offline'))
  await sync()
  expect(snapshot().installedBytes).toBe(6)
  expect(io.folder.restore.mock.calls).toEqual(plans.slice(0, 2).map(({ path }) => [{ path }]))
  expect(io.api).toHaveBeenCalledOnce()
  expect(io.folder.remove).not.toHaveBeenCalled()
})

it('counts a plan as held only while its file is still in the folder', async () => {
  const row = (id: string, path: string) => ({ dataset_id: id, version: 1, size_bytes: 3, path })
  io.folder.root.mockResolvedValue({ id: 'docs' })
  io.read.mockResolvedValue({ ok: true, value: { installed: [row('a', 'H/A.pdf'), row('b', 'H/B.pdf')], stamp: '', status: snapshot() } })
  io.folder.inventory.mockResolvedValue({ paths: ['h/a.pdf'] })
  expect([...(await heldDatasets())!]).toEqual(['a'])
  io.folder.root.mockResolvedValue({ id: null })
  expect(await heldDatasets()).toBeNull()
})

it('pauses at a committed file boundary and resumes the remaining files', async () => {
  const batch = plans.slice(0, 3)
  const installed = setupInventory([], batch)
  io.download.mockImplementationOnce(async (plan: Plan, _preserve: boolean, received: (bytes: number) => void) => { received(plan.size_bytes); pausePlans() })
  await sync()
  expect(snapshot()).toMatchObject({ phase: 'paused', count: 1, held: 1, installedBytes: 3, checked: expect.any(Number), changed: 1, loadedBytes: 3, incomplete: true, work: undefined })
  expect(io.save.mock.lastCall?.[1].status).toEqual(snapshot())
  expect(installed()).toHaveLength(1)
  expect(io.stamp).not.toHaveBeenCalled()
  io.folder.inventory.mockResolvedValue({ paths: [batch[0].path] })
  await sync()
  expect(snapshot()).toMatchObject({ phase: 'complete', count: 3, installedBytes: 9 })
  expect(io.download).toHaveBeenCalledTimes(3)
})

it('serializes the picker with scheduled and manual syncs', async () => {
  setupInventory([], [])
  let accept = () => {}
  io.folder.pick.mockReturnValue(new Promise<void>(resolve => { accept = resolve }))
  const selection = choosePlanFolder()
  const scheduled = sync()
  expect(choosePlanFolder()).toBe(scheduled)
  expect(io.api).not.toHaveBeenCalled()
  accept()
  await selection
  const running = sync()
  expect(choosePlanFolder()).toBe(running)
  expect(io.folder.pick).toHaveBeenCalledOnce()
  await running
})

it('keeps a fully prepared folder ready while a routine sync verifies its files', async () => {
  const batch = plans.slice(0, 2)
  setupInventory(batch, batch)
  await sync()
  const observations: boolean[] = []
  io.folder.size.mockImplementationOnce(() => {
    observations.push(snapshot().count === 0 && plansUsable(snapshot()))
    return { bytes: 3 }
  })
  await sync()
  expect(observations).toEqual([true])
})

it('offline, a retired PDF cannot mask a deleted current PDF', async () => {
  setupInventory(plans, plans.slice(0, 5))
  await sync()
  expect(snapshot().skippedDeletes).toBe(true)
  io.folder.inventory.mockResolvedValue({ paths: plans.slice(1).map(p => p.path) })
  io.api.mockRejectedValueOnce(new Error('offline'))
  await sync()
  expect(plansUsable(snapshot())).toBe(false)
  expect(snapshot()).toMatchObject({ held: 4, total: 5 })
})

it('a failed download of a missing plan leaves coverage incomplete', async () => {
  const batch = plans.slice(0, 2)
  setupInventory(batch.slice(0, 1), batch)
  io.download.mockRejectedValueOnce(new Error('transfer'))
  await sync()
  expect(snapshot()).toMatchObject({ phase: 'failed', held: 1, total: 2 })
  expect(plansUsable(snapshot())).toBe(false)
})

it('a failed replacement of a present plan stops counting it – the installer may have moved it away', async () => {
  const batch = plans.slice(0, 2)
  setupInventory(batch, batch)
  await sync()
  io.api.mockResolvedValue({ plans: [{ ...batch[0], version: 2 }, batch[1]], count: 2, total_bytes: 6 })
  io.download.mockRejectedValueOnce(new Error('rename'))
  await sync()
  expect(snapshot()).toMatchObject({ phase: 'failed', held: 1, total: 2 })
  expect(plansUsable(snapshot())).toBe(false)
})

it('offline, a backup restored before any digest check does not count as held', async () => {
  const batch = plans.slice(0, 2)
  setupInventory(batch, batch)
  await sync()
  interrupted(batch[0], [batch[1].path])
  io.api.mockRejectedValueOnce(new Error('offline'))
  await sync()
  expect(io.folder.restore).toHaveBeenCalledWith({ path: batch[0].path })
  expect(snapshot()).toMatchObject({ held: 1, total: 2 })
  expect(plansUsable(snapshot())).toBe(false)
})

it('a plan list that moves a plan to v2 does not count the v1 copy while v2 is still missing', async () => {
  const batch = plans.slice(0, 2)
  setupInventory(batch, batch)
  await sync()
  io.api.mockResolvedValue({ plans: [{ ...batch[0], version: 2 }, batch[1]], count: 2, total_bytes: 6 })
  const seen: boolean[] = []
  io.download.mockImplementationOnce(async () => { seen.push(plansUsable(snapshot())); return 'digest' })
  await sync()
  expect(seen).toEqual([false])
  expect(plansUsable(snapshot())).toBe(true)
})

it('a restored backup stays uncounted on the next offline run too, until a digest check', async () => {
  const batch = plans.slice(0, 2)
  setupInventory(batch, batch)
  await sync()
  interrupted(batch[0], [batch[1].path])
  io.api.mockRejectedValueOnce(new Error('offline'))
  await sync()
  io.folder.inventory.mockResolvedValue({ saf: true, paths: batch.map(p => p.path) })
  io.api.mockRejectedValueOnce(new Error('offline'))
  await sync()
  expect(snapshot()).toMatchObject({ held: 1, total: 2 })
})

it('another folder starts from no coverage, not from its cached count', async () => {
  const batch = plans.slice(0, 2)
  setupInventory(batch, batch)
  await sync()
  const cached = { ...snapshot(), held: 2, total: 2, phase: 'complete' }
  io.folder.root.mockResolvedValue({ id: 'other' })
  io.read.mockResolvedValue({ ok: true, value: { installed: batch, stamp: '', status: cached } })
  const seen: number[] = []
  io.folder.inventory.mockImplementationOnce(async () => { seen.push(snapshot().held); return { saf: true, paths: [] } })
  io.api.mockRejectedValueOnce(new Error('offline'))
  await sync()
  expect(seen).toEqual([0])
})

it('without any known digest a restored backup is fetched again, never cleared by its size', async () => {
  const batch = plans.slice(0, 2)
  setupInventory(batch, batch)
  await sync()
  io.download.mockClear().mockResolvedValue('fresh')
  interrupted(batch[0], [batch[1].path])
  await sync()
  expect(io.download.mock.calls.map(([p]) => p.dataset_id)).toEqual([batch[0].dataset_id])
  expect(plansUsable(snapshot())).toBe(true)
})

it('no restore when the unverified mark cannot be saved first', async () => {
  const batch = plans.slice(0, 2)
  setupInventory(batch, batch)
  await sync()
  io.folder.restore.mockClear()
  interrupted(batch[0], [batch[1].path])
  io.save.mockImplementationOnce(() => false)
  io.api.mockRejectedValueOnce(new Error('offline'))
  await sync()
  expect(io.folder.restore).not.toHaveBeenCalled()
})

it('a copy that failed its check and could not be replaced stays uncounted offline', async () => {
  const batch = plans.slice(0, 2)
  setupInventory(batch, batch)
  await sync()
  io.folder.size.mockResolvedValueOnce({ bytes: 99 })
  io.download.mockRejectedValueOnce(new Error('transfer'))
  await sync()
  io.api.mockRejectedValueOnce(new Error('offline'))
  await sync()
  expect(snapshot()).toMatchObject({ held: 1, total: 2 })
})

it('shows the folder count before the backup restores run', async () => {
  const batch = plans.slice(0, 2)
  setupInventory(batch, batch)
  await sync()
  interrupted(batch[1], [batch[0].path])
  const seen: number[] = []
  io.folder.restore.mockImplementationOnce(async () => { seen.push(snapshot().held) })
  io.api.mockRejectedValueOnce(new Error('offline'))
  await sync()
  expect(seen).toEqual([1])
})

it('a journal from before the plan-list record counts nothing offline until one online run', async () => {
  const batch = plans.slice(0, 2)
  io.read.mockResolvedValue({ ok: true, value: { installed: batch, stamp: '', status: { ...snapshot(), phase: 'complete', total: 2 } } })
  io.folder.root.mockResolvedValue({ id: 'legacy' })
  io.folder.inventory.mockResolvedValue({ saf: true, paths: batch.map(p => p.path) })
  io.api.mockRejectedValueOnce(new Error('offline'))
  await sync()
  expect(snapshot().held).toBe(0)
  expect(plansUsable(snapshot())).toBe(false)
})

it('publishes and journals only the two downloaded PDFs, then a zero-byte check', async () => {
  const batch = plans.slice(0, 5)
  setupInventory(batch.slice(0, 3), batch)
  const progress: number[] = []
  io.download.mockImplementation((plan: Plan, _preserve: boolean, received: (bytes: number) => void) => {
    const work = snapshot().work
    if (work) progress.push(work.done / work.total)
    received(plan.size_bytes)
    return 'digest'
  })
  await sync()
  expect(snapshot()).toMatchObject({ checked: expect.any(Number), changed: 2, loadedBytes: 6 })
  expect(progress).toEqual([0, 0.5])
  expect(io.save.mock.lastCall?.[1].status).toMatchObject({ changed: 2, loadedBytes: 6 })
  io.folder.inventory.mockResolvedValue({ paths: batch.map(p => p.path) })
  await sync()
  expect(snapshot()).toMatchObject({ changed: 0, loadedBytes: 0 })
})

it('in flight mode recounts the ready folder without requesting the manifest or replacing its last successful check', async () => {
  const batch = plans.slice(0, 2)
  setupInventory(batch, batch)
  await sync()
  const last = snapshot().checked
  io.api.mockClear()
  vi.stubGlobal('navigator', { onLine: false })
  try {
    await sync()
    expect(io.api).not.toHaveBeenCalled()
    expect(snapshot()).toMatchObject({ phase: 'offline', checked: last, held: 2 })
    expect(plansUsable(snapshot())).toBe(true)
  } finally { vi.unstubAllGlobals() }
})

it('treats an unreachable manifest as offline and keeps a server refusal as a failure', async () => {
  const batch = plans.slice(0, 1)
  setupInventory(batch, batch)
  await sync()
  io.api.mockRejectedValueOnce(Object.assign(new ApiError(0, 'unreachable'), { timedOut: false }))
  await sync()
  expect(snapshot()).toMatchObject({ phase: 'offline', held: 1 })
  expect(io.api).toHaveBeenLastCalledWith('/api/reference/plans/manifest')
  io.api.mockRejectedValueOnce(new ApiError(403, 'denied'))
  await sync()
  expect(snapshot()).toMatchObject({ phase: 'failed', reason: 'manifest' })
})

it('uses the normal deadline and reports a manifest timeout as a failed check', async () => {
  const batch = plans.slice(0, 1)
  setupInventory(batch, batch)
  await sync()
  io.api.mockRejectedValueOnce(Object.assign(new ApiError(0, 'timeout'), { timedOut: true }))
  await sync()
  expect(snapshot()).toMatchObject({ phase: 'failed', held: 1 })
  expect(io.api).toHaveBeenLastCalledWith('/api/reference/plans/manifest')
})
