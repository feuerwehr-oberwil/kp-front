import { useCallback, useEffect, useState } from 'react'
import { onReachable } from './connectivity'

/**
 * «Erneut versuchen» for a read in an effect: put `attempt` in its deps. It rises with `again()`,
 * and while `failed` also by itself when the server answers again (connectivity · onReachable).
 */
export function useAttempt(failed: boolean): { attempt: number; again: () => void } {
  const [attempt, setAttempt] = useState(0)
  const again = useCallback(() => setAttempt((n) => n + 1), [])
  useEffect(() => (failed ? onReachable(again) : undefined), [failed, again])
  return { attempt, again }
}
