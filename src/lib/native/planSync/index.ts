// Single-flight native PDF copy. Commit the index after each file so an interrupted run can resume.
import { apiGet, ApiError } from '../../api'
import { appOrigin, isOwnAddress } from '../../appOrigin'
import { idbRead, idbSet } from '../../idb'
import { backupPath, diff, displaced, pathKey, type Installed, type Plan } from './diff'
import { download, folder, readInstalled, prepareTransfers, writeStamp } from './files'

import type { SyncCheck } from '../../stationRasterStatus'

type Phase = 'offline' | 'pending' | 'paused' | 'folder' | 'running' | 'complete' | 'failed'
type Reason = 'manifest' | 'unreachable' | 'short' | 'file' | 'storage'
interface Status extends SyncCheck {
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
/** One plan of the last valid manifest: the revision and the place a copy must have to count. */
interface Required { id: string; version: number; path: string }
interface Journal {
  installed: Installed[]
  required?: Required[]
  stamp: string
  pendingStamp?: string
  /** plans being put in the folder: there without a row in `installed` when the app ends between the two */
  installing?: Plan[]
  /** the old PDFs a replacement moves aside («… (alt).pdf», Android), noted before it does: only these
   *  are ever put back or tidied away */
  backups?: string[]
  status: Status
}
const initial: Status = { phase: 'pending', reason: 'manifest', held: 0, count: 0, total: 0, bytes: 0, last: 0 }
let status = initial
const listeners = new Set<() => void>()
export const snapshot = () => status
/** Every plan is in the folder – also offline, where only the plan list is out of reach. */
/** The last manifest's plans whose journalled copy – that version, at that path, verified – is in
 *  the folder. `held` (and so «Bereit») may under-count until a run verifies; it never over-counts. */
function covered(journal: Journal, present: ReadonlySet<string>) {
  const key = (id: string, version: number, path: string) => `${id}\n${version}\n${pathKey(path)}`
  const copies = new Set(journal.installed.filter(row => !row.unverified && present.has(pathKey(row.path)))
    .map(row => key(row.dataset_id, row.version, row.path)))
  return new Set((journal.required ?? []).filter(r => copies.has(key(r.id, r.version, r.path))).map(r => r.id))
}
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
        isOwnAddress(url) && url.pathname.startsWith('/api/reference/') &&
        (p.sha256 === null || /^[a-f\d]{64}$/i.test(p.sha256))
    }) && m.total_bytes === m.plans.reduce((n, p) => n + p.size_bytes, 0)
}

/** Verify a visible file before adopting it or releasing its replacement backup. */
async function matches(plan: Plan, digest?: string | null) {
  const { bytes } = await folder.size({ path: plan.path })
  if (bytes !== plan.size_bytes) return false
  return !digest || (await folder.digest({ path: plan.path })).hex === digest.toLowerCase()
}

/** The rows with this plan as the one at its place. */
function withRow(rows: Installed[], { dataset_id, path, version, size_bytes, updated_at }: Plan, digest?: string): Installed[] {
  return [...rows.filter(row => pathKey(row.path) !== pathKey(path)), { dataset_id, path, version, size_bytes, updated_at, digest }]
}

