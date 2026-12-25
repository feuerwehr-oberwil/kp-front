import { useEffect } from 'react'
import { useLatest } from './useLatest'

/**
 * What can end a drag besides letting go: Escape (`cancel` says whether there was a drag to take back;
 * then nothing else hears the key), the window losing the pointer (`lost`), and the dragged thing itself
 * going away (`gone`).
 */
export function useDragInterrupt(on: { cancel: () => boolean; lost: () => void; gone: () => void }): void {
  const latest = useLatest(on)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !latest.current.cancel()) return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    const blur = () => latest.current.lost()
    const gone = () => latest.current.gone()
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', blur)
      gone()
    }
  }, [latest])
}
