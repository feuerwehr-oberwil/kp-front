import { useEffect, useSyncExternalStore } from 'react'
import { heldCreates, subscribeCreates } from './api/localIncidents'

/**
 * Leave the Einsatz on screen once it is the original of a Beilage on its way to the server («Original
 * als Beilage sichern», api/localIncidents · attachOriginal). Another tab of this device can still
 * have it open or be opening it: an edit there would make the retry of a lost answer send other
 * contents, which the server refuses.
 */
export function useLeavePinnedOriginal(activeId: string | null, leave: () => void) {
  const held = useSyncExternalStore(subscribeCreates, heldCreates)
  const pinned = held.some((h) => h.incident.id === activeId && h.attachingTo)
  useEffect(() => { if (pinned) leave() }, [pinned, leave])
}
