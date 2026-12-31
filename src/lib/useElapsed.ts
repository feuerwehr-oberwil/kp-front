import { useEffect, useState } from 'react'

/** True once `ms` have passed since the mount: the bound of a wait that may never be answered. */
export function useElapsed(ms: number): boolean {
  const [elapsed, setElapsed] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setElapsed(true), ms)
    return () => clearTimeout(t)
  }, [ms])
  return elapsed
}
