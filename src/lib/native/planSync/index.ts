// Single-flight native PDF copy. Commit the index after each file so an interrupted run can resume.
import { apiGet } from '../../api'
import { idbRead, idbSet } from '../../idb'
import { backupPath, backups, diff, pathKey, type Installed, type Plan } from './diff'
import { download, folder, readInstalled, prepareTransfers, writeStamp } from './files'

type Phase = 'pending' | 'paused' | 'folder' | 'running' | 'complete' | 'failed'
type Reason = 'manifest' | 'short' | 'file' | 'storage'
interface Status {
  phase: Phase
  reason: Reason
  held: number
  count: number
  total: number
  bytes: number
  last: number
  folderName?: string
  totalBytes?: number
  installedBytes?: number
  skippedDeletes?: boolean
}
interface Journal { installed: Installed[]; manifestIds?: string[]; stamp: string; pendingStamp?: string; status: Status }
const initial: Status = { phase: 'pending', reason: 'manifest', held: 0, count: 0, total: 0, bytes: 0, last: 0 }
let status = initial
const listeners = new Set<() => void>()
export const snapshot = () => status
/** Every plan is in the folder – also offline, where only the plan list is out of reach. */
export const plansUsable = (s: Status) =>
  s.phase !== 'folder' && s.total > 0 && s.held === s.total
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

/** Verify a visible file before adopting it or releasing its replacement backup. */
async function matches(plan: Plan, digest?: string | null) {
  const { bytes } = await folder.size({ path: plan.path })
  if (bytes !== plan.size_bytes) return false
  return !digest || (await folder.digest({ path: plan.path })).hex === digest.toLowerCase()
}

/** Resolve only this folder's installed revision. A moved file can have two journal rows. */
export async function readPlan(dataset: string, version: number | null) {
  const { id } = await folder.root()
  if (!id) return null
  const journal = await idbRead<Journal>('native-plan-copy:' + id)
  if (!journal.ok || !journal.value) return null
  const rows = journal.value.installed.filter(row => row.dataset_id === dataset)
  const plan = rows.find(row => row.version === version) ?? rows.sort((a, b) => b.version - a.version)[0]
  if (!plan) return null
  return { bytes: await readInstalled(plan), version: plan.version,
    date: plan.updated_at ?? journal.value.status.last }
}

/** Dataset ids this folder's index holds AND whose file is still in the folder (someone can move
 *  or delete a PDF in «Dateien»), any version: `readPlan` opens the newest copy when the pinned
 *  one is missing. Null = no folder chosen or no index yet. Feeds the offline lamps. */
export async function heldDatasets(): Promise<ReadonlySet<string> | null> {
  const { id } = await folder.root()
  if (!id) return null
  const journal = await idbRead<Journal>('native-plan-copy:' + id)
  if (!journal.ok || !journal.value) return null
  const present = new Set((await folder.inventory()).paths.map(pathKey))
  return new Set(journal.value.installed.filter(row => present.has(pathKey(row.path))).map(row => row.dataset_id))
}

let busy: Promise<void> | undefined
let pauseRequested = false
/** Stop after the current file has been installed and journalled. */
export function pausePlans() {
  if (status.phase === 'running') pauseRequested = true
}
function paused() {
  if (pauseRequested) publish({ phase: 'paused' })
  return pauseRequested
}
/** Hold the same lock as the scheduler while Android's folder picker is open. */
export function choosePlanFolder() {
  if (busy) return busy
  // a picked folder starts from no coverage – the run recounts it from that folder's own journal
  const selection = folder.pick().then(() => { publish({ held: 0 }); return run() }).finally(() => { busy = undefined })
  // The UI reports picker failures. A concurrent lifecycle sync only waits for the picker.
  busy = selection.catch(() => {})
  return selection
}
export function sync() {
  busy ??= run().finally(() => { busy = undefined })
  return busy
}

