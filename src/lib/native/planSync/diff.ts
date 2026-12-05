// Compare the server manifest to the last installed revisions. Only indexed paths may be removed.
export interface Installed {
  digest?: string
  dataset_id: string
  version: number
  path: string
  size_bytes: number
}
export interface Plan extends Installed {
  url: string
  sha256: string | null
}

export function diff(local: Installed[], plans: Plan[], planCount = 0) {
  const floor = !plans.length || plans.length < Math.max(planCount, new Set(local.map(p => p.dataset_id)).size) * 0.9
  const byPath = new Map(local.map(p => [p.path, p]))
  const paths = new Set(plans.map(p => p.path))
  const unchanged: Plan[] = []
  const downloads: Plan[] = []
  for (const plan of plans) {
    const old = byPath.get(plan.path)
    if (old?.dataset_id === plan.dataset_id && old.version === plan.version && old.size_bytes === plan.size_bytes) unchanged.push(plan)
    else downloads.push(plan)
  }
  return { floor, unchanged, downloads, deletes: floor ? [] : local.filter(p => !paths.has(p.path)) }
}

/** Android displaces an indexed PDF to a visible sibling during replacement. */
export function backups(installed: Installed[], paths: string[]) {
  const present = new Set(paths.map(pathKey))
  const owned = new Set(installed.map(p => pathKey(p.path)))
  return installed.flatMap(plan => {
    const backup = plan.path.replace(/\.pdf$/i, ' (alt).pdf')
    return present.has(pathKey(backup)) && !owned.has(pathKey(backup))
      ? [{ dataset_id: plan.dataset_id, path: plan.path, digest: plan.digest, backup, missing: !present.has(pathKey(plan.path)) }] : []
  })
}

export const pathKey = (path: string) => path.normalize().toLowerCase()

/** Recover an indexed copy from an Android replacement interrupted between provider renames. */
export function recovery(indexed: string, backup: string, main: string | null) {
  if (backup !== indexed) return 'unowned'
  if (main === null) return 'restore'
  return main === indexed ? 'remove-backup' : 'verify-main'
}
