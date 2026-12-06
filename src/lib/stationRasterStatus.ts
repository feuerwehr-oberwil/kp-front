// Shared live counts for the native readiness popover and device sheet.
export interface AreaStatus { phase?: 'running' | 'partial' | 'failed' | 'complete'; count: number; total: number; bytes: number; last: number }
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