async function run() {
  pauseRequested = false
  let reason: Reason = 'storage'
  let journal: Journal | undefined
  let key = ''
  let inventoried = false
  async function save(nextStatus = status, nextJournal = journal) {
    if (!nextJournal || !await idbSet(key, { ...nextJournal, status: nextStatus })) {
      reason = 'storage'
      throw new Error('storage')
    }
  }
  try {
    publish({ phase: 'running' })
    const { id } = await folder.root()
    if (!id) {
      publish({ ...initial, installedBytes: 0, totalBytes: undefined, folderName: undefined, skippedDeletes: false, phase: 'folder' })
      return
    }
    key = 'native-plan-copy:' + id
    const read = await idbRead<Journal>(key)
    if (!read.ok) throw new Error('index')
    journal = read.value ?? { installed: [], stamp: '', status: initial }
    const folderName = id === 'documents' ? 'Einsatzpläne' : decodeURIComponent(id.split('/').pop() ?? '').split(/[:/]/).pop()
    publish({ ...journal.status, held: journal.status.held ?? 0, installedBytes: journal.status.installedBytes, totalBytes: journal.status.totalBytes, folderName, phase: 'running', skippedDeletes: false })
    const inventory = await folder.inventory()
    const present = new Set(inventory.paths.map(pathKey))
    const siblings = backups(journal.installed, inventory.paths)
    const restored = new Set<string>()
    for (const item of siblings) {
      if (!inventory.saf || !item.missing) continue
      try {
        await folder.restore({ path: item.path })
        // the backup stays in `present`: the unchanged loop below verifies a restored PDF's digest
        present.add(pathKey(item.path))
        restored.add(pathKey(item.path))
      } catch (error) { console.warn('Plan backup restore failed', item.path, error) }
    }
    const presentRows = journal.installed.filter(row => present.has(pathKey(row.path)))
    const installedSizes = new Map(presentRows.map(row => [pathKey(row.path), row.size_bytes]))
    let installedBytes = [...installedSizes.values()].reduce((sum, size) => sum + size, 0)
    // A completed legacy journal with exactly the expected IDs has no ambiguous retirees.
    if (!journal.manifestIds && journal.status.phase === 'complete') {
      const ids = [...new Set(journal.installed.map(row => row.dataset_id))]
      if (ids.length === journal.status.total) journal.manifestIds = ids
    }
    // a restored backup counts only once its digest is verified (the unchanged loop, online)
    const presentIds = new Set(presentRows.filter(row => !restored.has(pathKey(row.path))).map(row => row.dataset_id))
    const held = journal.manifestIds?.filter(id => presentIds.has(id)).length ?? 0
    inventoried = true
    publish({ held, installedBytes, count: held, bytes: installedBytes })
    reason = 'manifest'
    const manifest = await apiGet<Manifest>('/api/reference/plans/manifest')
    if (!valid(manifest)) throw new Error('manifest')
    const { floor, deletes, unchanged, downloads } = diff(journal.installed, manifest.plans)
    journal.manifestIds = manifest.plans.map(plan => plan.dataset_id)
    const heldIds = new Set(journal.manifestIds.filter(id => presentIds.has(id)))
    publish({ held: heldIds.size, total: manifest.count, totalBytes: manifest.total_bytes, count: 0, bytes: 0, skippedDeletes: floor })
    await save()
    reason = 'file'
    const verified = new Map<string, string>()
    const cleanup = new Set<string>()
    const indexedPaths = new Set(journal.installed.map(p => pathKey(p.path)))
    for (const plan of unchanged) {
      if (paused()) return
      const alt = backupPath(plan.path)
      const hasBackup = inventory.saf && present.has(pathKey(alt)) && !indexedPaths.has(pathKey(alt))
      const expected = hasBackup ? plan.sha256 ?? journal.installed.find(old => old.path === plan.path)?.digest : null
      if (!await matches(plan, expected).catch(() => false)) {
        downloads.push(plan)
        present.delete(pathKey(plan.path))
        const otherCopy = journal.installed.some(row => row.dataset_id === plan.dataset_id && present.has(pathKey(row.path)))
        if (!otherCopy && heldIds.delete(plan.dataset_id)) {
          publish({ held: heldIds.size })
        }
      } else {
        const old = journal.installed.find(row => row.path === plan.path)
        if (old && plan.updated_at) old.updated_at = plan.updated_at
        if (hasBackup) cleanup.add(alt)
        verified.set(plan.dataset_id, plan.path)
        heldIds.add(plan.dataset_id)
        publish({ held: heldIds.size, count: status.count + 1, bytes: status.bytes + plan.size_bytes })
      }
    }
    if (downloads.length) await prepareTransfers()
    const activeIds = new Set(journal.manifestIds)
    let failed = false
    for (const plan of downloads) {
      if (paused()) return
      const previous = journal.installed.find(old => pathKey(old.path) === pathKey(plan.path))
      if (previous && previous.dataset_id !== plan.dataset_id && activeIds.has(previous.dataset_id) &&
        !verified.has(previous.dataset_id)) { failed = true; continue }
      const alt = backupPath(plan.path)
      let digest: string | undefined
      try {
        const unowned = !previous && present.has(pathKey(plan.path))
        if (unowned && await matches(plan, plan.sha256)) {
          digest = plan.sha256?.toLowerCase()
        } else {
          const preserve = !previous || indexedPaths.has(pathKey(alt))
          digest = await download(plan, preserve)
          if (inventory.saf && !preserve) cleanup.add(alt)
        }
      } catch {
        // the installer may already have moved the old file away: count neither until a run verifies them
        failed = true
        if (heldIds.delete(plan.dataset_id) || (previous && heldIds.delete(previous.dataset_id))) publish({ held: heldIds.size })
        continue
      }
      const installed = journal.installed.filter(old => pathKey(old.path) !== pathKey(plan.path))
      installed.push({ dataset_id: plan.dataset_id, path: plan.path, version: plan.version, size_bytes: plan.size_bytes, updated_at: plan.updated_at, digest })
      const key = pathKey(plan.path)
      installedBytes += plan.size_bytes - (installedSizes.get(key) ?? 0)
      installedSizes.set(key, plan.size_bytes)
      heldIds.add(plan.dataset_id)
      const next = { ...status, installedBytes, held: heldIds.size, count: status.count + 1, bytes: status.bytes + plan.size_bytes }
      await save(next, { ...journal, installed })
      journal.installed = installed
      publish(next)
      verified.set(plan.dataset_id, plan.path)
    }
    if (paused()) return
    if (failed) throw new Error('download')
    const paths = new Map(manifest.plans.map(p => [pathKey(p.path), p.path]))
    for (const old of deletes) {
      const keepPath = paths.get(pathKey(old.path)) ?? verified.get(old.dataset_id)
      await folder.remove({ path: old.path, keepPath })
      if (!keepPath || pathKey(keepPath) !== pathKey(old.path)) {
        installedBytes -= installedSizes.get(pathKey(old.path)) ?? 0
        installedSizes.delete(pathKey(old.path))
        publish({ installedBytes })
      }
      journal.installed = journal.installed.filter(row => row !== old)
      await save()
    }
    if (!floor) {
      for (const path of cleanup) await folder.remove({ path })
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
    publish({ held: inventoried ? status.held : 0, phase: root?.id === null ? 'folder' : 'failed', reason })
    if (journal) await save().catch(() => {})
  }
}
