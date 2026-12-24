// Compare the server manifest to the last installed revisions. Only indexed paths may be removed.
export interface Installed {
  updated_at?: string
  digest?: string
  /** restored from a backup and not yet digest-checked: not counted as on the device (index · covered) */
  unverified?: boolean
  dataset_id: string
  version: number
  path: string
  size_bytes: number
}
export interface Plan extends Installed {
  url: string
  sha256: string | null
}

export function diff(local: Installed[], plans: Plan[]) {
  const byPath = new Map(local.map(p => [p.path, p]))
  const paths = new Set(plans.map(p => p.path))
  const unchanged: Plan[] = []
  const downloads: Plan[] = []
  for (const plan of plans) {
    const old = byPath.get(plan.path)
    if (old?.dataset_id === plan.dataset_id && old.version === plan.version && old.size_bytes === plan.size_bytes) unchanged.push(plan)
    else downloads.push(plan)
  }
  const deletes = local.filter(p => !paths.has(p.path))
  // Only plans the manifest no longer lists count against the floor. A moved plan's old path
  // always goes – the run removes it only after every download succeeded.
  const active = new Set(plans.map(p => p.dataset_id))
  const retired = new Set(deletes.filter(p => !active.has(p.dataset_id)).map(p => p.dataset_id)).size
  const indexed = new Set(local.map(p => p.dataset_id)).size
  const floor = retired > Math.max(3, indexed * 0.1)
  return { floor, unchanged, downloads, deletes: floor ? deletes.filter(p => active.has(p.dataset_id)) : deletes }
}

/** Plans whose place is empty while their displaced copy is there: Android moves an indexed PDF to a
 *  visible sibling during a replacement. `made` = the siblings the journal says it made; any other
 *  file with such a name is somebody's own. */
export function displaced(installed: Installed[], paths: string[], made: string[]) {
  const present = new Set(paths.map(pathKey))
  const owned = new Set(installed.map(p => pathKey(p.path)))
  const ours = new Set(made.map(pathKey))
  return installed.map(plan => ({ path: plan.path, backup: backupPath(plan.path) })).filter(({ path, backup }) =>
    !present.has(pathKey(path)) && present.has(pathKey(backup)) && ours.has(pathKey(backup)) && !owned.has(pathKey(backup)))
}

export const pathKey = (path: string) => path.normalize().toLowerCase()

export const backupPath = (path: string) => path.replace(/\.pdf$/i, ' (alt).pdf')
