import { useState } from 'react'

/**
 * `value`, or the one returned before while `same(before, value)` holds – so a `memo` child handed
 * it renders only when something it reads changed, not for every fresh copy (App · the incident
 * list for IncidentWorkspace). Compared against what the child HAS, so drift never accumulates.
 */
export function useKept<T>(value: T, same: (kept: T, next: T) => boolean): T {
  const [kept, setKept] = useState(value)
  if (kept === value || same(kept, value)) return kept
  // React's «state from the previous render» pattern: this render is re-run with the new value
  setKept(value)
  return value
}
