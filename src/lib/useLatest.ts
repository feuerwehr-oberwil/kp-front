import { useLayoutEffect, useRef } from 'react'

/**
 * A ref that always holds `value` as of the latest committed render. For async work that started
 * in one render and goes on after an await – a removal waiting on its «Leitungen» card
 * (usePlanRemoval) – so that it reads, and writes through, the state as it is NOW, not as it was
 * when the await began. Read it after the await, never during render.
 */
export function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value)
  useLayoutEffect(() => { ref.current = value })
  return ref
}
