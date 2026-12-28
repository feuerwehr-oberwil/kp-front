import { useEffect, useRef } from 'react'
import { useLatest } from './useLatest'

/** Run `onHide` when something that was `shown` goes out of sight – never for one that starts hidden.
 *  The latest `onHide` is used, so callers need not memoise it. */
export function useOnHide(shown: boolean, onHide: () => void): void {
  const latest = useLatest(onHide)
  const was = useRef(shown)
  useEffect(() => {
    if (was.current && !shown) latest.current()
    was.current = shown
  }, [shown, latest])
}
