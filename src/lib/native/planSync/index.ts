// Single-flight native PDF copy. Commit the index after each file so an interrupted run can resume.
import { apiGet } from '../../api'
import { idbRead, idbSet } from '../../idb'
import { backups, diff, pathKey, recovery, type Installed, type Plan } from './diff'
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
    new Set(m.plans.map(p => pathKey(p.path))).size === m.count &&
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
    const inventory = await folder.inventory()
    const pending = new Set<string>()
    const owners = new Map(journal.installed.map(p => [pathKey(p.path), p.dataset_id]))
    if (inventory.saf) {
      for (const item of backups(journal.installed, inventory.paths)) {
        // Verify that this backup belongs to the interrupted replacement.
        if (!item.digest) continue
        const backup = await folder.digest({ path: item.backup })
        const main = item.missing ? null : (await folder.digest({ path: item.path })).hex
        const action = recovery(item.digest, backup.hex, main)
        if (action === 'restore') await folder.restore({ path: item.path })
        if (action === 'remove-backup') await folder.remove({ path: item.backup })
        if (action === 'verify-main') pending.add(pathKey(item.path))
        if (action !== 'unowned') owners.set(pathKey(item.backup), item.dataset_id)
      }
    }
    reason = 'manifest'
    const manifest = await apiGet<Manifest>('/api/reference/plans/manifest')
    if (!valid(manifest)) throw new Error('manifest')
    const presentIds = new Set<string>()
    let unindexedCount = 0
    for (const path of inventory.paths) {
      const owner = owners.get(pathKey(path))
      if (owner === undefined) unindexedCount++
      else presentIds.add(owner)
    }
    const { floor, deletes, unchanged, downloads } = diff(journal.installed, manifest.plans, presentIds.size + unindexedCount)
    publish({ total: manifest.count, count: 0, bytes: 0 })
    if (floor) { reason = 'short'; throw new Error('floor') }
    reason = 'file'
    const verified = new Map<string, string>()
    for (const plan of unchanged) {
      const size = await folder.size({ path: plan.path }).catch(() => ({ bytes: -1 }))
      if (size.bytes !== plan.size_bytes || pending.has(pathKey(plan.path))) downloads.push(plan)
      else {
        verified.set(plan.dataset_id, plan.path)
        publish({ count: status.count + 1, bytes: status.bytes + plan.size_bytes })
      }
    }
    if (downloads.length) await prepareTransfers()
    const activeIds = new Set(manifest.plans.map(plan => plan.dataset_id))
    let failed = false
    for (const plan of downloads) {
      const occupied = journal.installed.some(old => pathKey(old.path) === pathKey(plan.path) &&
        old.dataset_id !== plan.dataset_id && activeIds.has(old.dataset_id))
      if (occupied) { failed = true; continue }
      const alt = pathKey(plan.path.replace(/\.pdf$/i, ' (alt).pdf'))
      const recoverBackup = pending.has(pathKey(plan.path)) && !manifest.plans.some(other => pathKey(other.path) === alt)
      const previous = journal.installed.find(old => pathKey(old.path) === pathKey(plan.path))
      if (inventory.saf && previous && !previous.digest && inventory.paths.some(path => pathKey(path) === pathKey(plan.path))) {
        try { previous.digest = (await folder.digest({ path: previous.path })).hex }
        catch { failed = true; continue }
        await save()
      }
      let digest: string
      try { digest = await download(plan, recoverBackup) } catch { failed = true; continue }
      journal.installed = journal.installed.filter(old => old.path !== plan.path)
      journal.installed.push({ dataset_id: plan.dataset_id, path: plan.path, version: plan.version, size_bytes: plan.size_bytes, digest })
      publish({ count: status.count + 1, bytes: status.bytes + plan.size_bytes })
      await save()
      verified.set(plan.dataset_id, plan.path)
    }
    for (const old of journal.installed) {
      const keepPath = verified.get(old.dataset_id)
      if (keepPath && keepPath !== old.path) {
        await folder.remove({ path: old.path, keepPath })
        journal.installed = journal.installed.filter(row => row !== old)
        await save()
      }
    }
    if (failed) throw new Error('download')
    const paths = new Map(manifest.plans.map(p => [pathKey(p.path), p.path]))
    for (const old of deletes.filter(old => journal?.installed.includes(old))) {
      await folder.remove({ path: old.path, keepPath: paths.get(pathKey(old.path)) })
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
