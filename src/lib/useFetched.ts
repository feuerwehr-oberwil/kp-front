import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * What `load` answers, asked once when the component appears and again on `reload`. `failed` is the
 * last round's; the data of an earlier one stays. A late answer after the unmount is dropped.
 */
export function useFetched<T>(load: () => Promise<T>): { data: T | null; failed: boolean; reload: () => Promise<void>; set: (data: T) => void } {
  const [state, setState] = useState<{ data: T | null; failed: boolean }>({ data: null, failed: false })
  const latest = useRef(load)
  const gone = useRef(false)
  const reload = useCallback(async () => {
    const next = await latest.current().then((data) => ({ data, failed: false }), () => null)
    if (!gone.current) setState((old) => next ?? { ...old, failed: true })
  }, [])
  useEffect(() => {
    gone.current = false
    void reload()
    return () => { gone.current = true }
  }, [reload])
  const set = useCallback((data: T) => setState({ data, failed: false }), [])
  return { ...state, reload, set }
}
