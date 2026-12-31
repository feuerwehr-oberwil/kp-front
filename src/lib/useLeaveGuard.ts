import { useEffect } from 'react'

/** While `unsaved`, the browser asks before the page closes, reloads or leaves the app – its own
 *  question, no text of ours. For a desktop surface only: iOS never asks. */
export function useLeaveGuard(unsaved: boolean): void {
  useEffect(() => {
    if (!unsaved) return
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [unsaved])
}
