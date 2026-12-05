// Compare the server manifest to the last installed revisions. Only indexed paths may be removed.
export interface Installed {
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
  const floor = !plans.length || plans.length < new Set(local.map(p => p.dataset_id)).size * 0.9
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
