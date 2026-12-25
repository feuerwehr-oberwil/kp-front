import { useEffect, useLayoutEffect, useRef } from 'react'
import { useLatest } from './useLatest'

/**
 * What can end a drag besides letting go: Escape (`cancel` says whether there was a drag to take back;
 * then nothing else hears the key), the window losing the pointer or the room it is measured in changing
 * (`room` names it; both `lost`), and the dragged thing itself going away (`gone`).
 */
export function useDragInterrupt(on: { cancel: () => boolean; lost: () => void; gone: () => void }, room: string): void {
  const latest = useLatest(on)
  const was = useRef(room)
  useLayoutEffect(() => {
    if (was.current === room) return
    was.current = room
    // after this commit, before it is painted: `lost` commits a state of its own
    queueMicrotask(() => latest.current.lost())
  }, [room, latest])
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