/** Resolve only this folder's installed revision. A moved file can have two journal rows. */
export async function readPlan(dataset: string, version: number | null) {
  const { id } = await folder.root()
  if (!id) return null
  const journal = await idbRead<Journal>('native-plan-copy:' + id)
  if (!journal.ok || !journal.value) return null
  // the pinned revision first, then the newest; a copy whose file is gone leaves it to the next
  const rows = journal.value.installed.filter(row => row.dataset_id === dataset)
    .sort((a, b) => Number(b.version === version) - Number(a.version === version) || b.version - a.version)
  let missing: unknown
  for (const plan of rows) {
    try {
      return { bytes: await readInstalled(plan), version: plan.version, date: plan.updated_at ?? journal.value.status.last }
    } catch (error) { missing ??= error }
  }
  if (missing) throw missing
  return null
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
/** the folder `status.held` was counted for – another folder starts from 0 until its own count */
let coverageKey = ''
let pauseRequested = false
/** Stop after the current file has been installed and journalled. */
export function pausePlans() {
  if (status.phase === 'running') pauseRequested = true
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

/** The app leaves its station: every PDF this module has put in the folder goes. Files somebody
 *  else put there stay. */
export async function forgetPlans() {
  pausePlans()
  await busy?.catch(() => {})
  const { id } = await folder.root()
  if (!id) return
  const key = 'native-plan-copy:' + id
  const read = await idbRead<Journal>(key)
  if (!read.ok || !read.value) return
  const { installed, installing, backups, stamp, pendingStamp } = read.value
  for (const path of [...installed.map(row => row.path), ...(backups ?? [])]) await folder.remove({ path })
  // the files of an interrupted run – only with a checksum: name and size alone could be somebody else's
  for (const plan of installing ?? []) {
    if (plan.sha256 && await matches(plan, plan.sha256).catch(() => false)) await folder.remove({ path: plan.path })
  }
  for (const path of [stamp, pendingStamp]) if (path) await folder.remove({ path })
  await idbSet(key, { installed: [], stamp: '', status: initial })
  publish(initial)
}

async function run() {
  pauseRequested = false
  let reason: Reason = 'storage'
  let journal: Journal | undefined
  let key = ''
  let inventoried = false
  let fetchingManifest = false
  let checkedManifest = false
  let changed = 0
  let removed = 0
  let loadedBytes = 0
  async function save(nextStatus = status, nextJournal = journal) {
    if (!nextJournal || !await idbSet(key, { ...nextJournal, status: nextStatus })) {
      reason = 'storage'
      throw new Error('storage')
    }
  }
  async function savePause() {
    const paused = { ...status, phase: 'paused' as const, checked: Date.now(), changed, removed, loadedBytes, incomplete: true, work: undefined }
    await save(paused)
    publish(paused)
  }
  try {
    publish({ phase: 'running', work: undefined })
    const { id } = await folder.root()
    if (!id) {
      publish({ ...initial, checked: undefined, changed: undefined, removed: undefined, loadedBytes: undefined, incomplete: undefined, installedBytes: 0, totalBytes: undefined, folderName: undefined, skippedDeletes: false, phase: 'folder' })
      return
    }
    key = 'native-plan-copy:' + id
    const read = await idbRead<Journal>(key)
    if (!read.ok) throw new Error('index')
    journal = read.value ?? { installed: [], stamp: '', status: initial }
    const folderName = id === 'documents' ? 'Einsatzpläne' : decodeURIComponent(id.split('/').pop() ?? '').split(/[:/]/).pop()
    const sameFolder = key === coverageKey
    coverageKey = key
    publish({ ...journal.status, checked: journal.status.checked, changed: journal.status.changed, removed: journal.status.removed, loadedBytes: journal.status.loadedBytes, incomplete: journal.status.incomplete, work: undefined, held: sameFolder ? status.held : 0, installedBytes: journal.status.installedBytes, totalBytes: journal.status.totalBytes, folderName, phase: 'running', skippedDeletes: false })
    const inventory = await folder.inventory()
    const present = new Set(inventory.paths.map(pathKey))
    // what an interrupted run put there is a file of this module like any other: this run checks,
    // replaces or deletes it. Without a checksum it could still be the file from before: that one waits.
    for (const plan of journal.installing?.filter(p => p.sha256) ?? []) {
      if (!present.has(pathKey(plan.path)) || !await matches(plan, plan.sha256).catch(() => false)) continue
      journal.installed = withRow(journal.installed, plan, plan.sha256?.toLowerCase())
    }
    journal.installing = journal.installing?.filter(p => !p.sha256)
    // A journal from before `required` counts nothing until one online run has checked it.
    // what the folder holds now, before the restores below take their time
    const held = covered(journal, present).size
    inventoried = true
    publish({ held, count: held })
    let made = journal.backups?.filter(path => present.has(pathKey(path))) ?? []
    const isMade = (path: string) => made.some(other => pathKey(other) === pathKey(path))
    for (const item of displaced(journal.installed, inventory.paths, made)) {
      // a restored PDF is unverified until the unchanged loop checks its digest – the flag is saved
      // BEFORE the rename, so an interrupted run never counts it from its path alone
      const rows = journal.installed.filter(row => pathKey(row.path) === pathKey(item.path))
      rows.forEach(row => { row.unverified = true })
      try { await save() } catch { rows.forEach(row => { delete row.unverified }); continue }
      try {
        await folder.restore({ path: item.path })
        present.add(pathKey(item.path))
        present.delete(pathKey(item.backup))
        made = made.filter(path => pathKey(path) !== pathKey(item.backup))
      } catch (error) { console.warn('Plan backup restore failed', item.path, error) }
    }
    journal.backups = made
    const onDisk = new Set(present)
    const presentRows = journal.installed.filter(row => present.has(pathKey(row.path)))
    const installedSizes = new Map(presentRows.map(row => [pathKey(row.path), row.size_bytes]))
    let installedBytes = [...installedSizes.values()].reduce((sum, size) => sum + size, 0)
    publish({ installedBytes, bytes: installedBytes })
    reason = 'manifest'
    if (navigator.onLine === false) {
      publish({ phase: 'offline' })
      await save()
      return
    }
    fetchingManifest = true
    const manifest = await apiGet<Manifest>('/api/reference/plans/manifest')
    fetchingManifest = false
    if (!valid(manifest)) throw new Error('manifest')
    checkedManifest = true
    const { floor, deletes, unchanged, downloads } = diff(journal.installed, manifest.plans)
    journal.required = manifest.plans.map(plan => ({ id: plan.dataset_id, version: plan.version, path: plan.path }))
    const heldIds = covered(journal, present)
    publish({ held: heldIds.size, total: manifest.count, totalBytes: manifest.total_bytes, count: 0, bytes: 0, skippedDeletes: floor })
    await save()
    reason = 'file'
    const verified = new Map<string, string>()
    const indexedPaths = new Set(journal.installed.map(p => pathKey(p.path)))
    for (const plan of unchanged) {
      if (pauseRequested) return await savePause()
      const alt = backupPath(plan.path)
      const hasBackup = isMade(alt) && !indexedPaths.has(pathKey(alt))
      const old = journal.installed.find(row => row.path === plan.path)
      const expected = hasBackup || old?.unverified ? plan.sha256 ?? old?.digest : null
      // an unverified copy clears only on a KNOWN digest; without one it is fetched again
      const ok = old?.unverified && !expected ? false : await matches(plan, expected).catch(() => false)
      if (!ok) {
        downloads.push(plan)
        present.delete(pathKey(plan.path))
        if (heldIds.delete(plan.dataset_id)) publish({ held: heldIds.size })
        // a rejected copy stays uncounted on later (offline) runs until it is verified or replaced
        if (old && !old.unverified) { old.unverified = true; await save() }
      } else {
        if (old) delete old.unverified
        if (old && plan.updated_at) old.updated_at = plan.updated_at
        verified.set(plan.dataset_id, plan.path)
        heldIds.add(plan.dataset_id)
        publish({ held: heldIds.size, count: status.count + 1, bytes: status.bytes + plan.size_bytes })
      }
    }
    const work = { items: downloads.length, done: 0, total: downloads.reduce((sum, plan) => sum + plan.size_bytes, 0) }
    if (downloads.length) await prepareTransfers()
    const activeIds = new Set(journal.required.map(r => r.id))
    let failed = false
    const waited = new Set<Plan>()
    const lost = new Set<string>()
    const queue = [...downloads]
    for (const plan of queue) {
      if (pauseRequested) return await savePause()
      const previous = journal.installed.find(old => pathKey(old.path) === pathKey(plan.path))
      // its place still holds the only copy of another plan: once more after the others. Then that copy
      // could not move and stays – or the two swapped names, and one of them has to go first.
      if (previous && previous.dataset_id !== plan.dataset_id && activeIds.has(previous.dataset_id) && !verified.has(previous.dataset_id)) {
        if (!waited.has(plan)) { waited.add(plan); queue.push(plan); continue }
        if (lost.has(previous.dataset_id)) { failed = true; continue }
        if (heldIds.delete(previous.dataset_id)) publish({ held: heldIds.size })
      }
      const alt = backupPath(plan.path)
      const others = journal.installing?.filter(p => pathKey(p.path) !== pathKey(plan.path)) ?? []
      let digest: string | undefined
      try {
        const unowned = !previous && present.has(pathKey(plan.path))
        // same size alone is no proof: it could be somebody's own file, and an adopted one is tidied away later
        if (unowned && plan.sha256 && await matches(plan, plan.sha256)) {
          digest = plan.sha256.toLowerCase()
          work.items--
          work.total -= plan.size_bytes
        } else {
          // somebody's own file moves aside for good. A copy of ours too, where Android would move it to a name
          // that another plan of the station has and that is free at the moment
          const preserve = !previous || inventory.saf === true && indexedPaths.has(pathKey(alt)) && !onDisk.has(pathKey(alt))
          publish({ work: { ...work } })
          journal.installing = [...others, plan]
          if (inventory.saf && !preserve && onDisk.has(pathKey(plan.path)) && !onDisk.has(pathKey(alt))) journal.backups = made = [...made, alt]
          await save()
          digest = await download(plan, preserve, bytes => { loadedBytes += bytes })
          changed++
          work.done += plan.size_bytes
        }
      } catch {
        // the installer may already have moved the old file away: count neither until a run verifies them
        failed = true
        // it had not: the name is free again, and whoever uses it next is not this module
        if (isMade(alt) && !onDisk.has(pathKey(alt)) && await folder.size({ path: alt }).then(({ bytes }) => bytes < 0, () => false)) journal.backups = made = made.filter(path => path !== alt)
        lost.add(plan.dataset_id)
        const before = heldIds.size
        heldIds.delete(plan.dataset_id)
        if (previous) heldIds.delete(previous.dataset_id)
        if (heldIds.size !== before) publish({ held: heldIds.size })
        continue
      }
      const installed = withRow(journal.installed, plan, digest)
      const key = pathKey(plan.path)
      installedBytes += plan.size_bytes - (installedSizes.get(key) ?? 0)
      installedSizes.set(key, plan.size_bytes)
      heldIds.add(plan.dataset_id)
      const next = { ...status, work: status.work && { ...work }, installedBytes, held: heldIds.size, count: status.count + 1, bytes: status.bytes + plan.size_bytes }
      await save(next, { ...journal, installed, installing: others })
      Object.assign(journal, { installed, installing: others })
      publish(next)
      verified.set(plan.dataset_id, plan.path)
    }
    if (pauseRequested) return await savePause()
    if (failed) throw new Error('download')
    const paths = new Map(manifest.plans.map(p => [pathKey(p.path), p.path]))
    for (const old of deletes) {
      const keepPath = paths.get(pathKey(old.path)) ?? verified.get(old.dataset_id)
      await folder.remove({ path: old.path, keepPath })
      const deleted = (!keepPath || pathKey(keepPath) !== pathKey(old.path)) && installedSizes.has(pathKey(old.path))
      if (deleted) {
        installedBytes -= installedSizes.get(pathKey(old.path)) ?? 0
        installedSizes.delete(pathKey(old.path))
        removed++
        publish({ installedBytes })
      }
      journal.installed = journal.installed.filter(row => row !== old)
      await save()
    }
    if (!floor) {
      const plans = new Set(journal.installed.map(row => pathKey(row.path)))
      for (const path of made) if (!plans.has(pathKey(path))) await folder.remove({ path })
      journal.backups = made = []
    }
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const stamp = `_STAND ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}.txt`
    if (journal.pendingStamp && journal.pendingStamp !== journal.stamp && journal.pendingStamp !== stamp) {
      await folder.remove({ path: journal.pendingStamp })
    }
    journal.pendingStamp = stamp
    await save()
    await writeStamp(stamp, `${manifest.count} PDFs · ${manifest.total_bytes} Bytes · ${appOrigin()}\n`)
    if (journal.stamp && journal.stamp !== stamp) await folder.remove({ path: journal.stamp })
    delete journal.pendingStamp
    journal.stamp = stamp
    reason = 'storage'
    const complete = { ...status, phase: 'complete' as const, last: now.getTime(), checked: now.getTime(), changed, removed, loadedBytes, incomplete: false, work: undefined }
    if (!await idbSet(key, { ...journal, status: complete })) throw new Error('storage')
    publish(complete)
  } catch (error) {
    const manifestFailure = reason === 'manifest' && !checkedManifest
    if (manifestFailure && error instanceof ApiError && error.timedOut) reason = 'unreachable'
    const noResponse = fetchingManifest && (error instanceof TypeError || (error instanceof ApiError && error.status === 0 && error.timedOut === false))
    const offline = manifestFailure && (navigator.onLine === false || noResponse)
    const root = await folder.root().catch(() => undefined)
    publish({ ...(!offline && (manifestFailure || checkedManifest) && { checked: Date.now(), changed, removed, loadedBytes, incomplete: true }), work: undefined, held: inventoried ? status.held : 0, phase: root?.id === null ? 'folder' : offline ? 'offline' : 'failed', reason })
    if (journal) await save().catch(() => {})
  }
}
