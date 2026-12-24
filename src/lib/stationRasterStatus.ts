// Shared live counts for the native readiness popover and device sheet.
/** Last finished check and, separately, the current run's changed-file workload. */
export interface SyncCheck {
  checked?: number
  changed?: number
  removed?: number
  loadedBytes?: number
  incomplete?: boolean
  work?: { items: number; done: number; total: number }
}
export interface AreaStatus extends SyncCheck { lastSuccess?: number; phase?: 'offline' | 'running' | 'partial' | 'failed' | 'complete' | 'unavailable'; count: number; total: number; bytes: number; last: number }
let state: AreaStatus = { count: 0, total: 0, bytes: 0, last: 0 }
const listeners = new Set<() => void>()
export const areaSnapshot = () => state
export function subscribeArea(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
export function publishArea(next: AreaStatus) {
  state = next
  listeners.forEach(fn => fn())
}
