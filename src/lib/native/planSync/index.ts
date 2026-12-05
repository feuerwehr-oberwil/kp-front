// Single-flight native PDF copy. Commit the index after each file so an interrupted run can resume.
import { apiGet } from '../../api'
import { idbRead, idbSet } from '../../idb'
import { diff, type Installed, type Plan } from './diff'
import { download, folder, prepareTransfers, writeStamp } from './files'

type Phase = 'pending' | 'folder' | 'running' | 'complete' | 'failed'
type Reason = 'manifest' | 'short' | 'file' | 'storage'
interface Status { phase: Phase; reason: Reason; count: number; total: number; bytes: number; last: number }
interface Journal { installed: Installed[]; stamp: string; pendingStamp?: string; status: Status }
const initial: Status = { phase: 'pending', reason: 'manifest', count: 0, total: 0, bytes: 0, last: 0 }
let status = initial
const listeners = new Set<() => void>()
export const snapshot = () => status
export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function publish(change: Partial<Status>) {
  status = { ...status, ...change }
  listeners.forEach(listener => listener())
}

interface Manifest { count: number; total_bytes: number; plans: Plan[] }
function valid(m: Manifest) {
  const safe = /^[^./\\:*?"<>|][^/\\:*?"<>|]*$/
  return Array.isArray(m.plans) && m.count === m.plans.length &&
    new Set(m.plans.map(p => p.dataset_id)).size === m.count &&
    new Set(m.plans.map(p => p.path.normalize().toLowerCase())).size === m.count &&
    m.plans.every(p => {
      const parts = p.path.split('/')
      const url = new URL(p.url, location.origin)
      return p.dataset_id && Number.isSafeInteger(p.version) && Number.isSafeInteger(p.size_bytes) && p.size_bytes > 0 &&
        parts.length === 2 && parts.every(part => safe.test(part)) && /\.pdf$/i.test(p.path) &&
        url.origin === location.origin && url.pathname.startsWith('/api/reference/') &&
        (p.sha256 === null || /^[a-f\d]{64}$/i.test(p.sha256))
    }) && m.total_bytes === m.plans.reduce((n, p) => n + p.size_bytes, 0)
}

let busy: Promise<void> | undefined
export function sync() {
  busy ??= run().finally(() => { busy = undefined })
  return busy
}

async function run() {
  let reason: Reason = 'storage'
  let journal: Journal | undefined
  let key = ''
  async function save() {
    if (!journal || !await idbSet(key, { ...journal, status })) {
      reason = 'storage'
      throw new Error('storage')
    }
  }
  try {
    publish({ phase: 'running' })
    const { id } = await folder.root()
    if (!id) { publish({ phase: 'folder' }); return }
    key = 'native-plan-copy:' + id
    const read = await idbRead<Journal>(key)
    if (!read.ok) throw new Error('index')
    journal = read.value ?? { installed: [], stamp: '', status: initial }
    publish({ ...journal.status, phase: 'running' })
    reason = 'manifest'
    const manifest = await apiGet<Manifest>('/api/reference/plans/manifest')
    if (!valid(manifest)) throw new Error('manifest')
    const { floor, deletes, unchanged, downloads } = diff(journal.installed, manifest.plans)
    publish({ total: manifest.count, count: 0, bytes: 0 })
    if (floor) { reason = 'short'; throw new Error('floor') }
    reason = 'file'
    for (const plan of unchanged) {
      const size = await folder.size({ path: plan.path }).catch(() => ({ bytes: -1 }))
      if (size.bytes !== plan.size_bytes) downloads.push(plan)
      else publish({ count: status.count + 1, bytes: status.bytes + plan.size_bytes })
    }
    if (downloads.length) await prepareTransfers()
    let failed = false
    for (const plan of downloads) {
      try { await download(plan) } catch { failed = true; continue }
      journal.installed = journal.installed.filter(old => old.path !== plan.path)
      journal.installed.push({ dataset_id: plan.dataset_id, path: plan.path, version: plan.version, size_bytes: plan.size_bytes })
      publish({ count: status.count + 1, bytes: status.bytes + plan.size_bytes })
      await save()
    }
    if (failed) throw new Error('download')
    const paths = new Map(manifest.plans.map(p => [p.path.normalize().toLowerCase(), p.path]))
    for (const old of deletes) {
      await folder.remove({ path: old.path, keepPath: paths.get(old.path.normalize().toLowerCase()) })
      journal.installed = journal.installed.filter(p => p.path !== old.path)
    }
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const stamp = `_STAND ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}.txt`
    if (journal.pendingStamp && journal.pendingStamp !== journal.stamp && journal.pendingStamp !== stamp) {
      await folder.remove({ path: journal.pendingStamp })
    }
    journal.pendingStamp = stamp
    await save()
    await writeStamp(stamp, `${manifest.count} PDFs · ${manifest.total_bytes} Bytes · ${location.origin}\n`)
    if (journal.stamp && journal.stamp !== stamp) await folder.remove({ path: journal.stamp })
    delete journal.pendingStamp
    journal.stamp = stamp
    reason = 'storage'
    const complete = { ...status, phase: 'complete' as const, last: now.getTime() }
    if (!await idbSet(key, { ...journal, status: complete })) throw new Error('storage')
    publish(complete)
  } catch {
    const root = await folder.root().catch(() => undefined)
    publish({ phase: root?.id === null ? 'folder' : 'failed', reason })
    if (journal) await save().catch(() => {})
  }
}
